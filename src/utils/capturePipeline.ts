import type { AspectRatioKey, CaptureSource, LensMode } from '@/src/types/shoot';
import { getNativeCameraBridge, type CadreCameraBridge } from '@/src/native/cadreCameraBridge';
import { getAspectRatioNumeric, type CropRect } from '@/src/utils/poseEngine';

export const TARGET_4MP = 4.0;
export const HERO_REFRAME_2MP_FLOOR = 2.174;
/** BC2 post-crop pixel floor (`crop-2` / `enforceFacelessCrop` after cropping). */
export const DETAIL_FLOOR_MP = 1.5;
/** Whole-frame source MP floors accounting for BC2 server-side cropping share caps. */
export const SOURCE_NATIVE_4MP_HERO_FLOOR = 5.0;
export const SOURCE_FACELESS_FLOOR_MP = 3.0;
export const SOURCE_DETAIL_FLOOR_MP = 2.31;
export const ASPECT_PASS_THROUGH_TOLERANCE = 0.02;
export const DEFAULT_BURST_INTERVAL_MS = 420;
export const DEFAULT_THUMBNAIL_MAX_WIDTH = 360;
export const DEFAULT_THUMBNAIL_QUALITY = 0.78;
export const DEFAULT_CAPTURE_JPEG_QUALITY = 0.92;

export interface PhotoCapabilityRange {
  min?: number;
  max?: number;
  step?: number;
}

export interface PhotoCapabilities {
  imageWidth?: PhotoCapabilityRange;
  imageHeight?: PhotoCapabilityRange;
  fillLightMode?: string[];
  redEyeReduction?: string;
}

export interface PhotoSettings {
  imageWidth?: number;
  imageHeight?: number;
  fillLightMode?: string;
  redEyeReduction?: boolean;
}

export interface ImageCaptureLike {
  getPhotoCapabilities?: () => Promise<PhotoCapabilities>;
  takePhoto: (photoSettings?: PhotoSettings) => Promise<Blob>;
}

export type ImageCaptureConstructor = new (videoTrack: MediaStreamTrack) => ImageCaptureLike;

export interface MediaTrackZoomRange {
  min?: number;
  max?: number;
  step?: number;
}

export interface MediaTrackCapabilitiesWithZoom extends MediaTrackCapabilities {
  zoom?: MediaTrackZoomRange;
}

export interface MediaTrackConstraintSetWithZoom extends MediaTrackConstraintSet {
  zoom?: number;
}

export interface MediaTrackConstraintsWithZoom extends MediaTrackConstraints {
  advanced?: MediaTrackConstraintSetWithZoom[];
}

export interface ImageBitmapOptionsExtended {
  imageOrientation?: 'none' | 'flipY' | 'from-image';
  premultiplyAlpha?: 'none' | 'premultiply' | 'default';
  colorSpaceConversion?: 'none' | 'default';
}

export interface ImageBitmapLike {
  width: number;
  height: number;
  close?: () => void;
}

export interface VideoElementLike {
  videoWidth: number;
  videoHeight: number;
  readyState?: number;
}

export type DrawableSource = ImageBitmapLike | VideoElementLike | CanvasImageSource;

export interface CaptureCanvasContext2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(
    image: DrawableSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): void;
}

export interface CaptureCanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): CaptureCanvasContext2D | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
}

export type TrackLensCapable = Pick<MediaStreamTrack, 'getCapabilities' | 'applyConstraints'> & {
  readyState?: MediaStreamTrackState;
};

export interface LensApplyResult {
  appliedMode: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  zoomFactor: 1 | 2;
}

export interface CapturePipelineDeps {
  nativeCameraBridge?: CadreCameraBridge | null;
  nativeFrameFetchFn?: typeof fetch;
  ImageCaptureCtor?: ImageCaptureConstructor | null;
  createImageBitmapFn?:
    | ((blob: Blob, options?: ImageBitmapOptionsExtended) => Promise<ImageBitmapLike>)
    | null;
  createCanvasFn?: (width: number, height: number) => CaptureCanvasLike;
  decodeBlobViaImageFn?: (blob: Blob) => Promise<{
    drawable: DrawableSource;
    width: number;
    height: number;
    close: () => void;
  }>;
  loadReferenceImageFn?: (referenceImage: string) => Promise<{
    drawable: DrawableSource;
    width: number;
    height: number;
    close: () => void;
  }>;
  runExclusive?: <T>(task: () => Promise<T>) => Promise<T>;
  nowFn?: () => number;
}

