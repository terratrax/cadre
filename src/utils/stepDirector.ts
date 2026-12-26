import type {
  DirectorStage,
  HeadPoseEuler,
  JointAngleTarget,
  PoseStep,
  PoseStepStatus,
  ShotDirective,
  StepTelemetryRecord,
  VisionTelemetry,
} from '@/src/types/shoot';
import {
  type BlendshapeCategory,
  BRIGHT_GLARE_BLOCK_LUM,
  derivePoseStepsForShot,
  evaluateHandAnchor,
  evaluateStepCondition,
  isExpressionGatedShot,
  isSkeletonGatedShot,
  type NormalizedLandmark,
  type StepConditionResult,
  type StepEvalContext,
} from '@/src/utils/poseEngine';

export const READY_WINDOW_MS = 480;
export const READY_SPAN_MS = 250;
export const READY_PASS_RATIO = 0.65;
export const READY_RESET_GAP_MS = 700;
export const SHOT_TRANSITION_READY_GRACE_MS = 1200;

export const STEP_AUTOSKIP_MET_MS = 500;
export const STEP_AUTOSKIP_WINDOW_MS = 700;
export const STEP_AUDIO_SETTLE_GRACE_MS = 900;
export const STEP_PROMPT_AUDIBLE_SETTLE_MS = STEP_AUDIO_SETTLE_GRACE_MS;
export const STEP_CONFIRM_WINDOW_MS = 650;
export const STEP_CONFIRM_MIN_2TICK_SPAN_MS = 500;
export const STEP_CONFIRM_PASS_RATIO = 0.7;
export const STEP_ATTEMPT_WINDOW_MS = 2_800;
export const STEP_SEQUENCE_GAP_MS = 180;

export const STEP_TOLERANCE_MULTIPLIERS: Readonly<Record<1 | 2 | 3, number>> = {
  1: 1.0,
  2: 1.35,
  3: 1.75,
};

export const COMPLETED_HOLD_TOLERANCE_MULTIPLIER = 1.5;
export const REGRESSION_DEBOUNCE_MS = 800;
export const ANCHOR_REGRESSION_DEBOUNCE_MS = 2500;
export const EXPRESSION_CUE_REGRESSION_GUARD_MS = 4_000;

export const COMPLIANCE_ANGLE_DELTA_DEG = 6;
export const COMPLIANCE_ANCHOR_DELTA = 0.04;
export const COMPLIANCE_STILL_ANGLE_DELTA_DEG = 2.5;
export const COMPLIANCE_STILL_ANCHOR_DELTA = 0.015;
export const COMPLIANCE_HOLD_MS = 1_000;

export const LONG_STILLNESS_MAX_DELTA = 0.015;
export const LONG_STILLNESS_AUTO_ACCEPT_MS = 3_500;
export const STEP_TELEMETRY_BUFFER_MAX = 100;

const UPPER_BODY_LANDMARK_INDICES = [0, 11, 12, 13, 14, 15, 16] as const;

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

export interface ReadyGateSample {
  ts: number;
  positive: boolean;
}

export interface ReadyGateState {
  unlocked: boolean;
  samples: ReadyGateSample[];
  lastPositiveTs: number | null;
  progress: number;
  requireHandDrop?: boolean;
  notBeforeMs?: number;
}

export function createReadyGateState(
  unlocked = false,
  opts?: { requireHandDrop?: boolean; notBeforeMs?: number }
): ReadyGateState {
  return {
    unlocked,
    samples: [],
    lastPositiveTs: null,
    progress: unlocked ? 1 : 0,
    requireHandDrop: unlocked ? false : Boolean(opts?.requireHandDrop),
    notBeforeMs: unlocked ? undefined : opts?.notBeforeMs,
  };
}

export function tickReadyGate(
  state: ReadyGateState,
  isReadyGesture: boolean,
  nowMs: number
): ReadyGateState {
  if (state.unlocked) {
    return state.progress === 1 ? state : { ...state, progress: 1 };
  }

  if (state.requireHandDrop) {
    if (isReadyGesture) {
      return {
        ...state,
        samples: [],
        lastPositiveTs: null,
        progress: 0,
      };
    }
    return createReadyGateState(false, {
      requireHandDrop: false,
      notBeforeMs: state.notBeforeMs,
    });
  }

  if (state.notBeforeMs !== undefined && nowMs < state.notBeforeMs) {
    return {
      ...state,
      samples: [],
      lastPositiveTs: null,
      progress: 0,
    };
  }

  if (!isReadyGesture) {
    if (state.lastPositiveTs === null || nowMs - state.lastPositiveTs > READY_RESET_GAP_MS) {
      return createReadyGateState(false);
    }
    const samples = state.samples
      .filter((s) => nowMs - s.ts <= READY_WINDOW_MS)
      .concat({ ts: nowMs, positive: false });
    const positiveSamples = samples.filter((s) => s.positive);
    if (positiveSamples.length === 0) {
      return createReadyGateState(false);
    }
    const firstPosTs = positiveSamples[0].ts;
    const progress = Math.min(0.99, Math.max(0, (nowMs - firstPosTs) / READY_SPAN_MS));
    return {
      unlocked: false,
      samples,
      lastPositiveTs: state.lastPositiveTs,
      progress,
      requireHandDrop: false,
      notBeforeMs: undefined,
    };
  }

  const samples = state.samples
    .filter((s) => nowMs - s.ts <= READY_WINDOW_MS)
    .concat({ ts: nowMs, positive: true });
  const positiveSamples = samples.filter((s) => s.positive);
  const firstPosTs = positiveSamples[0].ts;
  const lastPosTs = positiveSamples[positiveSamples.length - 1].ts;
  const positiveSpanMs = lastPosTs - firstPosTs;
  const ratio = positiveSamples.length / samples.length;
  const unlocked = positiveSpanMs >= READY_SPAN_MS && ratio >= READY_PASS_RATIO;

  return {
    unlocked,
    samples,
    lastPositiveTs: nowMs,
    progress: unlocked ? 1 : Math.min(0.99, Math.max(0, positiveSpanMs / READY_SPAN_MS)),
    requireHandDrop: false,
    notBeforeMs: undefined,
  };
}

export function isReadyGestureInProgress(gate: ReadyGateState, nowMs: number): boolean {
  return (
    !gate.unlocked &&
    (gate.progress > 0.2 ||
      (gate.lastPositiveTs !== null && nowMs - gate.lastPositiveTs <= 1500))
  );
}

export interface RollingPassSample {
  ts: number;
  passed: boolean;
}

export interface ComplianceTracker {
  initialJointMeasured: Partial<Record<JointAngleTarget['id'], number>>;
  prevJointMeasured: Partial<Record<JointAngleTarget['id'], number>>;
  initialAnchorDistance: number | null;
  prevAnchorDistance: number | null;
  holdStartMs: number | null;
  lastMotionAtMs: number | null;
}

export interface StepRuntimeEntry {
  step: PoseStep;
  status: PoseStepStatus;
  tryIndex: 1 | 2 | 3;
  spokenPrompts: string[];
  promptRepeatCount: number;
  lastPromptAtMs: number | null;
  parallelMetSamples: RollingPassSample[];
  confirmSamples: RollingPassSample[];
  audioSettledStartMs: number | null;
  activatedWhileSpeaking: boolean;
  activeStartedAtMs: number | null;
  violationStartMs: number | null;
  hadHardBlocker: boolean;
  mirroredAccepted: boolean;
  abstainedJoints: string[];
  compliance: ComplianceTracker | null;
  stillnessStartMs: number | null;
}

export type StepDirectorAudioAction =
  | { type: 'none' }
  | { type: 'speak_prompt'; clips: [string]; stepId: string; tryIndex: 1 | 2 | 3 }
  | {
      type: 'speak_affirmation_and_prompt';
      clips: [string, string];
      gapMs: number;
      completedStepId: string;
      nextStepId: string;
      tryIndex: 1;
    }
  | {
      type: 'speak_affirmation';
      clips: [string];
      completedStepId: string;
      softAccepted: boolean;
    };

export interface StepDirectorState {
  shotId: string;
  directorStage: DirectorStage;
  readyGate: ReadyGateState;
  steps: StepRuntimeEntry[];
  currentStepIndex: number;
  softAcceptedStepIds: string[];
  affirmedStepIds?: string[];
  hardBlockerSinceMs?: number | null;
  prevUpperBodyLandmarks: NormalizedLandmark[] | null;
  lastTickMs: number | null;
  lastExpressionCueAtMs?: number | null;
  telemetryHistory: StepTelemetryRecord[];
}

export interface StepDirectorTickInput {
  shot: ShotDirective;
  telemetry: StepEvalContext['telemetry'] &
    Partial<Pick<VisionTelemetry, 'activeCue' | 'activeCueKey'>>;
  rawLandmarks: NormalizedLandmark[] | null;
  faceBlendshapes: BlendshapeCategory[] | null;
  headPoseEuler?: HeadPoseEuler | null;
  restingBaseline?: Record<string, number> | null;
  isReadyGesture: boolean;
  isAudioSpeaking: boolean;
  requireReadyGesture?: boolean;
  nowMs: number;
}

