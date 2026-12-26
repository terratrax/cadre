import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  blobToBase64Data,
  fetchAndConsumeFrameFromPlugin,
  resolveNativeCaptureSource,
  saveBlobToNativePhotos,
  setNativeCameraBridgeForTests,
  type CadreCameraBridge,
  type NativeStillCaptureMeta,
} from '@/src/native/cadreCameraBridge';
import { captureHighResPhoto } from '@/src/utils/capturePipeline';

function createMockBridge(overrides: Partial<CadreCameraBridge> = {}): CadreCameraBridge {
  return {
    isAvailable: () => true,
    getCaptureSource: () => 'native-camerax',
    startPreview: vi.fn(async () => ({
      platform: 'android' as const,
      maxZoomRatio: 4,
      minZoomRatio: 1,
      hasOptical2x: true,
      maxPhotoWidth: 4032,
      maxPhotoHeight: 3024,
      supportsFastBurst12Mp: true,
    })),
    stopPreview: vi.fn(async () => {}),
    setPreviewRect: vi.fn(async () => {}),
    setLensMode: vi.fn(async ({ lensMode }) =>
      lensMode === '2x'
        ? { appliedMode: 'hardware-zoom' as const, zoomFactor: 2 as const }
        : { appliedMode: 'native-1x' as const, zoomFactor: 1 as const }
    ),
    setAnalysisMode: vi.fn(async () => {}),
    captureStill: vi.fn(async (): Promise<NativeStillCaptureMeta> => ({
      token: 'tok-abc123',
      frameUrl: '/__cadre_native__/frame/tok-abc123',
      width: 4032,
      height: 3024,
      byteSize: 4096,
      mimeType: 'image/jpeg',
      zoomMode: 'native-1x',
      captureSource: 'native-camerax',
    })),
    fetchAndConsumeNativeFrame: vi.fn(async () => new Blob([new Uint8Array(4096)], { type: 'image/jpeg' })),
    purgeFrame: vi.fn(async () => {}),
    purgeAllFrames: vi.fn(async () => {}),
    saveToPhotos: vi.fn(async () => ({ saved: true, uri: 'content://media/external/images/1' })),
    addAnalysisFrameListener: vi.fn(async () => ({ remove: async () => {} })),
    ...overrides,
  };
}

