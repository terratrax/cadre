import type { HeadPoseEuler } from '@/src/types/shoot';

export interface NormalizedLandmarkLike {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface BlendshapeCategoryLike {
  categoryName: string;
  score: number;
  index?: number;
  displayName?: string;
}

export interface Matrix4Like {
  rows?: number;
  columns?: number;
  data: ArrayLike<number>;
}

export interface OneEuroFilterParams {
  minCutoff: number;
  beta: number;
  dCutoff?: number;
}

export interface NOfMHysteresisOptions {
  enterCount?: number;
  enterWindow?: number;
  exitCount?: number;
  exitWindow?: number;
  initialState?: boolean;
}

export interface FaceRoiBounds {
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
}

export interface FaceRoiRect {
  sx: number;
  sy: number;
  size: number;
  cx: number;
  cy: number;
}

export interface PoseSignalFilterOptions {
  poseParams?: OneEuroFilterParams;
  blendshapeParams?: OneEuroFilterParams;
  headPoseParams?: OneEuroFilterParams;
  landmarkVisibilityMin?: number;
  landmarkResetTimeoutMs?: number;
}

export const POSE_LANDMARK_COUNT = 33;
export const DEFAULT_POSE_FILTER_PARAMS: OneEuroFilterParams = {
  minCutoff: 1.2,
  beta: 0.02,
  dCutoff: 1.0,
};
export const DEFAULT_BLENDSHAPE_FILTER_PARAMS: OneEuroFilterParams = {
  minCutoff: 1.8,
  beta: 0.04,
  dCutoff: 1.0,
};
export const DEFAULT_HEAD_POSE_FILTER_PARAMS: OneEuroFilterParams = {
  minCutoff: 1.0,
  beta: 0.03,
  dCutoff: 1.0,
};

export const DEFAULT_LANDMARK_VISIBILITY_MIN = 0.2;
export const DEFAULT_LANDMARK_RESET_TIMEOUT_MS = 500;

export const FACE_ROI_CANVAS_SIZE = 256;
export const FACE_ROI_MIN_SIZE = 160;
export const FACE_ROI_CENTER_HYSTERESIS_RATIO = 0.12;
export const FACE_ROI_SIZE_HYSTERESIS_RATIO = 0.18;

export const DEFAULT_MAX_BASELINE_COMPENSATION = 0.12;
export const NEUTRAL_BASELINE_MAX_SMILE = 0.35;
export const NEUTRAL_BASELINE_MAX_JAW_OPEN = 0.3;

export const NEUTRAL_BASELINE_CATEGORIES = [
  'mouthSmileLeft',
  'mouthSmileRight',
  'jawOpen',
  'browDownLeft',
  'browDownRight',
  'browInnerUp',
  'eyeSquintLeft',
  'eyeSquintRight',
  'eyeLookInLeft',
  'eyeLookInRight',
  'eyeLookOutLeft',
  'eyeLookOutRight',
  'eyeLookUpLeft',
  'eyeLookUpRight',
  'eyeLookDownLeft',
  'eyeLookDownRight',
] as const;

const NEUTRAL_BASELINE_CATEGORY_SET: ReadonlySet<string> = new Set(NEUTRAL_BASELINE_CATEGORIES);

const MP_POSE = {
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
} as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Computes the exponential smoothing factor alpha for the One-Euro filter:
 * alpha(cutoff, dt) = 1 / (1 + 1 / (2 * Math.PI * cutoff * dt)).
 */
export function computeOneEuroAlpha(cutoff: number, dtSeconds: number): number {
  if (!Number.isFinite(cutoff) || cutoff <= 0 || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    return 1;
  }
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dtSeconds);
}

/**
 * Adaptive 1D low-pass filter (Casiez et al., 2012) that suppresses jitter during stillness
 * while minimizing lag during rapid motion.
 */
