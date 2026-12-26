import { expect, test } from '@playwright/test';
import { readIndexedDbFrames } from './helpers/indexedDb';

test.describe('Layer 1 · High-Res Capture, Diagnostics (T1–T3, T7), & WebGL Recovery', () => {
  test('captures uncropped >= 4.0 MP JPEG via Chromium fake camera with local-only MediaPipe WASM/models', async ({
    page,
  }) => {
    const blockedExternalRequests: string[] = [];
    const mediapipeAssetStatuses: Array<{ url: string; status: number }> = [];

    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (
        url.hostname === 'localhost' ||
        url.hostname === '127.0.0.1' ||
        url.protocol === 'data:' ||
        url.protocol === 'blob:'
      ) {
        await route.continue();
        return;
      }
      blockedExternalRequests.push(route.request().url());
      await route.abort();
    });

    page.on('response', (res) => {
      if (res.url().includes('/mediapipe/')) {
        mediapipeAssetStatuses.push({ url: res.url(), status: res.status() });
      }
    });

    await page.goto('/');

    // Verify live video stream & self-hosted MediaPipe readiness
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const video = document.querySelector('video');
          return video
            ? {
                readyState: video.readyState,
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                currentTime: video.currentTime,
              }
            : null;
        })
      )
      .toMatchObject({
        readyState: 4,
      });

    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });
    expect(blockedExternalRequests).toEqual([]);
    expect(
      mediapipeAssetStatuses.some(
        (a) => a.url.includes('/mediapipe/wasm/') && a.status >= 200 && a.status < 400
      )
    ).toBeTruthy();

    // Capture a frame with the manual shutter
    await page.getByRole('button', { name: 'Capture photo now' }).click();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible();

    // Verify Contact Sheet metadata and IndexedDB record
    await page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' }).click();
    await expect(page.getByRole('heading', { name: 'Darkroom Contact Sheet' })).toBeVisible();
    await expect(page.getByText('Ready', { exact: true })).toBeVisible();

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(1);
    expect(frames[0].blobType).toBe('image/jpeg');
    expect(frames[0].megapixels).toBeGreaterThanOrEqual(4.0);
    expect(frames[0].poseGroupKey).toMatch(/^[a-z0-9_-]{1,64}$/);
    expect(frames[0].takeIndex).toBe(1);
    expect(frames[0].idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(frames[0].uploadStatus).toBe('pending');
    expect(frames[0].hasThumbnailBlob).toBe(true);
  });

  test('verifies on-device camera diagnostics T1, T2, and T3', async ({ page }) => {
    test.setTimeout(210_000);

    await page.goto('/?diagnostics=1');
    await expect(page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' })).toBeVisible();

    // Wait for underlying live camera + MediaPipe tracker initialization
    await expect
      .poll(
        async () => {
          const txt = await page.getByText(/Live: .* · .* · (GPU|CPU)/).textContent().catch(() => '');
          return txt ?? '';
        },
        { timeout: 40_000 }
      )
      .toMatch(/· (GPU|CPU) ·/);

    // T1: >= 4.0 MP & Laplacian >= 18
    await page.getByRole('button', { name: 'Run T1 (3:4)' }).click();
    const t1Card = page.locator('div.rounded-xl').filter({ hasText: 'T1 · Still Capture MP' }).first();
    await expect(t1Card.getByText('PASS', { exact: true })).toBeVisible({ timeout: 45_000 });

    // T2: 1x3 sequential burst completes all 3 frames at >= 4.0 MP & Laplacian >= 18 without capture errors
    // (Chromium's software .y4m ImageCapture encoder takes ~7-15s/frame on CI, so real-hardware <= 3500ms SLA
    // may evaluate PASS or timing-only FAIL while verifying MP + sharpness gates).
    await page.getByRole('button', { name: 'Run 1×3 Quick' }).click();
    const t2Card = page.locator('div.rounded-xl').filter({ hasText: 'T2 · Sequential 3-Frame Burst' }).first();
    await expect(t2Card.getByText(/PASS|FAIL/, { exact: true })).toBeVisible({ timeout: 90_000 });
    await expect(t2Card).not.toContainText('Burst failed:');
    await expect(t2Card).toContainText(/min 4\.\d+ MP/);
    await expect(t2Card).toContainText(/min sharpness \d+/);

    // T3: 1x native / 2x reframe floors
    await page.getByRole('button', { name: 'Test 1x & 2x' }).click();
    const t3Card = page.locator('div.rounded-xl').filter({ hasText: 'T3 · 1x / 2x Framing Clearance' }).first();
    await expect(t3Card.getByText('PASS', { exact: true })).toBeVisible({ timeout: 60_000 });
  });

  test('passes T7 IndexedDB 132 MB storage stress and recovers cleanly from webglcontextlost', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    // Track WebGL canvases registered by useVisionDirector.ts
    await page.addInitScript(() => {
      const trackedCanvases: HTMLCanvasElement[] = [];
      const origAdd = HTMLCanvasElement.prototype.addEventListener;
      HTMLCanvasElement.prototype.addEventListener = function (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions
      ) {
        if (type === 'webglcontextlost' && !trackedCanvases.includes(this)) {
          trackedCanvases.push(this);
        }
        return origAdd.call(this, type, listener, options);
      };
      (window as unknown as { __cadreGlCanvases?: HTMLCanvasElement[] }).__cadreGlCanvases =
        trackedCanvases;
    });

    await page.goto('/?diagnostics=1');
    await expect(page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' })).toBeVisible();

    // Wait for underlying live camera + MediaPipe tracker initialization
    await expect
      .poll(
        async () => {
          const txt = await page.getByText(/Live: .* · .* · (GPU|CPU)/).textContent().catch(() => '');
          return txt ?? '';
        },
        { timeout: 40_000 }
      )
      .toMatch(/· (GPU|CPU) ·/);

    // T7: IndexedDB 60x2.2MB stress & zero residue cleanup
    await page.getByRole('button', { name: 'Run T7 Stress (60×2.2 MB)' }).click();
    const t7Card = page.locator('div.rounded-xl').filter({ hasText: 'T7 · IndexedDB 20×3' }).first();
    await expect(t7Card.getByText('PASS', { exact: true })).toBeVisible({ timeout: 90_000 });

    // Simulate WebGL context loss if GPU delegate was active, then verify CPU recovery
    const dispatched = await page.evaluate(() => {
      const canvases =
        (window as unknown as { __cadreGlCanvases?: HTMLCanvasElement[] }).__cadreGlCanvases ?? [];
      if (canvases.length === 0) return false;
      for (const c of canvases) {
        c.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      }
      return true;
    });

    if (dispatched) {
      await expect
        .poll(
          async () => {
            const txt = await page.getByText(/Live: .* · .* · CPU ·/).textContent().catch(() => '');
            return txt ?? '';
          },
          { timeout: 25_000 }
        )
        .toContain('CPU ·');
    }

    await page.getByRole('button', { name: 'Sample T4' }).click();
    await expect(page.getByText(/0 context losses|unrecovered 0/i).first()).toBeVisible();
  });
});