export interface CaptureHighResPhotoOptions {
  aspectRatio: AspectRatioKey;
  lensMode?: LensMode;
  zoomMode?: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  /** Default false: preserve uncropped full-sensor frames so BC2 `crop-2` keeps breathing room. */
  cropToAspect?: boolean;
  /** Default false: only apply 2x when true hardware zoom is available; never discard 75% pixels silently. */
  allowDigitalZoomCrop?: boolean;
  videoElement?: VideoElementLike | null;
  videoTrack?: MediaStreamTrack | null;
  simulator?: boolean;
  referenceImage?: string;
  deferThumbnail?: boolean;
  jpegQuality?: number;
  /** Native-only: request ~12MP fast-burst target instead of max sensor resolution. */
  fastBurst12Mp?: boolean;
}

export interface CapturePhotoResult {
  blob: Blob;
  thumbnailBlob?: Blob;
  width: number;
  height: number;
  megapixels: number;
  byteSize: number;
  mimeType: 'image/jpeg';
  captureSource: CaptureSource;
  zoomMode: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  meets4MpTarget: boolean;
  meets2MpFloor: boolean;
  meetsDetailFloor: boolean;
  meetsFacelessSourceFloor?: boolean;
  meetsNativeHeroSourceFloor?: boolean;
}

interface DecodedImageHandle {
  drawable: DrawableSource;
  width: number;
  height: number;
  close: () => void;
}

interface GlobalWithMediaAPIs {
  ImageCapture?: ImageCaptureConstructor;
  createImageBitmap?: (blob: Blob, options?: ImageBitmapOptionsExtended) => Promise<ImageBitmapLike>;
}

export function createCaptureMutex() {
  let queue: Promise<void> = Promise.resolve();
  return async function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const previous = queue;
    let release!: () => void;
    queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  };
}

const defaultCaptureMutex = createCaptureMutex();

export function computeCenteredDigitalZoomRect(
  srcW: number,
  srcH: number,
  zoomCropFactor = 1
): CropRect {
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const zoom = Number.isFinite(zoomCropFactor) && zoomCropFactor > 1 ? zoomCropFactor : 1;
  const maxW = Math.floor(srcW);
  const maxH = Math.floor(srcH);
  const width = Math.max(1, Math.min(maxW, Math.round(srcW / zoom)));
  const height = Math.max(1, Math.min(maxH, Math.round(srcH / zoom)));
  const x = Math.max(0, Math.min(maxW - width, Math.round((srcW - width) / 2)));
  const y = Math.max(0, Math.min(maxH - height, Math.round((srcH - height) / 2)));
  return { x, y, width, height };
}

/**
 * Full-bleed aspect crop (100% of limiting dimension, centered), unlike `computeCropRect`
 * in `poseEngine.ts` which applies a 0.92 viewfinder matte inset.
 * When `zoomCropFactor === 2`, crops the central 0.5x region on each axis.
 */
export function computeFullBleedAspectCropRect(
  srcW: number,
  srcH: number,
  aspectRatio: AspectRatioKey,
  zoomCropFactor = 1
): CropRect {
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }

  const targetRatio = getAspectRatioNumeric(aspectRatio);
  const currentRatio = srcW / srcH;

  let cropW: number;
  let cropH: number;

  if (currentRatio > targetRatio) {
    cropH = srcH;
    cropW = cropH * targetRatio;
  } else {
    cropW = srcW;
    cropH = cropW / targetRatio;
  }

  const zoom = Number.isFinite(zoomCropFactor) && zoomCropFactor > 1 ? zoomCropFactor : 1;
  if (zoom > 1) {
    cropW /= zoom;
    cropH /= zoom;
  }

  const width = Math.max(1, Math.min(Math.floor(srcW), Math.round(cropW)));
  const height = Math.max(1, Math.min(Math.floor(srcH), Math.round(cropH)));
  const x = Math.max(0, Math.min(Math.floor(srcW) - width, Math.round((srcW - width) / 2)));
  const y = Math.max(0, Math.min(Math.floor(srcH) - height, Math.round((srcH - height) / 2)));

  return { x, y, width, height };
}

