import type {
  CameraPrefs,
  JointAngleTarget,
  PoseStep,
  ShotDirective,
  VisionTelemetry,
} from '@/src/types/shoot';
import {
  BRIGHT_GLARE_BLOCK_LUM,
  consumeCueVoiceBudget,
  type CueVoiceBudget,
  drawViewfinderOverlay,
  resolveSoftAcceptedGates,
  TILT_EXIT_TOLERANCE_DEG,
  type SoftAcceptedGates,
} from '@/src/utils/poseEngine';

export const AUTO_LOCK_HOLD_MS = 1200;
export const AUTO_ABORT_COOLDOWN_MS = 1800;
export const COUNTDOWN_STEPS = [3, 2, 1] as const;
export const COUNTDOWN_SLICE_MS = 500;
export const COUNTDOWN_SLICES_PER_STEP = 2;

export const EXPOSURE_ADVISORY_VOICE_MAX_SPOKEN = 2;
export const EXPOSURE_ADVISORY_VOICE_BACKOFF_MS = 25_000;

export const STEP_CUE_VOICE_MAX_SPOKEN = 3;
export const STEP_CUE_VOICE_BACKOFFS_MS = [12_000, 20_000] as const;
export const POSE_LOST_BUDGET_RESET_MS = 3_000;
export const PENDING_STEP_PROMPT_MAX_AGE_MS = 8_000;

export interface PendingStepPrompt {
  stepId: string;
  clip: string;
  at: number;
}

export function extractPendingStepPrompt(
  action:
    | { type: 'none' }
    | { type: 'speak_prompt'; clips: [string]; stepId: string }
    | { type: 'speak_affirmation_and_prompt'; clips: [string, string]; nextStepId: string }
    | { type: 'speak_affirmation'; clips: [string] },
  nowMs: number
): PendingStepPrompt | null {
  if (action.type === 'speak_prompt' && action.clips[0]) {
    return { stepId: action.stepId, clip: action.clips[0], at: nowMs };
  }
  if (action.type === 'speak_affirmation_and_prompt' && action.clips[1]) {
    return { stepId: action.nextStepId, clip: action.clips[1], at: nowMs };
  }
  return null;
}

export function evaluatePendingStepPrompt(input: {
  pending: PendingStepPrompt | null;
  activeStepId: string | null;
  nowMs: number;
  paused: boolean;
  countdownActive: boolean;
  inPostCapture: boolean;
  postUnlockQuietUntilMs: number;
  resumeSuppressUntilMs: number;
  framingSuppressed: boolean;
  audioBusy: boolean;
}): {
  action: 'none' | 'replay' | 'clear';
  pending: PendingStepPrompt | null;
} {
  const { pending } = input;
  if (!pending) return { action: 'none', pending: null };
  if (
    !input.activeStepId ||
    input.activeStepId !== pending.stepId ||
    input.nowMs - pending.at > PENDING_STEP_PROMPT_MAX_AGE_MS
  ) {
    return { action: 'clear', pending: null };
  }
  if (
    input.paused ||
    input.countdownActive ||
    input.inPostCapture ||
    input.nowMs < input.postUnlockQuietUntilMs ||
    input.nowMs < input.resumeSuppressUntilMs ||
    input.framingSuppressed ||
    input.audioBusy
  ) {
    return { action: 'none', pending };
  }
  return { action: 'replay', pending };
}

export function shouldSuppressDuplicateStepPrompt(input: {
  urgent: boolean;
  clip: string | null | undefined;
  lastSpokenStepClip: string | null;
  postureScore: number;
}): boolean {
  if (input.urgent || !input.clip || !input.lastSpokenStepClip) return false;
  return input.clip === input.lastSpokenStepClip && input.postureScore >= 90;
}

export const POST_CAPTURE_BREATHING_BEAT_MS = 4_500;
export const RESUME_CUE_SUPPRESS_MS = 2_500;
export const RESUME_INTERRUPTED_REPLAY_DELAY_MS = 1_200;
export const LEAD_IN_SETTLE_MS = 300;
export const READY_REMINDER_POST_BRIEF_DELAY_MS = 30_000;

