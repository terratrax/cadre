import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { CaptureSource, LensMode } from '@/src/types/shoot';

export type NativeCaptureSource = Extract<CaptureSource, 'native-camerax' | 'native-avfoundation'>;
export type NativeAnalysisMode = 'pose' | 'qr' | 'paused';

export interface NativePreviewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeStartPreviewOptions {
  facingMode: 'user' | 'environment';
  lensMode: LensMode;
  analysisMode: NativeAnalysisMode;
  previewRect?: NativePreviewRect;
}

export interface NativeCameraCapabilities {
  platform: 'android' | 'ios';
  maxZoomRatio: number;
  minZoomRatio: number;
  hasOptical2x: boolean;
  maxPhotoWidth: number;
  maxPhotoHeight: number;
  supportsFastBurst12Mp: boolean;
}

export interface NativeLensModeResult {
  appliedMode: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  zoomFactor: 1 | 2;
}

export interface NativeSetAnalysisModeOptions {
  mode: NativeAnalysisMode;
  maxWidth?: number;
  maxHeight?: number;
  targetFps?: number;
}

export interface NativeCaptureStillOptions {
  fastBurst12Mp?: boolean;
  jpegQuality?: number;
}

export interface NativeStillCaptureMeta {
  token: string;
  frameUrl: string;
  width: number;
  height: number;
  byteSize: number;
  mimeType: 'image/jpeg';
  zoomMode: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  captureSource: NativeCaptureSource;
}

export interface NativeAnalysisFrameEvent {
  seq: number;
  frameUrl: string;
  width: number;
  height: number;
  timestampMs: number;
  facingMode: 'user' | 'environment';
}

export interface NativeSaveToPhotosOptions {
  base64Data: string;
  filename: string;
  mimeType?: 'image/jpeg';
}

export interface NativeSaveToPhotosResult {
  saved: boolean;
  uri?: string;
}

export interface CadreCameraPluginContract {
  startPreview(options: NativeStartPreviewOptions): Promise<NativeCameraCapabilities>;
  stopPreview(): Promise<void>;
  setPreviewRect(rect: NativePreviewRect): Promise<void>;
  setLensMode(options: { lensMode: LensMode }): Promise<NativeLensModeResult>;
  setAnalysisMode(options: NativeSetAnalysisModeOptions): Promise<void>;
  captureStill(options: NativeCaptureStillOptions): Promise<NativeStillCaptureMeta>;
  purgeFrame(options: { token: string }): Promise<void>;
  purgeAllFrames(): Promise<void>;
  saveToPhotos(options: NativeSaveToPhotosOptions): Promise<NativeSaveToPhotosResult>;
  addListener(
    eventName: 'analysisFrame',
    listenerFunc: (event: NativeAnalysisFrameEvent) => void
  ): Promise<PluginListenerHandle>;
}

export interface CadreCameraBridge {
  isAvailable(): boolean;
  getCaptureSource(): NativeCaptureSource | null;
  startPreview(options: NativeStartPreviewOptions): Promise<NativeCameraCapabilities>;
  stopPreview(): Promise<void>;
  setPreviewRect(rect: NativePreviewRect): Promise<void>;
  setLensMode(options: { lensMode: LensMode }): Promise<NativeLensModeResult>;
  setAnalysisMode(options: NativeSetAnalysisModeOptions): Promise<void>;
  captureStill(options: NativeCaptureStillOptions): Promise<NativeStillCaptureMeta>;
  fetchAndConsumeNativeFrame(
    meta: Pick<NativeStillCaptureMeta, 'token' | 'frameUrl'>,
    fetchFn?: typeof fetch
  ): Promise<Blob>;
  purgeFrame(options: { token: string }): Promise<void>;
  purgeAllFrames(): Promise<void>;
  saveToPhotos(options: NativeSaveToPhotosOptions): Promise<NativeSaveToPhotosResult>;
  addAnalysisFrameListener(
    cb: (event: NativeAnalysisFrameEvent) => void
  ): Promise<PluginListenerHandle>;
}

const CadreCameraCapacitorPlugin = registerPlugin<CadreCameraPluginContract>('CadreCamera');

let testBridgeOverride: CadreCameraBridge | null = null;

export function setNativeCameraBridgeForTests(bridge: CadreCameraBridge | null): void {
  testBridgeOverride = bridge;
}

