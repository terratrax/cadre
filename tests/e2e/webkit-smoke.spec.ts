import { expect, test } from '@playwright/test';
import { installDynamicCameraFeed, loadFixtureDataUrl } from './helpers/dynamicCamera';
import { readIndexedDbFrames } from './helpers/indexedDb';

test.describe('WebKit Smoke (iOS Viewport + Path 2 Video-Canvas Capture)', () => {
  test('boots with dynamic camera stream, captures via video-canvas fallback, and persists roll across reload', async ({
    page,
  }) => {
    const editorialUrl = loadFixtureDataUrl('pose-editorial-frontal.jpg');
    await installDynamicCameraFeed(page, editorialUrl, { width: 1080, height: 1440, fps: 15 });

    await page.goto('/?pack=legacy-back-view-session');

    // SetupSheet auto-opens on URL pack param; dismiss it to reveal mobile viewfinder
    await expect(page.getByRole('button', { name: 'Close setup sheet' })).toBeVisible();
    await page.getByRole('button', { name: 'Close setup sheet' }).click();

    await expect(page.locator('video')).toBeVisible();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Trigger manual shutter (uses Path 2 <video> canvas fallback when ImageCapture is absent on WebKit)
    await page.getByRole('button', { name: 'Capture photo now' }).click();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible();

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(1);
    expect(frames[0].captureSource).toBe('video-canvas');
    expect(frames[0].blobType).toBe('image/jpeg');
  });
});