export const MOTION_FLINCH_THRESHOLD = 0.035;
export const FACELESS_MOTION_FLINCH_MULTIPLIER = 1.4;
export const MOTION_FLINCH_CONSECUTIVE_FRAMES = 2;
export const MOTION_FLINCH_HOLD_MS = 700;

const CORE_MOTION_LANDMARK_INDICES = [0, 11, 12] as const;
export const CORE_MOTION_MIN_VISIBILITY = 0.5;

export function getMotionFlinchThreshold(isFacelessOrBackView: boolean): number {
  return isFacelessOrBackView
    ? MOTION_FLINCH_THRESHOLD * FACELESS_MOTION_FLINCH_MULTIPLIER
    : MOTION_FLINCH_THRESHOLD;
}

export function updateMotionFlinchStreak(
  prevStreak: number,
  delta: number,
  threshold: number
): { streak: number; triggered: boolean } {
  if (Number.isFinite(delta) && delta >= threshold) {
    const streak = prevStreak + 1;
    return { streak, triggered: streak >= MOTION_FLINCH_CONSECUTIVE_FRAMES };
  }
  return { streak: 0, triggered: false };
}

export function consumeStepCueVoiceBudget(
  budget: CueVoiceBudget,
  nowMs: number
): { allowed: boolean; budget: CueVoiceBudget } {
  const backoffMs =
    STEP_CUE_VOICE_BACKOFFS_MS[
      Math.min(budget.spokenCount, STEP_CUE_VOICE_BACKOFFS_MS.length - 1)
    ]!;
  return consumeCueVoiceBudget(budget, nowMs, {
    maxSpoken: STEP_CUE_VOICE_MAX_SPOKEN,
    backoffMs,
  });
}

export function isAnyHandAboveShoulderLine(
  landmarks: Array<MotionLandmarkLike> | null | undefined,
  minVisibility = 0.35
): boolean {
  if (!landmarks || landmarks.length <= 16) return false;
  const pairs: ReadonlyArray<readonly [number, number]> = [
    [15, 11],
    [16, 12],
  ];
  for (const [wristIdx, shoulderIdx] of pairs) {
    const wrist = landmarks[wristIdx];
    const shoulder = landmarks[shoulderIdx];
    if (!wrist || !shoulder) continue;
    if ((wrist.visibility ?? 1) < minVisibility) continue;
    if ((shoulder.visibility ?? 1) < minVisibility) continue;
    if (
      !Number.isFinite(wrist.y) ||
      !Number.isFinite(shoulder.y)
    ) {
      continue;
    }
    if (wrist.y < shoulder.y) return true;
  }
  return false;
}

export interface MotionLandmarkLike {
  x: number;
  y: number;
  visibility?: number;
}

export function isTiltStillOutOfLevel(
  deviceTiltDeg: number,
  targetTiltDeg: number,
  hasReceivedSample: boolean,
  suppressUntilMs: number,
  nowMs: number
): boolean {
  if (
    !hasReceivedSample ||
    !Number.isFinite(deviceTiltDeg) ||
    !Number.isFinite(targetTiltDeg) ||
    nowMs < suppressUntilMs
  ) {
    return false;
  }
  return Math.abs(deviceTiltDeg - targetTiltDeg) >= TILT_EXIT_TOLERANCE_DEG;
}

export function computeLandmarkMotionDelta(
  prev: Array<MotionLandmarkLike> | null | undefined,
  cur: Array<MotionLandmarkLike> | null | undefined
): number {
  if (!prev || !cur) return 0;
  let maxDelta = 0;
  for (const idx of CORE_MOTION_LANDMARK_INDICES) {
    const prevLm = prev[idx];
    const curLm = cur[idx];
    if (!prevLm || !curLm) continue;
    if ((prevLm.visibility ?? 1) < CORE_MOTION_MIN_VISIBILITY) continue;
    if ((curLm.visibility ?? 1) < CORE_MOTION_MIN_VISIBILITY) continue;
    if (
      !Number.isFinite(prevLm.x) ||
      !Number.isFinite(prevLm.y) ||
      !Number.isFinite(curLm.x) ||
      !Number.isFinite(curLm.y)
    ) {
      continue;
    }
    const dist = Math.hypot(curLm.x - prevLm.x, curLm.y - prevLm.y);
    if (dist > maxDelta) {
      maxDelta = dist;
    }
  }
  return maxDelta;
}