export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  private initialized = false;
  private prevTimestampMs = 0;
  private prevFilteredValue = 0;
  private prevFilteredDerivative = 0;

  constructor(params: OneEuroFilterParams) {
    this.minCutoff = Math.max(1e-4, params.minCutoff);
    this.beta = Math.max(0, params.beta);
    this.dCutoff = Math.max(1e-4, params.dCutoff ?? 1.0);
  }

  public filter(value: number, timestampMs: number): number {
    if (!Number.isFinite(value)) {
      return this.initialized ? this.prevFilteredValue : 0;
    }
    if (!Number.isFinite(timestampMs)) {
      return this.initialized ? this.prevFilteredValue : value;
    }

    if (!this.initialized) {
      this.initialized = true;
      this.prevTimestampMs = timestampMs;
      this.prevFilteredValue = value;
      this.prevFilteredDerivative = 0;
      return value;
    }

    const rawDtSeconds = (timestampMs - this.prevTimestampMs) / 1000;
    if (rawDtSeconds <= 0) {
      return this.prevFilteredValue;
    }
    // Clamp abnormally large frame gaps so derivative estimation never spikes to zero/inf
    const dtSeconds = clamp(rawDtSeconds, 1e-4, 1.0);

    const rawDerivative = (value - this.prevFilteredValue) / dtSeconds;
    const alphaD = computeOneEuroAlpha(this.dCutoff, dtSeconds);
    const filteredDerivative =
      alphaD * rawDerivative + (1 - alphaD) * this.prevFilteredDerivative;

    const cutoff = this.minCutoff + this.beta * Math.abs(filteredDerivative);
    const alpha = computeOneEuroAlpha(cutoff, dtSeconds);
    const filteredValue = alpha * value + (1 - alpha) * this.prevFilteredValue;

    this.prevTimestampMs = timestampMs;
    this.prevFilteredValue = filteredValue;
    this.prevFilteredDerivative = filteredDerivative;
    return filteredValue;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public reset(): void {
    this.initialized = false;
    this.prevTimestampMs = 0;
    this.prevFilteredValue = 0;
    this.prevFilteredDerivative = 0;
  }
}

interface PoseLandmarkChannel {
  x: OneEuroFilter;
  y: OneEuroFilter;
  z: OneEuroFilter;
  lowVisibilitySinceMs: number | null;
}

/**
 * Stateful signal smoother for Pose landmarks (0..32), Face blendshapes, and 3D Head Euler angles.
 */
export class PoseSignalFilter {
  private readonly poseParams: OneEuroFilterParams;
  private readonly blendshapeParams: OneEuroFilterParams;
  private readonly headPoseParams: OneEuroFilterParams;
  private readonly landmarkVisibilityMin: number;
  private readonly landmarkResetTimeoutMs: number;

  private readonly poseChannels: PoseLandmarkChannel[];
  private readonly blendshapeFilters = new Map<string, OneEuroFilter>();
  private readonly yawFilter: OneEuroFilter;
  private readonly pitchFilter: OneEuroFilter;
  private readonly rollFilter: OneEuroFilter;

  constructor(options?: PoseSignalFilterOptions) {
    this.poseParams = { ...(options?.poseParams ?? DEFAULT_POSE_FILTER_PARAMS) };
    this.blendshapeParams = { ...(options?.blendshapeParams ?? DEFAULT_BLENDSHAPE_FILTER_PARAMS) };
    this.headPoseParams = { ...(options?.headPoseParams ?? DEFAULT_HEAD_POSE_FILTER_PARAMS) };
    this.landmarkVisibilityMin = options?.landmarkVisibilityMin ?? DEFAULT_LANDMARK_VISIBILITY_MIN;
    this.landmarkResetTimeoutMs =
      options?.landmarkResetTimeoutMs ?? DEFAULT_LANDMARK_RESET_TIMEOUT_MS;

    this.poseChannels = Array.from({ length: POSE_LANDMARK_COUNT }, () =>
      this.createPoseChannel()
    );
    this.yawFilter = new OneEuroFilter(this.headPoseParams);
    this.pitchFilter = new OneEuroFilter(this.headPoseParams);
    this.rollFilter = new OneEuroFilter(this.headPoseParams);
  }

  private createPoseChannel(): PoseLandmarkChannel {
    return {
      x: new OneEuroFilter(this.poseParams),
      y: new OneEuroFilter(this.poseParams),
      z: new OneEuroFilter(this.poseParams),
      lowVisibilitySinceMs: null,
    };
  }

