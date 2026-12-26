import type { AspectRatioKey, CaptureSource, LensMode, StepTelemetryRecord } from '@/src/types/shoot';
import type { AudioCoachDiagnostics, StudioAudioCoach } from '@/src/utils/audioCoach';
import {
  captureHighResPhoto,
  computeInferenceDimensions,
  DEFAULT_BURST_INTERVAL_MS,
  DETAIL_FLOOR_MP,
  HERO_REFRAME_2MP_FLOOR,
  runSequentialBurst,
  SOURCE_DETAIL_FLOOR_MP,
  TARGET_4MP,
  type CapturePhotoResult,
  type CapturePipelineDeps,
  type LensApplyResult,
} from '@/src/utils/capturePipeline';
import type { FrameRecordInput, FrameStore } from '@/src/utils/frameStore';
import type { TiltManagerState, WakeLockState } from '@/src/utils/mobileCapabilities';
import {
  computeLaplacianSharpness,
  DEFAULT_SHARPNESS_MAX_DIM,
  SHARPNESS_THRESHOLD,
} from '@/src/utils/sharpness';

export const DIAGNOSTIC_PRINT_ASPECTS = ['3:4', '4:5'] as const;
export type DiagnosticPrintAspect = (typeof DIAGNOSTIC_PRINT_ASPECTS)[number];

export const T1_MIN_MEGAPIXELS = TARGET_4MP;
export const T1_MIN_SHARPNESS = SHARPNESS_THRESHOLD;
export const T2_MAX_BURST_DURATION_MS = 3500;
export const T3_NATIVE_4MP_FLOOR = TARGET_4MP;
export const T3_HERO_REFRAME_FLOOR = HERO_REFRAME_2MP_FLOOR;
export const T3_DETAIL_FLOOR = DETAIL_FLOOR_MP;
export const T3_SOURCE_DETAIL_FLOOR = SOURCE_DETAIL_FLOOR_MP;
export const T4_MIN_FPS = 12;
export const T4_PIVOT_FPS = 8;
export const T4_MAX_INFERENCE_WIDTH = 480;
export const T4_MAX_INFERENCE_HEIGHT = 640;
export const T4_MAX_RECOVERY_MS = 3000;
export const T6_MIN_TILT_HZ = 5;
export const T6_SAMPLE_WINDOW_MS = 2000;
export const T7_TARGET_FRAME_COUNT = 60;
export const T7_BATCH_SIZE = 3;
export const T7_DEFAULT_BLOB_BYTES = 2_200_000;
export const T7_STRESS_SHOOT_ID = '__diag_stress__';

export type DiagnosticCheckId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7';
export type DiagnosticStatus = 'idle' | 'running' | 'pass' | 'fail' | 'warn';

export interface DiagnosticCheckResult<TMetrics = unknown> {
  id: DiagnosticCheckId;
  title: string;
  status: DiagnosticStatus;
  summary: string;
  metrics: TMetrics;
  errors: string[];
  ranAt: number;
}

export interface MemorySnapshot {
  usedJSHeapSizeMB: number;
  totalJSHeapSizeMB: number;
  jsHeapSizeLimitMB: number;
}

export interface T1Metrics {
  aspectRatio: DiagnosticPrintAspect;
  facingMode: 'user' | 'environment';
  isRearCamera: boolean;
  captureSource: CaptureSource;
  width: number;
  height: number;
  megapixels: number;
  sharpness: number;
  evaluatedWidth: number;
  evaluatedHeight: number;
}

export interface T1EvaluationInput {
  aspectRatio: DiagnosticPrintAspect;
  facingMode: 'user' | 'environment';
  captureSource: CaptureSource;
  width: number;
  height: number;
  megapixels: number;
  sharpness: number;
  evaluatedWidth?: number;
  evaluatedHeight?: number;
  error?: string | null;
}

function floorToDecimals(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.floor(value * factor + 1e-9) / factor;
}