/**
 * High-resolution `getUserMedia` constraints targeting 12 MP sensor stream without
 * `exact` bounds so devices without 4K streams fall back cleanly without OverconstrainedError.
 */
export function getHighResStreamConstraints(facingMode: 'user' | 'environment'): MediaStreamConstraints {
  return {
    video: {
      facingMode: { ideal: facingMode },
      width: { ideal: 4032 },
      height: { ideal: 3024 },
    },
    audio: false,
  };
}

/**
 * Applies `1x` or `2x` lens mode onto the active video `MediaStreamTrack`.
 * Uses hardware zoom when `capabilities.zoom.max >= 2`; otherwise reports `'digital-crop'`
 * so capture crops the central 0.5x frame cleanly. Never selects `< 1x` ultrawide.
 */
export async function applyTrackLensMode(
  track: TrackLensCapable | null | undefined,
  lensMode: LensMode
): Promise<LensApplyResult> {
  let caps: MediaTrackCapabilitiesWithZoom | undefined;
  try {
    caps = track?.getCapabilities?.() as MediaTrackCapabilitiesWithZoom | undefined;
  } catch {
    caps = undefined;
  }

  if (lensMode === '2x') {
    if (
      caps?.zoom &&
      typeof caps.zoom.max === 'number' &&
      caps.zoom.max >= 2 &&
      typeof track?.applyConstraints === 'function'
    ) {
      const minZoom = typeof caps.zoom.min === 'number' ? caps.zoom.min : 1;
      const targetZoom = Math.min(caps.zoom.max, Math.max(minZoom, 2));
      try {
        const constraints: MediaTrackConstraintsWithZoom = {
          advanced: [{ zoom: targetZoom }],
        };
        await track.applyConstraints(constraints);
        return { appliedMode: 'hardware-zoom', zoomFactor: 2 };
      } catch {
        return { appliedMode: 'digital-crop', zoomFactor: 2 };
      }
    }
    return { appliedMode: 'digital-crop', zoomFactor: 2 };
  }

  // lensMode === '1x': reset hardware zoom back to >= 1 if supported, never ultrawide (< 1)
  if (caps?.zoom && typeof track?.applyConstraints === 'function') {
    const minZoom = typeof caps.zoom.min === 'number' ? caps.zoom.min : 1;
    const maxZoom = typeof caps.zoom.max === 'number' ? caps.zoom.max : 1;
    const targetZoom = Math.min(maxZoom, Math.max(minZoom, 1));
    if (targetZoom >= 1 && targetZoom <= maxZoom) {
      try {
        const constraints: MediaTrackConstraintsWithZoom = {
          advanced: [{ zoom: targetZoom }],
        };
        await track.applyConstraints(constraints);
      } catch {
        // Non-fatal if device rejects zoom reset
      }
    }
  }

  return { appliedMode: 'native-1x', zoomFactor: 1 };
}

/**
 * Downscales live inference video dimensions proportionally to fit within `maxW x maxH`
 * (default `480 x 640`, <= 307,200 px) without upscaling smaller streams.
 */
export function computeInferenceDimensions(
  videoW: number,
  videoH: number,
  maxW = 480,
  maxH = 640
): { width: number; height: number } {
  if (!Number.isFinite(videoW) || !Number.isFinite(videoH) || videoW <= 0 || videoH <= 0) {
    return { width: 0, height: 0 };
  }
  const safeMaxW = Math.max(1, Math.floor(maxW));
  const safeMaxH = Math.max(1, Math.floor(maxH));
  const scale = Math.min(1, safeMaxW / videoW, safeMaxH / videoH);

  return {
    width: Math.max(1, Math.min(safeMaxW, Math.round(videoW * scale))),
    height: Math.max(1, Math.min(safeMaxH, Math.round(videoH * scale))),
  };
}

function defaultCreateCanvas(width: number, height: number): CaptureCanvasLike {
  if (typeof document === 'undefined') {
    throw new Error('Document is unavailable to create capture canvas.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas as unknown as CaptureCanvasLike;
}

async function defaultDecodeBlobViaImage(blob: Blob): Promise<DecodedImageHandle> {
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Browser Image/URL APIs are unavailable to decode blob.');
  }
  const url = URL.createObjectURL(blob);
  let closed = false;
  const revoke = () => {
    if (!closed) {
      closed = true;
      URL.revokeObjectURL(url);
    }
  };

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode captured image blob.'));
      el.src = url;
    });
    return {
      drawable: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      close: revoke,
    };
  } catch (err) {
    revoke();
    throw err;
  }
}