  private resetPoseChannel(channel: PoseLandmarkChannel): void {
    channel.x.reset();
    channel.y.reset();
    channel.z.reset();
    channel.lowVisibilitySinceMs = null;
  }

  public filterPoseLandmarks<T extends NormalizedLandmarkLike>(
    landmarks: T[] | null,
    timestampMs: number
  ): T[] | null {
    if (!landmarks) {
      return null;
    }

    return landmarks.map((lm, idx) => {
      while (idx >= this.poseChannels.length) {
        this.poseChannels.push(this.createPoseChannel());
      }
      const channel = this.poseChannels[idx];
      const hasRawVisibility = lm.visibility !== undefined;
      const sanitizedVisibility =
        typeof lm.visibility === 'number' && Number.isFinite(lm.visibility)
          ? clamp(lm.visibility, 0, 1)
          : hasRawVisibility
            ? 0
            : undefined;
      const effectiveVisibility = sanitizedVisibility ?? 0.8;

      const fallbackX = Number.isFinite(lm.x)
        ? lm.x
        : channel.x.isInitialized()
          ? channel.x.filter(Number.NaN, timestampMs)
          : 0;
      const fallbackY = Number.isFinite(lm.y)
        ? lm.y
        : channel.y.isInitialized()
          ? channel.y.filter(Number.NaN, timestampMs)
          : 0;
      const fallbackZ =
        lm.z === undefined
          ? undefined
          : Number.isFinite(lm.z)
            ? lm.z
            : channel.z.isInitialized()
              ? channel.z.filter(Number.NaN, timestampMs)
              : 0;

      if (effectiveVisibility < this.landmarkVisibilityMin) {
        if (Number.isFinite(timestampMs)) {
          if (channel.lowVisibilitySinceMs === null) {
            channel.lowVisibilitySinceMs = timestampMs;
          } else if (timestampMs - channel.lowVisibilitySinceMs > this.landmarkResetTimeoutMs) {
            channel.x.reset();
            channel.y.reset();
            channel.z.reset();
          }
        }
        return {
          ...lm,
          x: fallbackX,
          y: fallbackY,
          ...(fallbackZ !== undefined ? { z: fallbackZ } : {}),
          ...(sanitizedVisibility !== undefined ? { visibility: sanitizedVisibility } : {}),
        };
      }

      if (
        Number.isFinite(timestampMs) &&
        channel.lowVisibilitySinceMs !== null &&
        timestampMs - channel.lowVisibilitySinceMs > this.landmarkResetTimeoutMs
      ) {
        channel.x.reset();
        channel.y.reset();
        channel.z.reset();
      }
      channel.lowVisibilitySinceMs = null;

      const filteredX = channel.x.filter(lm.x, timestampMs);
      const filteredY = channel.y.filter(lm.y, timestampMs);
      const filteredZ =
        lm.z === undefined
          ? undefined
          : typeof lm.z === 'number' && Number.isFinite(lm.z)
            ? channel.z.filter(lm.z, timestampMs)
            : channel.z.isInitialized()
              ? channel.z.filter(Number.NaN, timestampMs)
              : 0;

      return {
        ...lm,
        x: filteredX,
        y: filteredY,
        ...(filteredZ !== undefined ? { z: filteredZ } : {}),
        ...(sanitizedVisibility !== undefined ? { visibility: sanitizedVisibility } : {}),
      };
    });
  }

  public filterBlendshapes<T extends BlendshapeCategoryLike>(
    categories: T[] | null,
    timestampMs: number
  ): T[] | null {
    if (!categories) {
      return null;
    }

    return categories.map((cat) => {
      let filter = this.blendshapeFilters.get(cat.categoryName);
      if (!filter) {
        filter = new OneEuroFilter(this.blendshapeParams);
        this.blendshapeFilters.set(cat.categoryName, filter);
      }
      const filteredScore = clamp(filter.filter(cat.score, timestampMs), 0, 1);
      return {
        ...cat,
        score: filteredScore,
      };
    });
  }