export const LEAD_IN_QUIET_MS = 1800;
export const LEAD_IN_MAX_WAIT_MS = 8000;
export const BURST_SAVED_QUIET_MS = 250;
export const BURST_SAVED_MAX_WAIT_MS = 3000;

export const READY_REMINDER_INITIAL_DELAY_MS = 18_000;
export const READY_REMINDER_BACKOFFS_MS = [18_000, 30_000, 45_000] as const;
export const READY_REMINDER_MAX = 2;

export interface ReadyReminderState {
  count: number;
  nextDueAt: number;
}

export function nextReadyReminder(
  state: ReadyReminderState,
  nowMs: number
): { fire: boolean; next: ReadyReminderState } {
  if (state.count >= READY_REMINDER_MAX || nowMs < state.nextDueAt) {
    return { fire: false, next: state };
  }
  const nextCount = state.count + 1;
  const nextDueAt =
    nextCount >= READY_REMINDER_MAX
      ? Number.POSITIVE_INFINITY
      : nowMs +
        READY_REMINDER_BACKOFFS_MS[
          Math.min(nextCount, READY_REMINDER_BACKOFFS_MS.length - 1)
        ]!;
  return {
    fire: true,
    next: {
      count: nextCount,
      nextDueAt,
    },
  };
}

export interface WaitForSpeechQuietParams {
  isAudioBusy: () => boolean;
  getLastSpeechActivityMs?: () => number | null;
  quietMs: number;
  maxWaitMs: number;
  pollMs?: number;
  isCancelled?: () => boolean;
  delayFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

export async function waitForSpeechQuiet({
  isAudioBusy,
  getLastSpeechActivityMs,
  quietMs,
  maxWaitMs,
  pollMs = 100,
  isCancelled,
  delayFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowFn = () => Date.now(),
}: WaitForSpeechQuietParams): Promise<'quiet' | 'timeout' | 'cancelled'> {
  const startMs = nowFn();
  let lastBusyAt = -Infinity;

  while (true) {
    if (isCancelled?.()) {
      return 'cancelled';
    }
    const now = nowFn();
    const externalBusyAt = getLastSpeechActivityMs?.();
    if (
      typeof externalBusyAt === 'number' &&
      Number.isFinite(externalBusyAt) &&
      externalBusyAt > lastBusyAt
    ) {
      lastBusyAt = externalBusyAt;
    }
    if (isAudioBusy()) {
      lastBusyAt = now;
    } else if (now - lastBusyAt >= quietMs) {
      return 'quiet';
    }
    if (now - startMs >= maxWaitMs) {
      return 'timeout';
    }
    const remainingMs = Math.max(0, maxWaitMs - (now - startMs));
    await delayFn(Math.min(pollMs, remainingMs));
  }
}

export function isPreviewMirrored(
  facingMode: CameraPrefs['facingMode'],
  mirrorPreview: boolean
): boolean {
  return facingMode === 'user' && mirrorPreview;
}

export function shouldClearFaceCache(p: {
  exprGated: boolean;
  faceHidden?: boolean;
  faceCount: number | null;
  torsoTurnedBackwards: boolean;
  faceLandmarksOccluded: boolean;
}): boolean {
  return (
    (p.exprGated || Boolean(p.faceHidden)) &&
    (p.faceCount === 0 || p.torsoTurnedBackwards || p.faceLandmarksOccluded)
  );
}

export function resolveSetupStartAction(p: {
  readyGateActive: boolean;
}): 'confirm_ready_with_brief' | 'close_and_brief' {
  return p.readyGateActive ? 'confirm_ready_with_brief' : 'close_and_brief';
}

export interface RenderDirectorOverlayTickParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  shot: ShotDirective;
  telemetry: VisionTelemetry;
  prefs: Pick<CameraPrefs, 'facingMode' | 'mirrorPreview' | 'skeletonOpacity'>;
  paused?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  drawOverlay?: typeof drawViewfinderOverlay;
}