export interface StepDirectorTickResult {
  state: StepDirectorState;
  directorStage: DirectorStage;
  isReadyForShot: boolean;
  readyGestureProgress: number;
  currentStepIndex: number;
  totalSteps: number;
  currentStepId: string | null;
  currentStepLabel: string | null;
  currentStepTry: 1 | 2 | 3;
  stepStatuses: Array<{ id: string; label: string; status: PoseStepStatus }>;
  softAcceptedStepIds: string[];
  activeCue: string;
  activeCueKey: string | null;
  audioAction: StepDirectorAudioAction;
  emittedTelemetry: StepTelemetryRecord[];
  mirroredPoseActive: boolean;
}

export interface ClickerOverrideResult {
  state: StepDirectorState;
  shouldTriggerCapture: boolean;
  audioAction: StepDirectorAudioAction;
  emittedTelemetry: StepTelemetryRecord[];
}

function createEmptyComplianceTracker(): ComplianceTracker {
  return {
    initialJointMeasured: {},
    prevJointMeasured: {},
    initialAnchorDistance: null,
    prevAnchorDistance: null,
    holdStartMs: null,
    lastMotionAtMs: null,
  };
}

function createStepRuntimeEntry(step: PoseStep): StepRuntimeEntry {
  return {
    step,
    status: 'pending',
    tryIndex: 1,
    spokenPrompts: [],
    promptRepeatCount: 0,
    lastPromptAtMs: null,
    parallelMetSamples: [],
    confirmSamples: [],
    audioSettledStartMs: null,
    activatedWhileSpeaking: false,
    activeStartedAtMs: null,
    violationStartMs: null,
    hadHardBlocker: false,
    mirroredAccepted: false,
    abstainedJoints: [],
    compliance: null,
    stillnessStartMs: null,
  };
}

export function createStepDirectorState(
  shot: ShotDirective,
  options?: { requireReadyGesture?: boolean; requireHandDrop?: boolean; notBeforeMs?: number }
): StepDirectorState {
  const poseSteps = derivePoseStepsForShot(shot);
  const detailFree = poseSteps.length === 0;
  const requireReady = options?.requireReadyGesture !== false && !detailFree;

  const directorStage: DirectorStage = detailFree
    ? 'detail_free'
    : requireReady
      ? 'stage1_opening'
      : 'stage2_steps';

  return {
    shotId: shot.id,
    directorStage,
    readyGate: createReadyGateState(!requireReady, {
      requireHandDrop: Boolean(options?.requireHandDrop),
      notBeforeMs: options?.notBeforeMs,
    }),
    steps: poseSteps.map(createStepRuntimeEntry),
    currentStepIndex: 0,
    softAcceptedStepIds: [],
    affirmedStepIds: [],
    hardBlockerSinceMs: null,
    prevUpperBodyLandmarks: null,
    lastTickMs: null,
    lastExpressionCueAtMs: null,
    telemetryHistory: [],
  };
}

function isExpressionStep(step: PoseStep): boolean {
  return (
    step.condition.kind === 'expression_lock' ||
    step.category === 'breath_expression'
  );
}

export function shouldEmitDialInClip(params: {
  hardBlockerActive: boolean;
  framingSuppressed?: boolean;
  dialInSpokenForShot: boolean;
}): boolean {
  if (params.dialInSpokenForShot) return false;
  if (params.hardBlockerActive || params.framingSuppressed) return false;
  return true;
}

export function appendStepTelemetryRecord(
  history: StepTelemetryRecord[],
  record: StepTelemetryRecord,
  maxEntries = STEP_TELEMETRY_BUFFER_MAX
): StepTelemetryRecord[] {
  const next = [...history, record];
  if (next.length <= maxEntries) return next;
  return next.slice(next.length - maxEntries);
}

export function isHardBlockerActive(
  shot: ShotDirective,
  telemetry: StepEvalContext['telemetry']
): { active: boolean; cue: string | null; key: string | null; immediate: boolean } {
  const skelGated = isSkeletonGatedShot(shot);
  const pitchDark =
    telemetry.exposureStatus === 'low-light' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance < 30;
  const brightGlare =
    telemetry.exposureStatus === 'bright' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance >= BRIGHT_GLARE_BLOCK_LUM;

  if (telemetry.orientationMismatch) {
    return {
      active: true,
      cue: 'Step into the frame until your shoulders and head are visible',
      key: 'framing:orientation',
      immediate: true,
    };
  }
  if (telemetry.turnedBackwards) {
    return {
      active: true,
      cue: 'Turn to face the camera',
      key: 'framing:face-camera',
      immediate: true,
    };
  }
  if (telemetry.framingIssue) {
    return { active: true, cue: telemetry.framingIssue, key: 'framing:adjust', immediate: false };
  }
  if (pitchDark) {
    return {
      active: true,
      cue: 'Too dark — move closer to a window or turn on a light',
      key: 'lighting:dark',
      immediate: true,
    };
  }
  if (telemetry.tiltIssue) {
    return { active: true, cue: telemetry.tiltIssue, key: 'tilt:level', immediate: false };
  }
  if (brightGlare) {
    return {
      active: true,
      cue: 'Bright glare — step out of direct light or pull a sheer curtain',
      key: 'lighting:bright',
      immediate: false,
    };
  }
  if (skelGated && !telemetry.isBodyVisible) {
    return {
      active: true,
      cue: 'Step into the frame until your shoulders and head are visible',
      key: 'framing:out-of-view',
      immediate: false,
    };
  }
  return { active: false, cue: null, key: null, immediate: false };
}

function isPauseAttemptTimerBlocker(
  shot: ShotDirective,
  telemetry: StepEvalContext['telemetry']
): boolean {
  const skelGated = isSkeletonGatedShot(shot);
  const pitchDark =
    telemetry.exposureStatus === 'low-light' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance < 30;
  const brightGlare =
    telemetry.exposureStatus === 'bright' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance >= BRIGHT_GLARE_BLOCK_LUM;

  return (
    Boolean(telemetry.orientationMismatch) ||
    Boolean(telemetry.turnedBackwards) ||
    pitchDark ||
    brightGlare ||
    Boolean(telemetry.tiltIssue) ||
    (skelGated && !telemetry.isBodyVisible)
  );
}

function landmarkVis(lm: NormalizedLandmark | undefined): number {
  return lm ? (lm.visibility ?? 0.8) : 0;
}

function detectAbstainedJoints(
  step: PoseStep,
  shot: ShotDirective,
  telemetry: StepEvalContext['telemetry'],
  rawLandmarks: NormalizedLandmark[] | null
): string[] {
  const jointIds = step.condition.jointIds;
  if (!jointIds || jointIds.length === 0 || !rawLandmarks) return [];

  const orientation = shot.postureOrientation ?? (shot.camera.framingMode === 'seated' ? 'seated' : 'standing');
  const armMinVis = orientation === 'prone_reclining' || orientation === 'seated' ? 0.3 : 0.45;
  const hipMinVis = orientation === 'prone_reclining' ? 0.25 : 0.35;

  const isArmVisible = (sIdx: number, eIdx: number, wIdx: number) =>
    landmarkVis(rawLandmarks[sIdx]) >= armMinVis &&
    landmarkVis(rawLandmarks[eIdx]) >= armMinVis &&
    landmarkVis(rawLandmarks[wIdx]) >= armMinVis;

  const hasLeftArm = isArmVisible(MP.LEFT_SHOULDER, MP.LEFT_ELBOW, MP.LEFT_WRIST);
  const hasRightArm = isArmVisible(MP.RIGHT_SHOULDER, MP.RIGHT_ELBOW, MP.RIGHT_WRIST);
  const hasHips =
    landmarkVis(rawLandmarks[MP.LEFT_HIP]) >= hipMinVis &&
    landmarkVis(rawLandmarks[MP.RIGHT_HIP]) >= hipMinVis;
  const hasEyesOrEars =
    (landmarkVis(rawLandmarks[MP.LEFT_EYE]) >= 0.35 &&
      landmarkVis(rawLandmarks[MP.RIGHT_EYE]) >= 0.35) ||
    (landmarkVis(rawLandmarks[MP.LEFT_EAR]) >= 0.35 &&
      landmarkVis(rawLandmarks[MP.RIGHT_EAR]) >= 0.35);

  const jointMap = new Map(telemetry.joints.map((j) => [j.id, j]));
  const abstained: string[] = [];

  for (const id of jointIds) {
    const jEval = jointMap.get(id);
    if (!jEval || jEval.visible === false || !jEval.aligned) continue;
    if (id === 'leftElbow' && !hasLeftArm && !telemetry.mirroredPoseActive) {
      abstained.push(id);
    } else if (id === 'rightElbow' && !hasRightArm && !telemetry.mirroredPoseActive) {
      abstained.push(id);
    } else if (id === 'torsoLean' && !hasHips) {
      abstained.push(id);
    } else if (id === 'headTilt' && !hasEyesOrEars) {
      abstained.push(id);
    }
  }
  return abstained;
}

function updateRollingSamples(
  samples: RollingPassSample[],
  passed: boolean,
  nowMs: number,
  windowMs: number
): RollingPassSample[] {
  return samples
    .filter((s) => nowMs - s.ts <= windowMs)
    .concat({ ts: nowMs, passed });
}

