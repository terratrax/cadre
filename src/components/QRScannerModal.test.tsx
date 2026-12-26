import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createQrIdleHintController,
  QR_CAMERA_BLOCKED_MESSAGE,
  QR_CAMERA_START_TIMEOUT_MS,
  QR_IDLE_HINT_DELAY_MS,
  QR_IDLE_HINT_MESSAGE,
  QRScannerModal,
  startQrScannerCamera,
} from './QRScannerModal';

describe('QRScannerModal', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens on Paste Link tab with 2 tabs (Paste Link -> Scan QR), outlined Studio invite link input with v2 placeholder, and collapsed Other ways to load disclosure', () => {
    const html = renderToStaticMarkup(
      <QRScannerModal
        isOpen
        activePackId="window-light-editorial"
        onLoadManifest={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('Connect a Shoot');
    expect(html).toContain('Paste a studio link or scan its QR');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Load shoot pack"');
    expect(html).toContain('aria-label="Close QR loader"');
    expect(html).toContain('role="tab" aria-selected="true"');
    expect((html.match(/role="tab"/g) ?? []).length).toBe(2);
    expect((html.match(/aria-selected="false"/g) ?? []).length).toBe(1);

    const pasteIdx = html.indexOf('Paste Link');
    const scanIdx = html.indexOf('Scan QR');
    expect(pasteIdx).toBeGreaterThan(-1);
    expect(pasteIdx).toBeLessThan(scanIdx);
    expect(html).not.toContain('Paste Payload');
    expect(html).not.toContain('Paste JSON');
    expect(html).not.toContain('Paste Manifest');

    // Sample Packs is removed from tablist and placed inside collapsed "Other ways to load"
    const tablistEndIdx = html.indexOf('</div>', html.indexOf('role="tablist"'));
    expect(html.slice(0, tablistEndIdx)).not.toContain('Sample Packs');

    // Paste field is a clearly outlined single-line url input with v2 placeholder and helper line
    expect(html).toContain('Studio invite link');
    expect(html).toContain('placeholder="cadre://connect#…"');
    expect(html).toContain('border-[1.5px] border-[#55524D]');
    expect(html).toContain('Accepts studio invite links (v2) and shoot pack links.');
    expect(html).toContain('type="url"');
    expect(html).toContain('inputMode="url"');
    expect(html).toContain('enterKeyHint="go"');
    expect(html).toContain('min-h-[48px] w-full');
    expect(html).toContain('Import Shoot');

    // Secondary import paths live inside collapsed <details>
    const disclosureIdx = html.indexOf('Other ways to load');
    expect(disclosureIdx).toBeGreaterThan(-1);
    expect(html).toContain('<details');
    expect(html).not.toContain('<details open');
    expect(html.indexOf('Paste raw JSON instead')).toBeGreaterThan(disclosureIdx);
    expect(html.indexOf('Open Sample Packs')).toBeGreaterThan(disclosureIdx);
    expect(html.indexOf('Developer: insert example schema')).toBeGreaterThan(disclosureIdx);
    expect(html).toContain('pointer-events-none relative z-0');
  });

  it('falls back to blocked camera message after 5s when getUserMedia never resolves, and stops late-arriving tracks', async () => {
    vi.useFakeTimers();
    expect(QR_CAMERA_START_TIMEOUT_MS).toBe(5_000);

    const deferred: { resolve: ((stream: MediaStream) => void) | null } = { resolve: null };
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          deferred.resolve = resolve;
        })
    );

    const onStarted = vi.fn();
    const onError = vi.fn();
    const onStatus = vi.fn();

    const controller = startQrScannerCamera({
      mediaDevices: { getUserMedia },
      attachAndPlay: vi.fn(async () => {}),
      onStarted,
      onStatus,
      onError,
    });

    await vi.advanceTimersByTimeAsync(4_999);
    expect(onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(controller.promise).resolves.toBe('timeout');
    expect(onStatus).toHaveBeenCalledWith('Starting QR scanner camera...');
    expect(onError).toHaveBeenCalledWith(QR_CAMERA_BLOCKED_MESSAGE);
    expect(QR_CAMERA_BLOCKED_MESSAGE).toBe(
      'Camera access is blocked or unavailable. Use Paste Link or Sample Packs below.'
    );
    expect(onStarted).not.toHaveBeenCalled();

    // Late-arriving stream tracks must be stopped immediately
    const stopTrack = vi.fn();
    const lateStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;
    deferred.resolve?.(lateStream);
    await Promise.resolve();
    await Promise.resolve();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it('clears timeout when getUserMedia + video.play resolve before 5s', async () => {
    vi.useFakeTimers();

    const stopTrack = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => fakeStream);

    const onStarted = vi.fn();
    const onError = vi.fn();

    const controller = startQrScannerCamera({
      mediaDevices: { getUserMedia },
      attachAndPlay: vi.fn(async () => {}),
      onStarted,
      onError,
    });

    await expect(controller.promise).resolves.toBe('started');
    expect(onStarted).toHaveBeenCalledWith(fakeStream);
    await vi.advanceTimersByTimeAsync(QR_CAMERA_START_TIMEOUT_MS + 1_000);
    expect(onError).not.toHaveBeenCalled();
    expect(stopTrack).not.toHaveBeenCalled();

    controller.cancel();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it('shows idle Paste Link hint after 6s unless reset or cleared', async () => {
    vi.useFakeTimers();

    expect(QR_IDLE_HINT_DELAY_MS).toBe(6_000);
    expect(QR_IDLE_HINT_MESSAGE).toBe('No QR code detected yet — try Paste Link');

    const onHint = vi.fn();
    const idleHint = createQrIdleHintController(onHint);

    await vi.advanceTimersByTimeAsync(5_999);
    expect(onHint).not.toHaveBeenCalled();

    // Invalid decode resets the 6s countdown
    idleHint.reset();
    await vi.advanceTimersByTimeAsync(5_999);
    expect(onHint).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onHint).toHaveBeenCalledTimes(1);
    expect(onHint).toHaveBeenCalledWith(QR_IDLE_HINT_MESSAGE);

    // Clearing on unmount/tab switch/success cancels pending hint
    const onClearedHint = vi.fn();
    const clearedController = createQrIdleHintController(onClearedHint);
    await vi.advanceTimersByTimeAsync(3_000);
    clearedController.clear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onClearedHint).not.toHaveBeenCalled();
  });
});