  public filterHeadPose(
    pose: HeadPoseEuler | null,
    timestampMs: number
  ): HeadPoseEuler | null {
    if (!pose) {
      return null;
    }
    return {
      yawDeg: this.yawFilter.filter(pose.yawDeg, timestampMs),
      pitchDeg: this.pitchFilter.filter(pose.pitchDeg, timestampMs),
      rollDeg: this.rollFilter.filter(pose.rollDeg, timestampMs),
    };
  }

  public resetPose(): void {
    for (const channel of this.poseChannels) {
      this.resetPoseChannel(channel);
    }
  }

  public resetBlendshapes(): void {
    this.blendshapeFilters.clear();
  }

  public resetHeadPose(): void {
    this.yawFilter.reset();
    this.pitchFilter.reset();
    this.rollFilter.reset();
  }

  public reset(): void {
    this.resetPose();
    this.resetBlendshapes();
    this.resetHeadPose();
  }
}

/**
 * Asymmetric N-of-M hysteresis helper for discrete boolean signals
 * (e.g., framingIssue, tiltIssue, isFaceVisible, exposureStatus dark/glare).
 */
export class NOfMHysteresis {
  private readonly enterCount: number;
  private readonly enterWindow: number;
  private readonly exitCount: number;
  private readonly exitWindow: number;
  private state: boolean;
  private history: boolean[] = [];

  constructor(options?: NOfMHysteresisOptions) {
    const enterWindow = Math.max(1, Math.floor(options?.enterWindow ?? 3));
    const enterCount = clamp(Math.floor(options?.enterCount ?? 2), 1, enterWindow);
    const exitWindow = Math.max(1, Math.floor(options?.exitWindow ?? 4));
    const exitCount = clamp(Math.floor(options?.exitCount ?? 3), 1, exitWindow);

    this.enterWindow = enterWindow;
    this.enterCount = enterCount;
    this.exitWindow = exitWindow;
    this.exitCount = exitCount;
    this.state = options?.initialState ?? false;
  }

  public update(sample: boolean): boolean {
    this.history.push(sample);
    const maxWindow = Math.max(this.enterWindow, this.exitWindow);
    if (this.history.length > maxWindow) {
      this.history.shift();
    }

    if (!this.state) {
      const recent = this.history.slice(-this.enterWindow);
      const trueCount = recent.reduce((acc, item) => acc + (item ? 1 : 0), 0);
      if (trueCount >= this.enterCount) {
        this.state = true;
        // Clear pre-transition samples so exit evaluation starts cleanly from the entered state.
        this.history = [];
      }
    } else {
      const recent = this.history.slice(-this.exitWindow);
      const falseCount = recent.reduce((acc, item) => acc + (item ? 0 : 1), 0);
      if (falseCount >= this.exitCount) {
        this.state = false;
        this.history = [];
      }
    }

    return this.state;
  }

  public getState(): boolean {
    return this.state;
  }

  public reset(initialState = false): void {
    this.state = initialState;
    this.history = [];
  }
}

function isHeadAnchorVisible(lm: NormalizedLandmarkLike | undefined, minVisibility = 0.25): lm is NormalizedLandmarkLike {
  if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) {
    return false;
  }
  const vis = lm.visibility ?? 0.8;
  return vis >= minVisibility && lm.x >= -0.05 && lm.x <= 1.05 && lm.y >= -0.05 && lm.y <= 1.05;
}

/**
 * Computes a stabilized (hysteresis-locked) square Face ROI in full-resolution video pixel
 * coordinates from Pose landmarks within the active 1x or 2x crop bounds.
 * Returns `null` when Pose landmarks lack head/face anchors so the caller falls back to `inferenceCanvas`.
 */