describe('cadreCameraBridge & native capturePipeline fast-path', () => {
  afterEach(() => {
    setNativeCameraBridgeForTests(null);
  });

  it('maps platform identifiers to native CaptureSource values', () => {
    expect(resolveNativeCaptureSource('android')).toBe('native-camerax');
    expect(resolveNativeCaptureSource('ios')).toBe('native-avfoundation');
    expect(resolveNativeCaptureSource('web')).toBeNull();
  });

  it('fetches raw binary Blob once and always calls purgeFrame on success', async () => {
    const purgeFrame = vi.fn(async () => {});
    const fetchFn = vi.fn(async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      })
    ) as unknown as typeof fetch;

    const blob = await fetchAndConsumeFrameFromPlugin(
      { purgeFrame },
      { token: 'tok-1', frameUrl: '/__cadre_native__/frame/tok-1' },
      fetchFn
    );

    expect(blob.size).toBe(4);
    expect(fetchFn).toHaveBeenCalledWith('/__cadre_native__/frame/tok-1', {
      method: 'GET',
      cache: 'no-store',
    });
    expect(purgeFrame).toHaveBeenCalledTimes(1);
    expect(purgeFrame).toHaveBeenCalledWith({ token: 'tok-1' });
  });

  it('still calls purgeFrame when fetch returns 404 or throws', async () => {
    const purgeFrame = vi.fn(async () => {});
    const fetch404 = vi.fn(async () => new Response(null, { status: 404 })) as unknown as typeof fetch;

    await expect(
      fetchAndConsumeFrameFromPlugin(
        { purgeFrame },
        { token: 'tok-missing', frameUrl: '/__cadre_native__/frame/tok-missing' },
        fetch404
      )
    ).rejects.toThrow(/404/);
    expect(purgeFrame).toHaveBeenCalledWith({ token: 'tok-missing' });

    purgeFrame.mockClear();
    const fetchErr = vi.fn(async () => {
      throw new Error('network reset');
    }) as unknown as typeof fetch;

    await expect(
      fetchAndConsumeFrameFromPlugin(
        { purgeFrame },
        { token: 'tok-err', frameUrl: '/__cadre_native__/frame/tok-err' },
        fetchErr
      )
    ).rejects.toThrow(/network reset/);
    expect(purgeFrame).toHaveBeenCalledWith({ token: 'tok-err' });
  });

  it('captureHighResPhoto fast-passes native-camerax JPEG without touching saveToPhotos or canvas', async () => {
    const bridge = createMockBridge();
    const result = await captureHighResPhoto(
      {
        aspectRatio: '3:4',
        lensMode: '1x',
        fastBurst12Mp: false,
        deferThumbnail: true,
      },
      { nativeCameraBridge: bridge }
    );

    expect(bridge.captureStill).toHaveBeenCalledWith({
      fastBurst12Mp: false,
      jpegQuality: 0.92,
    });
    expect(bridge.fetchAndConsumeNativeFrame).toHaveBeenCalledTimes(1);
    expect(bridge.saveToPhotos).not.toHaveBeenCalled();
    expect(result.captureSource).toBe('native-camerax');
    expect(result.width).toBe(4032);
    expect(result.height).toBe(3024);
    expect(result.megapixels).toBeGreaterThan(12);
    expect(result.meets4MpTarget).toBe(true);
    expect(result.meetsNativeHeroSourceFloor).toBe(true);
  });

  it('forwards fastBurst12Mp and preserves native-avfoundation source on iOS', async () => {
    const bridge = createMockBridge({
      getCaptureSource: () => 'native-avfoundation',
      captureStill: vi.fn(async (): Promise<NativeStillCaptureMeta> => ({
        token: 'ios-tok-1',
        frameUrl: 'cadre-native://frame/ios-tok-1',
        width: 8064,
        height: 6048,
        byteSize: 8192,
        mimeType: 'image/jpeg',
        zoomMode: 'hardware-zoom',
        captureSource: 'native-avfoundation',
      })),
    });

    const result = await captureHighResPhoto(
      {
        aspectRatio: '3:4',
        lensMode: '2x',
        fastBurst12Mp: true,
        deferThumbnail: true,
      },
      { nativeCameraBridge: bridge }
    );

    expect(bridge.captureStill).toHaveBeenCalledWith({
      fastBurst12Mp: true,
      jpegQuality: 0.92,
    });
    expect(result.captureSource).toBe('native-avfoundation');
    expect(result.zoomMode).toBe('hardware-zoom');
    expect(result.width).toBe(8064);
    expect(result.height).toBe(6048);
  });

  it('encodes blob to base64 and invokes saveToPhotos only when explicitly requested', async () => {
    const bridge = createMockBridge();
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    const b64 = await blobToBase64Data(blob);
    expect(b64.length).toBeGreaterThan(0);

    const res = await saveBlobToNativePhotos(blob, 'cadre-test-1.jpg', bridge);
    expect(res.saved).toBe(true);
    expect(bridge.saveToPhotos).toHaveBeenCalledTimes(1);
    expect(bridge.saveToPhotos).toHaveBeenCalledWith({
      base64Data: b64,
      filename: 'cadre-test-1.jpg',
      mimeType: 'image/jpeg',
    });
  });

  it('supports optical 2x lens switching and qr analysis mode switching', async () => {
    const bridge = createMockBridge();
    const lensRes = await bridge.setLensMode({ lensMode: '2x' });
    expect(lensRes).toEqual({ appliedMode: 'hardware-zoom', zoomFactor: 2 });

    await bridge.setAnalysisMode({ mode: 'qr', maxWidth: 640, maxHeight: 480, targetFps: 8 });
    expect(bridge.setAnalysisMode).toHaveBeenCalledWith({
      mode: 'qr',
      maxWidth: 640,
      maxHeight: 480,
      targetFps: 8,
    });
  });
});