function isAutoSkippable(step: PoseStep): boolean {
  return (
    step.condition.kind !== 'expression_lock' &&
    step.condition.kind !== 'torso_orientation'
  );
}

function hasRollingAutoSkipMet(samples: RollingPassSample[], nowMs: number): boolean {
  if (samples.length < 2) return false;
  let lastPosIdx = -1;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    if (samples[i].passed) {
      lastPosIdx = i;
      break;
    }
  }
  if (lastPosIdx === -1) return false;
  if (nowMs - samples[lastPosIdx].ts > 200) return false;

  const lastPosTs = samples[lastPosIdx].ts;
  for (let i = 0; i <= lastPosIdx; i += 1) {
    if (!samples[i].passed) continue;
    const spanMs = lastPosTs - samples[i].ts;
    if (spanMs < STEP_AUTOSKIP_MET_MS) break;
    const slice = samples.slice(i);
    const passedCount = slice.reduce((acc, item) => acc + (item.passed ? 1 : 0), 0);
    if (passedCount / slice.length >= STEP_CONFIRM_PASS_RATIO) {
      return true;
    }
  }
  return false;
}

function hasConfirmationWindowPassed(samples: RollingPassSample[]): boolean {
  if (samples.length < 2) return false;
  const lastSample = samples[samples.length - 1];
  if (!lastSample.passed) return false;

  for (let i = 0; i < samples.length; i += 1) {
    if (!samples[i].passed) continue;
    const slice = samples.slice(i);
    const ticks = slice.length;
    if (ticks < 2) break;
    const spanMs = lastSample.ts - slice[0].ts;
    if (
      spanMs >= STEP_CONFIRM_WINDOW_MS ||
      (ticks >= 2 && spanMs >= STEP_CONFIRM_MIN_2TICK_SPAN_MS)
    ) {
      const passedCount = slice.reduce((acc, item) => acc + (item.passed ? 1 : 0), 0);
      if (passedCount / ticks >= STEP_CONFIRM_PASS_RATIO) {
        return true;
      }
    }
  }
  return false;
}