export function computeStabilizedFaceRoi(
  poseLandmarks: NormalizedLandmarkLike[] | null,
  bounds: FaceRoiBounds,
  previousRoi?: FaceRoiRect | null
): FaceRoiRect | null {
  if (!poseLandmarks || poseLandmarks.length === 0) {
    return null;
  }
  const { cropX, cropY, cropW, cropH } = bounds;
  if (
    !Number.isFinite(cropX) ||
    !Number.isFinite(cropY) ||
    !Number.isFinite(cropW) ||
    !Number.isFinite(cropH) ||
    cropW < 16 ||
    cropH < 16
  ) {
    return null;
  }

  const nose = poseLandmarks[MP_POSE.NOSE];
  const leftEye = poseLandmarks[MP_POSE.LEFT_EYE];
  const rightEye = poseLandmarks[MP_POSE.RIGHT_EYE];
  const leftEar = poseLandmarks[MP_POSE.LEFT_EAR];
  const rightEar = poseLandmarks[MP_POSE.RIGHT_EAR];
  const leftShoulder = poseLandmarks[MP_POSE.LEFT_SHOULDER];
  const rightShoulder = poseLandmarks[MP_POSE.RIGHT_SHOULDER];

  const hasNose = isHeadAnchorVisible(nose);
  const hasLeftEye = isHeadAnchorVisible(leftEye);
  const hasRightEye = isHeadAnchorVisible(rightEye);
  const hasLeftEar = isHeadAnchorVisible(leftEar);
  const hasRightEar = isHeadAnchorVisible(rightEar);
  const hasBothShoulders =
    isHeadAnchorVisible(leftShoulder) && isHeadAnchorVisible(rightShoulder);

  const hasFaceAnchor = hasNose || hasLeftEye || hasRightEye || hasLeftEar || hasRightEar;
  if (!hasFaceAnchor) {
    return null;
  }

  const eyeSpanPx =
    hasLeftEye && hasRightEye
      ? Math.hypot((leftEye.x - rightEye.x) * cropW, (leftEye.y - rightEye.y) * cropH)
      : 0;
  const earSpanPx =
    hasLeftEar && hasRightEar
      ? Math.hypot((leftEar.x - rightEar.x) * cropW, (leftEar.y - rightEar.y) * cropH)
      : 0;
  const shoulderSpanPx = hasBothShoulders
    ? Math.hypot(
        (leftShoulder.x - rightShoulder.x) * cropW,
        (leftShoulder.y - rightShoulder.y) * cropH
      )
    : 0;

  const rawSize = Math.max(eyeSpanPx * 5.2, earSpanPx * 2.5, shoulderSpanPx * 0.65);
  if (!(rawSize > 0)) {
    return null;
  }

  const maxDim = Math.min(cropW, cropH);
  const minDim = Math.min(FACE_ROI_MIN_SIZE, maxDim);
  const size = Math.round(clamp(rawSize, minDim, maxDim));

  const eyeMid =
    hasLeftEye && hasRightEye
      ? { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 }
      : hasLeftEye
        ? { x: leftEye.x, y: leftEye.y }
        : hasRightEye
          ? { x: rightEye.x, y: rightEye.y }
          : null;

  const earMid =
    hasLeftEar && hasRightEar
      ? { x: (leftEar.x + rightEar.x) / 2, y: (leftEar.y + rightEar.y) / 2 }
      : hasLeftEar
        ? { x: leftEar.x, y: leftEar.y }
        : hasRightEar
          ? { x: rightEar.x, y: rightEar.y }
          : null;

  let normCx: number;
  let normCy: number;
  if (hasNose && eyeMid) {
    normCx = eyeMid.x * 0.5 + nose.x * 0.5;
    normCy = eyeMid.y * 0.5 + nose.y * 0.5;
  } else if (hasNose && earMid) {
    normCx = nose.x * 0.6 + earMid.x * 0.4;
    normCy = nose.y * 0.6 + earMid.y * 0.4;
  } else if (hasNose) {
    normCx = nose.x;
    normCy = nose.y;
  } else if (eyeMid) {
    normCx = eyeMid.x;
    normCy = eyeMid.y;
  } else if (earMid) {
    normCx = earMid.x;
    normCy = earMid.y;
  } else {
    return null;
  }

  const rawCx = cropX + clamp(normCx, 0, 1) * cropW;
  const rawCy = cropY + clamp(normCy, 0, 1) * cropH;

  const sx = Math.round(clamp(rawCx - size / 2, cropX, cropX + cropW - size));
  const sy = Math.round(clamp(rawCy - size / 2, cropY, cropY + cropH - size));
  const cx = sx + size / 2;
  const cy = sy + size / 2;

  if (
    previousRoi &&
    Number.isFinite(previousRoi.sx) &&
    Number.isFinite(previousRoi.sy) &&
    Number.isFinite(previousRoi.size) &&
    previousRoi.size > 0 &&
    previousRoi.sx >= cropX &&
    previousRoi.sy >= cropY &&
    previousRoi.sx + previousRoi.size <= cropX + cropW &&
    previousRoi.sy + previousRoi.size <= cropY + cropH
  ) {
    const centerShiftX = Math.abs(cx - previousRoi.cx);
    const centerShiftY = Math.abs(cy - previousRoi.cy);
    const sizeShiftRatio = Math.abs(size - previousRoi.size) / previousRoi.size;

    const exceedsHysteresis =
      centerShiftX > FACE_ROI_CENTER_HYSTERESIS_RATIO * previousRoi.size ||
      centerShiftY > FACE_ROI_CENTER_HYSTERESIS_RATIO * previousRoi.size ||
      sizeShiftRatio > FACE_ROI_SIZE_HYSTERESIS_RATIO;

    if (!exceedsHysteresis) {
      return previousRoi;
    }
  }

  return { sx, sy, size, cx, cy };
}

