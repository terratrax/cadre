import { expect, test } from '@playwright/test';

test.describe('Layer 1 · QR Scanner (Native Fake Media + jsQR)', () => {
  test('decodes live fake-camera QR stream and loads Editorial Back-View Session with zero CDN requests', async ({
    page,
  }) => {
    const blockedExternalRequests: string[] = [];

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

    await page.goto('/');

    // Wait for MediaPipe models to settle so main viewfinder has started before handoff
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Open QR scanner modal from desktop DirectorRail
    await page.getByRole('button', { name: 'Scan QR' }).click();
    await expect(page.getByRole('heading', { name: 'Load Shoot via QR' })).toBeVisible();

    // jsQR should decode the qr-scan.y4m stream automatically and close the modal
    await expect(page.getByRole('heading', { name: 'Load Shoot via QR' })).toBeHidden({
      timeout: 15_000,
    });

    // SetupSheet + DirectorRail update immediately for the newly loaded shoot pack
    await expect(page.getByRole('heading', { name: 'Editorial Back-View Session' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close setup sheet' })).toBeVisible();
    await expect(blockedExternalRequests).toEqual([]);
  });
});
