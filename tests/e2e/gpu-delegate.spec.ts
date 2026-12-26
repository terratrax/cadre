import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const SOFTWARE_RENDERER_RE =
  /swiftshader|llvmpipe|softpipe|software|mesa offscreen|microsoft basic render/i;
const HARDWARE_AMD_VULKAN_RE = /amd|vulkan|radv/i;

test.describe('R2 · Hardware-GPU Playwright Profile (chromium-gpu)', () => {
  test('uses hardware AMD/Vulkan/RADV WebGL2 renderer and passes T4 on MediaPipe GPU delegate', async ({
    page,
  }) => {
    await page.goto('/?diagnostics=1');
    await expect(
      page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' })
    ).toBeVisible();

    const glInfo = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      if (!gl) {
        return {
          supported: false,
          renderer: null,
          unmaskedRenderer: null,
          unmaskedVendor: null,
        };
      }
      const renderer = gl.getParameter(gl.RENDERER) as string | null;
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      const unmaskedRenderer = debugExt
        ? (gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) as string | null)
        : null;
      const unmaskedVendor = debugExt
        ? (gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL) as string | null)
        : null;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return { supported: true, renderer, unmaskedRenderer, unmaskedVendor };
    });

    expect(glInfo.supported).toBe(true);
    expect(glInfo.unmaskedRenderer).toBeTruthy();
    expect(glInfo.unmaskedRenderer!).toMatch(HARDWARE_AMD_VULKAN_RE);
    expect(glInfo.unmaskedRenderer!).not.toMatch(SOFTWARE_RENDERER_RE);
    if (glInfo.renderer) {
      expect(glInfo.renderer).not.toMatch(SOFTWARE_RENDERER_RE);
    }

    // Wait for real MediaPipe GPU delegate initialization (not adaptive CPU fallback)
    await expect
      .poll(
        async () => {
          const text = await page
            .getByText(/Live: .* · GPU ·/)
            .textContent()
            .catch(() => '');
          return text ?? '';
        },
        { timeout: 30_000 }
      )
      .toContain('· GPU ·');

    // Poll until sustained inference reaches >= 12 FPS on the GPU delegate
    await expect
      .poll(
        async () => {
          const text = await page
            .getByText(/Live: .* · GPU ·/)
            .textContent()
            .catch(() => '');
          const match = text?.match(/Live:\s*(\d+)\s*FPS/);
          return match ? Number(match[1]) : 0;
        },
        { timeout: 30_000 }
      )
      .toBeGreaterThanOrEqual(12);

    await page.getByRole('button', { name: 'Sample T4' }).click();
    const t4Card = page
      .locator('div.rounded-xl')
      .filter({ hasText: 'T4 · MediaPipe FPS' })
      .first();
    await expect(t4Card.getByText('PASS', { exact: true })).toBeVisible();
    await expect(t4Card).toContainText('(GPU)');
    await expect(t4Card).toContainText('0 context losses');
  });

  test('recovers cleanly to CPU delegate on webglcontextlost and passes T4 + exported diagnostics JSON checks', async ({
    page,
  }) => {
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
    await expect(
      page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' })
    ).toBeVisible();

    // Ensure GPU delegate initialized and registered WebGL canvases before triggering context loss
    await expect
      .poll(
        async () => {
          const text = await page
            .getByText(/Live: .* · GPU ·/)
            .textContent()
            .catch(() => '');
          return text ?? '';
        },
        { timeout: 30_000 }
      )
      .toContain('· GPU ·');

    const dispatchedCount = await page.evaluate(() => {
      const canvases =
        (window as unknown as { __cadreGlCanvases?: HTMLCanvasElement[] }).__cadreGlCanvases ?? [];
      for (const canvas of canvases) {
        canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      }
      return canvases.length;
    });
    expect(dispatchedCount).toBeGreaterThanOrEqual(1);

    // Verify fallback/recovery to CPU delegate and poll until Live FPS >= 12
    await expect
      .poll(
        async () => {
          const text = await page
            .getByText(/Live: .* · .* · CPU ·/)
            .textContent()
            .catch(() => '');
          return text ?? '';
        },
        { timeout: 25_000 }
      )
      .toContain('CPU ·');

    await expect
      .poll(
        async () => {
          const text = await page
            .getByText(/Live: .* · .* · CPU ·/)
            .textContent()
            .catch(() => '');
          const match = text?.match(/Live:\s*(\d+)\s*FPS/);
          return match ? Number(match[1]) : 0;
        },
        { timeout: 30_000 }
      )
      .toBeGreaterThanOrEqual(12);

    await page.getByRole('button', { name: 'Sample T4' }).click();
    const t4Card = page
      .locator('div.rounded-xl')
      .filter({ hasText: 'T4 · MediaPipe FPS' })
      .first();
    await expect(t4Card.getByText('PASS', { exact: true })).toBeVisible();
    await expect(t4Card).toContainText('(CPU)');
    await expect(t4Card).toContainText(/[1-9]\d* context losses/);

    // Verify recovery metrics in exported diagnostics JSON
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export' }).click(),
    ]);
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const exportedJson = JSON.parse(await fs.readFile(downloadPath!, 'utf8')) as {
      checks?: {
        T4?: {
          status?: string;
          metrics?: {
            delegateMode?: string;
            contextLossCount?: number;
            unrecoveredContextLossCount?: number;
            maxRecoveryDurationMs?: number;
          };
        };
      };
    };

    const t4Metrics = exportedJson.checks?.T4?.metrics;
    expect(exportedJson.checks?.T4?.status).toBe('pass');
    expect(t4Metrics?.delegateMode).toBe('CPU');
    expect(t4Metrics?.contextLossCount).toBeGreaterThanOrEqual(1);
    expect(t4Metrics?.unrecoveredContextLossCount).toBe(0);
    expect(t4Metrics?.maxRecoveryDurationMs).toBeGreaterThan(0);
    expect(t4Metrics?.maxRecoveryDurationMs).toBeLessThanOrEqual(3000);
  });
});
