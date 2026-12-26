import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import type {
  AspectRatioKey,
  ExposureStatus,
  GazeKind,
  HandAnchorTarget,
  HeadPoseEuler,
  JointAngleTarget,
  JointEvaluation,
  Point2D,
  PoseOrientation,
  PoseSkeletonTemplate,
  PoseStep,
  PrintAspectRatioKey,
  ShotDirective,
  VisionTelemetry,
} from '@/src/types/shoot';

export interface NormalizedLandmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface BlendshapeCategory {
  categoryName: string;
  score: number;
}

// MediaPipe PoseLandmarker indices
const MP = {
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
} as const;

export function effectiveOrientation(shot: ShotDirective): PoseOrientation {
  return shot.postureOrientation ?? (shot.camera.framingMode === 'seated' ? 'seated' : 'standing');
}

const NON_EXPRESSION_GATED_GAZES = new Set<GazeKind>([
  'face_hidden',
  'eyes_down_closed',
  'detail_crop',
  'over_shoulder_away',
  'away',
]);

export function isExpressionGatedShot(shot: ShotDirective): boolean {
  if (
    shot.requireExpressionLock === false ||
    shot.faceless === true ||
    shot.facelessMode === 'native_faceless' ||
    (shot.gaze !== undefined && NON_EXPRESSION_GATED_GAZES.has(shot.gaze))
  ) {
    return false;
  }
  return true;
}

export function isSkeletonGatedShot(shot: ShotDirective): boolean {
  return shot.requireSkeletonLock !== false;
}

export const EXPRESSION_LOCK_THRESHOLD = 75;
export const TILT_GATE_TOLERANCE_DEG = 10;
export const TILT_EXIT_TOLERANCE_DEG = 6;
export const TILT_DIRECTION_LOCK_MS = 1200;
export const TILT_SETTLE_JUMP_DEG = 25;
export const TILT_SETTLE_WINDOW_MS = 300;
export const TILT_SETTLE_SUPPRESS_MS = 1500;
export const TILT_VOICE_MAX_SPOKEN = 2;
export const TILT_VOICE_BACKOFF_MS = 25_000;
export const THREE_QUARTER_MIN_SHOULDER_DZ = 0.08;
export const THREE_QUARTER_MAX_COMPRESSION = 0.9;
export const PORTRAIT_VIEWPORT_MISMATCH_ASPECT = 1.15;
export const BRIGHT_GLARE_BLOCK_LUM = 225;
export const READY_PROMPT_CLIP = "Raise your hand when you're ready.";

export interface CueVoiceBudget {
  spokenCount: number;
  nextAllowedAtMs: number;
}

export function createCueVoiceBudget(): CueVoiceBudget {
  return {
    spokenCount: 0,
    nextAllowedAtMs: 0,
  };
}

export function consumeCueVoiceBudget(
  budget: CueVoiceBudget,
  nowMs: number,
  options: { maxSpoken: number; backoffMs: number }
): { allowed: boolean; budget: CueVoiceBudget } {
  const allowed =
    budget.spokenCount < options.maxSpoken && nowMs >= budget.nextAllowedAtMs;
  if (!allowed) {
    return { allowed: false, budget };
  }
  return {
    allowed: true,
    budget: {
      spokenCount: budget.spokenCount + 1,
      nextAllowedAtMs: nowMs + options.backoffMs,
    },
  };
}

export function resolveTiltCoaching(
  tiltCue: string | null,
  readyUnlocked: boolean
): { blockingTiltIssue: string | null; advisoryTiltIssue: string | null } {
  return {
    blockingTiltIssue: readyUnlocked ? null : tiltCue,
    advisoryTiltIssue: tiltCue,
  };
}

export function isTorsoTurnedBackwards(
  rawLm: NormalizedLandmark[],
  shot: ShotDirective
): boolean {
  return (
    effectiveOrientation(shot) !== 'prone_reclining' &&
    rawLm[MP.LEFT_SHOULDER].x < rawLm[MP.RIGHT_SHOULDER].x - 0.02
  );
}

export function areFaceLandmarksOccluded(rawLm: NormalizedLandmark[]): boolean {
  return (
    landmarkVisibility(rawLm[MP.NOSE]) < 0.4 &&
    landmarkVisibility(rawLm[MP.LEFT_EYE]) < 0.4 &&
    landmarkVisibility(rawLm[MP.RIGHT_EYE]) < 0.4
  );
}

export type TiltDirection = 'up' | 'down';

export const TILT_CUE_BY_DIRECTION: Readonly<Record<TiltDirection, string>> = {
  down: 'Tilt phone slightly down to level',
  up: 'Tilt phone slightly up to level',
};

export const TILT_ARROW_BY_DIRECTION: Readonly<Record<TiltDirection, string>> = {
  down: '↓',
  up: '↑',
};

export function resolveTiltDirection(
  deviceTiltDeg: number,
  targetDeg: number
): TiltDirection | null {
  if (!Number.isFinite(deviceTiltDeg) || !Number.isFinite(targetDeg)) {
    return null;
  }
  const diff = deviceTiltDeg - targetDeg;
  if (diff > 0) return 'down';
  if (diff < 0) return 'up';
  return null;
}

export function tiltDirectionFromCue(
  cue: string | null | undefined
): TiltDirection | null {
  if (!cue) return null;
  if (cue === TILT_CUE_BY_DIRECTION.down) return 'down';
  if (cue === TILT_CUE_BY_DIRECTION.up) return 'up';
  return null;
}

export interface TiltStabilizerState {
  activeCue: string | null;
  activeDir: TiltDirection | null;
  oppositeDirSinceMs: number | null;
  lastSampleDeg: number | null;
  lastSampleMs: number | null;
  suppressUntilMs: number;
}

export function createTiltStabilizerState(): TiltStabilizerState {
  return {
    activeCue: null,
    activeDir: null,
    oppositeDirSinceMs: null,
    lastSampleDeg: null,
    lastSampleMs: null,
    suppressUntilMs: 0,
  };
}

export function stabilizeTiltCue(
  prev: TiltStabilizerState | null | undefined,
  deviceTiltDeg: number,
  targetDeg: number,
  nowMs: number
): TiltStabilizerState {
  const base = prev ?? createTiltStabilizerState();
  if (!Number.isFinite(deviceTiltDeg) || !Number.isFinite(targetDeg)) {
    return base;
  }

  let suppressUntilMs = base.suppressUntilMs;
  if (
    base.lastSampleDeg !== null &&
    base.lastSampleMs !== null &&
    nowMs - base.lastSampleMs <= TILT_SETTLE_WINDOW_MS &&
    Math.abs(deviceTiltDeg - base.lastSampleDeg) > TILT_SETTLE_JUMP_DEG
  ) {
    suppressUntilMs = Math.max(suppressUntilMs, nowMs + TILT_SETTLE_SUPPRESS_MS);
  }

  const lastSampleDeg = deviceTiltDeg;
  const lastSampleMs = nowMs;

  if (nowMs < suppressUntilMs) {
    return {
      activeCue: null,
      activeDir: null,
      oppositeDirSinceMs: null,
      lastSampleDeg,
      lastSampleMs,
      suppressUntilMs,
    };
  }

  const diff = deviceTiltDeg - targetDeg;
  const absDiff = Math.abs(diff);
  const rawDir = resolveTiltDirection(deviceTiltDeg, targetDeg);
  const dirToCue = (dir: TiltDirection): string => TILT_CUE_BY_DIRECTION[dir];

  if (base.activeDir === null) {
    if (absDiff > TILT_GATE_TOLERANCE_DEG && rawDir !== null) {
      return {
        activeCue: dirToCue(rawDir),
        activeDir: rawDir,
        oppositeDirSinceMs: null,
        lastSampleDeg,
        lastSampleMs,
        suppressUntilMs,
      };
    }
    return {
      activeCue: null,
      activeDir: null,
      oppositeDirSinceMs: null,
      lastSampleDeg,
      lastSampleMs,
      suppressUntilMs,
    };
  }

  if (absDiff < TILT_EXIT_TOLERANCE_DEG) {
    return {
      activeCue: null,
      activeDir: null,
      oppositeDirSinceMs: null,
      lastSampleDeg,
      lastSampleMs,
      suppressUntilMs,
    };
  }

  if (rawDir !== null && rawDir !== base.activeDir) {
    const oppSince = base.oppositeDirSinceMs ?? nowMs;
    if (nowMs - oppSince >= TILT_DIRECTION_LOCK_MS) {
      return {
        activeCue: dirToCue(rawDir),
        activeDir: rawDir,
        oppositeDirSinceMs: null,
        lastSampleDeg,
        lastSampleMs,
        suppressUntilMs,
      };
    }
    return {
      activeCue: dirToCue(base.activeDir),
      activeDir: base.activeDir,
      oppositeDirSinceMs: oppSince,
      lastSampleDeg,
      lastSampleMs,
      suppressUntilMs,
    };
  }

  return {
    activeCue: dirToCue(base.activeDir),
    activeDir: base.activeDir,
    oppositeDirSinceMs: null,
    lastSampleDeg,
    lastSampleMs,
    suppressUntilMs,
  };
}

export interface SoftAcceptedGates {
  joints: Set<JointAngleTarget['id']>;
  expression: boolean;
}

export function resolveSoftAcceptedGates(
  shot: ShotDirective,
  softAcceptedStepIds?: string[] | null
): SoftAcceptedGates {
  const joints = new Set<JointAngleTarget['id']>();
  let expression = false;
  if (!softAcceptedStepIds || softAcceptedStepIds.length === 0) {
    return { joints, expression };
  }
  const acceptedSet = new Set(softAcceptedStepIds);
  const steps = derivePoseStepsForShot(shot);
  for (const step of steps) {
    if (!acceptedSet.has(step.id)) continue;
    for (const jointId of step.condition.jointIds ?? []) {
      joints.add(jointId);
    }
    if (step.condition.kind === 'expression_lock' || step.category === 'breath_expression') {
      expression = true;
    }
  }
  return { joints, expression };
}

export function canAutoShutterLock(
  shot: ShotDirective,
  telemetry: Pick<VisionTelemetry, 'isBodyVisible' | 'postureScore' | 'expressionScore'> &
    Partial<
      Pick<
        VisionTelemetry,
        | 'framingIssue'
        | 'tiltIssue'
        | 'orientationMismatch'
        | 'joints'
        | 'exposureStatus'
        | 'ambientLuminance'
        | 'softAcceptedStepIds'
        | 'isFaceVisible'
      >
    >
): boolean {
  const skelGated = isSkeletonGatedShot(shot);
  const exprGated = isExpressionGatedShot(shot);
  if (!skelGated && !exprGated) {
    return false;
  }
  if (
    telemetry.exposureStatus === 'low-light' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance < 30
  ) {
    return false;
  }
  if (
    telemetry.exposureStatus === 'bright' &&
    (typeof telemetry.ambientLuminance !== 'number' ||
      telemetry.ambientLuminance >= BRIGHT_GLARE_BLOCK_LUM)
  ) {
    return false;
  }
  if (telemetry.orientationMismatch) {
    return false;
  }
  if (telemetry.tiltIssue) {
    return false;
  }
  const softGates = resolveSoftAcceptedGates(shot, telemetry.softAcceptedStepIds);

  if (skelGated) {
    if (!telemetry.isBodyVisible) {
      return false;
    }
    if (telemetry.framingIssue) {
      return false;
    }
    if (Array.isArray(telemetry.joints) && telemetry.joints.length > 0) {
      for (const joint of telemetry.joints) {
        if (softGates.joints.has(joint.id)) continue;
        if (joint.visible === false || !Number.isFinite(joint.score) || joint.score < 55) {
          return false;
        }
      }

      if (softGates.joints.size > 0) {
        const targetWeightMap = new Map<JointAngleTarget['id'], number>();
        for (const t of shot.jointTargets) {
          targetWeightMap.set(t.id, t.weight);
        }
        let weightedSum = 0;
        let totalWeight = 0;
        for (const joint of telemetry.joints) {
          const weight = targetWeightMap.get(joint.id) ?? 1;
          const rawScore = Number.isFinite(joint.score) ? joint.score : 0;
          const effScore = softGates.joints.has(joint.id) ? Math.max(80, rawScore) : rawScore;
          weightedSum += effScore * weight;
          totalWeight += weight;
        }
        const effectivePostureScore =
          totalWeight > 0 ? Math.round(weightedSum / totalWeight) : telemetry.postureScore;
        if (!Number.isFinite(effectivePostureScore) || effectivePostureScore < 78) {
          return false;
        }
      } else if (!Number.isFinite(telemetry.postureScore) || telemetry.postureScore < 78) {
        return false;
      }
    } else if (!Number.isFinite(telemetry.postureScore) || telemetry.postureScore < 78) {
      return false;
    }
  }
  if (exprGated && !softGates.expression) {
    if (telemetry.isFaceVisible === false) {
      return false;
    }
    if (
      !Number.isFinite(telemetry.expressionScore) ||
      telemetry.expressionScore < EXPRESSION_LOCK_THRESHOLD
    ) {
      return false;
    }
  }
  return true;
}

const PRINT_ASPECT_RATIOS: ReadonlySet<string> = new Set<PrintAspectRatioKey>([
  '1:1',
  '4:5',
  '5:4',
  '3:4',
  '4:3',
  '2:3',
  '3:2',
]);

export function normalizePrintAspectRatio(raw?: string | null): PrintAspectRatioKey {
  const trimmed = raw?.trim();
  if (!trimmed) return '3:4';
  if (trimmed === '16:9') return '3:2';
  if (trimmed === '9:16') return '2:3';
  if (PRINT_ASPECT_RATIOS.has(trimmed)) {
    return trimmed as PrintAspectRatioKey;
  }
  return '3:4';
}