export function renderDirectorOverlayTick({
  ctx,
  width,
  height,
  shot,
  telemetry,
  prefs,
  videoWidth,
  videoHeight,
  drawOverlay = drawViewfinderOverlay,
}: RenderDirectorOverlayTickParams): boolean {
  const mirrored = isPreviewMirrored(prefs.facingMode, prefs.mirrorPreview);
  if (typeof videoWidth === 'number' && typeof videoHeight === 'number') {
    drawOverlay(
      ctx,
      width,
      height,
      shot,
      telemetry,
      prefs.skeletonOpacity,
      mirrored,
      videoWidth,
      videoHeight
    );
  } else {
    drawOverlay(ctx, width, height, shot, telemetry, prefs.skeletonOpacity, mirrored);
  }
  return mirrored;
}

export interface ShouldAbortAutoCountdownParams {
  source: 'auto' | 'manual';
  suppressAutoShutter: boolean;
  simulatorEnabled: boolean;
  skeletonGated: boolean;
  expressionGated: boolean;
  isMoving?: boolean;
  shot?: ShotDirective;
  steps?: PoseStep[];
  telemetry: Pick<VisionTelemetry, 'isBodyVisible' | 'framingIssue' | 'postureScore' | 'isFaceVisible'> &
    Partial<
      Pick<
        VisionTelemetry,
        'tiltIssue' | 'joints' | 'exposureStatus' | 'ambientLuminance' | 'softAcceptedStepIds'
      >
    >;
}

function resolveSoftGatesForAbort(
  softAcceptedStepIds?: string[],
  shot?: ShotDirective,
  steps?: PoseStep[]
): SoftAcceptedGates {
  if (!softAcceptedStepIds || softAcceptedStepIds.length === 0) {
    return { joints: new Set(), expression: false };
  }
  if (shot) {
    const effectiveShot =
      steps && steps.length > 0 && (!shot.steps || shot.steps.length === 0)
        ? { ...shot, steps }
        : shot;
    return resolveSoftAcceptedGates(effectiveShot, softAcceptedStepIds);
  }
  const joints = new Set<JointAngleTarget['id']>();
  let expression = false;
  if (steps && steps.length > 0) {
    const acceptedSet = new Set(softAcceptedStepIds);
    for (const step of steps) {
      if (!acceptedSet.has(step.id)) continue;
      for (const jointId of step.condition.jointIds ?? []) {
        joints.add(jointId);
      }
      if (step.condition.kind === 'expression_lock' || step.category === 'breath_expression') {
        expression = true;
      }
    }
  }
  return { joints, expression };
}

export function shouldAbortAutoCountdown({
  source,
  suppressAutoShutter,
  simulatorEnabled,
  skeletonGated,
  expressionGated,
  isMoving,
  shot,
  steps,
  telemetry,
}: ShouldAbortAutoCountdownParams): boolean {
  if (source !== 'auto') return false;
  if (suppressAutoShutter) return true;
  if (simulatorEnabled) return false;
  if (isMoving) return true;
  if (
    telemetry.exposureStatus === 'low-light' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance < 30
  ) {
    return true;
  }
  if (
    telemetry.exposureStatus === 'bright' &&
    typeof telemetry.ambientLuminance === 'number' &&
    telemetry.ambientLuminance >= BRIGHT_GLARE_BLOCK_LUM
  ) {
    return true;
  }
  if (telemetry.tiltIssue) {
    return true;
  }

  const softGates = resolveSoftGatesForAbort(telemetry.softAcceptedStepIds, shot, steps);

  if (skeletonGated) {
    if (!telemetry.isBodyVisible || Boolean(telemetry.framingIssue)) {
      return true;
    }
    if (Array.isArray(telemetry.joints) && telemetry.joints.length > 0) {
      if (telemetry.joints.some((j) => !softGates.joints.has(j.id) && j.visible === false)) {
        return true;
      }
      if (softGates.joints.size > 0) {
        const weightMap = new Map<JointAngleTarget['id'], number>();
        if (shot) {
          for (const t of shot.jointTargets) {
            weightMap.set(t.id, t.weight);
          }
        }
        let weightedSum = 0;
        let totalWeight = 0;
        for (const joint of telemetry.joints) {
          const weight = weightMap.get(joint.id) ?? 1;
          const rawScore = Number.isFinite(joint.score) ? joint.score : 0;
          const effScore = softGates.joints.has(joint.id) ? Math.max(80, rawScore) : rawScore;
          weightedSum += effScore * weight;
          totalWeight += weight;
        }
        const effectivePostureScore =
          totalWeight > 0 ? Math.round(weightedSum / totalWeight) : telemetry.postureScore;
        if (!Number.isFinite(effectivePostureScore) || effectivePostureScore < 65) {
          return true;
        }
      } else if (telemetry.postureScore < 65) {
        return true;
      }
    } else if (softGates.joints.size === 0 && telemetry.postureScore < 65) {
      return true;
    }
  }

  if (expressionGated && !softGates.expression && !telemetry.isFaceVisible) {
    return true;
  }
  return false;
}

