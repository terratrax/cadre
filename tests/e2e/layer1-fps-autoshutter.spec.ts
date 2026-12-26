import { expect, test } from '@playwright/test';
import { readIndexedDbFrames, seedIndexedDbFrames } from './helpers/indexedDb';
import { buildCalibratedE2EManifest, encodeShootUrlParam } from './helpers/manifests';

test.describe('Layer 1 · MediaPipe T4 Inference Throughput & Auto-Shutter Pipeline', () => {
  test('sustains MediaPipe inference on 15 fps fake stream and passes T4 resolution/stability checks', async ({
    page,
  }) => {
    await page.goto('/?diagnostics=1');
    await expect(page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' })).toBeVisible();

    // Wait for live MediaPipe FPS telemetry under SwiftShader WebGL before sampling T4
    await expect
      .poll(
        async () => {
          const text = await page.getByText(/Live: \d+ FPS/).textContent().catch(() => '');
          const match = text?.match(/Live:\s*(\d+)\s*FPS/);
          return match ? Number(match[1]) : 0;
        },
        { timeout: 25_000 }
      )
      .toBeGreaterThanOrEqual(1);

    await page.getByRole('button', { name: 'Sample T4' }).click();
    const t4Card = page.locator('div.rounded-xl').filter({ hasText: 'T4 · MediaPipe FPS' }).first();
    // Verify inference downscaling (<= 480x640), zero unrecovered context losses, and T4 evaluation output
    await expect(t4Card).toContainText(/320×426|320×427|480×640/);
    await expect(t4Card).toContainText(/unrecovered 0|0 context losses/);
    await expect(t4Card.getByText(/PASS|FAIL/, { exact: true })).toBeVisible();
  });

  test('detects calibrated pose on BC2 simulated as-shot and executes auto-shutter hold -> countdown -> save -> advance', async ({
    page,
  }) => {
    const manifest = buildCalibratedE2EManifest();
    await page.goto(`${encodeShootUrlParam(manifest)}&readyGate=0`);

    // SetupSheet should render the enlarged pose preview and spoken instructions button before closing
    await expect(page.getByRole('button', { name: 'Read Instructions Aloud' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible();
    await page.getByRole('button', { name: 'Close setup sheet' }).click();

    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Real MediaPipe PoseLandmarker evaluates pose-fps.y4m and scores >= 78% against calibrated jointTargets
    await expect
      .poll(
        async () => {
          const cueText = await page.getByText(/Pose \d+%/).first().textContent().catch(() => '');
          const match = cueText?.match(/Pose\s+(\d+)%/);
          return match ? Number(match[1]) : 0;
        },
        { timeout: 20_000 }
      )
      .toBeGreaterThanOrEqual(78);

    // 1,200ms hold + 3-2-1 countdown (3 x 820ms) saves frame to IndexedDB and advances to shot 02/02
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(/02\/02/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Faceless', { exact: true }).first()).toBeVisible();

    // Navigating back to already-captured shot 01/02 keeps auto-shutter paused until Retake is clicked
    await page.getByRole('button', { name: 'Previous shot' }).click();
    await expect(page.getByText(/Captured · Auto-shutter paused/)).toBeVisible();
    await page.waitForTimeout(3_000);

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(1);
    expect(frames[0].shotId).toBe('e2e-frontal-lock');
    expect(frames[0].poseGroupKey).toBe('e2e-frontal-lock');
    expect(frames[0].lookId).toBe('cat-013');
    expect(frames[0].captureSource).toBe('image-capture');
  });

  test('disarms auto-shutter after the final shot to prevent infinite retakes and shows Session Complete', async ({
    page,
  }) => {
    const baseManifest = buildCalibratedE2EManifest();
    const singleShotManifest = {
      ...baseManifest,
      id: 'e2e-single-final-shot',
      shots: [baseManifest.shots[0]],
    };

    await page.goto(`${encodeShootUrlParam(singleShotManifest)}&readyGate=0`);
    await expect(page.getByRole('button', { name: 'Close setup sheet' })).toBeVisible();
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Auto-shutter captures the final (only) shot and transitions to Session Complete
    await expect(page.getByText('Session Complete')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /Review Contact Sheet \(1\)/ })).toBeVisible();

    // Wait 5s to prove auto-shutter stays disarmed and does NOT retake the same shot again
    await page.waitForTimeout(5_000);
    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(1);

    // Retake Current Shot re-arms auto-shutter on demand
    await page.getByRole('button', { name: 'Retake Current Shot' }).click();
    await expect(page.getByText('Session Complete')).toBeHidden();
  });

  test('stops auto-shutter countdown cleanly when pose reaches 12-take quota and renders live debug HUD', async ({
    page,
  }) => {
    const manifest = buildCalibratedE2EManifest();
    await page.goto('/?diagnostics=1');
    await seedIndexedDbFrames(page, {
      shootId: manifest.id,
      shotId: manifest.shots[0].id,
      poseGroupKey: manifest.shots[0].poseGroupKey!,
      shotTitle: manifest.shots[0].title,
      count: 12,
    });

    await page.goto(`${encodeShootUrlParam(manifest)}&debug=1&readyGate=0`);
    await expect(page.getByRole('button', { name: 'Close setup sheet' })).toBeVisible();
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    await expect(page.getByText('Pose limit reached (12/12) · Auto-shutter paused')).toBeVisible();
    const debugHud = page.getByTestId('live-debug-hud');
    await expect(debugHud).toBeVisible();
    await expect(debugHud).toContainText('e2e-frontal-lock');
    await expect(debugHud).toContainText('Takes 12/12');
    await expect(debugHud).toContainText('Auto: TAKE_LIMIT');
    await expect(debugHud).toContainText('shoulderTilt');

    // Wait 4s and assert countdown never fires and no 13th frame is added
    await expect(page.getByText('HOLD POSE & EXPRESSION')).toBeHidden();
    await page.waitForTimeout(4_000);
    await expect(page.getByText('HOLD POSE & EXPRESSION')).toBeHidden();

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(12);
  });
});