async function defaultLoadReferenceImage(referenceImage: string): Promise<DecodedImageHandle> {
  if (typeof Image === 'undefined') {
    throw new Error('Image constructor is unavailable.');
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Failed to load reference image: ${referenceImage}`));
    el.src = referenceImage;
  });
  return {
    drawable: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    close: () => {
      // No close handle required
    },
  };
}

async function decodeBlobToDrawable(blob: Blob, deps?: CapturePipelineDeps): Promise<DecodedImageHandle> {
  const globals = globalThis as unknown as GlobalWithMediaAPIs;
  const createBitmap =
    deps?.createImageBitmapFn !== undefined ? deps.createImageBitmapFn : globals.createImageBitmap;

  if (typeof createBitmap === 'function') {
    try {
      const bmp = await createBitmap(blob, { imageOrientation: 'from-image' });
      return {
        drawable: bmp,
        width: bmp.width,
        height: bmp.height,
        close: () => bmp.close?.(),
      };
    } catch {
      try {
        const bmp = await createBitmap(blob);
        return {
          drawable: bmp,
          width: bmp.width,
          height: bmp.height,
          close: () => bmp.close?.(),
        };
      } catch {
        // Fall through to HTMLImageElement decoding
      }
    }
  }

  const fallbackDecode = deps?.decodeBlobViaImageFn ?? defaultDecodeBlobViaImage;
  return fallbackDecode(blob);
}

function encodeCanvasToJpegBlob(canvas: CaptureCanvasLike, quality: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Canvas toBlob returned null.'));
        }
      },
      'image/jpeg',
      quality
    );
  });
}

function isBlobLike(value: unknown): value is Blob {
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return true;
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { size?: unknown }).size === 'number' &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === 'function'
  );
}

/**
 * Generates a lightweight `<= 360px` wide JPEG thumbnail `Blob` preserving aspect ratio.
 * Designed to run after a sequential 3-frame burst loop completes so burst latency stays <= 3.5s.
 */
export async function generateThumbnailBlob(
  source: Blob | { drawable: DrawableSource; width: number; height: number },
  maxWidth = DEFAULT_THUMBNAIL_MAX_WIDTH,
  quality = DEFAULT_THUMBNAIL_QUALITY,
  deps?: CapturePipelineDeps
): Promise<Blob> {
  const createCanvas = deps?.createCanvasFn ?? defaultCreateCanvas;

  if (isBlobLike(source)) {
    const decoded = await decodeBlobToDrawable(source, deps);
    try {
      const srcW = Math.max(1, decoded.width);
      const srcH = Math.max(1, decoded.height);
      const thumbW = Math.max(1, Math.min(Math.floor(maxWidth), srcW));
      const thumbH = Math.max(1, Math.round((srcH * thumbW) / srcW));
      const canvas = createCanvas(thumbW, thumbH);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to obtain 2D context for thumbnail canvas.');
      }
      ctx.drawImage(decoded.drawable, 0, 0, srcW, srcH, 0, 0, thumbW, thumbH);
      return await encodeCanvasToJpegBlob(canvas, quality);
    } finally {
      decoded.close();
    }
  }

  const srcW = Math.max(1, source.width);
  const srcH = Math.max(1, source.height);
  const thumbW = Math.max(1, Math.min(Math.floor(maxWidth), srcW));
  const thumbH = Math.max(1, Math.round((srcH * thumbW) / srcW));
  const canvas = createCanvas(thumbW, thumbH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to obtain 2D context for thumbnail canvas.');
  }
  ctx.drawImage(source.drawable, 0, 0, srcW, srcH, 0, 0, thumbW, thumbH);
  return encodeCanvasToJpegBlob(canvas, quality);
}

function buildCaptureResult(
  blob: Blob,
  width: number,
  height: number,
  captureSource: CaptureSource,
  zoomMode: 'hardware-zoom' | 'digital-crop' | 'native-1x',
  thumbnailBlob?: Blob,
  uncropped = true
): CapturePhotoResult {
  const megapixels = (width * height) / 1_000_000;
  return {
    blob,
    thumbnailBlob,
    width,
    height,
    megapixels,
    byteSize: blob.size,
    mimeType: 'image/jpeg',
    captureSource,
    zoomMode,
    meets4MpTarget: megapixels >= TARGET_4MP,
    meets2MpFloor: megapixels >= HERO_REFRAME_2MP_FLOOR,
    meetsDetailFloor: uncropped
      ? megapixels >= SOURCE_DETAIL_FLOOR_MP
      : megapixels >= DETAIL_FLOOR_MP,
    meetsFacelessSourceFloor: megapixels >= SOURCE_FACELESS_FLOOR_MP,
    meetsNativeHeroSourceFloor: megapixels >= SOURCE_NATIVE_4MP_HERO_FLOOR,
  };
}

async function tryTakePhotoWithCapabilities(imageCapture: ImageCaptureLike): Promise<Blob> {
  let settings: PhotoSettings | undefined;
  try {
    const caps = await imageCapture.getPhotoCapabilities?.();
    const maxW = caps?.imageWidth?.max;
    const maxH = caps?.imageHeight?.max;
    if (
      typeof maxW === 'number' &&
      Number.isFinite(maxW) &&
      maxW > 0 &&
      typeof maxH === 'number' &&
      Number.isFinite(maxH) &&
      maxH > 0
    ) {
      settings = { imageWidth: maxW, imageHeight: maxH };
    }
  } catch {
    settings = undefined;
  }

  if (settings) {
    try {
      return await imageCapture.takePhoto(settings);
    } catch {
      // Retry argumentless takePhoto() before falling back to video-canvas
      return await imageCapture.takePhoto();
    }
  }

  return await imageCapture.takePhoto();
}

/**
 * Captures a full-resolution portrait/editorial frame serialized behind a capture mutex.
 * 1. Tries `ImageCapture.takePhoto()` (with capability settings -> argumentless retry),
 *    fast-passing matching JPEGs when `zoomCropFactor === 1`.
 * 2. Falls back to full-resolution `<video>` canvas crop (never capped to 900px).
 * 3. Falls back to simulator reference/studio frame when `simulator === true` or no camera feed exists.
 */
export async function captureHighResPhoto(
  options: CaptureHighResPhotoOptions,
  deps?: CapturePipelineDeps
): Promise<CapturePhotoResult> {
  const runExclusive = deps?.runExclusive ?? defaultCaptureMutex;

  return runExclusive(async () => {
    const {
      aspectRatio,
      lensMode = '1x',
      zoomMode,
      cropToAspect = false,
      allowDigitalZoomCrop = false,
      videoElement,
      videoTrack,
      simulator = false,
      referenceImage,
      deferThumbnail = false,
      jpegQuality = DEFAULT_CAPTURE_JPEG_QUALITY,
      fastBurst12Mp = false,
    } = options;

    const resolvedZoomMode: 'hardware-zoom' | 'digital-crop' | 'native-1x' =
      zoomMode ?? (lensMode === '2x' ? 'digital-crop' : 'native-1x');
    const applyDigitalCrop = resolvedZoomMode === 'digital-crop' && allowDigitalZoomCrop === true;
    const zoomCropFactor = applyDigitalCrop ? 2 : 1;
    const effectiveZoomMode: 'hardware-zoom' | 'digital-crop' | 'native-1x' =
      resolvedZoomMode === 'digital-crop' && !applyDigitalCrop ? 'native-1x' : resolvedZoomMode;
    const shouldCropToAspect = cropToAspect === true;
    const isUncroppedOutput = !shouldCropToAspect && zoomCropFactor === 1;

    const createCanvas = deps?.createCanvasFn ?? defaultCreateCanvas;
    const nativeBridge =
      deps?.nativeCameraBridge === undefined
        ? getNativeCameraBridge()
        : deps.nativeCameraBridge;

    // Path 0: Native Capacitor CameraX / AVFoundation full-sensor capture (RAM-only token fetch)
    if (!simulator && nativeBridge?.isAvailable()) {
      try {
        const meta = await nativeBridge.captureStill({
          fastBurst12Mp,
          jpegQuality,
        });
        const rawBlob = await nativeBridge.fetchAndConsumeNativeFrame(
          meta,
          deps?.nativeFrameFetchFn
        );

        const effectiveNativeZoomMode =
          meta.zoomMode === 'digital-crop' && !allowDigitalZoomCrop ? 'native-1x' : meta.zoomMode;

        if (isUncroppedOutput && zoomCropFactor === 1) {
          const thumbnailBlob = deferThumbnail
            ? undefined
            : await generateThumbnailBlob(
                rawBlob,
                DEFAULT_THUMBNAIL_MAX_WIDTH,
                DEFAULT_THUMBNAIL_QUALITY,
                deps
              );
          return buildCaptureResult(
            rawBlob,
            meta.width,
            meta.height,
            meta.captureSource,
            effectiveNativeZoomMode,
            thumbnailBlob,
            true
          );
        }

        const decoded = await decodeBlobToDrawable(rawBlob, deps);
        try {
          const bmpW = decoded.width || meta.width;
          const bmpH = decoded.height || meta.height;
          const targetRatio = getAspectRatioNumeric(aspectRatio);
          const actualRatio = bmpH > 0 ? bmpW / bmpH : 0;
          const ratioDelta = targetRatio > 0 ? Math.abs(actualRatio - targetRatio) / targetRatio : 1;

          if (
            zoomCropFactor === 1 &&
            (!shouldCropToAspect || ratioDelta <= ASPECT_PASS_THROUGH_TOLERANCE)
          ) {
            const thumbnailBlob = deferThumbnail
              ? undefined
              : await generateThumbnailBlob(
                  { drawable: decoded.drawable, width: bmpW, height: bmpH },
                  DEFAULT_THUMBNAIL_MAX_WIDTH,
                  DEFAULT_THUMBNAIL_QUALITY,
                  deps
                );
            return buildCaptureResult(
              rawBlob,
              bmpW,
              bmpH,
              meta.captureSource,
              effectiveNativeZoomMode,
              thumbnailBlob,
              isUncroppedOutput
            );
          }

          const crop = !shouldCropToAspect
            ? computeCenteredDigitalZoomRect(bmpW, bmpH, zoomCropFactor)
            : computeFullBleedAspectCropRect(bmpW, bmpH, aspectRatio, zoomCropFactor);
          const canvas = createCanvas(crop.width, crop.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('Failed to obtain 2D context for native crop canvas.');
          }
          ctx.drawImage(
            decoded.drawable,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            crop.width,
            crop.height
          );
          const croppedBlob = await encodeCanvasToJpegBlob(canvas, jpegQuality);
          const thumbnailBlob = deferThumbnail
            ? undefined
            : await generateThumbnailBlob(
                { drawable: canvas as unknown as DrawableSource, width: crop.width, height: crop.height },
                DEFAULT_THUMBNAIL_MAX_WIDTH,
                DEFAULT_THUMBNAIL_QUALITY,
                deps
              );
          return buildCaptureResult(
            croppedBlob,
            crop.width,
            crop.height,
            meta.captureSource,
            effectiveNativeZoomMode,
            thumbnailBlob,
            isUncroppedOutput
          );
        } finally {
          decoded.close();
        }
      } catch (err) {
        // Only fall through if a live web video element exists; otherwise propagate native error
        if (!videoElement || videoElement.videoWidth <= 0) {
          throw err;
        }
      }
    }

    const globals = globalThis as unknown as GlobalWithMediaAPIs;
    const ImageCaptureCtor =
      deps?.ImageCaptureCtor !== undefined ? deps.ImageCaptureCtor : globals.ImageCapture;

    // Path 1: ImageCapture.takePhoto()
    if (!simulator && typeof ImageCaptureCtor === 'function' && videoTrack?.readyState === 'live') {
      try {
        const imageCapture = new ImageCaptureCtor(videoTrack);
        const rawBlob = await tryTakePhotoWithCapabilities(imageCapture);
        const decoded = await decodeBlobToDrawable(rawBlob, deps);

        try {
          const bmpW = decoded.width;
          const bmpH = decoded.height;
          const targetRatio = getAspectRatioNumeric(aspectRatio);
          const actualRatio = bmpH > 0 ? bmpW / bmpH : 0;
          const ratioDelta = targetRatio > 0 ? Math.abs(actualRatio - targetRatio) / targetRatio : 1;
          const isJpeg = rawBlob.type === 'image/jpeg' || rawBlob.type === '';

          if (
            zoomCropFactor === 1 &&
            isJpeg &&
            (!shouldCropToAspect || ratioDelta <= ASPECT_PASS_THROUGH_TOLERANCE)
          ) {
            const thumbnailBlob = deferThumbnail
              ? undefined
              : await generateThumbnailBlob(
                  { drawable: decoded.drawable, width: bmpW, height: bmpH },
                  DEFAULT_THUMBNAIL_MAX_WIDTH,
                  DEFAULT_THUMBNAIL_QUALITY,
                  deps
                );
            return buildCaptureResult(
              rawBlob,
              bmpW,
              bmpH,
              'image-capture',
              effectiveZoomMode,
              thumbnailBlob,
              isUncroppedOutput
            );
          }

          const crop = isUncroppedOutput
            ? { x: 0, y: 0, width: bmpW, height: bmpH }
            : !shouldCropToAspect
              ? computeCenteredDigitalZoomRect(bmpW, bmpH, zoomCropFactor)
              : computeFullBleedAspectCropRect(bmpW, bmpH, aspectRatio, zoomCropFactor);
          const canvas = createCanvas(crop.width, crop.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('Failed to obtain 2D context for ImageCapture crop canvas.');
          }
          ctx.drawImage(
            decoded.drawable,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            crop.width,
            crop.height
          );
          const croppedBlob = await encodeCanvasToJpegBlob(canvas, jpegQuality);
          const thumbnailBlob = deferThumbnail
            ? undefined
            : await generateThumbnailBlob(
                { drawable: canvas as unknown as DrawableSource, width: crop.width, height: crop.height },
                DEFAULT_THUMBNAIL_MAX_WIDTH,
                DEFAULT_THUMBNAIL_QUALITY,
                deps
              );

          return buildCaptureResult(
            croppedBlob,
            crop.width,
            crop.height,
            'image-capture',
            effectiveZoomMode,
            thumbnailBlob,
            isUncroppedOutput
          );
        } finally {
          decoded.close();
        }
      } catch {
        // Fall through cleanly to high-resolution <video> canvas fallback
      }
    }

    // Path 2: High-resolution <video> canvas capture (full videoWidth x videoHeight)
    if (!simulator && videoElement && videoElement.videoWidth > 0 && videoElement.videoHeight > 0) {
      const vw = videoElement.videoWidth;
      const vh = videoElement.videoHeight;
      const crop = isUncroppedOutput
        ? { x: 0, y: 0, width: vw, height: vh }
        : !shouldCropToAspect
          ? computeCenteredDigitalZoomRect(vw, vh, zoomCropFactor)
          : computeFullBleedAspectCropRect(vw, vh, aspectRatio, zoomCropFactor);
      const canvas = createCanvas(crop.width, crop.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to obtain 2D context for video-canvas capture.');
      }

      ctx.drawImage(
        videoElement as DrawableSource,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        crop.width,
        crop.height
      );
      const blob = await encodeCanvasToJpegBlob(canvas, jpegQuality);
      const thumbnailBlob = deferThumbnail
        ? undefined
        : await generateThumbnailBlob(
            { drawable: canvas as unknown as DrawableSource, width: crop.width, height: crop.height },
            DEFAULT_THUMBNAIL_MAX_WIDTH,
            DEFAULT_THUMBNAIL_QUALITY,
            deps
          );

      return buildCaptureResult(
        blob,
        crop.width,
        crop.height,
        'video-canvas',
        effectiveZoomMode,
        thumbnailBlob,
        isUncroppedOutput
      );
    }

    // Path 3: Simulator fallback (reference image or studio dark matte)
    if (referenceImage) {
      const loadRef = deps?.loadReferenceImageFn ?? defaultLoadReferenceImage;
      try {
        const refImg = await loadRef(referenceImage);
        try {
          const crop = isUncroppedOutput
            ? { x: 0, y: 0, width: refImg.width, height: refImg.height }
            : !shouldCropToAspect
              ? computeCenteredDigitalZoomRect(refImg.width, refImg.height, zoomCropFactor)
              : computeFullBleedAspectCropRect(
                  refImg.width,
                  refImg.height,
                  aspectRatio,
                  zoomCropFactor
                );
          const canvas = createCanvas(crop.width, crop.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('Failed to obtain 2D context for simulator reference canvas.');
          }
          ctx.drawImage(
            refImg.drawable,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            crop.width,
            crop.height
          );
          const blob = await encodeCanvasToJpegBlob(canvas, jpegQuality);
          const thumbnailBlob = deferThumbnail
            ? undefined
            : await generateThumbnailBlob(
                { drawable: canvas as unknown as DrawableSource, width: crop.width, height: crop.height },
                DEFAULT_THUMBNAIL_MAX_WIDTH,
                DEFAULT_THUMBNAIL_QUALITY,
                deps
              );
          return buildCaptureResult(
            blob,
            crop.width,
            crop.height,
            'simulator',
            effectiveZoomMode,
            thumbnailBlob,
            isUncroppedOutput
          );
        } finally {
          refImg.close();
        }
      } catch {
        // Fall through to dark studio matte canvas
      }
    }

    const ratio = getAspectRatioNumeric(aspectRatio);
    const outW = 1200;
    const outH = Math.round(outW / ratio);
    const canvas = createCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to obtain 2D context for studio fallback canvas.');
    }
    ctx.fillStyle = '#141414';
    ctx.fillRect(0, 0, outW, outH);
    const blob = await encodeCanvasToJpegBlob(canvas, 0.85);
    const thumbnailBlob = deferThumbnail
      ? undefined
      : await generateThumbnailBlob(
          { drawable: canvas as unknown as DrawableSource, width: outW, height: outH },
          DEFAULT_THUMBNAIL_MAX_WIDTH,
          DEFAULT_THUMBNAIL_QUALITY,
          deps
        );
    return buildCaptureResult(
      blob,
      outW,
      outH,
      'simulator',
      effectiveZoomMode,
      thumbnailBlob,
      isUncroppedOutput
    );
  });
}

export interface BurstFrameCandidate {
  blob?: Blob;
  thumbnailBlob?: Blob;
}

export interface SequentialBurstOptions<T extends BurstFrameCandidate> {
  count: number;
  captureFrame: (index: number) => Promise<T>;
  burstIntervalMs?: number;
  delayFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  shouldCancel?: () => boolean;
  onFrameCaptured?: (frame: T, index: number) => void;
  generateDeferredThumbnails?: boolean;
  thumbnailMaxWidth?: number;
  thumbnailQuality?: number;
  pipelineDeps?: CapturePipelineDeps;
}

export interface SequentialBurstResult<T> {
  frames: T[];
  totalBurstDurationMs: number;
  cancelled: boolean;
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Executes a non-blocking sequential burst (`count` frames spaced by `burstIntervalMs = 420ms`).
 * Records `totalBurstDurationMs` over the capture cadence and defers `thumbnailBlob` generation
 * until after the capture loop completes.
 */
export async function runSequentialBurst<T extends BurstFrameCandidate>(
  options: SequentialBurstOptions<T>
): Promise<SequentialBurstResult<T>> {
  const {
    count,
    captureFrame,
    burstIntervalMs = DEFAULT_BURST_INTERVAL_MS,
    delayFn = defaultDelay,
    nowFn = defaultNow,
    shouldCancel,
    onFrameCaptured,
    generateDeferredThumbnails = true,
    thumbnailMaxWidth = DEFAULT_THUMBNAIL_MAX_WIDTH,
    thumbnailQuality = DEFAULT_THUMBNAIL_QUALITY,
    pipelineDeps,
  } = options;

  const totalCount = Math.max(0, Math.floor(count));
  const frames: T[] = [];
  let cancelled = false;
  const startMs = nowFn();

  for (let i = 0; i < totalCount; i++) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }

    const frame = await captureFrame(i);
    frames.push(frame);
    onFrameCaptured?.(frame, i);

    if (i < totalCount - 1) {
      if (shouldCancel?.()) {
        cancelled = true;
        break;
      }
      await delayFn(burstIntervalMs);
    }
  }

  const totalBurstDurationMs = Math.max(0, Math.round(nowFn() - startMs));

  if (generateDeferredThumbnails) {
    for (const frame of frames) {
      if (!frame.thumbnailBlob && frame.blob) {
        try {
          frame.thumbnailBlob = await generateThumbnailBlob(
            frame.blob,
            thumbnailMaxWidth,
            thumbnailQuality,
            pipelineDeps
          );
        } catch {
          // Non-fatal thumbnail encoding failure; caller falls back to full blob
        }
      }
    }
  }

  return {
    frames,
    totalBurstDurationMs,
    cancelled,
  };
}
