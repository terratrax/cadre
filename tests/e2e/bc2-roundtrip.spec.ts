import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { installDynamicCameraFeed, loadFixtureDataUrl } from './helpers/dynamicCamera';
import { readIndexedDbFrames } from './helpers/indexedDb';

const bc2BaseUrl = process.env.BC2_E2E_URL?.replace(/\/+$/, '');

test.describe('Phase 2 · BC2 Cross-Origin Pairing & Upload Round-Trip (Full UI)', () => {
  test.skip(
    !bc2BaseUrl,
    'Set BC2_E2E_URL (e.g. http://127.0.0.1:3000) to execute full BC2 cross-origin round-trip E2E'
  );

  test('mints HTTPS-fragment QR on BC2, opens /pair# in Cadre, captures frame, uploads roll, and submits shoot', async ({
    browser,
    page,
  }) => {
    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    // 1. Mint a real pairing URI on BC2 (feat/cadre-integration)
    const bc2Context = await browser.newContext({ baseURL: bc2BaseUrl });
    const bc2Page = await bc2Context.newPage();

    let pairUri = '';
    let shootId = '';
    let token = '';

    try {
      const email = `cadre-e2e-${randomUUID().slice(0, 8)}@example.com`;
      await bc2Page.goto('/app/shoots/new');
      await bc2Page.getByRole('tab', { name: 'Create' }).click();
      await bc2Page.getByLabel('Email address').fill(email);
      await bc2Page.getByLabel(/First name or nickname/i).fill('Cadre E2E');
      await bc2Page.getByLabel('Password').fill('SoftWindowLight!2026');
      await bc2Page.getByRole('button', { name: 'Create account' }).click();
      await expect(bc2Page).toHaveURL(/\/app\/shoots\/new/);

      await bc2Page.evaluate(() => {
        window.localStorage.setItem('bc2.heartedLooks.v1', JSON.stringify(['cat-001', 'cat-003']));
      });
      await bc2Page.goto('/app/shoots/new?from=planner');
      await bc2Page.getByLabel(/I confirm that I am at least 21/i).check();
      await bc2Page.getByRole('button', { name: 'Confirm 21+ & continue' }).click();
      await bc2Page.getByLabel('Discreet session label').fill('Cadre E2E Roundtrip');
      await bc2Page.getByTestId('create-shoot-submit').click();
      await expect(bc2Page).toHaveURL(/\/app\/shoots\/[0-9a-f-]+\/upload$/);

      await bc2Page.getByTestId('mint-qr-button').click();
      pairUri = (await bc2Page.getByTestId('manual-pairing-uri').textContent())?.trim() ?? '';
      expect(pairUri).toMatch(/\/pair#.*endpoint=.*shootId=.*token=bc2_up_.*v=1/);

      const parsed = new URL(pairUri);
      const frag = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      shootId = frag.get('shootId') ?? '';
      token = frag.get('token') ?? '';
      expect(shootId).toMatch(/^[0-9a-f-]+$/);
      expect(token.startsWith('bc2_up_')).toBe(true);
    } finally {
      await bc2Context.close();
    }

    // 2. Navigate Cadre via the /pair# hash fragment emitted by BC2
    const targetUrl = new URL(pairUri);
    await page.goto(`${targetUrl.pathname}${targetUrl.hash}`);
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('');

    // SetupSheet should reflect the synced remote shoot manifest
    await expect(page.getByRole('button', { name: 'Close setup sheet' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText(/BC2 Paired ·/)).toBeVisible();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // 3. Capture -> Upload Roll -> Submit to BC2 via Cadre UI
    await page.getByRole('button', { name: 'Capture photo now' }).click();
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' }).click();

    await page.getByRole('button', { name: /Upload Roll/ }).click();
    await expect(page.getByText('Uploaded', { exact: true })).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: 'Submit to BC2' }).click();
    await expect(page.getByText(/BC2 Paired ·/)).toBeHidden({ timeout: 20_000 });

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(1);
    expect(frames[0].uploadStatus).toBe('uploaded');
    expect(frames[0].pairedRemoteShootId).toBe(shootId);

    // 4. Verify token was invalidated post-submit
    const postSubmitStatus = await page.evaluate(
      async ({ apiBase, targetShootId, bearer }) => {
        const res = await fetch(`${apiBase}/api/v1/shoots/${targetShootId}/manifest`, {
          headers: {
            Authorization: `Bearer ${bearer}`,
            'X-BC2-Upload-Protocol': '1',
          },
        });
        return res.status;
      },
      { apiBase: bc2BaseUrl, targetShootId: shootId, bearer: token }
    );
    expect(postSubmitStatus).toBe(401);
  });
});