/**
 * Extracts 3D head Euler angles `{ yawDeg, pitchDeg, rollDeg }` from a 4×4 transformation matrix.
 *
 * MediaPipe Tasks Vision `FaceLandmarkerResult.facialTransformationMatrixes[0]` stores its
 * `Matrix.data` 16-element array in **column-major** order (`m[col * 4 + row]`), mapping the
 * canonical 3D face model into metric camera space (`+X` right, `+Y` up, `+Z` toward viewer):
 *   R = [ [m[0], m[4], m[8]],
 *         [m[1], m[5], m[9]],
 *         [m[2], m[6], m[10]] ]
 *
 * Uses intrinsic `YXZ` rotation decomposition (`R = Ry(yaw) * Rx(pitch) * Rz(roll)`):
 * - `+yawDeg`: turning head toward `+X` / around `+Y`
 * - `+pitchDeg`: nodding around `+X`
 * - `+rollDeg`: tilting ear-to-shoulder around `+Z`
 */
export function extractHeadPoseFromMatrix4(
  matrixOrData: Matrix4Like | ArrayLike<number> | null | undefined,
  options?: { layout?: 'column-major' | 'row-major' }
): HeadPoseEuler | null {
  if (!matrixOrData) {
    return null;
  }

  const data: ArrayLike<number> =
    'data' in matrixOrData ? matrixOrData.data : matrixOrData;

  if (!data || data.length < 16) {
    return null;
  }

  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(data[i])) {
      return null;
    }
  }

  const layout = options?.layout ?? 'column-major';
  let r00: number;
  let r01: number;
  let r02: number;
  let r10: number;
  let r11: number;
  let r12: number;
  let r20: number;
  let r21: number;
  let r22: number;

  if (layout === 'column-major') {
    r00 = data[0];
    r10 = data[1];
    r20 = data[2];
    r01 = data[4];
    r11 = data[5];
    r21 = data[6];
    r02 = data[8];
    r12 = data[9];
    r22 = data[10];
  } else {
    r00 = data[0];
    r01 = data[1];
    r02 = data[2];
    r10 = data[4];
    r11 = data[5];
    r12 = data[6];
    r20 = data[8];
    r21 = data[9];
    r22 = data[10];
  }

  // Normalize columns so uniform scale in the transform matrix does not distort Euler angles
  const col0Norm = Math.hypot(r00, r10, r20);
  const col1Norm = Math.hypot(r01, r11, r21);
  const col2Norm = Math.hypot(r02, r12, r22);
  if (col0Norm < 1e-6 || col1Norm < 1e-6 || col2Norm < 1e-6) {
    return null;
  }

  r00 /= col0Norm;
  r10 /= col0Norm;
  r20 /= col0Norm;
  r11 /= col1Norm;
  r02 /= col2Norm;
  r12 /= col2Norm;
  r22 /= col2Norm;

  const pitchRad = Math.asin(clamp(-r12, -1, 1));
  const cosPitch = Math.cos(pitchRad);

  let yawRad: number;
  let rollRad: number;
  if (Math.abs(cosPitch) > 1e-6) {
    yawRad = Math.atan2(r02, r22);
    rollRad = Math.atan2(r10, r11);
  } else {
    yawRad = Math.atan2(-r20, r00);
    rollRad = 0;
  }

  const radToDeg = 180 / Math.PI;
  return {
    yawDeg: normalizeZero(yawRad * radToDeg),
    pitchDeg: normalizeZero(pitchRad * radToDeg),
    rollDeg: normalizeZero(rollRad * radToDeg),
  };
}