export function resolveNativeCaptureSource(platform: string): NativeCaptureSource | null {
  if (platform === 'android') return 'native-camerax';
  if (platform === 'ios') return 'native-avfoundation';
  return null;
}

export async function fetchAndConsumeFrameFromPlugin(
  plugin: Pick<CadreCameraPluginContract, 'purgeFrame'>,
  meta: Pick<NativeStillCaptureMeta, 'token' | 'frameUrl'>,
  fetchFn: typeof fetch = fetch
): Promise<Blob> {
  try {
    const response = await fetchFn(meta.frameUrl, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`Native frame fetch failed (${response.status}).`);
    }
    const blob = await response.blob();
    if (!blob || blob.size === 0) {
      throw new Error('Native frame fetch returned an empty image.');
    }
    return blob;
  } finally {
    // Defense-in-depth: native interceptor wipes immediately on read,
    // and purgeFrame guarantees cleanup even if the HTTP fetch aborted mid-flight.
    try {
      await plugin.purgeFrame({ token: meta.token });
    } catch {
      // Non-fatal cleanup error
    }
  }
}

const defaultNativeBridge: CadreCameraBridge = {
  isAvailable(): boolean {
    try {
      return (
        Capacitor.isNativePlatform() &&
        Capacitor.isPluginAvailable('CadreCamera')
      );
    } catch {
      return false;
    }
  },
  getCaptureSource(): NativeCaptureSource | null {
    if (!this.isAvailable()) return null;
    try {
      return resolveNativeCaptureSource(Capacitor.getPlatform());
    } catch {
      return null;
    }
  },
  startPreview: (options) => CadreCameraCapacitorPlugin.startPreview(options),
  stopPreview: () => CadreCameraCapacitorPlugin.stopPreview(),
  setPreviewRect: (rect) => CadreCameraCapacitorPlugin.setPreviewRect(rect),
  setLensMode: (options) => CadreCameraCapacitorPlugin.setLensMode(options),
  setAnalysisMode: (options) => CadreCameraCapacitorPlugin.setAnalysisMode(options),
  captureStill: (options) => CadreCameraCapacitorPlugin.captureStill(options),
  fetchAndConsumeNativeFrame: (meta, fetchFn) =>
    fetchAndConsumeFrameFromPlugin(CadreCameraCapacitorPlugin, meta, fetchFn),
  purgeFrame: (options) => CadreCameraCapacitorPlugin.purgeFrame(options),
  purgeAllFrames: () => CadreCameraCapacitorPlugin.purgeAllFrames(),
  saveToPhotos: (options) => CadreCameraCapacitorPlugin.saveToPhotos(options),
  addAnalysisFrameListener: (cb) =>
    CadreCameraCapacitorPlugin.addListener('analysisFrame', cb),
};

export function getNativeCameraBridge(): CadreCameraBridge {
  return testBridgeOverride ?? defaultNativeBridge;
}

export function isNativeCameraAvailable(): boolean {
  return getNativeCameraBridge().isAvailable();
}

export function getNativeCaptureSource(): NativeCaptureSource | null {
  return getNativeCameraBridge().getCaptureSource();
}

export async function blobToBase64Data(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

export async function saveBlobToNativePhotos(
  blob: Blob,
  filename: string,
  bridge: CadreCameraBridge = getNativeCameraBridge()
): Promise<NativeSaveToPhotosResult> {
  if (!bridge.isAvailable()) {
    return { saved: false };
  }
  const base64Data = await blobToBase64Data(blob);
  return bridge.saveToPhotos({
    base64Data,
    filename,
    mimeType: 'image/jpeg',
  });
}

export async function saveFrameUrlToNativePhotos(
  frameUrl: string,
  filename: string,
  opts?: { bridge?: CadreCameraBridge; fetchFn?: typeof fetch }
): Promise<NativeSaveToPhotosResult> {
  const bridge = opts?.bridge ?? getNativeCameraBridge();
  if (!bridge.isAvailable() || !frameUrl) {
    return { saved: false };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  const res = await fetchFn(frameUrl);
  if (!res.ok) {
    return { saved: false };
  }
  const blob = await res.blob();
  return saveBlobToNativePhotos(blob, filename, bridge);
}