export interface EvaluateAutoLockHoldParams {
  isAligned: boolean;
  autoShutter: boolean;
  suppressAutoShutter: boolean;
  countdownActive: boolean;
  isMoving?: boolean;
  nowMs: number;
  cooldownCheckMs?: number;
  cooldownUntilMs: number;
  lockStartMs: number | null;
  holdDurationMs?: number;
}

export interface EvaluateAutoLockHoldResult {
  lockStartMs: number | null;
  lockProgress: number;
  shouldTriggerCountdown: boolean;
}

export function evaluateAutoLockHold({
  isAligned,
  autoShutter,
  suppressAutoShutter,
  countdownActive,
  isMoving,
  nowMs,
  cooldownCheckMs = nowMs,
  cooldownUntilMs,
  lockStartMs,
  holdDurationMs = AUTO_LOCK_HOLD_MS,
}: EvaluateAutoLockHoldParams): EvaluateAutoLockHoldResult {
  if (
    !isMoving &&
    isAligned &&
    autoShutter &&
    !suppressAutoShutter &&
    !countdownActive &&
    cooldownCheckMs > cooldownUntilMs
  ) {
    const nextLockStartMs = lockStartMs ?? nowMs;
    const lockProgress = Math.min(1, Math.max(0, (nowMs - nextLockStartMs) / holdDurationMs));
    return {
      lockStartMs: nextLockStartMs,
      lockProgress,
      shouldTriggerCountdown: lockProgress >= 1,
    };
  }
  return {
    lockStartMs: null,
    lockProgress: 0,
    shouldTriggerCountdown: false,
  };
}

export interface RunCountdownSequenceParams {
  source: 'auto' | 'manual';
  skeletonGated: boolean;
  expressionGated: boolean;
  simulatorEnabled: boolean;
  voiceCoach: boolean;
  shot?: ShotDirective;
  poseSteps?: PoseStep[];
  isCancelled: () => boolean;
  isAutoShutterSuppressed: () => boolean;
  isSubjectMoving?: () => boolean;
  getTelemetry: () => ShouldAbortAutoCountdownParams['telemetry'];
  onStep: (step: number) => void;
  onLeadIn?: () => void | Promise<void>;
  onCountdownTick?: (isFinal: boolean, step: number) => void;
  onSpeakCue?: (cue: string, interrupt: boolean) => void;
  onAbort: (info: { cooldownUntilMs: number; reason: 'movement' | 'suppressed' }) => void;
  onComplete: () => void;
  isAudioBusy?: () => boolean;
  getLastSpeechActivityMs?: () => number | null;
  leadInQuietMs?: number;
  leadInMaxWaitMs?: number;
  delayFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  steps?: readonly number[];
  sliceMs?: number;
  slicesPerStep?: number;
  abortCooldownMs?: number;
}

export type CountdownSequenceOutcome = 'completed' | 'aborted' | 'cancelled';