export function evaluateT1Capture(input: T1EvaluationInput): DiagnosticCheckResult<T1Metrics> {
  const isRearCamera = input.facingMode === 'environment';
  const errors = input.error ? [input.error] : [];
  const passed =
    errors.length === 0 &&
    input.megapixels >= T1_MIN_MEGAPIXELS &&
    input.sharpness >= T1_MIN_SHARPNESS;

  const mpRounded =
    input.megapixels >= T1_MIN_MEGAPIXELS
      ? Number(input.megapixels.toFixed(2))
      : floorToDecimals(input.megapixels, 2);
  const sharpRounded =
    input.sharpness >= T1_MIN_SHARPNESS
      ? Number(input.sharpness.toFixed(1))
      : floorToDecimals(input.sharpness, 1);
  const rearNote = isRearCamera ? 'rear 1x' : 'front camera (switch to rear for final iPhone check)';

  return {
    id: 'T1',
    title: 'T1 · Still Capture MP & Sharpness',
    status: passed ? 'pass' : 'fail',
    summary:
      errors.length > 0
        ? `Capture error: ${errors[0]}`
        : passed
          ? `${mpRounded} MP (${input.width}×${input.height}, ${input.aspectRatio}), sharpness ${sharpRounded} (${input.captureSource}, ${rearNote}).`
          : `Below floor: ${mpRounded} MP (need >= ${T1_MIN_MEGAPIXELS.toFixed(1)} MP) · sharpness ${sharpRounded} (need >= ${T1_MIN_SHARPNESS}).`,
    metrics: {
      aspectRatio: input.aspectRatio,
      facingMode: input.facingMode,
      isRearCamera,
      captureSource: input.captureSource,
      width: input.width,
      height: input.height,
      megapixels: mpRounded,
      sharpness: sharpRounded,
      evaluatedWidth: input.evaluatedWidth ?? input.width,
      evaluatedHeight: input.evaluatedHeight ?? input.height,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface T2BurstFrameMetric {
  width: number;
  height: number;
  megapixels: number;
  sharpness: number;
  captureSource: CaptureSource;
}

export interface T2BurstRunMetric {
  burstIndex: number;
  burstDurationMs: number;
  frames: T2BurstFrameMetric[];
}

export interface T2Metrics {
  aspectRatio: DiagnosticPrintAspect;
  poseRuns: number;
  totalFrames: number;
  maxBurstDurationMs: number;
  minMegapixels: number;
  minSharpness: number;
  bursts: T2BurstRunMetric[];
}

export interface T2EvaluationInput {
  aspectRatio: DiagnosticPrintAspect;
  bursts: T2BurstRunMetric[];
  errors?: string[];
}

export function evaluateT2Burst(input: T2EvaluationInput): DiagnosticCheckResult<T2Metrics> {
  const errors = [...(input.errors ?? [])];
  const allFrames = input.bursts.flatMap((b) => b.frames);
  const maxBurstDurationMs = input.bursts.reduce(
    (max, b) => Math.max(max, b.burstDurationMs),
    0
  );
  const rawMinMp =
    allFrames.length > 0 ? Math.min(...allFrames.map((f) => f.megapixels)) : 0;
  const minMegapixels =
    allFrames.length > 0
      ? rawMinMp >= T1_MIN_MEGAPIXELS
        ? Number(rawMinMp.toFixed(2))
        : floorToDecimals(rawMinMp, 2)
      : 0;
  const rawMinSharp =
    allFrames.length > 0 ? Math.min(...allFrames.map((f) => f.sharpness)) : 0;
  const minSharpness =
    allFrames.length > 0
      ? rawMinSharp >= T1_MIN_SHARPNESS
        ? Number(rawMinSharp.toFixed(1))
        : floorToDecimals(rawMinSharp, 1)
      : 0;

  const allBurstsValid =
    input.bursts.length > 0 &&
    input.bursts.every(
      (b) =>
        b.burstDurationMs <= T2_MAX_BURST_DURATION_MS &&
        b.frames.length === 3 &&
        b.frames.every(
          (f) => f.megapixels >= T1_MIN_MEGAPIXELS && f.sharpness >= T1_MIN_SHARPNESS
        )
    );

  const passed = errors.length === 0 && allBurstsValid;

  return {
    id: 'T2',
    title: 'T2 · Sequential 3-Frame Burst',
    status: passed ? 'pass' : 'fail',
    summary: passed
      ? `${input.bursts.length}×3 (${allFrames.length} frames) in <= ${maxBurstDurationMs} ms · min ${minMegapixels} MP · min sharpness ${minSharpness}.`
      : errors.length > 0
        ? `Burst failed: ${errors[0]}`
        : `Burst missed threshold: max ${maxBurstDurationMs} ms (<= ${T2_MAX_BURST_DURATION_MS} ms), min ${minMegapixels} MP, min sharpness ${minSharpness}.`,
    metrics: {
      aspectRatio: input.aspectRatio,
      poseRuns: input.bursts.length,
      totalFrames: allFrames.length,
      maxBurstDurationMs,
      minMegapixels,
      minSharpness,
      bursts: input.bursts,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface T3CaptureSample {
  width: number;
  height: number;
  megapixels: number;
  zoomMode: 'hardware-zoom' | 'digital-crop' | 'native-1x';
}

export interface T3Metrics {
  aspectRatio: DiagnosticPrintAspect;
  oneXMegapixels: number;
  oneXDimensions: string;
  oneXZoomMode: T3CaptureSample['zoomMode'];
  twoXMegapixels: number;
  twoXDimensions: string;
  twoXZoomMode: T3CaptureSample['zoomMode'];
  oneXMeets4MpNative: boolean;
  twoXMeetsHeroReframe2Mp: boolean;
  twoXMeetsDetailFloor: boolean;
  twoXMeetsSourceDetailFloor?: boolean;
}

export interface T3EvaluationInput {
  aspectRatio: DiagnosticPrintAspect;
  oneX: T3CaptureSample;
  twoX: T3CaptureSample;
  errors?: string[];
}

export function evaluateT3FramingClearance(
  input: T3EvaluationInput
): DiagnosticCheckResult<T3Metrics> {
  const errors = [...(input.errors ?? [])];
  const oneXMeets4MpNative = input.oneX.megapixels >= T3_NATIVE_4MP_FLOOR;
  const twoXMeetsHeroReframe2Mp = input.twoX.megapixels >= T3_HERO_REFRAME_FLOOR;
  const twoXMeetsDetailFloor = input.twoX.megapixels >= T3_DETAIL_FLOOR;
  const twoXMeetsSourceDetailFloor = input.twoX.megapixels >= T3_SOURCE_DETAIL_FLOOR;

  const passed =
    errors.length === 0 &&
    (oneXMeets4MpNative || (twoXMeetsHeroReframe2Mp && twoXMeetsDetailFloor));

  const oneXMp = oneXMeets4MpNative
    ? Number(input.oneX.megapixels.toFixed(2))
    : floorToDecimals(input.oneX.megapixels, 2);
  const twoXMp = twoXMeetsHeroReframe2Mp
    ? Number(input.twoX.megapixels.toFixed(2))
    : floorToDecimals(input.twoX.megapixels, 3);

  return {
    id: 'T3',
    title: 'T3 · 1x / 2x Framing Clearance',
    status: passed ? 'pass' : 'fail',
    summary: passed
      ? `1x: ${oneXMp} MP (${input.oneX.zoomMode}) · 2x: ${twoXMp} MP (${input.twoX.zoomMode}) clears BC2 floors.`
      : errors.length > 0
        ? `Framing test error: ${errors[0]}`
        : `Below BC2 framing floors: 1x=${oneXMp} MP (< ${T3_NATIVE_4MP_FLOOR}), 2x=${twoXMp} MP (need >= ${T3_HERO_REFRAME_FLOOR} MP).`,
    metrics: {
      aspectRatio: input.aspectRatio,
      oneXMegapixels: oneXMp,
      oneXDimensions: `${input.oneX.width}×${input.oneX.height}`,
      oneXZoomMode: input.oneX.zoomMode,
      twoXMegapixels: twoXMp,
      twoXDimensions: `${input.twoX.width}×${input.twoX.height}`,
      twoXZoomMode: input.twoX.zoomMode,
      oneXMeets4MpNative,
      twoXMeetsHeroReframe2Mp,
      twoXMeetsDetailFloor,
      twoXMeetsSourceDetailFloor,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface VisionDiagnosticsSnapshot {
  modelState: 'idle' | 'loading' | 'ready' | 'fallback';
  delegateMode: 'GPU' | 'CPU' | 'none';
  inferenceFps: number;
  inferenceResolution: { width: number; height: number } | null;
  contextLossCount: number;
  unrecoveredContextLossCount: number;
  lastRecoveryDurationMs: number | null;
  maxRecoveryDurationMs: number;
  consecutiveErrors: number;
  inferenceErrorCount: number;
  memory: MemorySnapshot | null;
  stepTelemetry?: StepTelemetryRecord[];
}

export interface T4Metrics extends VisionDiagnosticsSnapshot {
  withinInferenceBounds: boolean;
  pivotTriggered: boolean;
  soakElapsedMs: number;
}

export interface T4EvaluationInput extends VisionDiagnosticsSnapshot {
  soakElapsedMs?: number;
  errors?: string[];
}

export function evaluateT4MediaPipeStability(
  input: T4EvaluationInput
): DiagnosticCheckResult<T4Metrics> {
  const errors = [...(input.errors ?? [])];
  const res = input.inferenceResolution;
  const withinInferenceBounds =
    res !== null &&
    res.width > 0 &&
    res.height > 0 &&
    res.width <= T4_MAX_INFERENCE_WIDTH &&
    res.height <= T4_MAX_INFERENCE_HEIGHT &&
    res.width * res.height <= T4_MAX_INFERENCE_WIDTH * T4_MAX_INFERENCE_HEIGHT;

  const recoveryOk =
    input.unrecoveredContextLossCount === 0 &&
    input.maxRecoveryDurationMs <= T4_MAX_RECOVERY_MS;

  const fpsOk = input.inferenceFps >= T4_MIN_FPS;
  const pivotTriggered =
    input.inferenceFps < T4_PIVOT_FPS ||
    input.unrecoveredContextLossCount > 0 ||
    input.maxRecoveryDurationMs > T4_MAX_RECOVERY_MS;

  const passed =
    errors.length === 0 &&
    input.modelState === 'ready' &&
    fpsOk &&
    withinInferenceBounds &&
    recoveryOk;

  const resLabel = res ? `${res.width}×${res.height}` : 'none';
  const memLabel = input.memory ? ` · heap ${input.memory.usedJSHeapSizeMB} MB` : '';

  return {
    id: 'T4',
    title: 'T4 · MediaPipe FPS & WebGL Stability',
    status: passed ? 'pass' : 'fail',
    summary: passed
      ? `${input.inferenceFps} FPS @ ${resLabel} (${input.delegateMode}) · ${input.contextLossCount} context losses${memLabel}.`
      : `Stability gate not met: ${input.inferenceFps} FPS (need >= ${T4_MIN_FPS}), res ${resLabel}, unrecovered ${input.unrecoveredContextLossCount}, max recovery ${input.maxRecoveryDurationMs} ms.`,
    metrics: {
      modelState: input.modelState,
      delegateMode: input.delegateMode,
      inferenceFps: input.inferenceFps,
      inferenceResolution: input.inferenceResolution,
      contextLossCount: input.contextLossCount,
      unrecoveredContextLossCount: input.unrecoveredContextLossCount,
      lastRecoveryDurationMs: input.lastRecoveryDurationMs,
      maxRecoveryDurationMs: input.maxRecoveryDurationMs,
      consecutiveErrors: input.consecutiveErrors,
      inferenceErrorCount: input.inferenceErrorCount,
      memory: input.memory,
      withinInferenceBounds,
      pivotTriggered,
      soakElapsedMs: input.soakElapsedMs ?? 0,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface T5Metrics {
  audioSessionSupported: boolean;
  audioSessionType: string | null;
  audioContextState: string;
  primed: boolean;
  speechSupported: boolean;
  voiceCount: number;
  muteSwitchAudible: boolean | null;
}

export interface T5EvaluationInput {
  diagnostics: AudioCoachDiagnostics;
  muteSwitchAudible: boolean | null;
  errors?: string[];
}

export function evaluateT5AudioMuteSwitch(
  input: T5EvaluationInput
): DiagnosticCheckResult<T5Metrics> {
  const errors = [...(input.errors ?? [])];
  const ctxRunning = input.diagnostics.audioContextState === 'running';
  const sessionPlayback =
    !input.diagnostics.audioSessionSupported || input.diagnostics.audioSessionType === 'playback';

  let status: DiagnosticStatus;
  let summary: string;

  if (errors.length > 0 || !ctxRunning || !sessionPlayback) {
    status = 'fail';
    summary =
      errors[0] ??
      `Audio unlock incomplete: AudioContext=${input.diagnostics.audioContextState}, audioSession=${input.diagnostics.audioSessionType ?? 'none'}.`;
  } else if (input.muteSwitchAudible === null) {
    status = 'warn';
    summary =
      'Tone sweep & voice cue fired with AudioContext running. Confirm whether audible with iPhone Mute switch ON.';
  } else if (input.muteSwitchAudible) {
    status = 'pass';
    summary = `AudioContext running (${input.diagnostics.audioSessionType ?? 'standard'}), ${input.diagnostics.voiceCount} voices, confirmed audible with Mute switch ON.`;
  } else {
    status = 'fail';
    summary = 'Reported inaudible with Mute switch ON despite playback priming.';
  }

  return {
    id: 'T5',
    title: 'T5 · Audio Playback (Mute Switch ON)',
    status,
    summary,
    metrics: {
      ...input.diagnostics,
      muteSwitchAudible: input.muteSwitchAudible,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface T6Metrics {
  wakeLockSupported: boolean;
  wakeLockStatus: WakeLockState['status'];
  reacquireCount: number;
  tiltSupported: boolean;
  tiltPermissionState: TiltManagerState['permissionState'];
  tiltSampleRateHz: number;
  tiltDeg: number;
}

export interface T6EvaluationInput {
  wakeLockState: WakeLockState;
  tiltState: TiltManagerState;
  errors?: string[];
}

export function evaluateT6WakeLockAndTilt(
  input: T6EvaluationInput
): DiagnosticCheckResult<T6Metrics> {
  const errors = [...(input.errors ?? [])];
  if (input.wakeLockState.lastError) {
    errors.push(input.wakeLockState.lastError);
  }
  if (input.tiltState.lastError) {
    errors.push(input.tiltState.lastError);
  }

  const wakeActive = input.wakeLockState.status === 'active';
  const tiltOk =
    input.tiltState.permissionState === 'granted' &&
    input.tiltState.sampleRateHz >= T6_MIN_TILT_HZ;

  const passed = errors.length === 0 && wakeActive && tiltOk;

  return {
    id: 'T6',
    title: 'T6 · Wake Lock & Tilt Spirit Level',
    status: passed ? 'pass' : 'fail',
    summary: passed
      ? `WakeLock active (reacquires: ${input.wakeLockState.reacquireCount}), Tilt ${input.tiltState.sampleRateHz} Hz (>= ${T6_MIN_TILT_HZ} Hz).`
      : `WakeLock=${input.wakeLockState.status}, Tilt=${input.tiltState.permissionState} @ ${input.tiltState.sampleRateHz} Hz (need >= ${T6_MIN_TILT_HZ} Hz).`,
    metrics: {
      wakeLockSupported: input.wakeLockState.supported,
      wakeLockStatus: input.wakeLockState.status,
      reacquireCount: input.wakeLockState.reacquireCount,
      tiltSupported: input.tiltState.supported,
      tiltPermissionState: input.tiltState.permissionState,
      tiltSampleRateHz: input.tiltState.sampleRateHz,
      tiltDeg: input.tiltState.tiltDeg,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface T7Metrics {
  targetCount: number;
  writtenCount: number;
  verifiedCount: number;
  residueCount: number;
  blobBytesEach: number;
  totalMegabytes: number;
  persistentStorageGranted: boolean;
  durationMs: number;
}

export interface T7EvaluationInput {
  targetCount: number;
  writtenCount: number;
  verifiedCount: number;
  residueCount: number;
  blobBytesEach: number;
  persistentStorageGranted: boolean;
  durationMs: number;
  errors?: string[];
}

export function evaluateT7StorageStress(
  input: T7EvaluationInput
): DiagnosticCheckResult<T7Metrics> {
  const errors = [...(input.errors ?? [])];
  const totalMegabytes = Number(
    ((input.writtenCount * input.blobBytesEach) / 1_000_000).toFixed(1)
  );
  const passed =
    errors.length === 0 &&
    input.writtenCount === input.targetCount &&
    input.verifiedCount === input.targetCount &&
    input.residueCount === 0;

  return {
    id: 'T7',
    title: 'T7 · IndexedDB 20×3 Storage Stress',
    status: passed ? 'pass' : 'fail',
    summary: passed
      ? `${input.verifiedCount}/${input.targetCount} frames (${totalMegabytes} MB) verified & cleaned in ${input.durationMs} ms (persist=${input.persistentStorageGranted ? 'yes' : 'no'}).`
      : `Storage stress failed: written ${input.writtenCount}/${input.targetCount}, verified ${input.verifiedCount}, residue ${input.residueCount}${errors[0] ? ` (${errors[0]})` : ''}.`,
    metrics: {
      targetCount: input.targetCount,
      writtenCount: input.writtenCount,
      verifiedCount: input.verifiedCount,
      residueCount: input.residueCount,
      blobBytesEach: input.blobBytesEach,
      totalMegabytes,
      persistentStorageGranted: input.persistentStorageGranted,
      durationMs: input.durationMs,
    },
    errors,
    ranAt: Date.now(),
  };
}

export interface DecodedPixelFrame {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

async function defaultDecodeBlobToPixels(
  blob: Blob,
  maxDim = DEFAULT_SHARPNESS_MAX_DIM
): Promise<DecodedPixelFrame> {
  if (typeof document === 'undefined') {
    throw new Error('Document canvas is unavailable to evaluate image sharpness.');
  }

  let bmp: ImageBitmap | null = null;
  let imgUrl: string | null = null;

  try {
    let source: CanvasImageSource;
    let srcW = 0;
    let srcH = 0;

    if (typeof createImageBitmap === 'function') {
      try {
        bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      } catch {
        bmp = await createImageBitmap(blob);
      }
      source = bmp;
      srcW = bmp.width;
      srcH = bmp.height;
    } else if (typeof Image !== 'undefined' && typeof URL !== 'undefined') {
      imgUrl = URL.createObjectURL(blob);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode JPEG blob for sharpness check.'));
        el.src = imgUrl!;
      });
      source = img;
      srcW = img.naturalWidth || img.width;
      srcH = img.naturalHeight || img.height;
    } else {
      throw new Error('No image decoder available for sharpness measurement.');
    }

    const scaled = computeInferenceDimensions(srcW, srcH, maxDim, maxDim);
    const evalW = Math.max(3, scaled.width);
    const evalH = Math.max(3, scaled.height);
    const canvas = document.createElement('canvas');
    canvas.width = evalW;
    canvas.height = evalH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('2D context unavailable for sharpness evaluation.');
    }
    ctx.drawImage(source, 0, 0, evalW, evalH);
    const imageData = ctx.getImageData(0, 0, evalW, evalH);
    return {
      data: imageData.data,
      width: imageData.width,
      height: imageData.height,
    };
  } finally {
    bmp?.close?.();
    if (imgUrl) {
      URL.revokeObjectURL(imgUrl);
    }
  }
}

export async function measureBlobSharpness(
  blob: Blob,
  maxDim = DEFAULT_SHARPNESS_MAX_DIM,
  decodeFn: (blob: Blob, maxDim: number) => Promise<DecodedPixelFrame> = defaultDecodeBlobToPixels
): Promise<{ sharpness: number; evaluatedWidth: number; evaluatedHeight: number }> {
  const pixels = await decodeFn(blob, maxDim);
  return computeLaplacianSharpness(pixels, maxDim);
}

export interface DiagnosticCaptureHandle {
  aspectRatio: AspectRatioKey;
  lensMode?: LensMode;
  zoomMode?: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  cropToAspect?: boolean;
  allowDigitalZoomCrop?: boolean;
  deferThumbnail?: boolean;
}

export interface DiagnosticsRunnerDeps {
  capturePhoto: (opts: DiagnosticCaptureHandle) => Promise<CapturePhotoResult>;
  applyLensMode?: (lensMode: LensMode) => Promise<LensApplyResult>;
  getFacingMode: () => 'user' | 'environment';
  getVisionDiagnostics: () => VisionDiagnosticsSnapshot;
  audioCoach: StudioAudioCoach;
  requestWakeLock: () => Promise<boolean>;
  getWakeLockState: () => WakeLockState;
  requestTiltPermission: () => Promise<TiltManagerState['permissionState']>;
  getTiltState: () => TiltManagerState;
  frameStore: FrameStore;
  decodePixelsFn?: (blob: Blob, maxDim: number) => Promise<DecodedPixelFrame>;
  delayFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  pipelineDeps?: CapturePipelineDeps;
}

const defaultDelay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultNow = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

export async function runT1CaptureCheck(
  deps: Pick<DiagnosticsRunnerDeps, 'capturePhoto' | 'getFacingMode' | 'decodePixelsFn' | 'applyLensMode'> & {
    priorLensMode?: LensMode;
  },
  aspectRatio: DiagnosticPrintAspect = '3:4',
  priorLensModeArg?: LensMode
): Promise<DiagnosticCheckResult<T1Metrics>> {
  const facingMode = deps.getFacingMode();
  const priorLensMode = priorLensModeArg ?? deps.priorLensMode ?? '1x';
  try {
    if (deps.applyLensMode) {
      await deps.applyLensMode('1x');
    }
    const capture = await deps.capturePhoto({
      aspectRatio,
      lensMode: '1x',
      cropToAspect: true,
      deferThumbnail: true,
    });
    const sharp = await measureBlobSharpness(
      capture.blob,
      DEFAULT_SHARPNESS_MAX_DIM,
      deps.decodePixelsFn
    );
    return evaluateT1Capture({
      aspectRatio,
      facingMode,
      captureSource: capture.captureSource,
      width: capture.width,
      height: capture.height,
      megapixels: capture.megapixels,
      sharpness: sharp.sharpness,
      evaluatedWidth: sharp.evaluatedWidth,
      evaluatedHeight: sharp.evaluatedHeight,
    });
  } catch (err) {
    return evaluateT1Capture({
      aspectRatio,
      facingMode,
      captureSource: 'image-capture',
      width: 0,
      height: 0,
      megapixels: 0,
      sharpness: 0,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    if (deps.applyLensMode && priorLensMode !== '1x') {
      await deps.applyLensMode(priorLensMode).catch(() => {});
    }
  }
}

export async function runT2BurstCheck(
  deps: Pick<
    DiagnosticsRunnerDeps,
    'capturePhoto' | 'decodePixelsFn' | 'delayFn' | 'nowFn' | 'pipelineDeps' | 'applyLensMode'
  > & { priorLensMode?: LensMode },
  options: { aspectRatio?: DiagnosticPrintAspect; poseCount?: 1 | 5; priorLensMode?: LensMode } = {}
): Promise<DiagnosticCheckResult<T2Metrics>> {
  const aspectRatio = options.aspectRatio ?? '3:4';
  const poseCount = options.poseCount ?? 1;
  const priorLensMode = options.priorLensMode ?? deps.priorLensMode ?? '1x';
  const bursts: T2BurstRunMetric[] = [];
  const errors: string[] = [];

  try {
    if (deps.applyLensMode) {
      await deps.applyLensMode('1x');
    }
    for (let pose = 0; pose < poseCount; pose += 1) {
      try {
        const burstResult = await runSequentialBurst<CapturePhotoResult>({
          count: 3,
          burstIntervalMs: DEFAULT_BURST_INTERVAL_MS,
          delayFn: deps.delayFn ?? defaultDelay,
          nowFn: deps.nowFn ?? defaultNow,
          generateDeferredThumbnails: false,
          pipelineDeps: deps.pipelineDeps,
          captureFrame: () =>
            deps.capturePhoto({
              aspectRatio,
              lensMode: '1x',
              cropToAspect: true,
              deferThumbnail: true,
            }),
        });

        const frameMetrics: T2BurstFrameMetric[] = [];
        for (const captured of burstResult.frames) {
          const sharp = await measureBlobSharpness(
            captured.blob,
            DEFAULT_SHARPNESS_MAX_DIM,
            deps.decodePixelsFn
          );
          frameMetrics.push({
            width: captured.width,
            height: captured.height,
            megapixels: captured.megapixels,
            sharpness: sharp.sharpness,
            captureSource: captured.captureSource,
          });
        }

        bursts.push({
          burstIndex: pose + 1,
          burstDurationMs: burstResult.totalBurstDurationMs,
          frames: frameMetrics,
        });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    if (deps.applyLensMode && priorLensMode !== '1x') {
      await deps.applyLensMode(priorLensMode).catch(() => {});
    }
  }

  return evaluateT2Burst({
    aspectRatio,
    bursts,
    errors,
  });
}

export async function runT3FramingCheck(
  deps: Pick<DiagnosticsRunnerDeps, 'capturePhoto' | 'applyLensMode'> & {
    priorLensMode?: LensMode;
  },
  aspectRatio: DiagnosticPrintAspect = '3:4',
  priorLensModeArg?: LensMode
): Promise<DiagnosticCheckResult<T3Metrics>> {
  const errors: string[] = [];
  const priorLensMode = priorLensModeArg ?? deps.priorLensMode ?? '1x';
  let oneX: T3CaptureSample = { width: 0, height: 0, megapixels: 0, zoomMode: 'native-1x' };
  let twoX: T3CaptureSample = { width: 0, height: 0, megapixels: 0, zoomMode: 'digital-crop' };

  try {
    if (deps.applyLensMode) {
      await deps.applyLensMode('1x');
    }
    const cap1 = await deps.capturePhoto({
      aspectRatio,
      lensMode: '1x',
      cropToAspect: true,
      deferThumbnail: true,
    });
    oneX = {
      width: cap1.width,
      height: cap1.height,
      megapixels: cap1.megapixels,
      zoomMode: cap1.zoomMode,
    };

    if (deps.applyLensMode) {
      await deps.applyLensMode('2x');
    }
    const cap2 = await deps.capturePhoto({
      aspectRatio,
      lensMode: '2x',
      cropToAspect: true,
      allowDigitalZoomCrop: true,
      deferThumbnail: true,
    });
    twoX = {
      width: cap2.width,
      height: cap2.height,
      megapixels: cap2.megapixels,
      zoomMode: cap2.zoomMode,
    };
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    if (deps.applyLensMode) {
      await deps.applyLensMode(priorLensMode).catch(() => {});
    }
  }

  return evaluateT3FramingClearance({
    aspectRatio,
    oneX,
    twoX,
    errors,
  });
}

export function runT4StabilityCheck(
  deps: Pick<DiagnosticsRunnerDeps, 'getVisionDiagnostics'>,
  soakElapsedMs = 0
): DiagnosticCheckResult<T4Metrics> {
  const snap = deps.getVisionDiagnostics();
  return evaluateT4MediaPipeStability({
    ...snap,
    soakElapsedMs,
  });
}

export async function runT5AudioCheck(
  deps: {
    audioCoach: Pick<
      StudioAudioCoach,
      'primeFromUserGesture' | 'playDiagnosticToneSweep' | 'getDiagnostics'
    > & {
      primeFromUserGestureAsync?: () => Promise<AudioCoachDiagnostics>;
    };
    primeAudioAsync?: () => Promise<AudioCoachDiagnostics>;
    primeAudio?: () => AudioCoachDiagnostics;
  },
  muteSwitchAudible: boolean | null = null
): Promise<DiagnosticCheckResult<T5Metrics>> {
  const errors: string[] = [];
  let diagnostics: AudioCoachDiagnostics;
  try {
    if (deps.primeAudioAsync) {
      await deps.primeAudioAsync();
    } else if (typeof deps.audioCoach.primeFromUserGestureAsync === 'function') {
      await deps.audioCoach.primeFromUserGestureAsync();
    } else if (deps.primeAudio) {
      deps.primeAudio();
    } else {
      deps.audioCoach.primeFromUserGesture();
    }
    deps.audioCoach.playDiagnosticToneSweep();
    diagnostics = deps.audioCoach.getDiagnostics();
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    diagnostics = deps.audioCoach.getDiagnostics();
  }

  return evaluateT5AudioMuteSwitch({
    diagnostics,
    muteSwitchAudible,
    errors,
  });
}

export async function runT6WakeLockAndTiltCheck(
  deps: Pick<
    DiagnosticsRunnerDeps,
    'requestWakeLock' | 'getWakeLockState' | 'requestTiltPermission' | 'getTiltState' | 'delayFn'
  >,
  sampleWindowMs = T6_SAMPLE_WINDOW_MS
): Promise<DiagnosticCheckResult<T6Metrics>> {
  const errors: string[] = [];
  const delay = deps.delayFn ?? defaultDelay;

  try {
    await deps.requestWakeLock();
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  try {
    await deps.requestTiltPermission();
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  if (sampleWindowMs > 0) {
    await delay(sampleWindowMs);
  }

  return evaluateT6WakeLockAndTilt({
    wakeLockState: deps.getWakeLockState(),
    tiltState: deps.getTiltState(),
    errors,
  });
}

export async function runT7StorageStressCheck(
  frameStore: FrameStore,
  options: {
    targetCount?: number;
    batchSize?: number;
    blobBytes?: number;
    shootId?: string;
    nowFn?: () => number;
  } = {}
): Promise<DiagnosticCheckResult<T7Metrics>> {
  const targetCount = options.targetCount ?? T7_TARGET_FRAME_COUNT;
  const batchSize = Math.max(1, options.batchSize ?? T7_BATCH_SIZE);
  const blobBytes = options.blobBytes ?? T7_DEFAULT_BLOB_BYTES;
  const shootId = options.shootId ?? T7_STRESS_SHOOT_ID;
  const nowFn = options.nowFn ?? defaultNow;

  const startMs = nowFn();
  const errors: string[] = [];
  let persistentStorageGranted = false;
  let writtenCount = 0;
  let verifiedCount = 0;
  let residueCount = 0;

  if (!frameStore.isSupported()) {
    return evaluateT7StorageStress({
      targetCount,
      writtenCount: 0,
      verifiedCount: 0,
      residueCount: 0,
      blobBytesEach: blobBytes,
      persistentStorageGranted: false,
      durationMs: 0,
      errors: ['IndexedDB is unavailable in this browser environment.'],
    });
  }

  // Allocate one reusable template Blob (~2.2 MB) + tiny thumbnail Blob to avoid 132 MB JS heap spike
  const templateBlob = new Blob([new Uint8Array(blobBytes)], { type: 'image/jpeg' });
  const templateThumbBlob = new Blob([new Uint8Array(2048)], { type: 'image/jpeg' });
  const baseTs = Date.now();

  try {
    persistentStorageGranted = await frameStore.requestPersistentStorage();
    await frameStore.deleteFramesByShootId(shootId);

    for (let offset = 0; offset < targetCount; offset += batchSize) {
      const batch: FrameRecordInput[] = [];
      const countInBatch = Math.min(batchSize, targetCount - offset);

      for (let i = 0; i < countInBatch; i += 1) {
        const index = offset + i;
        const poseIdx = Math.floor(index / batchSize);
        const takeIdx = (index % 12) + 1;
        const poseGroupKey = frameStore.sanitizePoseGroupKey(`diag-pose-${poseIdx}`, poseIdx);

        batch.push({
          id: `diag-${shootId}-${index}`,
          shootId,
          shotId: `diag-shot-${poseIdx}`,
          shotTitle: `Diagnostic Pose ${poseIdx + 1}`,
          shotIndex: poseIdx,
          poseGroupKey,
          takeIndex: takeIdx,
          idempotencyKey: frameStore.generateIdempotencyKey(shootId, poseGroupKey, takeIdx),
          uploadStatus: 'pending',
          burstGroupId: `diag-burst-${poseIdx}`,
          burstIndex: i + 1,
          burstTotal: countInBatch,
          aspectRatio: '3:4',
          width: 3024,
          height: 4032,
          megapixels: 12.1927,
          byteSize: blobBytes,
          mimeType: 'image/jpeg',
          captureSource: 'image-capture',
          lensMode: '1x',
          postureScore: 90,
          expressionScore: 90,
          expressionName: 'Soft Editorial',
          capturedAt: baseTs + index,
          blob: templateBlob,
          thumbnailBlob: templateThumbBlob,
        });
      }

      await frameStore.putFrames(batch);
      writtenCount += batch.length;
    }

    const readBack = await frameStore.listFrames({ shootId });
    verifiedCount = readBack.filter(
      (record) => record.byteSize === blobBytes && record.blob.size === blobBytes
    ).length;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    try {
      await frameStore.deleteFramesByShootId(shootId);
      const remaining = await frameStore.listFrames({ shootId });
      residueCount = remaining.length;
    } catch (cleanupErr) {
      errors.push(
        cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
      );
    }
  }

  const durationMs = Math.max(0, Math.round(nowFn() - startMs));

  return evaluateT7StorageStress({
    targetCount,
    writtenCount,
    verifiedCount,
    residueCount,
    blobBytesEach: blobBytes,
    persistentStorageGranted,
    durationMs,
    errors,
  });
}

export interface StepTelemetrySummary {
  totalSteps: number;
  skipped: number;
  completed: number;
  softAccepted: number;
  clickerAccepted: number;
  softAcceptReasons: {
    try3Timeout: number;
    longStillness: number;
    clickerOverride: number;
  };
  mirroredAccepted: number;
  abstainedJointsCount: number;
  hardBlockerCount: number;
}

export function summarizeStepTelemetry(
  records?: readonly StepTelemetryRecord[] | null
): StepTelemetrySummary {
  const summary: StepTelemetrySummary = {
    totalSteps: 0,
    skipped: 0,
    completed: 0,
    softAccepted: 0,
    clickerAccepted: 0,
    softAcceptReasons: {
      try3Timeout: 0,
      longStillness: 0,
      clickerOverride: 0,
    },
    mirroredAccepted: 0,
    abstainedJointsCount: 0,
    hardBlockerCount: 0,
  };
  if (!records || records.length === 0) {
    return summary;
  }

  for (const rec of records) {
    summary.totalSteps += 1;
    if (rec.outcome === 'skipped') summary.skipped += 1;
    else if (rec.outcome === 'completed') summary.completed += 1;
    else if (rec.outcome === 'soft_accepted') summary.softAccepted += 1;
    else if (rec.outcome === 'clicker_accepted') summary.clickerAccepted += 1;

    if (rec.softAcceptReason === 'try3_timeout') summary.softAcceptReasons.try3Timeout += 1;
    else if (rec.softAcceptReason === 'long_stillness') summary.softAcceptReasons.longStillness += 1;
    else if (rec.softAcceptReason === 'clicker_override') {
      summary.softAcceptReasons.clickerOverride += 1;
    }

    if (rec.mirroredAccepted) summary.mirroredAccepted += 1;
    summary.abstainedJointsCount += rec.abstainedJoints.length;
    if (rec.hadHardBlocker) summary.hardBlockerCount += 1;
  }

  return summary;
}

export interface DiagnosticReportSummary {
  schemaVersion: 'cadre-diag-v1';
  generatedAt: string;
  userAgent: string;
  overallStatus: 'pass' | 'fail' | 'incomplete';
  storageEstimate: StorageEstimate | null;
  checks: Partial<Record<DiagnosticCheckId, DiagnosticCheckResult>>;
  stepTelemetry?: StepTelemetryRecord[];
  stepTelemetrySummary?: StepTelemetrySummary;
}

export type DiagnosticReport = DiagnosticReportSummary;

export function buildDiagnosticReport(
  checks: Partial<Record<DiagnosticCheckId, DiagnosticCheckResult>>,
  storageEstimate: StorageEstimate | null = null,
  stepTelemetry?: StepTelemetryRecord[]
): DiagnosticReportSummary {
  const orderedIds: DiagnosticCheckId[] = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const statuses = orderedIds.map((id) => checks[id]?.status ?? 'idle');
  const hasFail = statuses.some((s) => s === 'fail');
  const allPass = statuses.every((s) => s === 'pass');

  return {
    schemaVersion: 'cadre-diag-v1',
    generatedAt: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'node',
    overallStatus: hasFail ? 'fail' : allPass ? 'pass' : 'incomplete',
    storageEstimate,
    checks,
    ...(stepTelemetry !== undefined
      ? {
          stepTelemetry: [...stepTelemetry],
          stepTelemetrySummary: summarizeStepTelemetry(stepTelemetry),
        }
      : {}),
  };
}

export function createBrowserCaptureAdapter(
  getArgs: () => {
    videoElement: HTMLVideoElement | null;
    videoTrack: MediaStreamTrack | null;
    simulator: boolean;
    referenceImage?: string;
    zoomMode?: 'hardware-zoom' | 'digital-crop' | 'native-1x';
  },
  deps?: CapturePipelineDeps
) {
  return (opts: DiagnosticCaptureHandle) => {
    const args = getArgs();
    return captureHighResPhoto(
      {
        aspectRatio: opts.aspectRatio,
        lensMode: opts.lensMode ?? '1x',
        zoomMode: opts.zoomMode ?? args.zoomMode,
        videoElement: args.videoElement,
        videoTrack: args.videoTrack,
        simulator: args.simulator,
        referenceImage: args.referenceImage,
        deferThumbnail: opts.deferThumbnail ?? true,
      },
      deps
    );
  };
}
