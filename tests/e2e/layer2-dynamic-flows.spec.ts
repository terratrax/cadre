import { expect, test } from '@playwright/test';
import { installDynamicCameraFeed, loadFixtureDataUrl } from './helpers/dynamicCamera';
import { readIndexedDbFrames } from './helpers/indexedDb';
import { buildCalibratedE2EManifest, encodeShootUrlParam } from './helpers/manifests';

test.describe('Layer 2 · Dynamic Virtual Camera, Exposure, Camera Flip, & IndexedDB Roll', () => {
  test('switches live scenes (low-light -> bright -> pose -> faceless) and verifies constraints & camera flip', async ({
    page,
  }) => {
    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    const backUrl = loadFixtureDataUrl('pose-back-faceless.jpg');

    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    const manifest = buildCalibratedE2EManifest();
    await page.goto(encodeShootUrlParam(manifest));
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Verify rear camera default constraints (environment, 4032x3024)
    const calls = await page.evaluate(() => window.__cadreFeed?.getGetUserMediaCalls() ?? []);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    const initialVideo = calls[0].video as MediaTrackConstraints;
    expect(initialVideo).toMatchObject({
      facingMode: { ideal: 'environment' },
      width: { ideal: 4032 },
      height: { ideal: 3024 },
    });

    // Inject dark frame (luma < 58) -> Low Light
    await page.evaluate(() => window.__cadreFeed?.setSolidColor('#121212'));
    await expect(page.getByText('Light · Low Light')).toBeVisible({ timeout: 15_000 });

    // Inject blown-out bright frame (luma > 215) -> Bright
    await page.evaluate(() => window.__cadreFeed?.setSolidColor('#fafafa'));
    await expect(page.getByText('Light · Bright')).toBeVisible({ timeout: 15_000 });

    // Restore balanced frontal image
    await page.evaluate((url) => window.__cadreFeed?.setImageDataUrl(url), frontalUrl);
    await expect(page.getByText('Light · Balanced')).toBeVisible({ timeout: 15_000 });

    // Advance to faceless back-view shot and swap synthetic camera to back-view image
    await page.getByRole('button', { name: 'Next shot' }).click();
    await page.evaluate(
      (url) => window.__cadreFeed?.setImageDataUrl(url, { width: 1440, height: 1080 }),
      backUrl
    );
    await expect(page.getByText('Faceless', { exact: true }).first()).toBeVisible();

    // Toggle 1x <-> 2x lens mode
    const lensToggle = page.getByRole('button', { name: 'Toggle 1x or 2x lens' });
    await expect(lensToggle).toHaveText('1x');
    await lensToggle.click();
    await expect(lensToggle).toHaveText('2x');

    // Flip rear -> front camera and confirm mirror CSS & constraint change alongside 2x digital crop
    await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
    await expect(page.locator('video')).toHaveClass(/-scale-x-100/);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const v = document.querySelector('video');
          return v ? getComputedStyle(v).transform : null;
        })
      )
      .toBe('matrix(2, 0, 0, 2, 0, 0)');

    // Toggle back to 1x and confirm CSS transform resets immediately while mirror class remains
    await lensToggle.click();
    await expect(lensToggle).toHaveText('1x');
    await expect(page.locator('video')).toHaveClass(/-scale-x-100/);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const v = document.querySelector('video');
          return v ? getComputedStyle(v).transform : null;
        })
      )
      .toBe('none');

    const updatedCalls = await page.evaluate(() => window.__cadreFeed?.getGetUserMediaCalls() ?? []);
    const lastVideo = updatedCalls[updatedCalls.length - 1]?.video as MediaTrackConstraints;
    expect(lastVideo.facingMode).toEqual({ ideal: 'user' });

    // Simulate OS killing the active MediaStreamTrack ('ended') while visible -> auto-recovers stream
    const callsBeforeTrackEnd = updatedCalls.length;
    await page.evaluate(() => {
      const video = document.querySelector('video');
      const stream = video?.srcObject as MediaStream | null;
      const track = stream?.getVideoTracks?.()[0];
      track?.dispatchEvent(new Event('ended'));
    });
    await expect
      .poll(
        () => page.evaluate(() => window.__cadreFeed?.getGetUserMediaCalls().length ?? 0),
        { timeout: 10_000 }
      )
      .toBeGreaterThan(callsBeforeTrackEnd);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const video = document.querySelector('video');
            const stream = video?.srcObject as MediaStream | null;
            return stream?.getVideoTracks?.()[0]?.readyState ?? 'missing';
          }),
        { timeout: 10_000 }
      )
      .toBe('live');
  });

  test('persists captures across reload and supports single delete + Wipe Roll', async ({ page }) => {
    const editorialUrl = loadFixtureDataUrl('pose-editorial-frontal.jpg');
    await installDynamicCameraFeed(page, editorialUrl, { width: 1080, height: 1440, fps: 15 });

    await page.goto('/');
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Disable autoShutter via manual captures only by switching to Capture directly
    await page.getByRole('button', { name: 'Capture photo now' }).click();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible();

    await page.getByRole('button', { name: 'Next shot' }).click();
    await page.getByRole('button', { name: 'Capture photo now' }).click();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (2 photos)' })).toBeVisible();

    // Reload and confirm IndexedDB roll rehydrates both frames
    await page.reload();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (2 photos)' })).toBeVisible();

    await page.getByRole('button', { name: 'Open Contact Sheet (2 photos)' }).click();
    await expect(page.getByText('2 captures stored in IndexedDB roll')).toBeVisible();

    // Delete one frame
    await page.getByRole('button', { name: 'Delete frame' }).click();
    await expect(page.getByText('1 capture stored in IndexedDB roll')).toBeVisible();

    // Wipe entire roll
    await page.getByRole('button', { name: 'Wipe Roll' }).click();
    await page.getByRole('button', { name: /Confirm Wipe/ }).click();
    await expect(page.getByText('No frames captured yet')).toBeVisible();

    const remaining = await readIndexedDbFrames(page);
    expect(remaining).toHaveLength(0);
  });

  test('holds Ready Gesture Gate until confirmed overhead or tapped, speaking starting position first', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const cues: string[] = [];

      class SpySpeechSynthesisUtterance {
        text: string;
        rate = 1;
        pitch = 1;
        volume = 1;
        lang = 'en-US';
        onend: ((ev?: unknown) => void) | null = null;
        onerror: ((ev?: unknown) => void) | null = null;
        constructor(text = '') {
          this.text = String(text);
        }
      }

      const spySynth = {
        speaking: false,
        pending: false,
        paused: false,
        getVoices: () => [{ name: 'Cadre E2E Voice', lang: 'en-US' }],
        cancel: () => {
          spySynth.speaking = false;
          spySynth.pending = false;
        },
        pause: () => {},
        resume: () => {},
        speak: (utterance: { text?: string; onend?: ((ev?: unknown) => void) | null }) => {
          const text = String(utterance?.text ?? '').trim();
          if (text) {
            cues.push(text);
          }
          window.setTimeout(() => {
            utterance?.onend?.();
          }, 10);
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      };

      try {
        Object.defineProperty(window, 'SpeechSynthesisUtterance', {
          configurable: true,
          writable: true,
          value: SpySpeechSynthesisUtterance,
        });
      } catch {
        // Ignore if non-configurable
      }

      try {
        Object.defineProperty(window, 'speechSynthesis', {
          configurable: true,
          value: spySynth,
        });
      } catch {
        if (window.speechSynthesis) {
          window.speechSynthesis.speak = spySynth.speak as unknown as typeof window.speechSynthesis.speak;
          window.speechSynthesis.cancel = spySynth.cancel;
        }
      }

      (window as unknown as { __readyTestCues?: string[] }).__readyTestCues = cues;
      window.addEventListener('cadre:spoken-cue', (ev: Event) => {
        const detail = (ev as CustomEvent<{ text?: string; source?: string }>).detail;
        if (detail?.source !== 'studio-audio') return;
        const text = String(detail?.text ?? '').trim();
        if (text) {
          cues.push(text);
        }
      });
    });

    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    const manifest = buildCalibratedE2EManifest();
    await page.goto(`${encodeShootUrlParam(manifest)}&debug=1`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    const expectedStartingPos = manifest.shots[0].startingPosition ?? 'Stand about';
    await expect
      .poll(
        async () => {
          const cues = await page.evaluate(
            () => (window as unknown as { __readyTestCues?: string[] }).__readyTestCues ?? []
          );
          return cues.some((c) => c.includes(expectedStartingPos));
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    // Ready button is visible and auto-shutter stays disarmed before user confirms ready
    const readyBtn = page.getByTestId('ready-gesture-button');
    await expect(readyBtn).toBeVisible();
    await expect(page.getByText('HOLD POSE & EXPRESSION')).toBeHidden();
    await page.waitForTimeout(2_000);
    expect(await readIndexedDbFrames(page)).toHaveLength(0);

    // Clicking "I'm Ready" (or raising a hand overhead) unlocks auto-shutter and captures
    await readyBtn.click();
    await expect(readyBtn).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible({
      timeout: 25_000,
    });
    expect(await readIndexedDbFrames(page)).toHaveLength(1);
  });
});