export async function runCountdownSequence({
  source,
  skeletonGated,
  expressionGated,
  simulatorEnabled,
  voiceCoach,
  shot,
  poseSteps,
  isCancelled,
  isAutoShutterSuppressed,
  isSubjectMoving,
  getTelemetry,
  onStep,
  onLeadIn,
  onCountdownTick,
  onSpeakCue,
  onAbort,
  onComplete,
  isAudioBusy,
  getLastSpeechActivityMs,
  leadInQuietMs = LEAD_IN_QUIET_MS,
  leadInMaxWaitMs = LEAD_IN_MAX_WAIT_MS,
  delayFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowFn = () => Date.now(),
  steps = COUNTDOWN_STEPS,
  sliceMs = COUNTDOWN_SLICE_MS,
  slicesPerStep = COUNTDOWN_SLICES_PER_STEP,
  abortCooldownMs = AUTO_ABORT_COOLDOWN_MS,
}: RunCountdownSequenceParams): Promise<CountdownSequenceOutcome> {
  if (voiceCoach && source === 'auto' && onLeadIn) {
    if (isCancelled()) {
      return 'cancelled';
    }
    if (isAutoShutterSuppressed()) {
      onAbort({ cooldownUntilMs: nowFn() + abortCooldownMs, reason: 'suppressed' });
      return 'aborted';
    }
    if (isAudioBusy) {
      const quietOutcome = await waitForSpeechQuiet({
        isAudioBusy,
        getLastSpeechActivityMs,
        quietMs: leadInQuietMs,
        maxWaitMs: leadInMaxWaitMs,
        isCancelled,
        delayFn,
        nowFn,
      });
      if (quietOutcome === 'cancelled') {
        return 'cancelled';
      }
      if (isAutoShutterSuppressed()) {
        onAbort({ cooldownUntilMs: nowFn() + abortCooldownMs, reason: 'suppressed' });
        return 'aborted';
      }
    }
    await onLeadIn();
    if (isCancelled()) {
      return 'cancelled';
    }
    if (isAutoShutterSuppressed()) {
      onAbort({ cooldownUntilMs: nowFn() + abortCooldownMs, reason: 'suppressed' });
      return 'aborted';
    }
    if (
      shouldAbortAutoCountdown({
        source,
        suppressAutoShutter: false,
        simulatorEnabled,
        skeletonGated,
        expressionGated,
        isMoving: isSubjectMoving?.(),
        shot,
        steps: poseSteps,
        telemetry: getTelemetry(),
      })
    ) {
      const cooldownUntilMs = nowFn() + abortCooldownMs;
      if (voiceCoach) {
        onSpeakCue?.('Moved — hold still and try again', true);
      }
      onAbort({ cooldownUntilMs, reason: 'movement' });
      return 'aborted';
    }
  }

  for (const step of steps) {
    if (isCancelled()) {
      return 'cancelled';
    }
    if (source === 'auto' && isAutoShutterSuppressed()) {
      onAbort({ cooldownUntilMs: nowFn() + abortCooldownMs, reason: 'suppressed' });
      return 'aborted';
    }

    const stepStartMs = nowFn();
    onStep(step);
    onCountdownTick?.(step === 1, step);
    if (voiceCoach) {
      onSpeakCue?.(String(step), true);
    }

    for (let slice = 0; slice < slicesPerStep; slice++) {
      const sliceDeadlineMs = stepStartMs + sliceMs * (slice + 1);
      const delayMs = Math.max(0, sliceDeadlineMs - nowFn());
      await delayFn(delayMs);
      if (isCancelled()) {
        return 'cancelled';
      }
      const suppressed = isAutoShutterSuppressed();
      if (
        shouldAbortAutoCountdown({
          source,
          suppressAutoShutter: suppressed,
          simulatorEnabled,
          skeletonGated,
          expressionGated,
          isMoving: isSubjectMoving?.(),
          shot,
          steps: poseSteps,
          telemetry: getTelemetry(),
        })
      ) {
        const cooldownUntilMs = nowFn() + abortCooldownMs;
        if (voiceCoach && !suppressed) {
          onSpeakCue?.('Moved — hold still and try again', true);
        }
        onAbort({
          cooldownUntilMs,
          reason: suppressed ? 'suppressed' : 'movement',
        });
        return 'aborted';
      }
    }
  }

  if (isCancelled()) {
    return 'cancelled';
  }
  if (source === 'auto' && isAutoShutterSuppressed()) {
    onAbort({ cooldownUntilMs: nowFn() + abortCooldownMs, reason: 'suppressed' });
    return 'aborted';
  }
  onComplete();
  return 'completed';
}

/**
 * Capture-time spoken acknowledgment clip.
 * Deliberately never announces `"Shot N of M."` at capture time so the spoken
 * shot index stays strictly locked to `activeShotIndex` transitions.
 */
export function buildPostCaptureAckClip(burstCount: number): 'Burst saved.' | 'Got it.' {
  return burstCount > 1 ? 'Burst saved.' : 'Got it.';
}