export function getAspectRatioNumeric(key: AspectRatioKey): number {
  switch (key) {
    case '1:1':
      return 1;
    case '4:5':
      return 4 / 5;
    case '5:4':
      return 5 / 4;
    case '3:4':
      return 3 / 4;
    case '4:3':
      return 4 / 3;
    case '2:3':
      return 2 / 3;
    case '3:2':
      return 3 / 2;
    case '9:16':
      return 9 / 16;
    default:
      return 3 / 4;
  }
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function computeCropRect(
  containerWidth: number,
  containerHeight: number,
  aspectRatio: AspectRatioKey
): CropRect {
  const targetRatio = getAspectRatioNumeric(aspectRatio);
  const currentRatio = containerWidth / containerHeight;

  let width: number;
  let height: number;

  if (currentRatio > targetRatio) {
    height = containerHeight * 0.92;
    width = height * targetRatio;
  } else {
    width = containerWidth * 0.92;
    height = width / targetRatio;
  }

  return {
    x: (containerWidth - width) / 2,
    y: (containerHeight - height) / 2,
    width,
    height,
  };
}

function finiteZ(landmark: NormalizedLandmark): number {
  return typeof landmark.z === 'number' && Number.isFinite(landmark.z) ? landmark.z : 0;
}

function angleBetweenThreePoints(
  a: NormalizedLandmark,
  b: NormalizedLandmark,
  c: NormalizedLandmark,
  use3D = false
): number {
  const baX = a.x - b.x;
  const baY = a.y - b.y;
  const baZ = use3D ? finiteZ(a) - finiteZ(b) : 0;
  const bcX = c.x - b.x;
  const bcY = c.y - b.y;
  const bcZ = use3D ? finiteZ(c) - finiteZ(b) : 0;
  const dot = baX * bcX + baY * bcY + baZ * bcZ;
  const magBA = Math.hypot(baX, baY, baZ);
  const magBC = Math.hypot(bcX, bcY, bcZ);
  if (magBA < 1e-5 || magBC < 1e-5) return 0;
  const cos = Math.max(-1, Math.min(1, dot / (magBA * magBC)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function lineTiltDeg(a: Point2D, b: Point2D): number {
  return (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
}

/**
 * Measures anatomical left-vs-right tilt in [-90, 90] degrees:
 * positive when the subject's left landmark is lower on screen (left.y > right.y),
 * negative when the subject's right landmark is lower (right.y > left.y),
 * invariant to frontal vs back-view orientation (where left.x < right.x).
 * When use3D is true (prone_reclining), includes finite depth dz in the horizontal span
 * so side-profile / foreshortened poses do not inflate 2D tilt angles.
 */
function anatomicalTiltDeg(
  left: NormalizedLandmark,
  right: NormalizedLandmark,
  use3D = false
): number {
  const dx = left.x - right.x;
  const dy = left.y - right.y;
  const dz = use3D ? finiteZ(left) - finiteZ(right) : 0;
  return (Math.atan2(dy, Math.hypot(dx, dz, 1e-5)) * 180) / Math.PI;
}

function landmarkVisibility(landmark: NormalizedLandmark | undefined): number {
  return landmark ? (landmark.visibility ?? 0.8) : 0;
}

function isLandmarkInFrame(
  landmark: NormalizedLandmark | undefined,
  minVisibility: number,
  maxY = 1.02
): boolean {
  if (!landmark) return false;
  return (
    landmarkVisibility(landmark) >= minVisibility &&
    landmark.x >= -0.02 &&
    landmark.x <= 1.02 &&
    landmark.y >= -0.02 &&
    landmark.y <= maxY
  );
}

export function selectCueVariation(
  primary: string,
  alternatives: string[] | undefined,
  repeatCount: number
): string {
  const pool = [primary, ...(alternatives ?? [])].filter((item) => item.trim().length > 0);
  if (pool.length === 0) return primary;
  const idx = Math.max(0, Math.floor(repeatCount)) % pool.length;
  return pool[idx];
}

/**
 * Returns true when either wrist is visibly raised overhead (above nose height, or above the
 * highest shoulder when facing away) so hands-free users can signal "I'm ready" without
 * touching the screen. Uses relaxed visibility (>= 0.35) and a high-elbow overhead fallback
 * when the wrist clips off the top edge of the frame. Collarbone/chin poses remain false.
 */
export function isReadyGestureRaised(landmarks: NormalizedLandmark[] | null): boolean {
  if (!landmarks) return false;
  const inReadyBounds = (lm: NormalizedLandmark | undefined): lm is NormalizedLandmark =>
    !!lm && lm.x >= -0.05 && lm.x <= 1.05 && lm.y >= -0.05 && lm.y <= 1.05;

  const nose = landmarks[MP.NOSE];
  const noseVisible = inReadyBounds(nose) && landmarkVisibility(nose) >= 0.35;
  const ls = landmarks[MP.LEFT_SHOULDER];
  const rs = landmarks[MP.RIGHT_SHOULDER];
  const shoulderYs: number[] = [];
  if (ls && landmarkVisibility(ls) >= 0.35) shoulderYs.push(ls.y);
  if (rs && landmarkVisibility(rs) >= 0.35) shoulderYs.push(rs.y);
  const highestShoulderY = shoulderYs.length > 0 ? Math.min(...shoulderYs) : null;

  const sides: Array<[number, number]> = [
    [MP.LEFT_WRIST, MP.LEFT_ELBOW],
    [MP.RIGHT_WRIST, MP.RIGHT_ELBOW],
  ];

  for (const [wristIdx, elbowIdx] of sides) {
    const wrist = landmarks[wristIdx];
    const wristVis = landmarkVisibility(wrist);
    if (wrist && wristVis >= 0.35 && inReadyBounds(wrist)) {
      if (
        (noseVisible && nose && wrist.y <= nose.y + 0.05) ||
        (highestShoulderY !== null && wrist.y <= highestShoulderY - 0.08)
      ) {
        return true;
      }
    }

    // High-elbow overhead fallback when wrist clips off top edge or drops in visibility
    const wristClippedOrLowVis = !wrist || wrist.y < 0.06 || wristVis < 0.35 || !inReadyBounds(wrist);
    if (wristClippedOrLowVis) {
      const elbow = landmarks[elbowIdx];
      if (elbow && landmarkVisibility(elbow) >= 0.35 && inReadyBounds(elbow)) {
        if (
          (noseVisible && nose && elbow.y <= nose.y + 0.08) ||
          (highestShoulderY !== null && elbow.y <= highestShoulderY - 0.04)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function evaluateExpressionScore(
  shot: ShotDirective,
  faceBlendshapes: BlendshapeCategory[] | null,
  cueRepeatCounts?: { key: string; count: number } | null,
  toleranceMultiplier = 1,
  restingBaseline?: Record<string, number> | null
): {
  expressionScore: number;
  expressionCue: string;
  expressionCueKey: string | null;
  isFaceVisible: boolean;
  expressionSuspended: boolean;
} {
  const exprProfile = EXPRESSION_PROFILES[shot.expressionId];
  const exprGated = isExpressionGatedShot(shot);
  const isFaceVisible = !!faceBlendshapes && faceBlendshapes.length > 0;
  const effMult =
    typeof toleranceMultiplier === 'number' && Number.isFinite(toleranceMultiplier) && toleranceMultiplier > 0
      ? toleranceMultiplier
      : 1;

  const nonGatedCue = shot.allowLipsCrop
    ? 'Faceless framing ready (lips crop)'
    : shot.gaze === 'face_hidden'
      ? 'Back-view / face-hidden pose'
      : shot.gaze === 'detail_crop'
        ? 'Detail framing — expression optional'
        : shot.gaze === 'eyes_down_closed' || shot.gaze === 'over_shoulder_away'
          ? 'Off-camera gaze — expression optional'
          : 'Expression gating optional';

  if (isFaceVisible && faceBlendshapes) {
    const lookup = new Map<string, number>();
    for (const c of faceBlendshapes) {
      lookup.set(c.categoryName, c.score);
    }

    let exprWeightTotal = 0;
    let exprWeightedScore = 0;
    let worstExprDelta = 0;
    let worstExprCue: string | null = null;
    let worstExprKey: string | null = null;

    for (const rule of exprProfile.rules) {
      const rawVal = lookup.get(rule.category) ?? 0;
      const rawBaseline = restingBaseline?.[rule.category];
      const baselineOffset =
        typeof rawBaseline === 'number' && Number.isFinite(rawBaseline)
          ? Math.max(0, Math.min(0.12, rawBaseline))
          : 0;
      const adjustedHighVal = Math.max(0, rawVal - baselineOffset);
      const min = rule.min ?? 0;
      const max = rule.max ?? 1;
      let ruleScore = 100;

      if (rawVal < min) {
        const delta = (min - rawVal) / effMult;
        ruleScore = Math.max(25, Math.round(100 - delta * 170));
        if (delta > worstExprDelta) {
          worstExprDelta = delta;
          worstExprKey = `expr:${rule.category}:low`;
          const repeatCount = cueRepeatCounts?.key === worstExprKey ? cueRepeatCounts.count : 0;
          worstExprCue = selectCueVariation(rule.cueLow, rule.altCuesLow, repeatCount);
        }
      } else if (adjustedHighVal > max) {
        const delta = (adjustedHighVal - max) / effMult;
        ruleScore = Math.max(25, Math.round(100 - delta * 170));
        if (delta > worstExprDelta) {
          worstExprDelta = delta;
          worstExprKey = `expr:${rule.category}:high`;
          const repeatCount = cueRepeatCounts?.key === worstExprKey ? cueRepeatCounts.count : 0;
          worstExprCue = selectCueVariation(rule.cueHigh, rule.altCuesHigh, repeatCount);
        }
      }

      exprWeightedScore += ruleScore * rule.weight;
      exprWeightTotal += rule.weight;
    }

    const computedScore = exprWeightTotal > 0 ? Math.round(exprWeightedScore / exprWeightTotal) : 80;

    if (!exprGated) {
      return {
        expressionScore: Math.max(85, computedScore),
        expressionCue: nonGatedCue,
        expressionCueKey: null,
        isFaceVisible: true,
        expressionSuspended: false,
      };
    }

    return {
      expressionScore: computedScore,
      expressionCue:
        computedScore >= EXPRESSION_LOCK_THRESHOLD
          ? `${exprProfile.shortLabel} locked`
          : worstExprCue || exprProfile.moodNote,
      expressionCueKey: computedScore >= EXPRESSION_LOCK_THRESHOLD ? null : worstExprKey,
      isFaceVisible: true,
      expressionSuspended: false,
    };
  }

  if (!exprGated) {
    return {
      expressionScore: 100,
      expressionCue: nonGatedCue,
      expressionCueKey: null,
      isFaceVisible: false,
      expressionSuspended: false,
    };
  }

  return {
    expressionScore: 0,
    expressionCue: 'Bring your face clearly into the light',
    expressionCueKey: 'expr:no-face',
    isFaceVisible: false,
    expressionSuspended: true,
  };
}

function scoreRange(measured: number, target: number, tolerance: number): number {
  const safeTolerance = Math.max(1e-3, tolerance);
  const diff = Math.abs(measured - target);
  if (diff <= safeTolerance * 0.45) return 100;
  if (diff >= safeTolerance * 2.4) return 20;
  const ratio = (diff - safeTolerance * 0.45) / (safeTolerance * 1.95);
  return Math.round(Math.max(20, Math.min(100, 100 - ratio * 80)));
}

export interface EvaluatePoseOptions {
  deviceTiltDeg?: number;
  hasTiltSample?: boolean;
  cueRepeatCounts?: { key: string; count: number } | null;
  toleranceMultiplier?: number;
  headPoseEuler?: HeadPoseEuler | null;
  restingBaseline?: Record<string, number> | null;
  softAcceptedStepIds?: string[];
  allowMirror?: boolean;
  frameAspect?: number;
  viewportAspect?: number;
}

function evaluateExposureAdvisory(exposure: {
  status: ExposureStatus;
  luminance: number;
}): string | null {
  if (exposure.status === 'low-light' && exposure.luminance < 30) {
    return 'Too dark — move closer to a window or turn on a light';
  }
  if (exposure.status === 'low-light') {
    return 'Low light — hold steady or step closer to a window';
  }
  if (exposure.status === 'backlit') {
    return 'Backlit — turn 45° toward your window light';
  }
  if (exposure.status === 'bright') {
    return 'Bright glare — step out of direct light or pull a sheer curtain';
  }
  return null;
}

function evaluateTiltIssue(
  shot: ShotDirective,
  options?: EvaluatePoseOptions
): string | null {
  if (!options?.hasTiltSample || typeof options.deviceTiltDeg !== 'number') {
    return null;
  }
  if (!Number.isFinite(options.deviceTiltDeg)) {
    return null;
  }
  const diff = options.deviceTiltDeg - shot.camera.tiltDeg;
  if (Math.abs(diff) <= TILT_GATE_TOLERANCE_DEG) {
    return null;
  }
  const dir = resolveTiltDirection(options.deviceTiltDeg, shot.camera.tiltDeg);
  return dir ? TILT_CUE_BY_DIRECTION[dir] : null;
}

export function estimateFacelessHeadTopY(
  rawLm: NormalizedLandmark[],
  orientation: PoseOrientation
): number {
  const ls = rawLm[MP.LEFT_SHOULDER];
  const rs = rawLm[MP.RIGHT_SHOULDER];
  const midShoulderX = (ls.x + rs.x) / 2;
  const midShoulderY = (ls.y + rs.y) / 2;
  const shoulderSpan = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  const hipMinVis = orientation === 'prone_reclining' ? 0.25 : 0.35;
  const lh = rawLm[MP.LEFT_HIP];
  const rh = rawLm[MP.RIGHT_HIP];
  const hasVisibleHips =
    landmarkVisibility(lh) >= hipMinVis && landmarkVisibility(rh) >= hipMinVis;
  const torsoRef = hasVisibleHips
    ? Math.hypot(midShoulderX - (lh.x + rh.x) / 2, midShoulderY - (lh.y + rh.y) / 2)
    : Math.max(0.18, shoulderSpan * 1.4);
  const headAllowance = Math.max(0.08, Math.min(0.28, torsoRef * 0.48));
  return midShoulderY - headAllowance;
}

export function evaluatePoseAndExpression(
  shot: ShotDirective,
  poseLandmarks: NormalizedLandmark[] | null,
  faceBlendshapes: BlendshapeCategory[] | null,
  exposure: { status: ExposureStatus; luminance: number },
  mirrored: boolean,
  options?: EvaluatePoseOptions
): Omit<VisionTelemetry, 'isLocked' | 'lockProgress'> {
  const exprProfile = EXPRESSION_PROFILES[shot.expressionId];
  const exprGated = isExpressionGatedShot(shot);
  const skelGated = isSkeletonGatedShot(shot);
  const orientation = effectiveOrientation(shot);
  const tiltIssue = evaluateTiltIssue(shot, options);
  const exposureAdvisory = evaluateExposureAdvisory(exposure);
  const pitchDarkIssue = exposure.status === 'low-light' && exposure.luminance < 30;
  const brightGlareIssue =
    exposure.status === 'bright' && exposure.luminance >= BRIGHT_GLARE_BLOCK_LUM;

  // Evaluate all joint angles from raw unmirrored sensor landmarks so front/rear cameras match anatomically;
  // only mirror X on returned `displayLm` so canvas dots align with a CSS `-scale-x-100` selfie preview.
  const rawLm = poseLandmarks;
  const displayLm = poseLandmarks
    ? poseLandmarks.map((p) => ({
        ...p,
        x: mirrored ? 1 - p.x : p.x,
      }))
    : null;

  const isRecliningOrBack = orientation === 'prone_reclining' || shot.gaze === 'face_hidden';
  const hasHipOrElbowSupport =
    !!rawLm &&
    (landmarkVisibility(rawLm[MP.LEFT_HIP]) > 0.25 ||
      landmarkVisibility(rawLm[MP.RIGHT_HIP]) > 0.25 ||
      landmarkVisibility(rawLm[MP.LEFT_ELBOW]) > 0.25 ||
      landmarkVisibility(rawLm[MP.RIGHT_ELBOW]) > 0.25);
  const shoulderThreshold = isRecliningOrBack && hasHipOrElbowSupport ? 0.22 : 0.35;

  const hasShoulders =
    !!rawLm &&
    landmarkVisibility(rawLm[MP.LEFT_SHOULDER]) > shoulderThreshold &&
    landmarkVisibility(rawLm[MP.RIGHT_SHOULDER]) > shoulderThreshold;

  const tolMult =
    typeof options?.toleranceMultiplier === 'number' &&
    Number.isFinite(options.toleranceMultiplier) &&
    options.toleranceMultiplier > 0
      ? options.toleranceMultiplier
      : 1;

  const headTurnedAway =
    Boolean(options?.headPoseEuler && Math.abs(options.headPoseEuler.yawDeg) > 60);
  const {
    expressionScore: rawExpressionScore,
    expressionCue,
    expressionCueKey,
    isFaceVisible: rawIsFaceVisible,
    expressionSuspended: rawExpressionSuspended,
  } = evaluateExpressionScore(
    shot,
    headTurnedAway ? null : faceBlendshapes,
    options?.cueRepeatCounts,
    tolMult,
    options?.restingBaseline
  );
  let expressionScore = rawExpressionScore;
  let isFaceVisible = rawIsFaceVisible;
  let expressionSuspended = rawExpressionSuspended;

  const isPortraitShot = getAspectRatioNumeric(shot.camera.aspectRatio) < 1;
  const isLandscapeFrame =
    typeof options?.frameAspect === 'number' &&
    Number.isFinite(options.frameAspect) &&
    options.frameAspect > 1.2;
  const headCroppedInLandscape =
    isPortraitShot &&
    isLandscapeFrame &&
    (!exprGated
      ? !rawLm || !hasShoulders || estimateFacelessHeadTopY(rawLm, orientation) < 0.03
      : !rawLm ||
        landmarkVisibility(rawLm[MP.NOSE]) < 0.5 ||
        rawLm[MP.NOSE].y < 0.03 ||
        (rawLm[MP.LEFT_EYE] !== undefined && rawLm[MP.LEFT_EYE].y < 0) ||
        (rawLm[MP.RIGHT_EYE] !== undefined && rawLm[MP.RIGHT_EYE].y < 0));
  const viewportLandscape =
    isPortraitShot &&
    typeof options?.viewportAspect === 'number' &&
    Number.isFinite(options.viewportAspect) &&
    options.viewportAspect > PORTRAIT_VIEWPORT_MISMATCH_ASPECT;
  const orientationMismatch = headCroppedInLandscape || viewportLandscape;
  const landscapeHeadCue = 'Step into the frame until your shoulders and head are visible';

  const isBodyVisible = !!rawLm && hasShoulders;

  if (!skelGated) {
    const faceHiddenWrongDir =
      shot.gaze === 'face_hidden' && isFaceVisible
        ? 'Turn your back toward the camera'
        : null;
    let nonSkelCue = 'Framing guide active — tap 3s Timer or Shutter when ready';
    let nonSkelCueKey: string | null = null;
    if (headCroppedInLandscape || viewportLandscape) {
      if (exprGated || viewportLandscape) {
        expressionScore = 0;
        expressionSuspended = true;
      }
      nonSkelCue = landscapeHeadCue;
      nonSkelCueKey = viewportLandscape ? 'framing:orientation' : 'framing:out-of-view';
    } else if (faceHiddenWrongDir) {
      nonSkelCue = faceHiddenWrongDir;
      nonSkelCueKey = 'framing:wrong-dir-face';
    } else if (pitchDarkIssue) {
      nonSkelCue = 'Too dark — move closer to a window or turn on a light';
      nonSkelCueKey = 'lighting:dark';
    } else if (tiltIssue) {
      nonSkelCue = tiltIssue;
      nonSkelCueKey = 'tilt:level';
    } else if (brightGlareIssue) {
      nonSkelCue = 'Bright glare — step out of direct light or pull a sheer curtain';
      nonSkelCueKey = 'lighting:bright';
    } else if (exprGated) {
      if (expressionScore < EXPRESSION_LOCK_THRESHOLD) {
        nonSkelCue = expressionCue;
        nonSkelCueKey = expressionCueKey;
      } else if (exposure.status === 'backlit' || exposure.status === 'bright') {
        nonSkelCue = exposureAdvisory!;
        nonSkelCueKey = `lighting:${exposure.status}`;
      } else {
        nonSkelCue = 'Hold right there — perfect alignment';
        nonSkelCueKey = null;
      }
    }
    return {
      postureScore: orientationMismatch ? 40 : 100,
      expressionScore,
      overallScore: orientationMismatch
        ? 0
        : exprGated
          ? expressionSuspended
            ? 0
            : expressionScore
          : 100,
      isBodyVisible,
      isFaceVisible,
      exposureStatus: exposure.status,
      ambientLuminance: exposure.luminance,
      activeCue: nonSkelCue,
      activeCueKey: nonSkelCueKey,
      expressionCue,
      joints: shot.jointTargets.map((jt) => ({
        id: jt.id,
        label: jt.label,
        score: 100,
        measuredDeg: jt.targetDeg,
        targetDeg: jt.targetDeg,
        aligned: true,
        visible: true,
        cue: null,
      })),
      detectedLandmarks: isBodyVisible ? displayLm : null,
      framingIssue: headCroppedInLandscape ? landscapeHeadCue : faceHiddenWrongDir,
      tiltIssue,
      exposureAdvisory,
      deviceTiltDeg: options?.hasTiltSample ? options.deviceTiltDeg : undefined,
      expressionGated: exprGated,
      skeletonGated: skelGated,
      mirroredPoseActive: false,
      headPoseEuler: options?.headPoseEuler ?? null,
      expressionSuspended,
      postureSuspended: viewportLandscape,
      orientationMismatch,
      turnedBackwards: false,
      ...(options?.softAcceptedStepIds ? { softAcceptedStepIds: options.softAcceptedStepIds } : {}),
    };
  }

  if (!isBodyVisible) {
    return {
      postureScore: 0,
      expressionScore: 0,
      overallScore: 0,
      isBodyVisible: false,
      isFaceVisible,
      exposureStatus: exposure.status,
      ambientLuminance: exposure.luminance,
      activeCue: landscapeHeadCue,
      activeCueKey: viewportLandscape ? 'framing:orientation' : 'framing:out-of-view',
      expressionCue: exprGated ? exprProfile.moodNote : expressionCue,
      joints: shot.jointTargets.map((jt) => ({
        id: jt.id,
        label: jt.label,
        score: 0,
        measuredDeg: 0,
        targetDeg: jt.targetDeg,
        aligned: false,
        visible: false,
        cue: null,
      })),
      detectedLandmarks: null,
      framingIssue: headCroppedInLandscape ? landscapeHeadCue : null,
      tiltIssue,
      exposureAdvisory,
      deviceTiltDeg: options?.hasTiltSample ? options.deviceTiltDeg : undefined,
      expressionGated: exprGated,
      skeletonGated: skelGated,
      mirroredPoseActive: false,
      headPoseEuler: options?.headPoseEuler ?? null,
      expressionSuspended: viewportLandscape || exprGated ? true : expressionSuspended,
      postureSuspended: viewportLandscape,
      orientationMismatch,
      turnedBackwards: false,
      ...(options?.softAcceptedStepIds ? { softAcceptedStepIds: options.softAcceptedStepIds } : {}),
    };
  }

  const midHip: Point2D = {
    x: (rawLm[MP.LEFT_HIP].x + rawLm[MP.RIGHT_HIP].x) / 2,
    y: (rawLm[MP.LEFT_HIP].y + rawLm[MP.RIGHT_HIP].y) / 2,
  };
  const midShoulder: Point2D = {
    x: (rawLm[MP.LEFT_SHOULDER].x + rawLm[MP.RIGHT_SHOULDER].x) / 2,
    y: (rawLm[MP.LEFT_SHOULDER].y + rawLm[MP.RIGHT_SHOULDER].y) / 2,
  };

  // Framing distance check based on shoulder span (or max of shoulder span & torso length when reclining / turned)
  const shoulderSpan = Math.hypot(
    rawLm[MP.LEFT_SHOULDER].x - rawLm[MP.RIGHT_SHOULDER].x,
    rawLm[MP.LEFT_SHOULDER].y - rawLm[MP.RIGHT_SHOULDER].y
  );
  const torsoLength = Math.hypot(midShoulder.x - midHip.x, midShoulder.y - midHip.y);
  const hipMinVis = orientation === 'prone_reclining' ? 0.25 : 0.35;
  const hasHips =
    isLandmarkInFrame(rawLm[MP.LEFT_HIP], hipMinVis, 1.05) &&
    isLandmarkInFrame(rawLm[MP.RIGHT_HIP], hipMinVis, 1.05);

  const hasEyes =
    landmarkVisibility(rawLm[MP.LEFT_EYE]) >= 0.35 && landmarkVisibility(rawLm[MP.RIGHT_EYE]) >= 0.35;
  const hasEars =
    landmarkVisibility(rawLm[MP.LEFT_EAR]) >= 0.35 && landmarkVisibility(rawLm[MP.RIGHT_EAR]) >= 0.35;
  const eyeSpan = hasEyes
    ? Math.hypot(
        rawLm[MP.LEFT_EYE].x - rawLm[MP.RIGHT_EYE].x,
        rawLm[MP.LEFT_EYE].y - rawLm[MP.RIGHT_EYE].y
      )
    : 0;
  const shoulderDz = Math.abs(
    finiteZ(rawLm[MP.LEFT_SHOULDER]) - finiteZ(rawLm[MP.RIGHT_SHOULDER])
  );
  const shoulderCompression = shoulderSpan / Math.max(0.18, torsoLength * 0.65);
  const isTurnedOrCloseScale =
    (hasHips && torsoLength >= 0.22) ||
    eyeSpan >= 0.03 ||
    (shot.camera.framingMode === 'chest-up' && torsoLength >= 0.22) ||
    (shoulderDz >= 0.08 && torsoLength >= 0.16) ||
    (shoulderCompression < 0.72 && torsoLength >= 0.16);

  const distanceCue =
    orientation === 'prone_reclining'
      ? (() => {
          const bodySpan = Math.max(shoulderSpan, torsoLength);
          return bodySpan > 0.72
            ? 'Step back slightly so your torso fits comfortably in frame'
            : bodySpan < 0.14
              ? 'Step a little closer toward the camera'
              : null;
        })()
      : shoulderSpan > 0.62
        ? 'Step back slightly so your torso fits comfortably in frame'
        : shoulderSpan < 0.14 && !isTurnedOrCloseScale
          ? 'Step a little closer toward the camera'
          : null;

  // Subject-relative horizontal centering, wrong-direction orientation & headroom cues
  const rawCenterX = midShoulder.x;
  const turnedBackwards =
    isTorsoTurnedBackwards(rawLm, shot) ||
    (exprGated && faceBlendshapes === null && areFaceLandmarksOccluded(rawLm));
  if (exprGated && turnedBackwards) {
    isFaceVisible = false;
    expressionScore = 0;
    expressionSuspended = true;
  }
  const isBackFacing =
    shot.gaze === 'face_hidden' ||
    shot.gaze === 'away' ||
    shot.gaze === 'over_shoulder_away' ||
    turnedBackwards;

  // Reject frontal pose on face_hidden ONLY when real faceBlendshapes confirm a visible face
  const wrongDirectionCue =
    shot.gaze === 'face_hidden' && isFaceVisible
      ? 'Turn your back toward the camera'
      : exprGated && !isFaceVisible && turnedBackwards
        ? 'Turn to face the camera'
        : null;

  const effectiveExpressionCue =
    exprGated && !isFaceVisible && turnedBackwards ? 'Turn to face the camera' : expressionCue;

  let framingCue: string | null = headCroppedInLandscape
    ? landscapeHeadCue
    : wrongDirectionCue ?? distanceCue;
  if (!framingCue) {
    if (rawCenterX < 0.22) {
      framingCue = isBackFacing
        ? 'Take one small step to your right'
        : 'Take one small step to your left';
    } else if (rawCenterX > 0.78) {
      framingCue = isBackFacing
        ? 'Take one small step to your left'
        : 'Take one small step to your right';
    } else if (
      orientation !== 'prone_reclining' &&
      (!exprGated
        ? estimateFacelessHeadTopY(rawLm, orientation) < 0.05
        : landmarkVisibility(rawLm[MP.NOSE]) >= 0.4 && rawLm[MP.NOSE].y < 0.08)
    ) {
      framingCue = 'Take half a step back so the top of your head stays in frame';
    }
  }

  const midHipZ = (finiteZ(rawLm[MP.LEFT_HIP]) + finiteZ(rawLm[MP.RIGHT_HIP])) / 2;
  const midShoulderZ =
    (finiteZ(rawLm[MP.LEFT_SHOULDER]) + finiteZ(rawLm[MP.RIGHT_SHOULDER])) / 2;
  const rawTorsoTilt = lineTiltDeg(midHip, midShoulder);
  const torsoLeanDeg =
    orientation === 'prone_reclining'
      ? (() => {
          const dy = midHip.y - midShoulder.y;
          const dx = midShoulder.x - midHip.x;
          const dz = midShoulderZ - midHipZ;
          const horiz = Math.hypot(dx, dz);
          const fromHorizontal = (Math.atan2(Math.abs(dy), Math.max(1e-5, horiz)) * 180) / Math.PI;
          return (dy >= 0 ? 1 : -1) * fromHorizontal;
        })()
      : rawTorsoTilt + 90;

  const use3DReclining = orientation === 'prone_reclining';

  const headTiltUnavailable = !hasEyes && !hasEars;
  const headTiltDeg = hasEyes
    ? anatomicalTiltDeg(rawLm[MP.LEFT_EYE], rawLm[MP.RIGHT_EYE], use3DReclining)
    : hasEars
      ? anatomicalTiltDeg(rawLm[MP.LEFT_EAR], rawLm[MP.RIGHT_EAR], use3DReclining)
      : 0;

  const armMinVis = orientation === 'prone_reclining' || orientation === 'seated' ? 0.3 : 0.45;
  const hasLeftArm =
    isLandmarkInFrame(rawLm[MP.LEFT_SHOULDER], armMinVis) &&
    isLandmarkInFrame(rawLm[MP.LEFT_ELBOW], armMinVis) &&
    isLandmarkInFrame(rawLm[MP.LEFT_WRIST], armMinVis);
  const hasRightArm =
    isLandmarkInFrame(rawLm[MP.RIGHT_SHOULDER], armMinVis) &&
    isLandmarkInFrame(rawLm[MP.RIGHT_ELBOW], armMinVis) &&
    isLandmarkInFrame(rawLm[MP.RIGHT_WRIST], armMinVis);

  const leftShoulderVis = landmarkVisibility(rawLm[MP.LEFT_SHOULDER]);
  const rightShoulderVis = landmarkVisibility(rawLm[MP.RIGHT_SHOULDER]);
  const bothShouldersClearlyVisible = leftShoulderVis >= 0.45 && rightShoulderVis >= 0.45;
  const rawOrientationStr = shot.postureOrientation as string | undefined;
  const shotTurnedOrientationOrGaze =
    rawOrientationStr === 'three_quarter' ||
    rawOrientationStr === 'side' ||
    rawOrientationStr === 'back' ||
    shot.gaze === 'over_shoulder_camera' ||
    shot.gaze === 'over_shoulder_away' ||
    shot.gaze === 'face_hidden';
  const shotBaseFacing = shot.steps?.find(
    (s) => s.condition.kind === 'torso_orientation'
  )?.condition.expectedFacing;
  const faceClearlyForward =
    hasEyes &&
    eyeSpan >= 0.03 &&
    Math.abs(options?.headPoseEuler?.yawDeg ?? 0) < 25;

  const shoulderRatio = torsoLength > 1e-4 ? shoulderSpan / torsoLength : 1;
  const isTurnedPose =
    shotTurnedOrientationOrGaze ||
    (bothShouldersClearlyVisible &&
      (shoulderDz >= 0.08 || shoulderRatio < 0.45) &&
      (shotBaseFacing === 'three_quarter' ||
        shotBaseFacing === 'side' ||
        shotBaseFacing === 'back' ||
        !faceClearlyForward));
  const isEdgeClipped = (lm: NormalizedLandmark | undefined): boolean =>
    !lm || lm.x < 0.03 || lm.x > 0.97 || lm.y < 0.03 || lm.y > 0.97;
  const isWellInsideBounds = (lm: NormalizedLandmark | undefined): boolean =>
    !!lm && lm.x >= 0.08 && lm.x <= 0.92 && lm.y >= 0.08 && lm.y <= 0.92;
  const leftSelfOccluded =
    !hasLeftArm &&
    isTurnedPose &&
    !isEdgeClipped(rawLm[MP.LEFT_ELBOW]) &&
    !isEdgeClipped(rawLm[MP.LEFT_WRIST]) &&
    isWellInsideBounds(rawLm[MP.LEFT_ELBOW]) &&
    isWellInsideBounds(rawLm[MP.LEFT_WRIST]);
  const rightSelfOccluded =
    !hasRightArm &&
    isTurnedPose &&
    !isEdgeClipped(rawLm[MP.RIGHT_ELBOW]) &&
    !isEdgeClipped(rawLm[MP.RIGHT_WRIST]) &&
    isWellInsideBounds(rawLm[MP.RIGHT_ELBOW]) &&
    isWellInsideBounds(rawLm[MP.RIGHT_WRIST]);

  // Compute actual joint angles only for landmarks visibly in frame
  const measuredMap: Record<JointEvaluation['id'], number> = {
    leftElbow: hasLeftArm
      ? angleBetweenThreePoints(
          rawLm[MP.LEFT_SHOULDER],
          rawLm[MP.LEFT_ELBOW],
          rawLm[MP.LEFT_WRIST],
          use3DReclining
        )
      : 0,
    rightElbow: hasRightArm
      ? angleBetweenThreePoints(
          rawLm[MP.RIGHT_SHOULDER],
          rawLm[MP.RIGHT_ELBOW],
          rawLm[MP.RIGHT_WRIST],
          use3DReclining
        )
      : 0,
    shoulderTilt: anatomicalTiltDeg(
      rawLm[MP.LEFT_SHOULDER],
      rawLm[MP.RIGHT_SHOULDER],
      use3DReclining
    ),
    torsoLean: hasHips ? torsoLeanDeg : 0,
    headTilt: headTiltDeg,
  };

  const evaluateJointTargets = (useMirroredPose: boolean) => {
    let weightedPostureSum = 0;
    let totalWeight = 0;
    let worstJoint: JointEvaluation | null = null;
    let worstJointCueKey: string | null = null;

    const effHasLeftArm = useMirroredPose ? hasRightArm : hasLeftArm;
    const effHasRightArm = useMirroredPose ? hasLeftArm : hasRightArm;
    const effLeftSelfOccluded = useMirroredPose ? rightSelfOccluded : leftSelfOccluded;
    const effRightSelfOccluded = useMirroredPose ? leftSelfOccluded : rightSelfOccluded;
    const effMeasured: Record<JointEvaluation['id'], number> = useMirroredPose
      ? {
          leftElbow: measuredMap.rightElbow,
          rightElbow: measuredMap.leftElbow,
          shoulderTilt: -measuredMap.shoulderTilt,
          torsoLean:
            orientation === 'prone_reclining' ? measuredMap.torsoLean : -measuredMap.torsoLean,
          headTilt: -measuredMap.headTilt,
        }
      : measuredMap;

    const joints: JointEvaluation[] = shot.jointTargets.map((target) => {
      if (target.id === 'headTilt' && headTiltUnavailable) {
        const score = 100;
        weightedPostureSum += score * target.weight;
        totalWeight += target.weight;
        return {
          id: target.id,
          label: target.label,
          score,
          measuredDeg: 0,
          targetDeg: target.targetDeg,
          aligned: true,
          visible: true,
          cue: null,
        };
      }

      if (target.id === 'torsoLean' && !hasHips && shot.camera.framingMode === 'chest-up') {
        const score = 100;
        weightedPostureSum += score * target.weight;
        totalWeight += target.weight;
        return {
          id: target.id,
          label: target.label,
          score,
          measuredDeg: target.targetDeg,
          targetDeg: target.targetDeg,
          aligned: true,
          visible: true,
          cue: null,
        };
      }

      // In tight chest-up framing (e.g. 85mm wle-2), an elbow below crop or behind a 60° torso turn
      // should not stall lock while shoulders and head remain clearly visible.
      if (
        shot.camera.framingMode === 'chest-up' &&
        ((target.id === 'leftElbow' && !effHasLeftArm) ||
          (target.id === 'rightElbow' && !effHasRightArm))
      ) {
        const score = 100;
        weightedPostureSum += score * target.weight;
        totalWeight += target.weight;
        return {
          id: target.id,
          label: target.label,
          score,
          measuredDeg: target.targetDeg,
          targetDeg: target.targetDeg,
          aligned: true,
          visible: true,
          cue: null,
        };
      }

      // Self-occlusion abstention on turned poses when missing arm is well inside frame bounds
      if (
        (target.id === 'leftElbow' && effLeftSelfOccluded) ||
        (target.id === 'rightElbow' && effRightSelfOccluded)
      ) {
        const score = 100;
        weightedPostureSum += score * target.weight;
        totalWeight += target.weight;
        return {
          id: target.id,
          label: target.label,
          score,
          measuredDeg: target.targetDeg,
          targetDeg: target.targetDeg,
          aligned: true,
          visible: true,
          cue: null,
        };
      }

      const occludedCue =
        target.id === 'leftElbow' && !effHasLeftArm
          ? 'Step back slightly so your left arm is in view'
          : target.id === 'rightElbow' && !effHasRightArm
            ? 'Step back slightly so your right arm is in view'
            : target.id === 'torsoLean' && !hasHips
              ? 'Step back slightly so your hips are in view'
              : null;

      if (occludedCue) {
        const score = 40;
        weightedPostureSum += score * target.weight;
        totalWeight += target.weight;
        const evalItem: JointEvaluation = {
          id: target.id,
          label: target.label,
          score,
          measuredDeg: 0,
          targetDeg: target.targetDeg,
          aligned: false,
          visible: false,
          cue: occludedCue,
        };
        if (!worstJoint || score < worstJoint.score) {
          worstJoint = evalItem;
          worstJointCueKey = `joint:${target.id}:occluded`;
        }
        return evalItem;
      }

      const measured = Math.round(effMeasured[target.id]);
      const score = scoreRange(measured, target.targetDeg, target.toleranceDeg * tolMult);
      const aligned = score >= 76;
      const jointDir = measured < target.targetDeg ? 'low' : 'high';
      const jointCueKey = `joint:${target.id}:${jointDir}`;
      const repeatCount =
        options?.cueRepeatCounts?.key === jointCueKey ? options.cueRepeatCounts.count : 0;
      const cue = aligned
        ? null
        : measured < target.targetDeg
          ? selectCueVariation(target.cueTooLow, target.altCuesTooLow, repeatCount)
          : selectCueVariation(target.cueTooHigh, target.altCuesTooHigh, repeatCount);

      weightedPostureSum += score * target.weight;
      totalWeight += target.weight;

      const evalItem: JointEvaluation = {
        id: target.id,
        label: target.label,
        score,
        measuredDeg: measured,
        targetDeg: target.targetDeg,
        aligned,
        visible: true,
        cue,
      };

      if (!aligned && (!worstJoint || score < worstJoint.score)) {
        worstJoint = evalItem;
        worstJointCueKey = jointCueKey;
      }

      return evalItem;
    });

    const postureScore =
      totalWeight > 0 ? Math.round(weightedPostureSum / totalWeight) : skelGated ? 0 : 100;
    const allAligned =
      joints.every((j) => j.aligned && j.visible !== false && j.score >= 55) &&
      postureScore >= 78;

    return { joints, postureScore, worstJoint, worstJointCueKey, allAligned };
  };

  const canonicalEval = evaluateJointTargets(false);
  const allowMirrorEffective =
    options?.allowMirror ??
    (shot.steps && shot.steps.length > 0 ? shot.steps.some((s) => Boolean(s.allowMirror)) : true);
  const isHeavilyShadowed =
    (exposure.status === 'low-light' && exposure.luminance < 45) ||
    exposure.status === 'backlit';

  let activeEval = canonicalEval;
  let mirroredPoseActive = false;
  let mirroredShadowCue: string | null = null;

  if (allowMirrorEffective && shot.jointTargets.length > 0) {
    const mirroredEval = evaluateJointTargets(true);
    const mirroredBeatsCanonical =
      (mirroredEval.allAligned && !canonicalEval.allAligned) ||
      (mirroredEval.postureScore >= 68 &&
        mirroredEval.postureScore >= canonicalEval.postureScore + 8);
    if (mirroredBeatsCanonical) {
      if (!isHeavilyShadowed) {
        activeEval = mirroredEval;
        mirroredPoseActive = true;
      } else {
        mirroredShadowCue = 'Turn slightly toward your window light';
      }
    }
  }

  const { joints, postureScore: rawPostureScore, worstJoint, worstJointCueKey } = activeEval;
  let postureScore = rawPostureScore;
  if (exprGated && turnedBackwards) {
    postureScore = Math.min(postureScore, 40);
  }
  if (headCroppedInLandscape || viewportLandscape) {
    postureScore = Math.min(postureScore, 40);
    if (exprGated || viewportLandscape) {
      expressionScore = 0;
      expressionSuspended = true;
    }
  }
  const effectiveExprForOverall = expressionSuspended ? 0 : expressionScore;
  const overallScore = viewportLandscape
    ? 0
    : exprGated
      ? Math.round(postureScore * 0.65 + effectiveExprForOverall * 0.35)
      : postureScore;

  // Strict coaching priority: Orientation -> Framing -> Pitch-Dark -> Phone Tilt -> Bright Glare -> Mirrored Shadow -> Body Posture -> Expression (if gated) -> Exposure Advisory -> Hold Steady
  let activeCue = 'Hold right there — perfect alignment';
  let activeCueKey: string | null = null;
  if (viewportLandscape) {
    activeCue = landscapeHeadCue;
    activeCueKey = 'framing:orientation';
  } else if (framingCue) {
    activeCue = framingCue;
    activeCueKey =
      wrongDirectionCue === 'Turn to face the camera'
        ? 'framing:face-camera'
        : wrongDirectionCue
          ? 'framing:wrong-dir'
          : 'framing:adjust';
  } else if (pitchDarkIssue) {
    activeCue = 'Too dark — move closer to a window or turn on a light';
    activeCueKey = 'lighting:dark';
  } else if (tiltIssue) {
    activeCue = tiltIssue;
    activeCueKey = 'tilt:level';
  } else if (brightGlareIssue) {
    activeCue = 'Bright glare — step out of direct light or pull a sheer curtain';
    activeCueKey = 'lighting:bright';
  } else if (mirroredShadowCue) {
    activeCue = mirroredShadowCue;
    activeCueKey = 'lighting:mirrored-shadow';
  } else if (worstJoint && (worstJoint as JointEvaluation).cue) {
    activeCue = (worstJoint as JointEvaluation).cue!;
    activeCueKey = worstJointCueKey;
  } else if (exprGated && expressionScore < EXPRESSION_LOCK_THRESHOLD) {
    activeCue = effectiveExpressionCue;
    activeCueKey =
      !isFaceVisible && turnedBackwards ? 'framing:face-camera' : expressionCueKey;
  } else if (exposure.status === 'backlit' || exposure.status === 'bright') {
    activeCue = exposureAdvisory!;
    activeCueKey = `lighting:${exposure.status}`;
  }

  return {
    postureScore,
    expressionScore,
    overallScore,
    isBodyVisible: true,
    isFaceVisible,
    exposureStatus: exposure.status,
    ambientLuminance: exposure.luminance,
    activeCue,
    activeCueKey,
    expressionCue: effectiveExpressionCue,
    joints,
    detectedLandmarks: displayLm,
    framingIssue: framingCue,
    tiltIssue,
    exposureAdvisory,
    deviceTiltDeg: options?.hasTiltSample ? options.deviceTiltDeg : undefined,
    expressionGated: exprGated,
    skeletonGated: skelGated,
    mirroredPoseActive,
    headPoseEuler: options?.headPoseEuler ?? null,
    expressionSuspended,
    postureSuspended: viewportLandscape,
    orientationMismatch,
    turnedBackwards: exprGated && turnedBackwards,
    ...(options?.softAcceptedStepIds ? { softAcceptedStepIds: options.softAcceptedStepIds } : {}),
  };
}

/**
 * Lightweight luminance & backlight heuristic sampled from a small offscreen grid.
 */
export function sampleAmbientExposure(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
  digitalCrop2x = false
): { status: ExposureStatus; luminance: number } {
  const w = 32;
  const h = 32;
  if (scratchCanvas.width !== w) scratchCanvas.width = w;
  if (scratchCanvas.height !== h) scratchCanvas.height = h;
  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || video.videoWidth === 0) {
    return { status: 'balanced', luminance: 128 };
  }

  if (digitalCrop2x && video.videoHeight > 0) {
    const sw = Math.max(1, Math.round(video.videoWidth * 0.5));
    const sh = Math.max(1, Math.round(video.videoHeight * 0.5));
    const sx = Math.max(0, Math.round((video.videoWidth - sw) / 2));
    const sy = Math.max(0, Math.round((video.videoHeight - sh) / 2));
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  } else {
    ctx.drawImage(video, 0, 0, w, h);
  }
  const data = ctx.getImageData(0, 0, w, h).data;

  let centerSum = 0;
  let centerCount = 0;
  let borderSum = 0;
  let borderCount = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const inCenter = x >= 9 && x <= 22 && y >= 6 && y <= 24;
      if (inCenter) {
        centerSum += lum;
        centerCount++;
      } else {
        borderSum += lum;
        borderCount++;
      }
    }
  }

  const centerLum = centerSum / Math.max(1, centerCount);
  const borderLum = borderSum / Math.max(1, borderCount);
  const avgLum = Math.round((centerLum + borderLum) / 2);

  if (borderLum - centerLum > 52 && centerLum < 105) {
    return { status: 'backlit', luminance: avgLum };
  }
  if (centerLum < 58) {
    return { status: 'low-light', luminance: avgLum };
  }
  if (centerLum > 215) {
    return { status: 'bright', luminance: avgLum };
  }
  return { status: 'balanced', luminance: avgLum };
}

const GHOST_BONES: Array<[keyof PoseSkeletonTemplate, keyof PoseSkeletonTemplate]> = [
  ['nose', 'leftEye'],
  ['nose', 'rightEye'],
  ['leftShoulder', 'rightShoulder'],
  ['leftShoulder', 'leftElbow'],
  ['leftElbow', 'leftWrist'],
  ['rightShoulder', 'rightElbow'],
  ['rightElbow', 'rightWrist'],
  ['leftShoulder', 'leftHip'],
  ['rightShoulder', 'rightHip'],
  ['leftHip', 'rightHip'],
];

const LIVE_MP_BONES: Array<[number, number]> = [
  [MP.LEFT_SHOULDER, MP.RIGHT_SHOULDER],
  [MP.LEFT_SHOULDER, MP.LEFT_ELBOW],
  [MP.LEFT_ELBOW, MP.LEFT_WRIST],
  [MP.RIGHT_SHOULDER, MP.RIGHT_ELBOW],
  [MP.RIGHT_ELBOW, MP.RIGHT_WRIST],
  [MP.LEFT_SHOULDER, MP.LEFT_HIP],
  [MP.RIGHT_SHOULDER, MP.RIGHT_HIP],
  [MP.LEFT_HIP, MP.RIGHT_HIP],
];

/**
 * Renders the crisp rangefinder aspect-ratio frame lines, anatomical target ghost pose,
 * and subtle live tracking nodes onto the overlay canvas.
 */
export function drawViewfinderOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  shot: ShotDirective,
  telemetry: VisionTelemetry,
  opacity: number,
  mirrored = false,
  videoWidth?: number,
  videoHeight?: number
) {
  ctx.clearRect(0, 0, width, height);

  const crop = computeCropRect(width, height, shot.camera.aspectRatio);

  // Subtle dark matte outside target aspect ratio crop frame
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = 'rgba(10, 10, 10, 0.46)';
  ctx.fillRect(0, 0, width, crop.y);
  ctx.fillRect(0, crop.y + crop.height, width, height - (crop.y + crop.height));
  ctx.fillRect(0, crop.y, crop.x, crop.height);
  ctx.fillRect(crop.x + crop.width, crop.y, width - (crop.x + crop.width), crop.height);

  // Rangefinder corner frame brackets
  const isLocked =
    telemetry.isLocked ||
    (!telemetry.framingIssue &&
      !telemetry.tiltIssue &&
      (isSkeletonGatedShot(shot) || isExpressionGatedShot(shot)) &&
      telemetry.overallScore >= 78);
  const bracketColor = isLocked ? '#10B981' : 'rgba(245, 243, 239, 0.72)';
  const cornerLen = Math.min(24, crop.width * 0.08);

  ctx.strokeStyle = bracketColor;
  ctx.lineWidth = isLocked ? 2.2 : 1.4;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(crop.x, crop.y + cornerLen);
  ctx.lineTo(crop.x, crop.y);
  ctx.lineTo(crop.x + cornerLen, crop.y);
  // Top-right
  ctx.moveTo(crop.x + crop.width - cornerLen, crop.y);
  ctx.lineTo(crop.x + crop.width, crop.y);
  ctx.lineTo(crop.x + crop.width, crop.y + cornerLen);
  // Bottom-left
  ctx.moveTo(crop.x, crop.y + crop.height - cornerLen);
  ctx.lineTo(crop.x, crop.y + crop.height);
  ctx.lineTo(crop.x + cornerLen, crop.y + crop.height);
  // Bottom-right
  ctx.moveTo(crop.x + crop.width - cornerLen, crop.y + crop.height);
  ctx.lineTo(crop.x + crop.width, crop.y + crop.height);
  ctx.lineTo(crop.x + crop.width, crop.y + crop.height - cornerLen);
  ctx.stroke();

  // Subtle rule-of-thirds crosshairs inside crop
  ctx.strokeStyle = 'rgba(245, 243, 239, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(crop.x + crop.width / 3, crop.y);
  ctx.lineTo(crop.x + crop.width / 3, crop.y + crop.height);
  ctx.moveTo(crop.x + (crop.width * 2) / 3, crop.y);
  ctx.lineTo(crop.x + (crop.width * 2) / 3, crop.y + crop.height);
  ctx.moveTo(crop.x, crop.y + crop.height / 3);
  ctx.lineTo(crop.x + crop.width, crop.y + crop.height / 3);
  ctx.moveTo(crop.x, crop.y + (crop.height * 2) / 3);
  ctx.lineTo(crop.x + crop.width, crop.y + (crop.height * 2) / 3);
  ctx.stroke();

  // Draw Target Ghost Pose (OpenPose-style anatomical guide inside crop rect)
  if (!telemetry.orientationMismatch && isSkeletonGatedShot(shot) && opacity > 0) {
    const skel = shot.skeleton;
    const toCanvas = (pt: Point2D) => ({
      x: crop.x + (mirrored ? 1 - pt.x : pt.x) * crop.width,
      y: crop.y + pt.y * crop.height,
    });

    const ghostStroke = isLocked
      ? `rgba(16, 185, 129, ${Math.min(0.95, opacity + 0.15)})`
      : `rgba(245, 243, 239, ${opacity})`;

    // Head oval halo
    const nosePt = toCanvas(skel.nose);
    const shoulderL = toCanvas(skel.leftShoulder);
    const shoulderR = toCanvas(skel.rightShoulder);
    const headRadius = Math.max(16, Math.hypot(shoulderL.x - shoulderR.x, shoulderL.y - shoulderR.y) * 0.28);

    ctx.save();
    ctx.strokeStyle = ghostStroke;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.ellipse(nosePt.x, nosePt.y - headRadius * 0.05, headRadius * 0.78, headRadius * 1.02, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Neck connector
    const neckPt = { x: (shoulderL.x + shoulderR.x) / 2, y: (shoulderL.y + shoulderR.y) / 2 };
    ctx.beginPath();
    ctx.moveTo(nosePt.x, nosePt.y + headRadius * 0.95);
    ctx.lineTo(neckPt.x, neckPt.y);
    ctx.stroke();

    // Target ghost limbs
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.5;
    for (const [aKey, bKey] of GHOST_BONES) {
      if (aKey === 'nose') continue;
      const a = toCanvas(skel[aKey]);
      const b = toCanvas(skel[bKey]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Target joint anchors
    const anchorKeys: Array<keyof PoseSkeletonTemplate> = [
      'leftShoulder',
      'rightShoulder',
      'leftElbow',
      'rightElbow',
      'leftWrist',
      'rightWrist',
      'leftHip',
      'rightHip',
    ];
    for (const key of anchorKeys) {
      const pt = toCanvas(skel[key]);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = isLocked ? '#10B981' : '#0A0A0A';
      ctx.fill();
      ctx.strokeStyle = ghostStroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Draw Live Detected Skeleton (mapped through the <video className="object-cover"> transform)
  if (!telemetry.orientationMismatch && telemetry.detectedLandmarks && telemetry.isBodyVisible) {
    const live = telemetry.detectedLandmarks;
    const hasVideoDims =
      typeof videoWidth === 'number' &&
      videoWidth > 0 &&
      typeof videoHeight === 'number' &&
      videoHeight > 0;
    const scale = hasVideoDims ? Math.max(width / videoWidth, height / videoHeight) : 1;
    const scaledW = hasVideoDims ? videoWidth * scale : width;
    const scaledH = hasVideoDims ? videoHeight * scale : height;
    const offsetX = hasVideoDims ? (width - scaledW) / 2 : 0;
    const offsetY = hasVideoDims ? (height - scaledH) / 2 : 0;
    const mapLivePoint = (pt: { x: number; y: number }) => ({
      x: offsetX + pt.x * scaledW,
      y: offsetY + pt.y * scaledH,
    });

    ctx.save();
    ctx.strokeStyle = isLocked ? 'rgba(16, 185, 129, 0.85)' : 'rgba(224, 62, 45, 0.78)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (const [iA, iB] of LIVE_MP_BONES) {
      const a = live[iA];
      const b = live[iB];
      if (!a || !b || (a.visibility ?? 1) < 0.3 || (b.visibility ?? 1) < 0.3) continue;
      const pA = mapLivePoint(a);
      const pB = mapLivePoint(b);
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
    }

    const liveJointIndices = [
      MP.LEFT_SHOULDER,
      MP.RIGHT_SHOULDER,
      MP.LEFT_ELBOW,
      MP.RIGHT_ELBOW,
      MP.LEFT_WRIST,
      MP.RIGHT_WRIST,
    ];
    for (const idx of liveJointIndices) {
      const pt = live[idx];
      if (!pt || (pt.visibility ?? 1) < 0.35) continue;
      const mapped = mapLivePoint(pt);
      ctx.beginPath();
      ctx.arc(mapped.x, mapped.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = isLocked ? '#10B981' : '#E03E2D';
      ctx.fill();
    }
    ctx.restore();
  }

  // Lock hold ring progress around center top of crop when locking onto pose
  if (telemetry.lockProgress > 0.04) {
    const cx = crop.x + crop.width - 26;
    const cy = crop.y + 26;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(245, 243, 239, 0.25)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * telemetry.lockProgress);
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

/**
 * Builds the concise startingPosition / poseBrief clip spoken immediately after
 * the ready gesture unlocks (so the subject never hears stance directions before arming).
 */
export function buildPostReadyBriefClips(shot: ShotDirective): string[] {
  const conciseStartingPosition =
    shot.startingPosition?.trim() || shot.poseBrief.trim();
  return conciseStartingPosition.length > 0 ? [conciseStartingPosition] : [];
}

/**
 * Builds concise atomic clips for Stage 1 opening announcement via `audioCoach.speakSequence`.
 * When `requireReadyGesture` is true, returns only `[Shot N of M., READY_PROMPT_CLIP]`
 * so startingPosition/poseBrief is held until after the ready unlock.
 */
export function buildStage1OpeningClips(
  shot: ShotDirective,
  shotIndex: number,
  totalShots: number,
  options?: { requireReadyGesture?: boolean }
): string[] {
  const shotClip = `Shot ${shotIndex + 1} of ${Math.max(1, totalShots)}.`;
  if (options?.requireReadyGesture) {
    return [shotClip, READY_PROMPT_CLIP];
  }
  return [shotClip, ...buildPostReadyBriefClips(shot)];
}

/**
 * Builds a concise, step-by-step spoken instruction script so a subject shooting
 * hands-free with the rear camera knows how to pose without looking at the screen.
 */
export function buildSpokenShotBrief(
  shot: ShotDirective,
  shotIndex: number,
  totalShots: number,
  options?: { requireReadyGesture?: boolean }
): string {
  const step1 = `Shot ${shotIndex + 1} of ${Math.max(1, totalShots)}: ${shot.title}.`;
  const stepStart = shot.startingPosition?.trim() ?? '';
  const step2 = shot.poseBrief.trim();
  const exprProfile = EXPRESSION_PROFILES[shot.expressionId];
  const step3 = isExpressionGatedShot(shot)
    ? `Expression: ${exprProfile.moodNote}`
    : 'Faceless pose. No need to look at the camera.';
  const stepReady = options?.requireReadyGesture
    ? "Raise one hand above your head when you're ready."
    : '';
  return [step1, stepStart, step2, step3, stepReady].filter(Boolean).join(' ');
}

/**
 * Modular clip sequence for "Read Instructions Aloud" that reuses verified
 * pre-recorded phrases in `DIRECTOR_VOICE_MANIFEST` across any shot or pack.
 */
export function buildSpokenShotBriefClips(
  shot: ShotDirective,
  shotIndex: number,
  totalShots: number,
  options?: { requireReadyGesture?: boolean }
): string[] {
  const shotClip = `Shot ${shotIndex + 1} of ${Math.max(1, totalShots)}.`;
  const startClip = shot.startingPosition?.trim() ?? '';
  const exprProfile = EXPRESSION_PROFILES[shot.expressionId];
  const exprClip = isExpressionGatedShot(shot)
    ? `Expression: ${exprProfile.moodNote}`
    : 'Faceless pose. No need to look at the camera.';
  const readyClip = options?.requireReadyGesture ? READY_PROMPT_CLIP : '';
  return [shotClip, startClip, exprClip, readyClip].filter((clip) => clip.length > 0);
}

export interface HandAnchorResult {
  aligned: boolean;
  score: number;
  distanceNormalized: number;
  matchedSide: 'left' | 'right' | null;
}

/**
 * Evaluates semantic wrist-to-anchor proximity normalized by shoulderSpan (fallback torsoLength * 0.6)
 * so hand placement steps confirm reliably even under 2D elbow foreshortening.
 */
export function evaluateHandAnchor(
  rawLm: NormalizedLandmark[] | null,
  anchorTarget: HandAnchorTarget,
  anchorSide: 'left' | 'right' | 'either' = 'either',
  allowMirror = true,
  toleranceMultiplier = 1
): HandAnchorResult {
  if (!rawLm) {
    return { aligned: false, score: 0, distanceNormalized: 99, matchedSide: null };
  }
  const ls = rawLm[MP.LEFT_SHOULDER];
  const rs = rawLm[MP.RIGHT_SHOULDER];
  const lh = rawLm[MP.LEFT_HIP];
  const rh = rawLm[MP.RIGHT_HIP];
  const nose = rawLm[MP.NOSE];

  if (!ls || !rs || landmarkVisibility(ls) < 0.22 || landmarkVisibility(rs) < 0.22) {
    return { aligned: false, score: 0, distanceNormalized: 99, matchedSide: null };
  }

  const shoulderSpan = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  const midShoulder: Point2D = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  const hasHips =
    !!lh && !!rh && landmarkVisibility(lh) >= 0.2 && landmarkVisibility(rh) >= 0.2;
  const midHip: Point2D = hasHips
    ? { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 }
    : { x: midShoulder.x, y: midShoulder.y + Math.max(0.24, shoulderSpan * 1.45) };
  const torsoLength = Math.hypot(midShoulder.x - midHip.x, midShoulder.y - midHip.y);
  const normScale = Math.max(
    0.12,
    shoulderSpan >= 0.1 ? shoulderSpan : torsoLength * 0.6
  );
  const effMult =
    typeof toleranceMultiplier === 'number' &&
    Number.isFinite(toleranceMultiplier) &&
    toleranceMultiplier > 0
      ? toleranceMultiplier
      : 1;

  const candidateSides: Array<'left' | 'right'> =
    anchorSide === 'either' || allowMirror
      ? anchorSide === 'left'
        ? ['left', 'right']
        : ['right', 'left']
      : [anchorSide];

  let best: HandAnchorResult = {
    aligned: false,
    score: 0,
    distanceNormalized: 99,
    matchedSide: null,
  };

  for (const side of candidateSides) {
    const wrist = side === 'left' ? rawLm[MP.LEFT_WRIST] : rawLm[MP.RIGHT_WRIST];
    const elbow = side === 'left' ? rawLm[MP.LEFT_ELBOW] : rawLm[MP.RIGHT_ELBOW];
    const shoulder = side === 'left' ? ls : rs;
    const hip = side === 'left' ? lh : rh;

    if (!wrist || landmarkVisibility(wrist) < 0.28) continue;

    let distNorm = 99;
    let threshold = 0.85 * effMult;
    let sidePassed = false;

    if (anchorTarget === 'collarbone') {
      const targetPt: Point2D = {
        x: midShoulder.x * 0.65 + shoulder.x * 0.35,
        y: midShoulder.y * 0.65 + shoulder.y * 0.35 + 0.08 * normScale,
      };
      const noseOk =
        !nose || landmarkVisibility(nose) < 0.35 || wrist.y >= nose.y - 0.04;
      const elbowVisible = !!elbow && landmarkVisibility(elbow) >= 0.3;
      const aboveChestBand = wrist.y <= midShoulder.y + 0.65 * normScale;
      const aboveElbow = !elbowVisible || wrist.y < elbow.y;
      distNorm = Math.hypot(wrist.x - targetPt.x, wrist.y - targetPt.y) / normScale;
      threshold = 0.88 * effMult;
      sidePassed = noseOk && aboveChestBand && aboveElbow && distNorm <= threshold;
    } else if (anchorTarget === 'chin') {
      const targetPt: Point2D =
        nose && landmarkVisibility(nose) >= 0.3
          ? { x: nose.x, y: nose.y + 0.24 * normScale }
          : { x: midShoulder.x, y: midShoulder.y - 0.32 * normScale };
      const elbowVisible = !!elbow && landmarkVisibility(elbow) >= 0.3;
      const aboveChestBand = wrist.y <= midShoulder.y + 0.65 * normScale;
      const aboveElbow = !elbowVisible || wrist.y < elbow.y;
      distNorm = Math.hypot(wrist.x - targetPt.x, wrist.y - targetPt.y) / normScale;
      threshold = 0.88 * effMult;
      sidePassed = aboveChestBand && aboveElbow && distNorm <= threshold;
    } else if (anchorTarget === 'hip') {
      const targetPt: Point2D =
        hip && landmarkVisibility(hip) >= 0.2
          ? { x: hip.x, y: hip.y }
          : { x: shoulder.x, y: shoulder.y + 1.45 * normScale };
      distNorm = Math.hypot(wrist.x - targetPt.x, wrist.y - targetPt.y) / normScale;
      threshold = 0.85 * effMult;
      sidePassed = distNorm <= threshold;
    } else if (anchorTarget === 'waist') {
      const refHip =
        hip && landmarkVisibility(hip) >= 0.2
          ? hip
          : { x: shoulder.x, y: shoulder.y + 1.4 * normScale };
      const targetPt: Point2D = {
        x: (shoulder.x + refHip.x) / 2,
        y: shoulder.y * 0.38 + refHip.y * 0.62,
      };
      distNorm = Math.hypot(wrist.x - targetPt.x, wrist.y - targetPt.y) / normScale;
      threshold = 0.85 * effMult;
      sidePassed = distNorm <= threshold;
    } else if (anchorTarget === 'lap') {
      const refHip =
        hip && landmarkVisibility(hip) >= 0.2 ? hip : midHip;
      const targetPt: Point2D = {
        x: (refHip.x + midHip.x) / 2,
        y: midHip.y - 0.25 * normScale,
      };
      const belowChest = wrist.y >= midShoulder.y + 0.4 * normScale;
      distNorm = Math.hypot(wrist.x - targetPt.x, wrist.y - targetPt.y) / normScale;
      threshold = 0.98 * effMult;
      sidePassed = belowChest && distNorm <= threshold;
    } else if (anchorTarget === 'forearm') {
      if (elbow && landmarkVisibility(elbow) >= 0.22) {
        const elbowBelowShoulder = elbow.y >= shoulder.y + 0.1 * normScale;
        const wristNearElbowHeight = Math.abs(wrist.y - elbow.y) <= 0.65 * normScale;
        distNorm = Math.hypot(wrist.x - elbow.x, wrist.y - elbow.y) / normScale;
        threshold = 1.45 * effMult;
        sidePassed =
          elbowBelowShoulder &&
          wristNearElbowHeight &&
          distNorm >= 0.15 / effMult &&
          distNorm <= threshold;
      }
    } else {
      // 'relaxed_side'
      const refHip =
        hip && landmarkVisibility(hip) >= 0.2
          ? hip
          : { x: shoulder.x, y: shoulder.y + 1.45 * normScale };
      const belowElbow =
        !elbow || landmarkVisibility(elbow) < 0.25 || wrist.y >= elbow.y - 0.08 * normScale;
      const belowUpperChest = wrist.y >= shoulder.y + 0.72 * normScale;
      distNorm = Math.hypot(wrist.x - refHip.x, wrist.y - refHip.y) / normScale;
      threshold = 1.05 * effMult;
      sidePassed = belowElbow && belowUpperChest && distNorm <= threshold;
    }

    const score = sidePassed
      ? Math.max(76, Math.round(100 - (distNorm / Math.max(0.2, threshold)) * 24))
      : Math.max(0, Math.round(70 - Math.max(0, distNorm - threshold) * 40));

    if (
      (sidePassed && !best.aligned) ||
      (sidePassed === best.aligned && score > best.score)
    ) {
      best = {
        aligned: sidePassed,
        score,
        distanceNormalized: Number(distNorm.toFixed(3)),
        matchedSide: side,
      };
    }
  }

  return best;
}

const DERIVED_STEP_PROMPTS = {
  mark_frame: [
    'Step into the center of the frame with space above your head.',
    'Center your torso in the lens so both shoulders have room.',
    'Hold steady right in the middle of the frame in soft light.',
  ] as [string, string, string],
  base_front: [
    'Face the camera comfortably with relaxed, balanced posture.',
    'Square your chest gently toward the lens and stand tall.',
    'Keep your torso centered and open toward the camera.',
  ] as [string, string, string],
  base_three_quarter: [
    'Angle your torso slightly toward the light into an easy three-quarter turn.',
    'Turn your chest gently off-center instead of standing flat to the lens.',
    'Shift one hip slightly back for a relaxed three-quarter silhouette.',
  ] as [string, string, string],
  base_back: [
    'Turn your back smoothly toward the camera so the light traces your silhouette.',
    'Face away from the lens with your shoulders open to the light.',
    'Keep your spine long and relaxed while facing away from the camera.',
  ] as [string, string, string],
  base_prone: [
    'Prop yourself gently onto your forearms and lengthen through your collarbone.',
    'Lift your chest lightly into an easy, relaxed arch.',
    'Keep your ribs comfortable while propping softly forward.',
  ] as [string, string, string],
  shoulders: [
    'Let both shoulders melt downward away from your ears.',
    'Soften your neck and settle your shoulder line evenly.',
    'Drop any tension from your shoulders on a slow exhale.',
  ] as [string, string, string],
  hands_collarbone: [
    'Rest your fingertips lightly near your collarbone with an open elbow.',
    'Bring one hand softly up toward your collarbone while the other relaxes.',
    'Touch near your collarbone feather-light, letting your elbow breathe.',
  ] as [string, string, string],
  hands_chin: [
    'Float one hand lightly near your jawline without pressing your cheek.',
    'Bring your fingertips softly just beneath your chin.',
    'Lift one hand gently toward your chin with a relaxed wrist.',
  ] as [string, string, string],
  hands_lap: [
    'Rest your forearms comfortably across your lap with loose fingers.',
    'Let your hands settle naturally near your knees.',
    'Drop your hands forward into your lap so your shoulders stay soft.',
  ] as [string, string, string],
  hands_forearm: [
    'Slide your support elbow comfortably beneath your shoulder.',
    'Plant your forearm gently in front of you with relaxed fingers.',
    'Give your elbow a touch of space from your ribs for an easy prop.',
  ] as [string, string, string],
  hands_relaxed: [
    'Let your arms drape naturally down beside your hips with soft elbows.',
    'Relax your wrists and let your hands hang easily at your sides.',
    'Keep a gentle, natural curve in your elbows rather than locking straight.',
  ] as [string, string, string],
  head_direct: [
    'Bring your eyes calmly to the lens with a relaxed, level chin.',
    'Hold steady eye contact directly with the camera.',
    'Lengthen your neck gently and keep your gaze soft on the lens.',
  ] as [string, string, string],
  head_over_shoulder: [
    'Turn your chin smoothly back over your shoulder toward the lens.',
    'Lead with your eyes toward the camera and let your chin follow softly.',
    'Hold steady eye contact over your shoulder with a relaxed neck.',
  ] as [string, string, string],
  head_away: [
    'Turn your head softly toward the window while keeping your chin level.',
    'Keep your neck long and angle your profile calmly toward the light.',
    'Level your chin comfortably while looking toward the light.',
  ] as [string, string, string],
  expr_editorial: [
    'Exhale softly and let your jaw and lips go completely weightless.',
    'Drop any smile into a quiet, unhurried editorial gaze.',
    'Smooth the space between your brows and rest your face calmly.',
  ] as [string, string, string],
  expr_allure: [
    'Relax your brows and let a quiet trace of warmth settle on your lips.',
    'Breathe out slowly and soften your mouth into a composed gaze.',
    'Hold steady, unhurried eyes with a calm mouth line.',
  ] as [string, string, string],
  expr_smile: [
    'Think of greeting a close friend with a warm, genuine smile.',
    'Let the smile lift gently into your cheeks and brighten your eyes.',
    'Lift both corners of your mouth evenly into an easy smile.',
  ] as [string, string, string],
  expr_smize: [
    'Narrow your eyes slightly as if focusing in soft sunlight with calm lips.',
    'Keep your lips lightly together with the tiniest hint of warmth.',
    'Hold confident, steady eyes with a subtle half-smile.',
  ] as [string, string, string],
  expr_serene: [
    'Drop your shoulders on a slow exhale and let your face rest peacefully.',
    'Smooth your forehead completely and rest your lips without tension.',
    'Hold a quiet, sunlit expression on a gentle breath out.',
  ] as [string, string, string],
  expr_laugh: [
    'Let out a tiny breathy chuckle so your eyes light up naturally.',
    'Open into a bright, genuine laugh with lifted cheeks.',
    'Smile wide as if laughing mid-story with a close friend.',
  ] as [string, string, string],
};

const DERIVED_AFFIRMATIONS = ['Good.', 'Nice.', 'Soft.', 'Lovely.', 'Right there.', 'Perfect.'] as const;

export const DERIVED_STEP_STATIC_CUES: readonly string[] = [
  ...Object.values(DERIVED_STEP_PROMPTS).flat(),
  ...DERIVED_AFFIRMATIONS,
  "Raise your hand when you're ready.",
  'Turn slightly toward your window light',
  'Bring your chin slightly back toward the camera',
  'Level your chin slightly',
  'Look calmly toward the camera lens',
];

function inferAnchorTarget(shot: ShotDirective): HandAnchorTarget {
  const elbowTargets = shot.jointTargets.filter(
    (t) => t.id === 'leftElbow' || t.id === 'rightElbow'
  );
  const allElbowsRelaxed =
    elbowTargets.length > 0 && elbowTargets.every((t) => t.targetDeg >= 130);
  const text = `${shot.title} ${shot.poseBrief} ${shot.startingPosition ?? ''}`.toLowerCase();
  if (!allElbowsRelaxed) {
    if (text.includes('collarbone')) return 'collarbone';
    if (text.includes('chin') || text.includes('jaw')) return 'chin';
  }
  if (text.includes('lap') || text.includes('knee') || text.includes('thigh')) return 'lap';
  if (text.includes('forearm') || text.includes('linen') || text.includes('bed')) return 'forearm';
  if (!allElbowsRelaxed || /\b(hand|wrist|finger)s?\b.{0,20}\b(hip|waist)\b/i.test(text)) {
    if (text.includes('hip')) return 'hip';
    if (text.includes('waist')) return 'waist';
  }
  return 'relaxed_side';
}

/**
 * Derives ordered sequential PoseStep[] directives for shots without explicit steps
 * (such as BC2 adapted manifests or URL-compressed QR manifests).
 * Returns [] for detail-framing shots where neither skeleton nor expression is gated.
 */
export function derivePoseStepsForShot(shot: ShotDirective): PoseStep[] {
  if (Array.isArray(shot.steps) && shot.steps.length > 0) {
    return shot.steps;
  }
  const skelGated = isSkeletonGatedShot(shot);
  const exprGated = isExpressionGatedShot(shot);
  if (!skelGated && !exprGated) {
    return [];
  }

  const steps: PoseStep[] = [];
  const orientation = effectiveOrientation(shot);
  const targetIds = new Set(shot.jointTargets.map((t) => t.id));

  if (skelGated) {
    steps.push({
      id: `${shot.id}-mark`,
      category: 'mark_frame',
      label: 'Mark & Frame',
      prompts: DERIVED_STEP_PROMPTS.mark_frame,
      microAffirmation: 'Good.',
      condition: { kind: 'in_frame_centered' },
    });

    const isBack =
      shot.gaze === 'face_hidden' ||
      shot.gaze === 'away' ||
      shot.gaze === 'over_shoulder_away';
    const isThreeQuarter =
      orientation === 'prone_reclining' ||
      shot.gaze === 'over_shoulder_camera' ||
      shot.gaze === 'off_camera_window' ||
      /three[- ]?quarter|angled|sideways|turn/i.test(
        `${shot.poseBrief} ${shot.startingPosition ?? ''}`
      );
    const expectedFacing: 'front' | 'back' | 'three_quarter' = isBack
      ? 'back'
      : isThreeQuarter
        ? 'three_quarter'
        : 'front';
    const basePrompts = isBack
      ? DERIVED_STEP_PROMPTS.base_back
      : orientation === 'prone_reclining'
        ? DERIVED_STEP_PROMPTS.base_prone
        : expectedFacing === 'three_quarter'
          ? DERIVED_STEP_PROMPTS.base_three_quarter
          : DERIVED_STEP_PROMPTS.base_front;

    steps.push({
      id: `${shot.id}-base`,
      category: 'base_turn',
      label: isBack ? 'Back Turn' : expectedFacing === 'three_quarter' ? 'Three-Quarter Turn' : 'Base Stance',
      prompts: basePrompts,
      microAffirmation: 'Nice.',
      condition: {
        kind: 'torso_orientation',
        expectedFacing,
        ...(targetIds.has('torsoLean') ? { jointIds: ['torsoLean'] } : {}),
      },
      ...(isBack ? {} : { allowMirror: true }),
    });

    if (targetIds.has('shoulderTilt')) {
      steps.push({
        id: `${shot.id}-shoulders`,
        category: 'shoulders',
        label: 'Shoulders',
        prompts: DERIVED_STEP_PROMPTS.shoulders,
        microAffirmation: 'Soft.',
        condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
        allowMirror: true,
      });
    }

    const elbowJoints = (['rightElbow', 'leftElbow'] as const).filter((id) =>
      targetIds.has(id)
    );
    if (elbowJoints.length > 0) {
      const anchorTarget = inferAnchorTarget(shot);
      const anchorSide: 'left' | 'right' | 'either' =
        elbowJoints.length === 1
          ? elbowJoints[0] === 'rightElbow'
            ? 'right'
            : 'left'
          : 'either';
      const handPrompts =
        anchorTarget === 'collarbone'
          ? DERIVED_STEP_PROMPTS.hands_collarbone
          : anchorTarget === 'chin'
            ? DERIVED_STEP_PROMPTS.hands_chin
            : anchorTarget === 'lap'
              ? DERIVED_STEP_PROMPTS.hands_lap
              : anchorTarget === 'forearm'
                ? DERIVED_STEP_PROMPTS.hands_forearm
                : DERIVED_STEP_PROMPTS.hands_relaxed;

      steps.push({
        id: `${shot.id}-hands`,
        category: 'hands_arms',
        label: 'Hands & Arms',
        prompts: handPrompts,
        microAffirmation: 'Lovely.',
        condition: {
          kind: 'hand_anchor',
          anchorTarget,
          anchorSide,
          jointIds: [...elbowJoints],
        },
        allowMirror: true,
      });
    }

    if (targetIds.has('headTilt') || exprGated) {
      if (shot.gaze === 'face_hidden' || shot.gaze === 'away' || shot.gaze === 'over_shoulder_away') {
        if (targetIds.has('headTilt')) {
          steps.push({
            id: `${shot.id}-head`,
            category: 'head_gaze',
            label: 'Head Line',
            prompts: DERIVED_STEP_PROMPTS.head_away,
            microAffirmation: 'Right there.',
            condition: { kind: 'joint_target', jointIds: ['headTilt'] },
            allowMirror: true,
          });
        }
      } else {
        const isOverShoulder = shot.gaze === 'over_shoulder_camera';
        const isOffCamera = shot.gaze === 'off_camera_window';
        const isSunlitTilt =
          !isOverShoulder &&
          !isOffCamera &&
          (shot.expressionId === 'serene-chin-tilt' ||
            /toward the (window|light)/i.test(
              `${shot.poseBrief} ${shot.startingPosition ?? ''}`
            ));
        steps.push({
          id: `${shot.id}-head`,
          category: 'head_gaze',
          label: isOverShoulder ? 'Over-Shoulder Gaze' : 'Head & Gaze',
          prompts: isOverShoulder
            ? DERIVED_STEP_PROMPTS.head_over_shoulder
            : isOffCamera
              ? DERIVED_STEP_PROMPTS.head_away
              : DERIVED_STEP_PROMPTS.head_direct,
          microAffirmation: 'Right there.',
          condition: {
            kind: 'head_pose_gaze',
            ...(targetIds.has('headTilt') ? { jointIds: ['headTilt'] } : {}),
            ...(isOverShoulder
              ? { minYawDeg: 15, maxYawDeg: 60, maxPitchDeg: 22 }
              : isOffCamera
                ? { minYawDeg: 15, maxYawDeg: 65, maxPitchDeg: 22 }
                : isSunlitTilt
                  ? { maxYawDeg: 45, maxPitchDeg: 22 }
                  : { maxYawDeg: 25, maxPitchDeg: 22 }),
          },
          allowMirror: true,
        });
      }
    }
  }

  if (exprGated) {
    const exprPrompts =
      shot.expressionId === 'over-shoulder-allure'
        ? DERIVED_STEP_PROMPTS.expr_allure
        : shot.expressionId === 'warm-smile'
          ? DERIVED_STEP_PROMPTS.expr_smile
          : shot.expressionId === 'confident-smize'
            ? DERIVED_STEP_PROMPTS.expr_smize
            : shot.expressionId === 'serene-chin-tilt'
              ? DERIVED_STEP_PROMPTS.expr_serene
              : shot.expressionId === 'candid-laugh'
                ? DERIVED_STEP_PROMPTS.expr_laugh
                : DERIVED_STEP_PROMPTS.expr_editorial;
    steps.push({
      id: `${shot.id}-expr`,
      category: 'breath_expression',
      label: 'Breath & Gaze',
      prompts: exprPrompts,
      microAffirmation: 'Perfect.',
      condition: { kind: 'expression_lock' },
    });
  }

  return steps;
}

export interface StepEvalContext {
  shot: ShotDirective;
  telemetry: Pick<
    VisionTelemetry,
    | 'isBodyVisible'
    | 'isFaceVisible'
    | 'postureScore'
    | 'expressionScore'
    | 'framingIssue'
    | 'tiltIssue'
    | 'orientationMismatch'
    | 'turnedBackwards'
    | 'joints'
    | 'exposureStatus'
    | 'ambientLuminance'
    | 'mirroredPoseActive'
    | 'headPoseEuler'
  >;
  rawLandmarks: NormalizedLandmark[] | null;
  faceBlendshapes: BlendshapeCategory[] | null;
  headPoseEuler?: HeadPoseEuler | null;
  restingBaseline?: Record<string, number> | null;
}

export interface StepConditionResult {
  passed: boolean;
  reason?: string | null;
  cue?: string | null;
  abstainedJoints?: JointAngleTarget['id'][];
  metricValue?: number | null;
}

function getEyeLookOffCenterDelta(
  faceBlendshapes: BlendshapeCategory[] | null,
  restingBaseline?: Record<string, number> | null
): number {
  if (!faceBlendshapes || faceBlendshapes.length === 0) return 0;
  const eyeCategories = [
    'eyeLookInLeft',
    'eyeLookOutLeft',
    'eyeLookUpLeft',
    'eyeLookDownLeft',
    'eyeLookInRight',
    'eyeLookOutRight',
    'eyeLookUpRight',
    'eyeLookDownRight',
  ];
  const lookup = new Map<string, number>();
  for (const cat of faceBlendshapes) {
    lookup.set(cat.categoryName, cat.score);
  }
  let maxDelta = 0;
  for (const cat of eyeCategories) {
    const val = lookup.get(cat) ?? 0;
    const base = Math.min(0.12, Math.max(0, restingBaseline?.[cat] ?? 0));
    maxDelta = Math.max(maxDelta, Math.max(0, val - base));
  }
  return maxDelta;
}

/**
 * Evaluates a single PoseStep condition against current frame telemetry, landmarks,
 * 3D head Euler angles, and resting baseline at the requested toleranceMultiplier.
 */
export function evaluateStepCondition(
  step: PoseStep,
  evalContext: StepEvalContext,
  toleranceMultiplier = 1.0
): StepConditionResult {
  const { shot, telemetry, rawLandmarks, faceBlendshapes, restingBaseline } = evalContext;
  const tolMult =
    typeof toleranceMultiplier === 'number' &&
    Number.isFinite(toleranceMultiplier) &&
    toleranceMultiplier > 0
      ? toleranceMultiplier
      : 1.0;

  const pitchDark =
    telemetry.exposureStatus === 'low-light' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance < 30;
  const brightGlare =
    telemetry.exposureStatus === 'bright' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance >= BRIGHT_GLARE_BLOCK_LUM;
  const skelGated = isSkeletonGatedShot(shot);

  if (pitchDark) {
    return {
      passed: false,
      reason: 'pitch_dark',
      cue: 'Too dark — move closer to a window or turn on a light',
    };
  }
  if (brightGlare) {
    return {
      passed: false,
      reason: 'bright_glare',
      cue: 'Bright glare — step out of direct light or pull a sheer curtain',
    };
  }
  if (telemetry.tiltIssue) {
    return { passed: false, reason: 'tilt', cue: telemetry.tiltIssue };
  }
  if (skelGated && !telemetry.isBodyVisible) {
    return {
      passed: false,
      reason: 'body_not_visible',
      cue: 'Step into the frame until your shoulders and head are visible',
    };
  }
  if (telemetry.framingIssue) {
    return { passed: false, reason: 'framing', cue: telemetry.framingIssue };
  }

  const targetMap = new Map<JointAngleTarget['id'], JointAngleTarget>();
  for (const t of shot.jointTargets) {
    targetMap.set(t.id, t);
  }
  const jointEvalMap = new Map<JointAngleTarget['id'], JointEvaluation>();
  for (const j of telemetry.joints) {
    jointEvalMap.set(j.id, j);
  }

  const isHeavilyShadowed =
    (telemetry.exposureStatus === 'low-light' &&
      typeof telemetry.ambientLuminance === 'number' &&
      telemetry.ambientLuminance < 45) ||
    telemetry.exposureStatus === 'backlit';
  const stepAllowsMirror = Boolean(step.allowMirror) && !isHeavilyShadowed;

  const checkJointList = (
    jointIds: JointAngleTarget['id'][] | undefined
  ): { passed: boolean; worstCue: string | null; maxDiff: number | null } => {
    if (!jointIds || jointIds.length === 0) {
      return { passed: true, worstCue: null, maxDiff: null };
    }
    let allPassed = true;
    let worstCue: string | null = null;
    let maxDiff = 0;

    for (const id of jointIds) {
      const target = targetMap.get(id);
      const jEval = jointEvalMap.get(id);
      if (!target || !jEval) continue;
      if (jEval.visible === false) {
        allPassed = false;
        worstCue = worstCue ?? jEval.cue;
        continue;
      }
      const canonicalScore = scoreRange(
        jEval.measuredDeg,
        target.targetDeg,
        target.toleranceDeg * tolMult
      );
      let effectiveScore = canonicalScore;
      let diff = Math.abs(jEval.measuredDeg - target.targetDeg);

      if (stepAllowsMirror && !telemetry.mirroredPoseActive) {
        if (id === 'shoulderTilt' || id === 'headTilt' || id === 'torsoLean') {
          const mirroredDeg = -jEval.measuredDeg;
          const mirroredScore = scoreRange(
            mirroredDeg,
            target.targetDeg,
            target.toleranceDeg * tolMult
          );
          if (mirroredScore > effectiveScore) {
            effectiveScore = mirroredScore;
            diff = Math.abs(mirroredDeg - target.targetDeg);
          }
        } else if (id === 'leftElbow' || id === 'rightElbow') {
          const oppId = id === 'leftElbow' ? 'rightElbow' : 'leftElbow';
          const oppEval = jointEvalMap.get(oppId);
          if (oppEval && oppEval.visible !== false) {
            const mirroredScore = scoreRange(
              oppEval.measuredDeg,
              target.targetDeg,
              target.toleranceDeg * tolMult
            );
            if (mirroredScore > effectiveScore) {
              effectiveScore = mirroredScore;
              diff = Math.abs(oppEval.measuredDeg - target.targetDeg);
            }
          }
        }
      }

      maxDiff = Math.max(maxDiff, diff);
      if (effectiveScore < 76) {
        allPassed = false;
        worstCue = worstCue ?? jEval.cue;
      }
    }

    return { passed: allPassed, worstCue, maxDiff };
  };

  const { condition } = step;

  switch (condition.kind) {
    case 'in_frame_centered': {
      return { passed: true, metricValue: null };
    }

    case 'torso_orientation': {
      const orientation = effectiveOrientation(shot);
      const expectedFacing = condition.expectedFacing ?? 'front';
      let orientationPassed = true;

      if (rawLandmarks) {
        const ls = rawLandmarks[MP.LEFT_SHOULDER];
        const rs = rawLandmarks[MP.RIGHT_SHOULDER];
        const lh = rawLandmarks[MP.LEFT_HIP];
        const rh = rawLandmarks[MP.RIGHT_HIP];
        const shoulderSpan = ls && rs ? Math.hypot(ls.x - rs.x, ls.y - rs.y) : 0;
        const midShoulderY = ls && rs ? (ls.y + rs.y) / 2 : 0.4;
        const midShoulderX = ls && rs ? (ls.x + rs.x) / 2 : 0.5;
        const midHipX = lh && rh ? (lh.x + rh.x) / 2 : midShoulderX;
        const midHipY = lh && rh ? (lh.y + rh.y) / 2 : midShoulderY + 0.3;
        const torsoLength = Math.hypot(midShoulderX - midHipX, midShoulderY - midHipY);
        const shoulderDz = ls && rs ? Math.abs(finiteZ(ls) - finiteZ(rs)) : 0;
        const compressionRatio = shoulderSpan / Math.max(0.18, torsoLength * 0.65);
        const turnedBackwards =
          orientation !== 'prone_reclining' && !!ls && !!rs && ls.x < rs.x - 0.02;

        if (expectedFacing === 'back') {
          orientationPassed =
            !telemetry.isFaceVisible &&
            (turnedBackwards ||
              (!!ls && !!rs && ls.x <= rs.x + 0.05));
        } else if (expectedFacing === 'side') {
          orientationPassed =
            compressionRatio <= 0.72 * tolMult || shoulderDz >= 0.1 / tolMult;
        } else if (expectedFacing === 'three_quarter') {
          if (orientation === 'prone_reclining') {
            orientationPassed = true;
          } else {
            const headPose = evalContext.headPoseEuler ?? telemetry.headPoseEuler;
            const yawTurned =
              !!headPose &&
              Number.isFinite(headPose.yawDeg) &&
              Math.abs(headPose.yawDeg) >= 12 / tolMult;
            const qMult = Math.min(tolMult, 1.1);
            const shouldersReliable =
              !!ls &&
              !!rs &&
              landmarkVisibility(ls) >= 0.45 &&
              landmarkVisibility(rs) >= 0.45;
            const depthTurned =
              shouldersReliable &&
              shoulderDz >= THREE_QUARTER_MIN_SHOULDER_DZ / qMult;
            const widthTurned =
              compressionRatio <= THREE_QUARTER_MAX_COMPRESSION * qMult;
            const yawAssist =
              yawTurned &&
              shouldersReliable &&
              (shoulderDz >= 0.05 / qMult || compressionRatio <= 0.98);
            orientationPassed =
              (!turnedBackwards || shot.gaze === 'over_shoulder_camera') &&
              (depthTurned || widthTurned || yawAssist);
          }
        } else {
          // 'front'
          orientationPassed = !turnedBackwards;
        }
      }

      const jointCheck = checkJointList(condition.jointIds);
      const passed = orientationPassed && jointCheck.passed;
      return {
        passed,
        cue: passed ? null : (jointCheck.worstCue ?? step.prompts[0] ?? null),
        metricValue: jointCheck.maxDiff,
      };
    }

    case 'joint_target': {
      const jointCheck = checkJointList(condition.jointIds);
      return {
        passed: jointCheck.passed,
        cue: jointCheck.worstCue,
        metricValue: jointCheck.maxDiff,
      };
    }

    case 'hand_anchor': {
      const anchorTarget = condition.anchorTarget ?? 'relaxed_side';
      const anchorSide = condition.anchorSide ?? 'either';
      const anchorAllowMirror =
        (step.allowMirror ?? true) && !isHeavilyShadowed;
      const anchorRes = evaluateHandAnchor(
        rawLandmarks,
        anchorTarget,
        anchorSide,
        anchorAllowMirror,
        tolMult
      );

      if (anchorRes.aligned) {
        return {
          passed: true,
          metricValue: anchorRes.distanceNormalized,
        };
      }

      const jointCheck = checkJointList(condition.jointIds);
      const leftWrist = rawLandmarks?.[MP.LEFT_WRIST];
      const rightWrist = rawLandmarks?.[MP.RIGHT_WRIST];
      const bothWristsOutOfFrame =
        (!leftWrist || leftWrist.y > 1.0) && (!rightWrist || rightWrist.y > 1.0);
      const allowMissingWristFallback =
        anchorTarget === 'relaxed_side' || bothWristsOutOfFrame;
      // Allow jointCheck fallback only for relaxed_side or when both wrists are genuinely out of frame
      if (
        anchorRes.matchedSide === null &&
        allowMissingWristFallback &&
        jointCheck.passed &&
        (condition.jointIds?.length ?? 0) > 0
      ) {
        return {
          passed: true,
          metricValue: jointCheck.maxDiff,
        };
      }
      const fallbackCue =
        anchorRes.matchedSide === null && !allowMissingWristFallback
          ? (step.prompts[0] ?? jointCheck.worstCue)
          : jointCheck.worstCue;
      return {
        passed: false,
        cue: fallbackCue,
        metricValue: anchorRes.distanceNormalized,
      };
    }

    case 'head_pose_gaze': {
      const jointCheck = checkJointList(condition.jointIds);
      if (!jointCheck.passed) {
        return {
          passed: false,
          cue: jointCheck.worstCue,
          metricValue: jointCheck.maxDiff,
        };
      }

      const headPose = evalContext.headPoseEuler ?? telemetry.headPoseEuler;
      const eyeDelta = getEyeLookOffCenterDelta(faceBlendshapes, restingBaseline);

      if (headPose && Number.isFinite(headPose.yawDeg) && Number.isFinite(headPose.pitchDeg)) {
        const absYaw = Math.abs(headPose.yawDeg);
        const absPitch = Math.abs(headPose.pitchDeg);
        const maxYaw = (condition.maxYawDeg ?? 25) * tolMult;
        const maxPitch = (condition.maxPitchDeg ?? 22) * tolMult;
        const minYaw =
          condition.minYawDeg !== undefined ? condition.minYawDeg / tolMult : undefined;

        if (absYaw > maxYaw) {
          return {
            passed: false,
            reason: 'head_yaw_high',
            cue: 'Bring your chin slightly back toward the camera',
            metricValue: absYaw,
          };
        }
        if (minYaw !== undefined && absYaw < minYaw && eyeDelta < 0.15 / tolMult) {
          return {
            passed: false,
            reason: 'head_yaw_low',
            cue: step.prompts[0],
            metricValue: absYaw,
          };
        }
        if (absPitch > maxPitch) {
          return {
            passed: false,
            reason: 'head_pitch',
            cue: 'Level your chin slightly',
            metricValue: absPitch,
          };
        }
      }

      // Relative eyeLookIn/Out/Up/Down check for strict direct-camera gaze (maxYawDeg < 40)
      if (
        (shot.gaze === undefined || shot.gaze === 'direct_camera') &&
        condition.minYawDeg === undefined &&
        (condition.maxYawDeg ?? 25) < 40 &&
        eyeDelta > 0.35 * tolMult
      ) {
        return {
          passed: false,
          reason: 'eye_gaze',
          cue: 'Look calmly toward the camera lens',
          metricValue: eyeDelta,
        };
      }

      return {
        passed: true,
        metricValue: headPose ? Math.abs(headPose.yawDeg) : jointCheck.maxDiff,
      };
    }

    case 'expression_lock': {
      if (!isExpressionGatedShot(shot)) {
        return { passed: true, metricValue: 100 };
      }
      if (!telemetry.isFaceVisible) {
        return {
          passed: false,
          reason: 'no_face',
          cue: 'Bring your face clearly into the light',
          metricValue: 0,
        };
      }
      const exprEval = faceBlendshapes
        ? evaluateExpressionScore(shot, faceBlendshapes, undefined, tolMult, restingBaseline)
        : {
            expressionScore: telemetry.expressionScore,
            expressionCue: '',
          };
      const passed = exprEval.expressionScore >= EXPRESSION_LOCK_THRESHOLD;
      return {
        passed,
        cue: passed ? null : exprEval.expressionCue,
        metricValue: exprEval.expressionScore,
      };
    }
  }
}
