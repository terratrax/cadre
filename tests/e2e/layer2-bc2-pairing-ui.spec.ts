import { expect, test } from '@playwright/test';
import { installDynamicCameraFeed, loadFixtureDataUrl } from './helpers/dynamicCamera';
import { readIndexedDbFrames } from './helpers/indexedDb';

test.describe('Layer 2 · BC2 /pair# Deep-Link Pairing, Manifest Sync, Upload & Submit UI', () => {
  test('scrubs /pair# fragment, fetches /manifest, uploads captured frame, and submits shoot', async ({
    page,
  }) => {
    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    const seenRequests: Array<{
      method: string;
      url: string;
      auth: string | undefined;
      protocol: string | undefined;
      idempotencyKey: string | undefined;
      bodyText: string | null;
    }> = [];

    await page.route('https://bc2-mock.local/**', async (route) => {
      const req = route.request();
      const headers = req.headers();
      seenRequests.push({
        method: req.method(),
        url: req.url(),
        auth: headers.authorization,
        protocol: headers['x-bc2-upload-protocol'],
        idempotencyKey: headers['idempotency-key'],
        bodyText: req.method() === 'POST' ? (req.postData() ?? '[binary]') : null,
      });

      if (req.url().endsWith('/manifest') && req.method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            shootId: 'shoot-e2e-1234',
            manifest: {
              schemaVersion: 1,
              shootId: 'shoot-e2e-1234',
              globalFacePreference: 'mix',
              scenes: [
                {
                  sceneId: 'scene-win',
                  name: 'Sunlit Loft',
                  lightFamily: 'window',
                },
              ],
              shots: [
                {
                  shotIndex: 0,
                  lookId: 'cat-013',
                  title: 'Loft Window Standing',
                  sceneId: 'scene-win',
                  aspect: '16:9',
                  gaze: 'direct_camera',
                  faceless: false,
                  allowLipsCrop: true,
                  framingGuide: {
                    asShotCue: 'Stand relaxed facing the sunlit loft window.',
                    cameraCue: 'Chest height (1.35m)',
                  },
                },
              ],
            },
          }),
        });
        return;
      }

      if (req.url().endsWith('/takes') && req.method() === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            takeId: 'take-bc2-mock-001',
            poseId: 'pose-bc2-mock-001',
            poseGroupKey: 'pose-01-cat-013',
            takeIndex: 1,
            width: 1080,
            height: 1440,
            strippedMetadataSummary: { exif: true, gps: true },
            idempotentReplay: false,
          }),
        });
        return;
      }

      if (req.url().endsWith('/submit') && req.method() === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            shootId: 'shoot-e2e-1234',
            status: 'curating',
          }),
        });
        return;
      }

      await route.fulfill({ status: 404, body: '{}' });
    });

    // Navigate via BC2 HTTPS-fragment pairing link directly against vite preview
    await page.goto(
      '/pair#endpoint=https%3A%2F%2Fbc2-mock.local&shootId=shoot-e2e-1234&token=bc2_up_mocktoken123456&v=1'
    );

    // Fragment token must be scrubbed immediately from window.location
    await expect.poll(() => page.evaluate(() => window.location.pathname)).toBe('/');
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('');

    // Manifest should hydrate UI & show SetupSheet + BC2 Paired badge
    await expect(page.getByRole('heading', { name: 'Loft Window Standing' })).toBeVisible();
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('BC2 Paired · shoot-e2')).toBeVisible();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Capture a frame and verify IndexedDB + Contact Sheet Upload / Submit flow
    await page.getByRole('button', { name: 'Capture photo now' }).click();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible();

    await page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' }).click();
    await expect(page.getByText(/Connected Studio · Shoot shoot-e2 · 0\/1 uploaded/)).toBeVisible();

    await page.getByRole('button', { name: 'Upload Roll (1)' }).click();
    await expect(page.getByText(/Connected Studio · Shoot shoot-e2 · 1\/1 uploaded/)).toBeVisible();
    await expect(page.getByText('Uploaded', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Submit to BC2' }).click();
    await expect(page.getByText('BC2 Paired · shoot-e2')).toBeHidden();

    const storedFrames = await readIndexedDbFrames(page);
    expect(storedFrames).toHaveLength(1);
    expect(storedFrames[0].uploadStatus).toBe('uploaded');
    expect(storedFrames[0].pairedRemoteShootId).toBe('shoot-e2e-1234');
    expect(storedFrames[0].lookId).toBe('cat-013');
    expect(storedFrames[0].poseGroupKey).toBe('pose-01-cat-013');

    const manifestReq = seenRequests.find((r) => r.url.endsWith('/manifest'));
    const takeReq = seenRequests.find((r) => r.url.endsWith('/takes'));
    const submitReq = seenRequests.find((r) => r.url.endsWith('/submit'));
    expect(manifestReq?.auth).toBe('Bearer bc2_up_mocktoken123456');
    expect(manifestReq?.protocol).toBe('1');
    expect(takeReq?.idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(submitReq?.bodyText).toContain('take-bc2-mock-001');
  });
});