/**
 * Samples resting neutral-face blendshape averages during Stage 1 / Step 1 (`Mark & Frame`)
 * while the face is visible and calm (`mouthSmile < 0.35 && jawOpen < 0.30`), so individual
 * facial morphology does not trigger false-negative expression penalties.
 */
export class NeutralBaselineSampler {
  private readonly maxSamples: number;
  private sampleCount = 0;
  private readonly sums = new Map<string, number>();

  constructor(options?: { maxSamples?: number }) {
    this.maxSamples = Math.max(1, Math.floor(options?.maxSamples ?? 120));
  }

  public addSample(
    blendshapes: BlendshapeCategoryLike[] | null,
    options?: { isFaceVisible?: boolean }
  ): boolean {
    if (!blendshapes || blendshapes.length === 0 || options?.isFaceVisible === false) {
      return false;
    }
    if (this.sampleCount >= this.maxSamples) {
      return false;
    }

    let smileLeft = 0;
    let smileRight = 0;
    let jawOpen = 0;
    const values = new Map<string, number>();

    for (const cat of blendshapes) {
      if (!Number.isFinite(cat.score)) continue;
      if (cat.categoryName === 'mouthSmileLeft') smileLeft = cat.score;
      if (cat.categoryName === 'mouthSmileRight') smileRight = cat.score;
      if (cat.categoryName === 'jawOpen') jawOpen = cat.score;
      if (NEUTRAL_BASELINE_CATEGORY_SET.has(cat.categoryName)) {
        values.set(cat.categoryName, clamp(cat.score, 0, 1));
      }
    }

    const mouthSmile = Math.max(smileLeft, smileRight);
    if (mouthSmile >= NEUTRAL_BASELINE_MAX_SMILE || jawOpen >= NEUTRAL_BASELINE_MAX_JAW_OPEN) {
      return false;
    }

    this.sampleCount += 1;
    for (const category of NEUTRAL_BASELINE_CATEGORIES) {
      const nextVal = values.get(category) ?? 0;
      this.sums.set(category, (this.sums.get(category) ?? 0) + nextVal);
    }
    return true;
  }

  public getSampleCount(): number {
    return this.sampleCount;
  }

  public hasBaseline(minSamples = 1): boolean {
    return this.sampleCount >= minSamples;
  }

  public getBaselineOffsets(): Record<string, number> {
    if (this.sampleCount === 0) {
      return {};
    }
    const offsets: Record<string, number> = {};
    for (const category of NEUTRAL_BASELINE_CATEGORIES) {
      const sum = this.sums.get(category) ?? 0;
      offsets[category] = sum / this.sampleCount;
    }
    return offsets;
  }

  public compensateBlendshapes<T extends BlendshapeCategoryLike>(
    categories: T[] | null,
    maxComp = DEFAULT_MAX_BASELINE_COMPENSATION
  ): T[] | null {
    if (!categories) {
      return null;
    }
    if (this.sampleCount === 0) {
      return categories.map((cat) => ({ ...cat }));
    }

    const clampedMaxComp = Math.max(0, maxComp);
    return categories.map((cat) => {
      const safeScore = Number.isFinite(cat.score) ? cat.score : 0;
      const sum = this.sums.get(cat.categoryName);
      if (sum === undefined) {
        return { ...cat, score: safeScore };
      }
      const meanOffset = sum / this.sampleCount;
      const compensation = Math.min(clampedMaxComp, Math.max(0, meanOffset));
      return {
        ...cat,
        score: Math.max(0, safeScore - compensation),
      };
    });
  }

  public reset(): void {
    this.sampleCount = 0;
    this.sums.clear();
  }
}