function pickUnspokenPrompt(step: PoseStep, spokenPrompts: string[], preferredTry: 1 | 2 | 3): string | null {
  const spokenSet = new Set(spokenPrompts);
  const preferred = step.prompts[preferredTry - 1];
  if (preferred && !spokenSet.has(preferred)) {
    return preferred;
  }
  for (const candidate of step.prompts) {
    if (candidate && !spokenSet.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function pickReentryPrompt(step: PoseStep, spokenPrompts: string[]): string | null {
  return spokenPrompts[0] ?? pickUnspokenPrompt(step, spokenPrompts, 1);
}

export function resolveStepAffirmation(text: string, isFinal: boolean): string {
  return text === 'Perfect.' && !isFinal ? 'Nice.' : text;
}

export function isHandAnchorAttempted(
  entry: StepRuntimeEntry,
  rawLandmarks: NormalizedLandmark[] | null,
  evalCtx: StepEvalContext
): boolean {
  if (entry.step.condition.kind !== 'hand_anchor') {
    return true;
  }
  if (evaluateStepCondition(entry.step, evalCtx, STEP_TOLERANCE_MULTIPLIERS[1]).passed) {
    return true;
  }
  if (!rawLandmarks || !entry.compliance) {
    return false;
  }
  const { initialAnchorDistance, prevAnchorDistance } = entry.compliance;
  if (
    initialAnchorDistance === null ||
    prevAnchorDistance === null ||
    initialAnchorDistance - prevAnchorDistance < COMPLIANCE_ANCHOR_DELTA
  ) {
    return false;
  }
  const isHeavilyShadowed =
    (evalCtx.telemetry.exposureStatus === 'low-light' &&
      typeof evalCtx.telemetry.ambientLuminance === 'number' &&
      evalCtx.telemetry.ambientLuminance < 45) ||
    evalCtx.telemetry.exposureStatus === 'backlit';
  const anchorTarget = entry.step.condition.anchorTarget ?? 'relaxed_side';
  const anchorSide = entry.step.condition.anchorSide ?? 'either';
  const anchorRes = evaluateHandAnchor(
    rawLandmarks,
    anchorTarget,
    anchorSide,
    (entry.step.allowMirror ?? true) && !isHeavilyShadowed,
    1.0
  );
  if (anchorRes.matchedSide === 'left') {
    const wrist = rawLandmarks[MP.LEFT_WRIST];
    const elbow = rawLandmarks[MP.LEFT_ELBOW];
    return Boolean(wrist && elbow && wrist.y < elbow.y);
  }
  if (anchorRes.matchedSide === 'right') {
    const wrist = rawLandmarks[MP.RIGHT_WRIST];
    const elbow = rawLandmarks[MP.RIGHT_ELBOW];
    return Boolean(wrist && elbow && wrist.y < elbow.y);
  }
  return false;
}

function getEffectiveJointMeasured(
  jointId: JointAngleTarget['id'],
  targetDeg: number,
  allowMirror: boolean,
  telemetry: StepEvalContext['telemetry']
): number | null {
  const jointMap = new Map(telemetry.joints.map((j) => [j.id, j]));
  const jEval = jointMap.get(jointId);
  if (!jEval || jEval.visible === false) return null;

  let best = jEval.measuredDeg;
  const bestDiff = Math.abs(best - targetDeg);

  if (allowMirror && !telemetry.mirroredPoseActive) {
    if (jointId === 'shoulderTilt' || jointId === 'headTilt' || jointId === 'torsoLean') {
      const mirrored = -jEval.measuredDeg;
      const diff = Math.abs(mirrored - targetDeg);
      if (diff < bestDiff) {
        best = mirrored;
      }
    } else if (jointId === 'leftElbow' || jointId === 'rightElbow') {
      const oppId = jointId === 'leftElbow' ? 'rightElbow' : 'leftElbow';
      const oppEval = jointMap.get(oppId);
      if (oppEval && oppEval.visible !== false) {
        const diff = Math.abs(oppEval.measuredDeg - targetDeg);
        if (diff < bestDiff) {
          best = oppEval.measuredDeg;
        }
      }
    }
  }

  return best;
}

function updateComplianceMotion(
  entry: StepRuntimeEntry,
  shot: ShotDirective,
  telemetry: StepEvalContext['telemetry'],
  rawLandmarks: NormalizedLandmark[] | null,
  hasHardBlocker: boolean,
  nowMs: number
): { entry: StepRuntimeEntry; confirmed: boolean } {
  if (entry.tryIndex < 2) {
    return { entry, confirmed: false };
  }

  const tracker: ComplianceTracker = entry.compliance
    ? {
        initialJointMeasured: { ...entry.compliance.initialJointMeasured },
        prevJointMeasured: { ...entry.compliance.prevJointMeasured },
        initialAnchorDistance: entry.compliance.initialAnchorDistance,
        prevAnchorDistance: entry.compliance.prevAnchorDistance,
        holdStartMs: entry.compliance.holdStartMs,
        lastMotionAtMs: entry.compliance.lastMotionAtMs,
      }
    : createEmptyComplianceTracker();

  const isHeavilyShadowed =
    (telemetry.exposureStatus === 'low-light' &&
      typeof telemetry.ambientLuminance === 'number' &&
      telemetry.ambientLuminance < 45) ||
    telemetry.exposureStatus === 'backlit';
  const allowMirror = Boolean(entry.step.allowMirror) && !isHeavilyShadowed;

  let directionalProgressMet = false;
  let perTickStill = true;
  let hasTrackedMetric = false;

  const targetMap = new Map(shot.jointTargets.map((t) => [t.id, t]));
  const jointIds = entry.step.condition.jointIds ?? [];

  for (const jointId of jointIds) {
    const target = targetMap.get(jointId);
    if (!target) continue;
    const measured = getEffectiveJointMeasured(jointId, target.targetDeg, allowMirror, telemetry);
    if (measured === null) continue;
    hasTrackedMetric = true;

    const initial = tracker.initialJointMeasured[jointId];
    if (initial === undefined) {
      tracker.initialJointMeasured[jointId] = measured;
    } else {
      const initialErr = Math.abs(initial - target.targetDeg);
      const currentErr = Math.abs(measured - target.targetDeg);
      if (initialErr - currentErr >= COMPLIANCE_ANGLE_DELTA_DEG) {
        directionalProgressMet = true;
      }
    }

    const prev = tracker.prevJointMeasured[jointId];
    if (prev !== undefined && Math.abs(measured - prev) >= COMPLIANCE_STILL_ANGLE_DELTA_DEG) {
      perTickStill = false;
      tracker.lastMotionAtMs = nowMs;
    }
    tracker.prevJointMeasured[jointId] = measured;
  }

  if (entry.step.condition.kind === 'hand_anchor' && rawLandmarks) {
    const anchorTarget = entry.step.condition.anchorTarget ?? 'relaxed_side';
    const anchorSide = entry.step.condition.anchorSide ?? 'either';
    const anchorRes = evaluateHandAnchor(
      rawLandmarks,
      anchorTarget,
      anchorSide,
      (entry.step.allowMirror ?? true) && !isHeavilyShadowed,
      1.0
    );
    if (anchorRes.matchedSide !== null && Number.isFinite(anchorRes.distanceNormalized)) {
      hasTrackedMetric = true;
      const dist = anchorRes.distanceNormalized;
      if (tracker.initialAnchorDistance === null) {
        tracker.initialAnchorDistance = dist;
      } else if (tracker.initialAnchorDistance - dist >= COMPLIANCE_ANCHOR_DELTA) {
        directionalProgressMet = true;
      }
      if (
        tracker.prevAnchorDistance !== null &&
        Math.abs(dist - tracker.prevAnchorDistance) >= COMPLIANCE_STILL_ANCHOR_DELTA
      ) {
        perTickStill = false;
        tracker.lastMotionAtMs = nowMs;
      }
      tracker.prevAnchorDistance = dist;
    }
  }

  if (!hasHardBlocker && hasTrackedMetric && directionalProgressMet && perTickStill) {
    if (tracker.holdStartMs === null) {
      tracker.holdStartMs = nowMs;
    }
    const confirmed = nowMs - tracker.holdStartMs >= COMPLIANCE_HOLD_MS;
    return {
      entry: { ...entry, compliance: tracker },
      confirmed,
    };
  }

  tracker.holdStartMs = null;
  return {
    entry: { ...entry, compliance: tracker },
    confirmed: false,
  };
}

function computeUpperBodyMaxDelta(
  prevLandmarks: NormalizedLandmark[] | null,
  currLandmarks: NormalizedLandmark[] | null
): number | null {
  if (!prevLandmarks || !currLandmarks) return null;
  let maxDelta = 0;
  let comparedCount = 0;

  for (const idx of UPPER_BODY_LANDMARK_INDICES) {
    const prev = prevLandmarks[idx];
    const curr = currLandmarks[idx];
    if (!prev || !curr) continue;
    if (landmarkVis(prev) < 0.25 || landmarkVis(curr) < 0.25) continue;
    const delta = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (Number.isFinite(delta)) {
      maxDelta = Math.max(maxDelta, delta);
      comparedCount += 1;
    }
  }

  return comparedCount > 0 ? maxDelta : null;
}

function cloneUpperBodyLandmarks(
  rawLandmarks: NormalizedLandmark[] | null
): NormalizedLandmark[] | null {
  if (!rawLandmarks) return null;
  return rawLandmarks.map((lm) => ({ ...lm }));
}

function buildStepTelemetryRecord(
  shotId: string,
  entry: StepRuntimeEntry,
  outcome: StepTelemetryRecord['outcome'],
  nowMs: number,
  softAcceptReason: StepTelemetryRecord['softAcceptReason'] = null
): StepTelemetryRecord {
  return {
    shotId,
    stepId: entry.step.id,
    stepCategory: entry.step.category,
    outcome,
    tries: outcome === 'skipped' ? 0 : entry.tryIndex,
    durationMs:
      outcome === 'skipped' || entry.activeStartedAtMs === null
        ? 0
        : Math.max(0, Math.round(nowMs - entry.activeStartedAtMs)),
    softAcceptReason,
    mirroredAccepted: entry.mirroredAccepted,
    abstainedJoints: [...entry.abstainedJoints],
    hadHardBlocker: entry.hadHardBlocker,
  };
}

function resolveStepCue(
  step: PoseStep,
  tryIndex: 1 | 2 | 3,
  shot: ShotDirective,
  telemetry: StepEvalContext['telemetry'] &
    Partial<Pick<VisionTelemetry, 'activeCue' | 'activeCueKey'>>,
  conditionResult?: StepConditionResult | null
): { cue: string; cueKey: string | null } {
  const hardBlocker = isHardBlockerActive(shot, telemetry);
  if (hardBlocker.active && hardBlocker.cue) {
    return { cue: hardBlocker.cue, cueKey: hardBlocker.key };
  }

  if (telemetry.activeCueKey === 'lighting:mirrored-shadow' && telemetry.activeCue) {
    return { cue: telemetry.activeCue, cueKey: telemetry.activeCueKey };
  }

  const jointIds = step.condition.jointIds ?? [];
  if (jointIds.length > 0) {
    const jointMap = new Map(telemetry.joints.map((j) => [j.id, j]));
    for (const id of jointIds) {
      const jEval = jointMap.get(id);
      if (jEval && jEval.visible === false && jEval.cue) {
        return { cue: jEval.cue, cueKey: `joint:${id}:occluded` };
      }
    }
  }

  if (step.condition.kind === 'expression_lock' && isExpressionGatedShot(shot) && !telemetry.isFaceVisible) {
    return {
      cue: 'Bring your face clearly into the light',
      cueKey: 'expr:no-face',
    };
  }

  if (conditionResult?.reason === 'head_yaw_high' && conditionResult.cue) {
    return { cue: conditionResult.cue, cueKey: 'head:yaw-high' };
  }
  if (conditionResult?.reason === 'head_pitch' && conditionResult.cue) {
    return { cue: conditionResult.cue, cueKey: 'head:pitch' };
  }
  if (conditionResult?.reason === 'eye_gaze' && conditionResult.cue) {
    return { cue: conditionResult.cue, cueKey: 'head:eye-gaze' };
  }

  return {
    cue: step.prompts[tryIndex - 1] ?? step.prompts[0],
    cueKey: `step:${step.id}:try${tryIndex}`,
  };
}

function advanceAfterFinishedStep(
  shotId: string,
  steps: StepRuntimeEntry[],
  completedIdx: number,
  affirmationText: string,
  isSoftAccepted: boolean,
  isAudioSpeaking: boolean,
  nowMs: number,
  emittedTelemetry: StepTelemetryRecord[],
  skipParallelCheck: boolean,
  affirmedStepIds: string[] = []
): {
  steps: StepRuntimeEntry[];
  directorStage: DirectorStage;
  currentStepIndex: number;
  audioAction: StepDirectorAudioAction;
  affirmedStepIds: string[];
} {
  const completedEntry = steps[completedIdx];
  const alreadyAffirmed = affirmedStepIds.includes(completedEntry.step.id);
  const nextAffirmedStepIds = alreadyAffirmed
    ? affirmedStepIds
    : [...affirmedStepIds, completedEntry.step.id];
  const nextSteps = steps.map((s) => ({ ...s }));

  for (let idx = completedIdx + 1; idx < nextSteps.length; idx += 1) {
    const candidate = nextSteps[idx];
    if (
      candidate.status === 'completed' ||
      candidate.status === 'soft_accepted' ||
      candidate.status === 'skipped'
    ) {
      continue;
    }

    if (
      !skipParallelCheck &&
      isAutoSkippable(candidate.step) &&
      hasRollingAutoSkipMet(candidate.parallelMetSamples, nowMs)
    ) {
      nextSteps[idx] = {
        ...candidate,
        status: 'skipped',
        confirmSamples: [],
        compliance: null,
        stillnessStartMs: null,
      };
      emittedTelemetry.push(buildStepTelemetryRecord(shotId, candidate, 'skipped', nowMs, null));
      continue;
    }

    const unspoken = pickUnspokenPrompt(candidate.step, candidate.spokenPrompts, 1);
    const nextSpoken = unspoken ? [...candidate.spokenPrompts, unspoken] : candidate.spokenPrompts;
    nextSteps[idx] = {
      ...candidate,
      status: 'active',
      tryIndex: 1,
      spokenPrompts: nextSpoken,
      promptRepeatCount: 0,
      lastPromptAtMs: unspoken ? nowMs : candidate.lastPromptAtMs,
      confirmSamples: [],
      audioSettledStartMs: isAudioSpeaking ? null : nowMs,
      activatedWhileSpeaking: isAudioSpeaking,
      activeStartedAtMs: nowMs,
      violationStartMs: null,
      hadHardBlocker: false,
      compliance: null,
      stillnessStartMs: null,
    };

    const intermediateAffirmation = resolveStepAffirmation(affirmationText, false);
    const audioAction: StepDirectorAudioAction = alreadyAffirmed
      ? unspoken
        ? {
            type: 'speak_prompt',
            clips: [unspoken],
            stepId: candidate.step.id,
            tryIndex: 1,
          }
        : { type: 'none' }
      : unspoken
        ? {
            type: 'speak_affirmation_and_prompt',
            clips: [intermediateAffirmation, unspoken],
            gapMs: STEP_SEQUENCE_GAP_MS,
            completedStepId: completedEntry.step.id,
            nextStepId: candidate.step.id,
            tryIndex: 1,
          }
        : {
            type: 'speak_affirmation',
            clips: [intermediateAffirmation],
            completedStepId: completedEntry.step.id,
            softAccepted: isSoftAccepted,
          };

    return {
      steps: nextSteps,
      directorStage: 'stage2_steps',
      currentStepIndex: idx,
      audioAction,
      affirmedStepIds: nextAffirmedStepIds,
    };
  }

  return {
    steps: nextSteps,
    directorStage: 'stage2_locked',
    currentStepIndex: Math.max(0, nextSteps.length - 1),
    audioAction: alreadyAffirmed
      ? { type: 'none' }
      : {
          type: 'speak_affirmation',
          clips: [resolveStepAffirmation(affirmationText, true)],
          completedStepId: completedEntry.step.id,
          softAccepted: isSoftAccepted,
        },
    affirmedStepIds: nextAffirmedStepIds,
  };
}

function buildTickResult(
  state: StepDirectorState,
  activeCue: string,
  activeCueKey: string | null,
  audioAction: StepDirectorAudioAction,
  emittedTelemetry: StepTelemetryRecord[],
  mirroredPoseActive: boolean
): StepDirectorTickResult {
  const activeEntry = state.steps[state.currentStepIndex];
  const isStage2 =
    state.directorStage === 'stage2_steps' ||
    state.directorStage === 'stage2_locked' ||
    state.directorStage === 'detail_free';

  return {
    state,
    directorStage: state.directorStage,
    isReadyForShot: isStage2,
    readyGestureProgress: state.readyGate.progress,
    currentStepIndex: state.currentStepIndex,
    totalSteps: state.steps.length,
    currentStepId:
      state.directorStage === 'stage2_steps' && activeEntry ? activeEntry.step.id : null,
    currentStepLabel:
      state.directorStage === 'stage2_steps' && activeEntry ? activeEntry.step.label : null,
    currentStepTry: activeEntry ? activeEntry.tryIndex : 1,
    stepStatuses: state.steps.map((s) => ({
      id: s.step.id,
      label: s.step.label,
      status: s.status,
    })),
    softAcceptedStepIds: [...state.softAcceptedStepIds],
    activeCue,
    activeCueKey,
    audioAction,
    emittedTelemetry,
    mirroredPoseActive,
  };
}

export function tickStepDirector(
  prevState: StepDirectorState,
  input: StepDirectorTickInput
): StepDirectorTickResult {
  const {
    shot,
    telemetry,
    rawLandmarks,
    faceBlendshapes,
    headPoseEuler,
    restingBaseline,
    isReadyGesture,
    isAudioSpeaking,
    requireReadyGesture = true,
    nowMs,
  } = input;

  const emittedTelemetry: StepTelemetryRecord[] = [];
  const mirroredPoseActive = Boolean(telemetry.mirroredPoseActive);

  if (prevState.directorStage === 'detail_free' || prevState.steps.length === 0) {
    const nextState: StepDirectorState = {
      ...prevState,
      directorStage: 'detail_free',
      readyGate: createReadyGateState(true),
      prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
      lastTickMs: nowMs,
    };
    const hardBlocker = isHardBlockerActive(shot, telemetry);
    return buildTickResult(
      nextState,
      hardBlocker.active && hardBlocker.cue
        ? hardBlocker.cue
        : 'Framing guide active — tap 3s Timer or Shutter when ready',
      hardBlocker.active ? hardBlocker.key : null,
      { type: 'none' },
      emittedTelemetry,
      mirroredPoseActive
    );
  }

  let state = prevState;
  let justEnteredStage2 = false;

  // Stage 1: Forgiving Ready Gate rolling tracker
  if (state.directorStage === 'stage1_opening') {
    const nextReady = !requireReadyGesture
      ? createReadyGateState(true)
      : tickReadyGate(state.readyGate, isReadyGesture, nowMs);

    if (!nextReady.unlocked) {
      const nextState: StepDirectorState = {
        ...state,
        readyGate: nextReady,
        prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
        lastTickMs: nowMs,
      };
      const hardBlocker = isHardBlockerActive(shot, telemetry);
      const cue =
        hardBlocker.active && hardBlocker.cue
          ? hardBlocker.cue
          : "Raise one hand above your head when you're ready";
      const cueKey = hardBlocker.active ? hardBlocker.key : 'ready:wait';
      return buildTickResult(
        nextState,
        cue,
        cueKey,
        { type: 'none' },
        emittedTelemetry,
        mirroredPoseActive
      );
    }

    state = {
      ...state,
      directorStage: 'stage2_steps',
      readyGate: nextReady,
    };
    justEnteredStage2 = true;
  }

  const evalCtx: StepEvalContext = {
    shot,
    telemetry,
    rawLandmarks,
    faceBlendshapes,
    headPoseEuler: headPoseEuler ?? telemetry.headPoseEuler,
    restingBaseline,
  };

  const hardBlocker = isHardBlockerActive(shot, telemetry);
  const pauseTimerBlocker = isPauseAttemptTimerBlocker(shot, telemetry);

  // Update parallel continuous 1.0x auto-skip rolling windows across ALL steps in parallel
  const cond1xByIdx = state.steps.map((entry) => evaluateStepCondition(entry.step, evalCtx, 1.0));
  let nextSteps: StepRuntimeEntry[] = state.steps.map((entry, idx) => {
    const cond1x = cond1xByIdx[idx];
    const parallelMetSamples = updateRollingSamples(
      entry.parallelMetSamples,
      cond1x.passed,
      nowMs,
      STEP_AUTOSKIP_WINDOW_MS
    );
    return {
      ...entry,
      parallelMetSamples,
    };
  });

  let softAcceptedIds = [...state.softAcceptedStepIds];
  let affirmedStepIds = [...(state.affirmedStepIds ?? [])];
  let directorStage: DirectorStage = state.directorStage;
  let currentStepIndex = state.currentStepIndex;
  let audioAction: StepDirectorAudioAction = { type: 'none' };
  let lastExpressionCueAtMs = state.lastExpressionCueAtMs ?? null;

  const activePreCheck = nextSteps[currentStepIndex];
  if (
    directorStage === 'stage2_steps' &&
    activePreCheck &&
    isExpressionStep(activePreCheck.step) &&
    isAudioSpeaking
  ) {
    lastExpressionCueAtMs = nowMs;
  }

  // Hard blocker regression when beyond step 0 or in stage2_locked.
  // Non-orientation, non-pitch-dark blockers must hold continuously >= ANCHOR_REGRESSION_DEBOUNCE_MS.
  if (hardBlocker.active && (directorStage === 'stage2_locked' || currentStepIndex > 0)) {
    const hbStart = state.hardBlockerSinceMs ?? nowMs;
    if (!hardBlocker.immediate && nowMs - hbStart < ANCHOR_REGRESSION_DEBOUNCE_MS) {
      const nextState: StepDirectorState = {
        ...state,
        directorStage,
        steps: nextSteps,
        currentStepIndex,
        softAcceptedStepIds: softAcceptedIds,
        affirmedStepIds,
        hardBlockerSinceMs: hbStart,
        prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
        lastTickMs: nowMs,
        lastExpressionCueAtMs,
        telemetryHistory: state.telemetryHistory,
      };
      const cur = nextSteps[currentStepIndex];
      const cue =
        directorStage === 'stage2_locked'
          ? 'Hold right there — perfect alignment'
          : cur
            ? (cur.step.prompts[cur.tryIndex - 1] ?? cur.step.prompts[0])
            : 'Hold right there — perfect alignment';
      const cueKey =
        directorStage === 'stage2_locked' || !cur
          ? null
          : `step:${cur.step.id}:try${cur.tryIndex}`;
      return buildTickResult(
        nextState,
        cue,
        cueKey,
        { type: 'none' },
        emittedTelemetry,
        mirroredPoseActive
      );
    }

    const regressTargetIdx = 0;
    const target = nextSteps[regressTargetIdx];
    const targetWasSoftAccepted = target.status === 'soft_accepted';
    if (targetWasSoftAccepted) {
      softAcceptedIds = softAcceptedIds.filter((id) => id !== target.step.id);
    }
    nextSteps[regressTargetIdx] = {
      ...target,
      status: 'active',
      tryIndex: 1,
      confirmSamples: [],
      audioSettledStartMs: isAudioSpeaking ? null : nowMs,
      activeStartedAtMs: nowMs,
      violationStartMs: null,
      hadHardBlocker: true,
      compliance: null,
      stillnessStartMs: null,
    };
    directorStage = 'stage2_steps';
    currentStepIndex = regressTargetIdx;

    const nextState: StepDirectorState = {
      ...state,
      directorStage,
      steps: nextSteps,
      currentStepIndex,
      softAcceptedStepIds: softAcceptedIds,
      affirmedStepIds,
      hardBlockerSinceMs: null,
      prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
      lastTickMs: nowMs,
      lastExpressionCueAtMs,
      telemetryHistory: state.telemetryHistory,
    };

    const resolved = resolveStepCue(
      nextSteps[currentStepIndex].step,
      nextSteps[currentStepIndex].tryIndex,
      shot,
      telemetry,
      null
    );
    return buildTickResult(
      nextState,
      resolved.cue,
      resolved.cueKey,
      { type: 'none' },
      emittedTelemetry,
      mirroredPoseActive
    );
  }

  const nextHardBlockerSinceMs: number | null = hardBlocker.active
    ? (state.hardBlockerSinceMs ?? nowMs)
    : null;

  // Re-check completed steps at 1.5x relaxed hold envelope (only when no hard blocker).
  // Restrict to k < currentStepIndex in stage2_steps (or all k in stage2_locked) so later
  // completed steps can never jump currentStepIndex forward and strand an earlier active step.
  if (!hardBlocker.active) {
    const regressionLimit =
      directorStage === 'stage2_locked' ? nextSteps.length : currentStepIndex;
    const activeEntry = nextSteps[currentStepIndex];
    const activeIsExprOrHead =
      directorStage === 'stage2_locked' ||
      activeEntry?.step.condition.kind === 'expression_lock' ||
      activeEntry?.step.condition.kind === 'head_pose_gaze';
    const expressionCueGuardActive =
      activeIsExprOrHead &&
      lastExpressionCueAtMs !== null &&
      (isAudioSpeaking || nowMs - lastExpressionCueAtMs < EXPRESSION_CUE_REGRESSION_GUARD_MS);
    let regressedIdx: number | null = null;
    for (let k = 0; k < nextSteps.length; k += 1) {
      const entry = nextSteps[k];
      if (k >= regressionLimit || entry.status !== 'completed') {
        if (entry.violationStartMs !== null) {
          nextSteps[k] = { ...entry, violationStartMs: null };
        }
        continue;
      }
      const holdCheck = evaluateStepCondition(
        entry.step,
        evalCtx,
        COMPLETED_HOLD_TOLERANCE_MULTIPLIER
      );
      if (holdCheck.passed) {
        if (entry.violationStartMs !== null) {
          nextSteps[k] = { ...entry, violationStartMs: null };
        }
      } else {
        const isGuardedAnchor =
          entry.step.condition.kind === 'hand_anchor' && activeIsExprOrHead;
        const debounceMs =
          activeIsExprOrHead && !isExpressionStep(entry.step)
            ? ANCHOR_REGRESSION_DEBOUNCE_MS
            : REGRESSION_DEBOUNCE_MS;
        let isUnmistakableViolation = true;
        if (isGuardedAnchor) {
          const anchorTarget = entry.step.condition.anchorTarget ?? 'relaxed_side';
          const anchorSide = entry.step.condition.anchorSide ?? 'either';
          const allowMirror = entry.step.allowMirror ?? true;
          const anchorRes = evaluateHandAnchor(
            rawLandmarks,
            anchorTarget,
            anchorSide,
            allowMirror,
            COMPLETED_HOLD_TOLERANCE_MULTIPLIER
          );
          const candidateSides: Array<'left' | 'right'> =
            anchorSide === 'either' || allowMirror ? ['right', 'left'] : [anchorSide];
          const wristBelowElbow =
            !!rawLandmarks &&
            (anchorTarget === 'collarbone' || anchorTarget === 'chin') &&
            candidateSides.every((side) => {
              const w = side === 'left' ? rawLandmarks[MP.LEFT_WRIST] : rawLandmarks[MP.RIGHT_WRIST];
              const e = side === 'left' ? rawLandmarks[MP.LEFT_ELBOW] : rawLandmarks[MP.RIGHT_ELBOW];
              return (
                !!w &&
                !!e &&
                (w.visibility ?? 1) >= 0.28 &&
                (e.visibility ?? 1) >= 0.3 &&
                w.y >= e.y
              );
            });
          isUnmistakableViolation =
            anchorRes.distanceNormalized >= 1.6 || wristBelowElbow;
        }
        if (!isUnmistakableViolation) {
          if (entry.violationStartMs !== null) {
            nextSteps[k] = { ...entry, violationStartMs: null };
          }
          continue;
        }
        const vStart = entry.violationStartMs ?? nowMs;
        if (!expressionCueGuardActive && nowMs - vStart >= debounceMs) {
          regressedIdx = k;
          break;
        }
        nextSteps[k] = { ...entry, violationStartMs: vStart };
      }
    }

    if (regressedIdx !== null) {
      const target = nextSteps[regressedIdx];
      const prompt = pickReentryPrompt(target.step, target.spokenPrompts);
      const nextSpoken =
        prompt && !target.spokenPrompts.includes(prompt)
          ? [...target.spokenPrompts, prompt]
          : target.spokenPrompts;
      nextSteps[regressedIdx] = {
        ...target,
        status: 'active',
        tryIndex: 1,
        spokenPrompts: nextSpoken,
        promptRepeatCount: 0,
        lastPromptAtMs: prompt ? nowMs : target.lastPromptAtMs,
        confirmSamples: [],
        audioSettledStartMs: isAudioSpeaking ? null : nowMs,
        activatedWhileSpeaking: isAudioSpeaking,
        activeStartedAtMs: nowMs,
        violationStartMs: null,
        compliance: null,
        stillnessStartMs: null,
      };
      directorStage = 'stage2_steps';
      currentStepIndex = regressedIdx;
      if (prompt) {
        audioAction = {
          type: 'speak_prompt',
          clips: [prompt],
          stepId: target.step.id,
          tryIndex: 1,
        };
      }
      const nextState: StepDirectorState = {
        ...state,
        directorStage,
        steps: nextSteps,
        currentStepIndex,
        softAcceptedStepIds: softAcceptedIds,
        affirmedStepIds,
        hardBlockerSinceMs: null,
        prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
        lastTickMs: nowMs,
      };
      const resolved = resolveStepCue(
        nextSteps[currentStepIndex].step,
        nextSteps[currentStepIndex].tryIndex,
        shot,
        telemetry,
        null
      );
      return buildTickResult(
        nextState,
        resolved.cue,
        resolved.cueKey,
        audioAction,
        emittedTelemetry,
        mirroredPoseActive
      );
    }
  }

  // If already in stage2_locked, stay locked
  if (directorStage === 'stage2_locked') {
    const nextState: StepDirectorState = {
      ...state,
      steps: nextSteps,
      affirmedStepIds,
      hardBlockerSinceMs: nextHardBlockerSinceMs,
      prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
      lastTickMs: nowMs,
    };
    return buildTickResult(
      nextState,
      hardBlocker.active && hardBlocker.cue
        ? hardBlocker.cue
        : 'Hold right there — perfect alignment',
      hardBlocker.active ? hardBlocker.key : null,
      { type: 'none' },
      emittedTelemetry,
      mirroredPoseActive
    );
  }

  // Initial activation when entering Stage 2 (or if current step is still 'pending')
  const curEntry = nextSteps[currentStepIndex];
  if (justEnteredStage2 || (curEntry && curEntry.status === 'pending')) {
    let activatedIdx: number | null = null;
    for (let idx = currentStepIndex; idx < nextSteps.length; idx += 1) {
      const candidate = nextSteps[idx];
      if (
        candidate.status === 'completed' ||
        candidate.status === 'soft_accepted' ||
        candidate.status === 'skipped'
      ) {
        continue;
      }
      if (
        isAutoSkippable(candidate.step) &&
        hasRollingAutoSkipMet(candidate.parallelMetSamples, nowMs)
      ) {
        nextSteps[idx] = { ...candidate, status: 'skipped' };
        emittedTelemetry.push(buildStepTelemetryRecord(shot.id, candidate, 'skipped', nowMs, null));
        continue;
      }
      const prompt = pickReentryPrompt(candidate.step, candidate.spokenPrompts);
      const nextSpoken =
        prompt && !candidate.spokenPrompts.includes(prompt)
          ? [...candidate.spokenPrompts, prompt]
          : candidate.spokenPrompts;
      nextSteps[idx] = {
        ...candidate,
        status: 'active',
        tryIndex: 1,
        spokenPrompts: nextSpoken,
        promptRepeatCount: 0,
        lastPromptAtMs: prompt ? nowMs : candidate.lastPromptAtMs,
        confirmSamples: [
          { ts: nowMs, passed: cond1xByIdx[idx].passed && !hardBlocker.active },
        ],
        audioSettledStartMs: isAudioSpeaking ? null : nowMs,
        activatedWhileSpeaking: isAudioSpeaking,
        activeStartedAtMs: nowMs,
        violationStartMs: null,
        hadHardBlocker: hardBlocker.active,
        compliance: null,
        stillnessStartMs: null,
      };
      currentStepIndex = idx;
      activatedIdx = idx;
      if (prompt) {
        audioAction = {
          type: 'speak_prompt',
          clips: [prompt],
          stepId: candidate.step.id,
          tryIndex: 1,
        };
      }
      break;
    }

    if (activatedIdx === null) {
      directorStage = 'stage2_locked';
      currentStepIndex = Math.max(0, nextSteps.length - 1);
      let nextHistory = state.telemetryHistory;
      for (const rec of emittedTelemetry) {
        nextHistory = appendStepTelemetryRecord(nextHistory, rec);
      }
      const nextState: StepDirectorState = {
        ...state,
        directorStage,
        steps: nextSteps,
        currentStepIndex,
        softAcceptedStepIds: softAcceptedIds,
        prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
        lastTickMs: nowMs,
        telemetryHistory: nextHistory,
      };
      return buildTickResult(
        nextState,
        'Hold right there — perfect alignment',
        null,
        { type: 'none' },
        emittedTelemetry,
        mirroredPoseActive
      );
    }

    let nextHistory = state.telemetryHistory;
    for (const rec of emittedTelemetry) {
      nextHistory = appendStepTelemetryRecord(nextHistory, rec);
    }
    const nextState: StepDirectorState = {
      ...state,
      directorStage: 'stage2_steps',
      steps: nextSteps,
      currentStepIndex,
      softAcceptedStepIds: softAcceptedIds,
      prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
      lastTickMs: nowMs,
      telemetryHistory: nextHistory,
    };
    const active = nextSteps[currentStepIndex];
    const resolved = resolveStepCue(active.step, active.tryIndex, shot, telemetry, null);
    return buildTickResult(
      nextState,
      resolved.cue,
      resolved.cueKey,
      audioAction,
      emittedTelemetry,
      mirroredPoseActive
    );
  }

  // Evaluate active step
  let active = { ...nextSteps[currentStepIndex] };
  if (hardBlocker.active) {
    active.hadHardBlocker = true;
  }
  const abstained = detectAbstainedJoints(active.step, shot, telemetry, rawLandmarks);
  if (abstained.length > 0) {
    active.abstainedJoints = Array.from(new Set([...active.abstainedJoints, ...abstained]));
  }
  if (mirroredPoseActive) {
    active.mirroredAccepted = true;
  }

  const tolMult = STEP_TOLERANCE_MULTIPLIERS[active.tryIndex];
  const condResult = evaluateStepCondition(active.step, evalCtx, tolMult);

  active.confirmSamples = updateRollingSamples(
    active.confirmSamples,
    condResult.passed && !hardBlocker.active,
    nowMs,
    STEP_CONFIRM_WINDOW_MS
  );

  // Track audio settle state
  if (isAudioSpeaking) {
    active.audioSettledStartMs = null;
  } else if (active.audioSettledStartMs === null) {
    active.audioSettledStartMs = nowMs;
  }

  const needsAudibleSettle =
    !isAutoSkippable(active.step) && active.activatedWhileSpeaking;
  const audibleSettled =
    !needsAudibleSettle ||
    (active.audioSettledStartMs !== null &&
      nowMs - active.audioSettledStartMs >= STEP_PROMPT_AUDIBLE_SETTLE_MS);

  // 1. Check rolling confirmation window (does not stall behind active speech unless gated for audible prompt settle)
  const confirmedByWindow =
    audibleSettled && hasConfirmationWindowPassed(active.confirmSamples);

  // 2. Check Compliance-Motion Confirmation on Try 2-3
  const complianceResult = updateComplianceMotion(
    active,
    shot,
    telemetry,
    rawLandmarks,
    hardBlocker.active,
    nowMs
  );
  active = complianceResult.entry;
  const confirmedByCompliance = audibleSettled && complianceResult.confirmed;

  if (confirmedByWindow || confirmedByCompliance) {
    active.status = 'completed';
    active.violationStartMs = null;
    nextSteps[currentStepIndex] = active;
    emittedTelemetry.push(buildStepTelemetryRecord(shot.id, active, 'completed', nowMs, null));

    const advanced = advanceAfterFinishedStep(
      shot.id,
      nextSteps,
      currentStepIndex,
      active.step.microAffirmation,
      false,
      isAudioSpeaking,
      nowMs,
      emittedTelemetry,
      false,
      affirmedStepIds
    );
    nextSteps = advanced.steps;
    directorStage = advanced.directorStage;
    currentStepIndex = advanced.currentStepIndex;
    audioAction = advanced.audioAction;
    affirmedStepIds = advanced.affirmedStepIds;
    if (
      directorStage === 'stage2_steps' &&
      nextSteps[currentStepIndex] &&
      isExpressionStep(nextSteps[currentStepIndex].step) &&
      audioAction.type !== 'none'
    ) {
      lastExpressionCueAtMs = nowMs;
    }

    let nextHistory = state.telemetryHistory;
    for (const rec of emittedTelemetry) {
      nextHistory = appendStepTelemetryRecord(nextHistory, rec);
    }
    const nextState: StepDirectorState = {
      ...state,
      directorStage,
      steps: nextSteps,
      currentStepIndex,
      softAcceptedStepIds: softAcceptedIds,
      affirmedStepIds,
      hardBlockerSinceMs: nextHardBlockerSinceMs,
      prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
      lastTickMs: nowMs,
      lastExpressionCueAtMs,
      telemetryHistory: nextHistory,
    };
    const nextActive = nextSteps[currentStepIndex];
    const cueInfo =
      directorStage === 'stage2_locked'
        ? { cue: 'Hold right there — perfect alignment', cueKey: null }
        : resolveStepCue(nextActive.step, nextActive.tryIndex, shot, telemetry, null);
    return buildTickResult(
      nextState,
      cueInfo.cue,
      cueInfo.cueKey,
      audioAction,
      emittedTelemetry,
      mirroredPoseActive
    );
  }

  // 3. Long-stillness auto-accept after Try 2 (>= 3,500ms continuous stillness without hard blocker).
  // Never soft-accept expression_lock; other kinds must pass at the widest tolerance envelope.
  if (
    active.tryIndex >= 2 &&
    !hardBlocker.active &&
    active.step.condition.kind !== 'expression_lock' &&
    isHandAnchorAttempted(active, rawLandmarks, evalCtx)
  ) {
    const maxDelta = computeUpperBodyMaxDelta(state.prevUpperBodyLandmarks, rawLandmarks);
    if (maxDelta !== null && maxDelta < LONG_STILLNESS_MAX_DELTA) {
      active.stillnessStartMs = active.stillnessStartMs ?? state.lastTickMs ?? nowMs;
      const wideCond = evaluateStepCondition(active.step, evalCtx, STEP_TOLERANCE_MULTIPLIERS[3]);
      if (nowMs - active.stillnessStartMs >= LONG_STILLNESS_AUTO_ACCEPT_MS && wideCond.passed) {
        active.status = 'soft_accepted';
        if (!softAcceptedIds.includes(active.step.id)) {
          softAcceptedIds = [...softAcceptedIds, active.step.id];
        }
        nextSteps[currentStepIndex] = active;
        emittedTelemetry.push(
          buildStepTelemetryRecord(shot.id, active, 'soft_accepted', nowMs, 'long_stillness')
        );

        const affirmation = active.step.microAffirmation || 'Right there.';
        const advanced = advanceAfterFinishedStep(
          shot.id,
          nextSteps,
          currentStepIndex,
          affirmation,
          true,
          isAudioSpeaking,
          nowMs,
          emittedTelemetry,
          false,
          affirmedStepIds
        );
        nextSteps = advanced.steps;
        directorStage = advanced.directorStage;
        currentStepIndex = advanced.currentStepIndex;
        audioAction = advanced.audioAction;
        affirmedStepIds = advanced.affirmedStepIds;

        let nextHistory = state.telemetryHistory;
        for (const rec of emittedTelemetry) {
          nextHistory = appendStepTelemetryRecord(nextHistory, rec);
        }
        const nextState: StepDirectorState = {
          ...state,
          directorStage,
          steps: nextSteps,
          currentStepIndex,
          softAcceptedStepIds: softAcceptedIds,
          affirmedStepIds,
          hardBlockerSinceMs: nextHardBlockerSinceMs,
          prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
          lastTickMs: nowMs,
          telemetryHistory: nextHistory,
        };
        const nextActive = nextSteps[currentStepIndex];
        const cueInfo =
          directorStage === 'stage2_locked'
            ? { cue: 'Hold right there — perfect alignment', cueKey: null }
            : resolveStepCue(nextActive.step, nextActive.tryIndex, shot, telemetry, null);
        return buildTickResult(
          nextState,
          cueInfo.cue,
          cueInfo.cueKey,
          audioAction,
          emittedTelemetry,
          mirroredPoseActive
        );
      }
    } else {
      active.stillnessStartMs = null;
    }
  } else {
    active.stillnessStartMs = null;
  }

  // 4. Prompt settle grace (900ms) + 2,800ms attempt window -> advance Try 1->2->3 -> Soft-Accept on Try 3
  const settledAt = active.audioSettledStartMs;
  if (!isAudioSpeaking && settledAt !== null && !pauseTimerBlocker) {
    const attemptStartMs = settledAt + STEP_AUDIO_SETTLE_GRACE_MS;
    if (nowMs >= attemptStartMs + STEP_ATTEMPT_WINDOW_MS) {
      if (active.tryIndex < 3) {
        const nextTry = (active.tryIndex + 1) as 2 | 3;
        const nextTryCond = evaluateStepCondition(
          active.step,
          evalCtx,
          STEP_TOLERANCE_MULTIPLIERS[nextTry]
        );
        const lastMotionAtMs = active.compliance?.lastMotionAtMs ?? null;
        const noRecentComplianceMotion =
          lastMotionAtMs === null || nowMs - lastMotionAtMs >= COMPLIANCE_HOLD_MS;
        const lastPromptRefMs = active.lastPromptAtMs ?? active.activeStartedAtMs;
        const enoughTimeSinceLastPrompt =
          lastPromptRefMs !== null && nowMs - lastPromptRefMs >= 6_000;
        const canonicalPrompt = active.spokenPrompts[0] ?? active.step.prompts[0];

        active.tryIndex = nextTry;
        if (
          !nextTryCond.passed &&
          noRecentComplianceMotion &&
          enoughTimeSinceLastPrompt &&
          active.promptRepeatCount < 1 &&
          canonicalPrompt &&
          telemetry.postureScore < 90
        ) {
          active.promptRepeatCount += 1;
          active.lastPromptAtMs = nowMs;
          audioAction = {
            type: 'speak_prompt',
            clips: [canonicalPrompt],
            stepId: active.step.id,
            tryIndex: nextTry,
          };
        }
        active.confirmSamples = [
          { ts: nowMs, passed: nextTryCond.passed && !hardBlocker.active },
        ];
        active.audioSettledStartMs = nowMs;
        if (nextTry === 2) {
          active = updateComplianceMotion(
            { ...active, compliance: createEmptyComplianceTracker() },
            shot,
            telemetry,
            rawLandmarks,
            hardBlocker.active,
            nowMs
          ).entry;
          active.stillnessStartMs = nowMs;
        }
      } else if (!hardBlocker.active) {
        if (
          active.step.condition.kind === 'expression_lock' &&
          (!telemetry.isFaceVisible || (condResult.metricValue ?? 0) < 55)
        ) {
          active.audioSettledStartMs = nowMs;
        } else if (
          active.step.condition.kind === 'hand_anchor' &&
          !isHandAnchorAttempted(active, rawLandmarks, evalCtx)
        ) {
          active.audioSettledStartMs = nowMs;
          const lastPromptRefMs = active.lastPromptAtMs ?? active.activeStartedAtMs;
          const enoughTimeSinceLastPrompt =
            lastPromptRefMs === null || nowMs - lastPromptRefMs >= 6_000;
          const canonicalPrompt = active.spokenPrompts[0] ?? active.step.prompts[0];
          if (
            active.promptRepeatCount < 2 &&
            enoughTimeSinceLastPrompt &&
            canonicalPrompt &&
            telemetry.postureScore < 90
          ) {
            active.promptRepeatCount += 1;
            active.lastPromptAtMs = nowMs;
            audioAction = {
              type: 'speak_prompt',
              clips: [canonicalPrompt],
              stepId: active.step.id,
              tryIndex: 3,
            };
          }
        } else {
        // Try 3 expired without hard blocker -> soft-accept
        active.status = 'soft_accepted';
        if (!softAcceptedIds.includes(active.step.id)) {
          softAcceptedIds = [...softAcceptedIds, active.step.id];
        }
        nextSteps[currentStepIndex] = active;
        emittedTelemetry.push(
          buildStepTelemetryRecord(shot.id, active, 'soft_accepted', nowMs, 'try3_timeout')
        );

        const advanced = advanceAfterFinishedStep(
          shot.id,
          nextSteps,
          currentStepIndex,
          'Right there.',
          true,
          isAudioSpeaking,
          nowMs,
          emittedTelemetry,
          false,
          affirmedStepIds
        );
        nextSteps = advanced.steps;
        directorStage = advanced.directorStage;
        currentStepIndex = advanced.currentStepIndex;
        audioAction = advanced.audioAction;
        affirmedStepIds = advanced.affirmedStepIds;

        let nextHistory = state.telemetryHistory;
        for (const rec of emittedTelemetry) {
          nextHistory = appendStepTelemetryRecord(nextHistory, rec);
        }
        const nextState: StepDirectorState = {
          ...state,
          directorStage,
          steps: nextSteps,
          currentStepIndex,
          softAcceptedStepIds: softAcceptedIds,
          affirmedStepIds,
          hardBlockerSinceMs: nextHardBlockerSinceMs,
          prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
          lastTickMs: nowMs,
          telemetryHistory: nextHistory,
        };
        const nextActive = nextSteps[currentStepIndex];
        const cueInfo =
          directorStage === 'stage2_locked'
            ? { cue: 'Hold right there — perfect alignment', cueKey: null }
            : resolveStepCue(nextActive.step, nextActive.tryIndex, shot, telemetry, null);
        return buildTickResult(
          nextState,
          cueInfo.cue,
          cueInfo.cueKey,
          audioAction,
          emittedTelemetry,
          mirroredPoseActive
        );
        }
      }
    }
  }

  nextSteps[currentStepIndex] = active;
  if (
    directorStage === 'stage2_steps' &&
    isExpressionStep(active.step) &&
    audioAction.type !== 'none'
  ) {
    lastExpressionCueAtMs = nowMs;
  }
  const nextState: StepDirectorState = {
    ...state,
    directorStage,
    steps: nextSteps,
    currentStepIndex,
    softAcceptedStepIds: softAcceptedIds,
    affirmedStepIds,
    hardBlockerSinceMs: nextHardBlockerSinceMs,
    prevUpperBodyLandmarks: cloneUpperBodyLandmarks(rawLandmarks),
    lastTickMs: nowMs,
    lastExpressionCueAtMs,
  };

  const resolved = resolveStepCue(active.step, active.tryIndex, shot, telemetry, condResult);
  return buildTickResult(
    nextState,
    resolved.cue,
    resolved.cueKey,
    audioAction,
    emittedTelemetry,
    mirroredPoseActive
  );
}

export function acceptCurrentStepByClicker(
  prevState: StepDirectorState,
  nowMs: number,
  isAudioSpeaking = false
): ClickerOverrideResult {
  if (prevState.directorStage === 'stage1_opening') {
    const nextSteps = prevState.steps.map((s) => ({ ...s }));
    let audioAction: StepDirectorAudioAction = { type: 'none' };
    let directorStage: DirectorStage = 'stage2_steps';
    const currentStepIndex = 0;

    if (nextSteps.length === 0) {
      directorStage = 'detail_free';
    } else {
      const first = nextSteps[0];
      const prompt = pickReentryPrompt(first.step, first.spokenPrompts);
      nextSteps[0] = {
        ...first,
        status: 'active',
        tryIndex: 1,
        spokenPrompts:
          prompt && !first.spokenPrompts.includes(prompt)
            ? [...first.spokenPrompts, prompt]
            : first.spokenPrompts,
        audioSettledStartMs: isAudioSpeaking ? null : nowMs,
        activatedWhileSpeaking: isAudioSpeaking,
        activeStartedAtMs: nowMs,
      };
      if (prompt) {
        audioAction = {
          type: 'speak_prompt',
          clips: [prompt],
          stepId: first.step.id,
          tryIndex: 1,
        };
      }
    }

    return {
      state: {
        ...prevState,
        directorStage,
        readyGate: createReadyGateState(true),
        steps: nextSteps,
        currentStepIndex,
      },
      shouldTriggerCapture: false,
      audioAction,
      emittedTelemetry: [],
    };
  }

  if (prevState.directorStage === 'stage2_locked' || prevState.directorStage === 'detail_free') {
    return {
      state: prevState,
      shouldTriggerCapture: true,
      audioAction: { type: 'none' },
      emittedTelemetry: [],
    };
  }

  const active = prevState.steps[prevState.currentStepIndex];
  if (!active) {
    return {
      state: { ...prevState, directorStage: 'stage2_locked' },
      shouldTriggerCapture: true,
      audioAction: { type: 'none' },
      emittedTelemetry: [],
    };
  }

  const isFinalStep = prevState.currentStepIndex >= prevState.steps.length - 1;
  const updatedActive: StepRuntimeEntry = {
    ...active,
    status: 'soft_accepted',
  };
  const nextSteps = prevState.steps.map((s, idx) =>
    idx === prevState.currentStepIndex ? updatedActive : { ...s }
  );
  const softAcceptedIds = prevState.softAcceptedStepIds.includes(active.step.id)
    ? [...prevState.softAcceptedStepIds]
    : [...prevState.softAcceptedStepIds, active.step.id];

  const record = buildStepTelemetryRecord(
    prevState.shotId,
    updatedActive,
    'clicker_accepted',
    nowMs,
    'clicker_override'
  );
  const emittedTelemetry: StepTelemetryRecord[] = [record];

  if (isFinalStep) {
    const nextHistory = appendStepTelemetryRecord(prevState.telemetryHistory, record);
    return {
      state: {
        ...prevState,
        directorStage: 'stage2_locked',
        steps: nextSteps,
        softAcceptedStepIds: softAcceptedIds,
        telemetryHistory: nextHistory,
      },
      shouldTriggerCapture: true,
      audioAction: { type: 'none' },
      emittedTelemetry,
    };
  }

  const advanced = advanceAfterFinishedStep(
    prevState.shotId,
    nextSteps,
    prevState.currentStepIndex,
    active.step.microAffirmation || 'Right there.',
    true,
    isAudioSpeaking,
    nowMs,
    emittedTelemetry,
    false,
    prevState.affirmedStepIds ?? []
  );

  let nextHistory = prevState.telemetryHistory;
  for (const rec of emittedTelemetry) {
    nextHistory = appendStepTelemetryRecord(nextHistory, rec);
  }

  return {
    state: {
      ...prevState,
      directorStage: advanced.directorStage,
      steps: advanced.steps,
      currentStepIndex: advanced.currentStepIndex,
      softAcceptedStepIds: softAcceptedIds,
      affirmedStepIds: advanced.affirmedStepIds,
      telemetryHistory: nextHistory,
    },
    shouldTriggerCapture: false,
    audioAction: advanced.audioAction,
    emittedTelemetry,
  };
}
