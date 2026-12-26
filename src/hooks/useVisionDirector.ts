import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  FaceLandmarker,
  FilesetResolver,
  PoseLandmarker,
  type Category,
} from '@mediapipe/tasks-vision';
import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import {
  getNativeCameraBridge,
  type NativePreviewRect,
} from '@/src/native/cadreCameraBridge';
import type {
  AspectRatioKey,
  CameraPrefs,
  CapturedFrame,
  ExposureStatus,
  HeadPoseEuler,
  LensMode,
  ShotDirective,
  StepTelemetryRecord,
  VisionTelemetry,
} from '@/src/types/shoot';
import { audioCoach } from '@/src/utils/audioCoach';
import {
  applyTrackLensMode,
  captureHighResPhoto,
  computeInferenceDimensions,
  getHighResStreamConstraints,
  runSequentialBurst,
  type CapturePhotoResult,
  type LensApplyResult,
} from '@/src/utils/capturePipeline';
import type {
  MemorySnapshot,
  VisionDiagnosticsSnapshot,
} from '@/src/utils/diagnosticsEngine';
import {
  allocateAvailableTakeIndices,
  buildBc2CaptureMeta,
  DEFAULT_SHOOT_ID,
  frameStore,
  generateIdempotencyKey,
  hasPoseQuotaForKey,
  MAX_POSES_PER_SHOOT,
  MAX_TAKE_INDEX,
  POSE_GROUP_KEY_REGEX,
  sanitizeBc2LookId,
  sanitizePoseGroupKey,
  type FrameRecordInput,
} from '@/src/utils/frameStore';
import {
  createTiltManager,
  createWakeLockManager,
  type TiltManager,
  type TiltManagerState,
  type WakeLockManager,
  type WakeLockState,
} from '@/src/utils/mobileCapabilities';
import {
  areFaceLandmarksOccluded,
  BRIGHT_GLARE_BLOCK_LUM,
  buildPostReadyBriefClips,
  buildSpokenShotBriefClips,
  buildStage1OpeningClips,
  canAutoShutterLock,
  consumeCueVoiceBudget,
  createCueVoiceBudget,
  createTiltStabilizerState,
  type CueVoiceBudget,
  derivePoseStepsForShot,
  evaluatePoseAndExpression,
  isExpressionGatedShot,
  isReadyGestureRaised,
  isSkeletonGatedShot,
  isTorsoTurnedBackwards,
  type NormalizedLandmark,
  READY_PROMPT_CLIP,
  resolveTiltCoaching,
  sampleAmbientExposure,
  stabilizeTiltCue,
  TILT_EXIT_TOLERANCE_DEG,
  TILT_SETTLE_SUPPRESS_MS,
  TILT_VOICE_BACKOFF_MS,
  TILT_VOICE_MAX_SPOKEN,
  type TiltStabilizerState,
} from '@/src/utils/poseEngine';
import {
  computeStabilizedFaceRoi,
  extractHeadPoseFromMatrix4,
  FACE_ROI_CANVAS_SIZE,
  type FaceRoiRect,
  NeutralBaselineSampler,
  NOfMHysteresis,
  PoseSignalFilter,
} from '@/src/utils/poseSignalFilter';
import {
  acceptCurrentStepByClicker,
  appendStepTelemetryRecord,
  COMPLETED_HOLD_TOLERANCE_MULTIPLIER,
  createStepDirectorState,
  isHardBlockerActive,
  isReadyGestureInProgress,
  SHOT_TRANSITION_READY_GRACE_MS,
  shouldEmitDialInClip,
  STEP_SEQUENCE_GAP_MS,
  STEP_TELEMETRY_BUFFER_MAX,
  STEP_TOLERANCE_MULTIPLIERS,
  type StepDirectorAudioAction,
  type StepDirectorState,
  tickStepDirector,
} from '@/src/utils/stepDirector';
import {
  type CaptureSharpnessAdvisory,
  evaluateThumbnailSharpness,
} from '@/src/utils/sharpness';
import { selectPreferredVisionDelegate } from '@/src/utils/visionDelegate';
import type { MemoryFrameStore } from '@/src/utils/studioStorageMode';
import {
  buildPostCaptureAckClip,
  BURST_SAVED_MAX_WAIT_MS,
  BURST_SAVED_QUIET_MS,
  computeLandmarkMotionDelta,
  consumeStepCueVoiceBudget,
  evaluateAutoLockHold,
  evaluatePendingStepPrompt,
  EXPOSURE_ADVISORY_VOICE_BACKOFF_MS,
  EXPOSURE_ADVISORY_VOICE_MAX_SPOKEN,
  extractPendingStepPrompt,
  getMotionFlinchThreshold,
  isAnyHandAboveShoulderLine,
  isPreviewMirrored,
  isTiltStillOutOfLevel,
  LEAD_IN_SETTLE_MS,
  MOTION_FLINCH_HOLD_MS,
  nextReadyReminder,
  type PendingStepPrompt,
  POSE_LOST_BUDGET_RESET_MS,
  POST_CAPTURE_BREATHING_BEAT_MS,
  READY_REMINDER_POST_BRIEF_DELAY_MS,
  renderDirectorOverlayTick,
  RESUME_CUE_SUPPRESS_MS,
  RESUME_INTERRUPTED_REPLAY_DELAY_MS,
  runCountdownSequence,
  shouldClearFaceCache,
  shouldSuppressDuplicateStepPrompt,
  updateMotionFlinchStreak,
  waitForSpeechQuiet,
} from '@/src/utils/visionDirectorState';

export type CameraLifecycleState = 'idle' | 'starting' | 'active' | 'denied' | 'unavailable';
export type VisionModelState = 'idle' | 'loading' | 'ready' | 'fallback';

export interface SimulatorControls {
  enabled: boolean;
  postureMatch: number; // 30..98
  expressionMatch: number; // 30..98
  exposureStatus: ExposureStatus;
}

interface PerformanceMemoryLike {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

interface PerformanceWithMemory extends Performance {
  memory?: PerformanceMemoryLike;
}

function readMemorySnapshot(): MemorySnapshot | null {
  if (typeof performance === 'undefined') return null;
  const mem = (performance as PerformanceWithMemory).memory;
  if (!mem || typeof mem.usedJSHeapSize !== 'number') return null;
  return {
    usedJSHeapSizeMB: Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(1)),
    totalJSHeapSizeMB: Number((mem.totalJSHeapSize / (1024 * 1024)).toFixed(1)),
    jsHeapSizeLimitMB: Number((mem.jsHeapSizeLimit / (1024 * 1024)).toFixed(1)),
  };
}

const INITIAL_TELEMETRY: VisionTelemetry = {
  postureScore: 0,
  expressionScore: 0,
  overallScore: 0,
  isBodyVisible: false,
  isFaceVisible: false,
  isLocked: false,
  lockProgress: 0,
  exposureStatus: 'balanced',
  ambientLuminance: 128,
  activeCue: 'Step into the frame to begin pose detection',
  expressionCue: 'Relax your face and meet the lens',
  joints: [],
  detectedLandmarks: null,
  framingIssue: null,
  expressionGated: true,
  skeletonGated: true,
  inferenceFps: 0,
  inferenceResolution: null,
  isReadyForShot: true,
  readyGestureProgress: 0,
  activeCueKey: null,
  directorStage: 'stage1_opening',
  currentStepIndex: 0,
  totalSteps: 0,
  currentStepId: null,
  currentStepLabel: null,
  currentStepTry: 1,
  stepStatuses: [],
  softAcceptedStepIds: [],
  mirroredPoseActive: false,
  headPoseEuler: null,
};

function resolveEffectiveShot(shot: ShotDirective): ShotDirective {
  const skelGated = isSkeletonGatedShot(shot);
  const exprGated = isExpressionGatedShot(shot);
  if (!skelGated && !exprGated) {
    return shot.steps && shot.steps.length > 0 ? { ...shot, steps: [] } : shot;
  }
  if (!shot.steps || shot.steps.length === 0) {
    return shot;
  }

  const targetIds = new Set(shot.jointTargets.map((t) => t.id));
  const hasStalePrefix = !shot.steps.every((s) => s.id.startsWith(`${shot.id}-`));
  const elbowTargets = shot.jointTargets.filter(
    (jt) => jt.id === 'leftElbow' || jt.id === 'rightElbow'
  );

  const filtered = shot.steps
    .filter((step) => {
      if (!skelGated && step.category !== 'breath_expression') return false;
      if (!exprGated && step.category === 'breath_expression') return false;
      if (hasStalePrefix) {
        const reqJoints = step.condition.jointIds ?? [];
        if (reqJoints.length > 0 && !reqJoints.some((id) => targetIds.has(id))) {
          return false;
        }
      }
      return true;
    })
    .map((step) => {
      if (!hasStalePrefix) return step;
      if (
        step.condition.kind === 'hand_anchor' &&
        elbowTargets.length > 0 &&
        elbowTargets.every((jt) => jt.targetDeg >= 130)
      ) {
        return {
          ...step,
          condition: {
            kind: 'joint_target' as const,
            jointIds: elbowTargets.map((jt) => jt.id),
          },
        };
      }
      if (step.condition.jointIds) {
        const validJoints = step.condition.jointIds.filter((id) => targetIds.has(id));
        return {
          ...step,
          condition: { ...step.condition, jointIds: validJoints },
        };
      }
      return step;
    });

  return { ...shot, steps: filtered };
}

function collectShotPreloadClips(
  shot: ShotDirective,
  shotIndex: number,
  totalShots: number,
  requireReadyGesture: boolean
): string[] {
  const expr = EXPRESSION_PROFILES[shot.expressionId];
  const steps = derivePoseStepsForShot(resolveEffectiveShot(shot));
  const clips: string[] = [
    ...buildStage1OpeningClips(shot, shotIndex, totalShots, { requireReadyGesture }),
    '3',
    '2',
    '1',
    'Got it.',
    'Burst saved.',
    'Right there.',
    "Great, let's dial in your pose.",
    'Hold right there — perfect alignment',
    'Moved — hold still and try again',
    'Softly turn your chin slightly',
    'Turn slightly toward your window light',
  ];

  for (const step of steps) {
    for (const p of step.prompts) {
      if (p) clips.push(p);
    }
    if (step.microAffirmation) {
      clips.push(step.microAffirmation);
    }
  }

  if (expr) {
    if (expr.moodNote) clips.push(expr.moodNote);
    for (const rule of expr.rules) {
      clips.push(rule.cueLow, rule.cueHigh);
      if (rule.altCuesLow) clips.push(...rule.altCuesLow);
      if (rule.altCuesHigh) clips.push(...rule.altCuesHigh);
    }
  }

  for (const jt of shot.jointTargets) {
    clips.push(jt.cueTooLow, jt.cueTooHigh);
    if (jt.altCuesTooLow) clips.push(...jt.altCuesTooLow);
    if (jt.altCuesTooHigh) clips.push(...jt.altCuesTooHigh);
  }

  return clips;
}

const INITIAL_WAKE_LOCK_STATE: WakeLockState = {
  supported: false,
  status: 'idle',
  shouldHold: false,
  reacquireCount: 0,
  lastError: null,
};

const INITIAL_TILT_STATE: TiltManagerState = {
  supported: false,
  permissionState: 'unsupported',
  tiltDeg: 0,
  sampleRateHz: 0,
  hasReceivedSample: false,
  listenerAttached: false,
  lastError: null,
};

interface UseVisionDirectorParams {
  shootId?: string;
  pairedRemoteShootId?: string | null;
  shot: ShotDirective;
  shotIndex: number;
  shotCount?: number;
  prefs: CameraPrefs;
  paused: boolean;
  pauseInference?: boolean;
  releaseCamera: boolean;
  cameraOff?: boolean;
  suppressAutoShutter?: boolean;
  simulator: SimulatorControls;
  onCaptureFrames: (frames: CapturedFrame[]) => void;
  onCaptureBlocked?: (
    reason: string,
    meta?: { shotId: string; reasonCode: 'pose-quota' | 'take-limit' }
  ) => void;
  onAdvanceShot?: () => void;
  studioOnlyMode?: boolean;
  memoryFrameStore?: MemoryFrameStore;
  disableAutoAdvance?: boolean;
  sessionArmed?: boolean;
  onSessionArmedByGesture?: () => void;
}

const FRAMING_GUIDE_3S_CUE = 'Framing guide active — tap 3s Timer or Shutter when ready';

function filterSpokenClipsForFreeShootTimer(
  clips: readonly string[],
  shot: ShotDirective
): string[] {
  if (shot.freeShoot) {
    return [];
  }
  return [...clips];
}

function sampleBitmapExposure(
  bitmap: ImageBitmap,
  scratchCanvas: HTMLCanvasElement,
  digitalCrop2x = false
): { status: ExposureStatus; luminance: number } {
  const w = 32;
  const h = 32;
  if (scratchCanvas.width !== w) scratchCanvas.width = w;
  if (scratchCanvas.height !== h) scratchCanvas.height = h;
  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || bitmap.width === 0 || bitmap.height === 0) {
    return { status: 'balanced', luminance: 128 };
  }

  if (digitalCrop2x) {
    const sw = Math.max(1, Math.round(bitmap.width * 0.5));
    const sh = Math.max(1, Math.round(bitmap.height * 0.5));
    const sx = Math.max(0, Math.round((bitmap.width - sw) / 2));
    const sy = Math.max(0, Math.round((bitmap.height - sh) / 2));
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  } else {
    ctx.drawImage(bitmap, 0, 0, w, h);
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
  if (centerLum > 205) {
    return { status: 'bright', luminance: avgLum };
  }
  return { status: 'balanced', luminance: avgLum };
}

export function useVisionDirector({
  shootId = DEFAULT_SHOOT_ID,
  pairedRemoteShootId = null,
  shot,
  shotIndex,
  shotCount = 1,
  prefs,
  paused,
  pauseInference = false,
  releaseCamera,
  cameraOff = false,
  suppressAutoShutter = false,
  simulator,
  onCaptureFrames,
  onCaptureBlocked,
  onAdvanceShot,
  studioOnlyMode = false,
  memoryFrameStore,
  disableAutoAdvance = false,
  sessionArmed = true,
  onSessionArmedByGesture,
}: UseVisionDirectorParams) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sharpnessCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inferenceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceRoiCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceRoiRectRef = useRef<FaceRoiRect | null>(null);
  const poseGlCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceGlCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const poseLandmarkerRef = useRef<PoseLandmarker | null>(null);
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeLockManagerRef = useRef<WakeLockManager | null>(null);
  const tiltManagerRef = useRef<TiltManager | null>(null);
  const latestNativeFrameRef = useRef<{
    seq: number;
    bitmap: ImageBitmap;
    width: number;
    height: number;
  } | null>(null);
  const lastNativeFrameSeqRef = useRef<number>(-1);
  const nativeFrameFetchInFlightRef = useRef<boolean>(false);
  const nativeFrameListenerCleanupRef = useRef<(() => void) | null>(null);
  const nativePreviewActiveRef = useRef<boolean>(false);
  const [isNativeCameraActive, setIsNativeCameraActive] = useState(false);

  const [cameraState, setCameraState] = useState<CameraLifecycleState>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelState, setModelState] = useState<VisionModelState>('idle');
  const [telemetry, setTelemetry] = useState<VisionTelemetry>(INITIAL_TELEMETRY);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [isFlashing, setIsFlashing] = useState(false);
  const [burstBanner, setBurstBanner] = useState<string | null>(null);
  const [deviceTiltDeg, setDeviceTiltDeg] = useState<number>(0);
  const [wakeLockState, setWakeLockState] = useState<WakeLockState>(INITIAL_WAKE_LOCK_STATE);
  const [tiltState, setTiltState] = useState<TiltManagerState>(INITIAL_TILT_STATE);
  const [lensApplyResult, setLensApplyResult] = useState<LensApplyResult>({
    appliedMode: prefs.lensMode === '2x' ? 'digital-crop' : 'native-1x',
    zoomFactor: prefs.lensMode === '2x' ? 2 : 1,
  });

  // Refs to avoid restarting the RAF loop on frequent UI state updates
  const shootIdRef = useRef(shootId);
  const pairedRemoteShootIdRef = useRef(pairedRemoteShootId);
  const shotRef = useRef(shot);
  const shotIndexRef = useRef(shotIndex);
  const shotCountRef = useRef(shotCount);
  const prefsRef = useRef(prefs);
  const cameraStateRef = useRef<CameraLifecycleState>(cameraState);
  const simRef = useRef(simulator);
  const pausedRef = useRef(paused);
  const pauseInferenceRef = useRef(pauseInference);
  const releaseCameraRef = useRef(releaseCamera);
  const cameraOffRef = useRef(cameraOff);
  const suppressAutoShutterRef = useRef(suppressAutoShutter);
  // Sync synchronously before paint so RAF ticks never observe stale paused=false before passive effects flush
  useLayoutEffect(() => {
    pausedRef.current = paused;
    suppressAutoShutterRef.current = suppressAutoShutter;
  }, [paused, suppressAutoShutter]);
  const telemetryRef = useRef(telemetry);
  const modelStateRef = useRef<VisionModelState>(modelState);
  const lensApplyResultRef = useRef<LensApplyResult>(lensApplyResult);
  const deviceTiltDegRef = useRef(deviceTiltDeg);
  const tiltStateRef = useRef(tiltState);
  const appliedLensModeRef = useRef<LensMode>(prefs.lensMode ?? '1x');
  const onCaptureFramesRef = useRef(onCaptureFrames);
  const onCaptureBlockedRef = useRef(onCaptureBlocked);
  const onAdvanceShotRef = useRef(onAdvanceShot);
  const studioOnlyModeRef = useRef(studioOnlyMode);
  const memoryFrameStoreRef = useRef(memoryFrameStore);
  const disableAutoAdvanceRef = useRef(disableAutoAdvance);
  const sessionArmedRef = useRef(sessionArmed);
  const onSessionArmedByGestureRef = useRef(onSessionArmedByGesture);

  useLayoutEffect(() => {
    pausedRef.current = paused;
    cameraOffRef.current = cameraOff;
    suppressAutoShutterRef.current = suppressAutoShutter;
    sessionArmedRef.current = sessionArmed;
  }, [paused, cameraOff, suppressAutoShutter, sessionArmed]);

  useEffect(() => {
    shootIdRef.current = shootId;
    pairedRemoteShootIdRef.current = pairedRemoteShootId;
    shotRef.current = shot;
    shotIndexRef.current = shotIndex;
    shotCountRef.current = shotCount;
    prefsRef.current = prefs;
    cameraStateRef.current = cameraState;
    simRef.current = simulator;
    pausedRef.current = paused;
    pauseInferenceRef.current = pauseInference;
    releaseCameraRef.current = releaseCamera;
    cameraOffRef.current = cameraOff;
    suppressAutoShutterRef.current = suppressAutoShutter;
    telemetryRef.current = telemetry;
    modelStateRef.current = modelState;
    lensApplyResultRef.current = lensApplyResult;
    deviceTiltDegRef.current = deviceTiltDeg;
    tiltStateRef.current = tiltState;
    onCaptureFramesRef.current = onCaptureFrames;
    onCaptureBlockedRef.current = onCaptureBlocked;
    onAdvanceShotRef.current = onAdvanceShot;
    studioOnlyModeRef.current = studioOnlyMode;
    memoryFrameStoreRef.current = memoryFrameStore;
    disableAutoAdvanceRef.current = disableAutoAdvance;
    sessionArmedRef.current = sessionArmed;
    onSessionArmedByGestureRef.current = onSessionArmedByGesture;
  });

  const lockStartRef = useRef<number | null>(null);
  const countdownActiveRef = useRef(false);
  const cooldownUntilRef = useRef(0);
  const voiceCooldownUntilRef = useRef(0);
  const postUnlockQuietUntilRef = useRef(0);
  const lastSpeechActivityAtRef = useRef(0);
  const backTurnQuietUntilRef = useRef(0);
  const readyReminderRef = useRef<{ count: number; nextDueAt: number }>({
    count: 1,
    nextDueAt: 0,
  });
  const tiltStabilizerRef = useRef<TiltStabilizerState>(createTiltStabilizerState());
  const tiltVoiceBudgetRef = useRef<CueVoiceBudget>(createCueVoiceBudget());
  const exposureVoiceBudgetRef = useRef<CueVoiceBudget>(createCueVoiceBudget());
  const orientationVoiceBudgetRef = useRef<CueVoiceBudget>(createCueVoiceBudget());
  const stepCueBudgetsRef = useRef<Map<string, CueVoiceBudget>>(new Map());
  const pendingStepPromptRef = useRef<PendingStepPrompt | null>(null);
  const lastSpokenStepClipRef = useRef<string | null>(null);
  const poseLostSinceMsRef = useRef<number | null>(null);
  const lastHandAboveShoulderAtMsRef = useRef<number>(0);
  const prevCoreLandmarksRef = useRef<Array<{ x: number; y: number; visibility?: number }> | null>(
    null
  );
  const motionDetectedUntilRef = useRef<number>(0);
  const lastMotionDetectedAtRef = useRef<number>(0);
  const motionFlinchStreakRef = useRef<number>(0);
  const prevOrientationMismatchRef = useRef(false);
  const pendingUnlockBriefRef = useRef<{ clips: string[]; at: number; persistent?: boolean } | null>(null);
  const dialInPendingRef = useRef(false);
  const dialInSpokenForShotRef = useRef(false);
  const lastHandoffAnnouncedShotIdxRef = useRef<number | null>(null);
  const prevShotKeyRef = useRef(`${shot.id}:${shotIndex}`);
  const lastAnnouncedShotKeyRef = useRef<string | null>(null);
  const prevPausedRef = useRef<boolean>(paused);
  const pausedInterruptedCueRef = useRef<string | null>(null);
  const resumeSuppressUntilRef = useRef<number>(0);
  const resumeReplayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechPauseGenRef = useRef<number>(0);
  const inPostCaptureBeatRef = useRef<boolean>(false);
  const postCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLockedCaptionRef = useRef<string | null>(null);
  const isReadyForShotRef = useRef<boolean>(
    prefs.requireReadyGesture === false ||
      simulator.enabled ||
      (!isSkeletonGatedShot(shot) && !isExpressionGatedShot(shot))
  );
  const readyHoldStartRef = useRef<number | null>(null);
  const confirmedReadyAtRef = useRef<number>(0);
  const activeCueTrackerRef = useRef<{
    key: string | null;
    count: number;
    lastAdvancedAt: number;
  }>({ key: null, count: 0, lastAdvancedAt: 0 });
  const inferenceTickCountRef = useRef(0);
  const cachedFaceBlendshapesRef = useRef<Category[] | null>(null);
  const cachedHeadPoseRef = useRef<HeadPoseEuler | null>(null);
  const poseFilterRef = useRef<PoseSignalFilter>(new PoseSignalFilter());
  const baselineSamplerRef = useRef<NeutralBaselineSampler>(new NeutralBaselineSampler());
  const hysteresisGatesRef = useRef({
    framingIssue: new NOfMHysteresis({ enterCount: 2, enterWindow: 3, exitCount: 3, exitWindow: 4 }),
    tiltIssue: new NOfMHysteresis({ enterCount: 2, enterWindow: 3, exitCount: 3, exitWindow: 4 }),
    isFaceVisible: new NOfMHysteresis({ enterCount: 2, enterWindow: 3, exitCount: 2, exitWindow: 3 }),
    pitchDark: new NOfMHysteresis({ enterCount: 2, enterWindow: 3, exitCount: 2, exitWindow: 3 }),
    brightGlare: new NOfMHysteresis({ enterCount: 2, enterWindow: 3, exitCount: 2, exitWindow: 3 }),
    backlitExposure: new NOfMHysteresis({
      enterCount: 2,
      enterWindow: 3,
      exitCount: 2,
      exitWindow: 3,
    }),
  });
  const lastFramingCueRef = useRef<string | null>(null);
  const lastTiltCueRef = useRef<string | null>(null);
  const stepDirectorStateRef = useRef<StepDirectorState>(
    createStepDirectorState(resolveEffectiveShot(shot), {
      requireReadyGesture:
        prefs.requireReadyGesture !== false &&
        !simulator.enabled &&
        (isSkeletonGatedShot(shot) || isExpressionGatedShot(shot)),
    })
  );
  const stepTelemetryBufferRef = useRef<StepTelemetryRecord[]>([]);

  const recordStepTelemetry = useCallback((records: StepTelemetryRecord[]) => {
    if (!records || records.length === 0) return;
    let next = stepTelemetryBufferRef.current;
    for (const rec of records) {
      next = appendStepTelemetryRecord(next, rec, STEP_TELEMETRY_BUFFER_MAX);
    }
    stepTelemetryBufferRef.current = next;
  }, []);

  const dispatchStepAudioAction = useCallback(
    (action: StepDirectorAudioAction, urgent = false) => {
      if (!prefsRef.current.voiceCoach || action.type === 'none') return;
      if (
        pausedRef.current ||
        countdownActiveRef.current ||
        suppressAutoShutterRef.current ||
        inPostCaptureBeatRef.current
      ) {
        return;
      }
      const nowMs = Date.now();
      const inPostUnlockQuiet = nowMs < postUnlockQuietUntilRef.current;
      const inResumeQuiet = nowMs < resumeSuppressUntilRef.current;
      const audioBusy =
        audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking();

      if (action.type === 'speak_affirmation') {
        if (inPostUnlockQuiet || pausedRef.current) return;
        lastSpeechActivityAtRef.current = Date.now();
        void audioCoach.speakSequence(action.clips, {
          gapMs: STEP_SEQUENCE_GAP_MS,
          urgent,
          deferIfBusy: !urgent,
        });
        return;
      }

      if (action.type === 'speak_affirmation_and_prompt') {
        if (pausedRef.current) return;
        const promptClip = action.clips[1];
        if (audioBusy || inPostUnlockQuiet) {
          if (promptClip) {
            pendingStepPromptRef.current = {
              stepId: action.nextStepId,
              clip: promptClip,
              at: nowMs,
            };
          }
          return;
        }
        if (promptClip) {
          const promptKey = `step:${action.nextStepId}:${promptClip}`;
          const curBudget = stepCueBudgetsRef.current.get(promptKey) ?? createCueVoiceBudget();
          const checked = consumeStepCueVoiceBudget(curBudget, nowMs);
          if (!checked.allowed) {
            pendingStepPromptRef.current = {
              stepId: action.nextStepId,
              clip: promptClip,
              at: nowMs,
            };
            lastSpeechActivityAtRef.current = Date.now();
            void audioCoach.speakSequence([action.clips[0]], {
              gapMs: action.gapMs,
              urgent,
              deferIfBusy: !urgent,
            });
            return;
          }
          stepCueBudgetsRef.current.set(promptKey, checked.budget);
          lastSpokenStepClipRef.current = promptClip;
        }
        pendingStepPromptRef.current = null;
        lastSpeechActivityAtRef.current = Date.now();
        void audioCoach.speakSequence(action.clips, {
          gapMs: action.gapMs,
          urgent,
          deferIfBusy: !urgent,
        });
        return;
      }

      const promptClip = action.clips[0];
      if (!urgent && inResumeQuiet) {
        if (promptClip) {
          pendingStepPromptRef.current = {
            stepId: action.stepId,
            clip: promptClip,
            at: nowMs,
          };
        }
        return;
      }
      if (
        shouldSuppressDuplicateStepPrompt({
          urgent,
          clip: promptClip,
          lastSpokenStepClip: lastSpokenStepClipRef.current,
          postureScore: telemetryRef.current.postureScore,
        })
      ) {
        return;
      }
      if (!urgent && (audioBusy || inPostUnlockQuiet)) {
        if (promptClip) {
          pendingStepPromptRef.current = {
            stepId: action.stepId,
            clip: promptClip,
            at: nowMs,
          };
        }
        return;
      }
      if (!urgent && promptClip) {
        const promptKey = `step:${action.stepId}:${promptClip}`;
        const curBudget = stepCueBudgetsRef.current.get(promptKey) ?? createCueVoiceBudget();
        const checked = consumeStepCueVoiceBudget(curBudget, nowMs);
        if (!checked.allowed) {
          pendingStepPromptRef.current = {
            stepId: action.stepId,
            clip: promptClip,
            at: nowMs,
          };
          return;
        }
        stepCueBudgetsRef.current.set(promptKey, checked.budget);
      }
      if (pausedRef.current) return;
      if (promptClip) {
        lastSpokenStepClipRef.current = promptClip;
      }
      pendingStepPromptRef.current = null;
      lastSpeechActivityAtRef.current = Date.now();
      void audioCoach.speakSequence(action.clips, {
        gapMs: STEP_SEQUENCE_GAP_MS,
        urgent,
        deferIfBusy: !urgent,
      });
    },
    []
  );

  // Immediate silence on pause (false -> true) and clean resume (true -> false)
  useEffect(() => {
    const wasPaused = prevPausedRef.current;
    prevPausedRef.current = paused;
    if (!wasPaused && paused) {
      speechPauseGenRef.current += 1;
      if (resumeReplayTimerRef.current !== null) {
        clearTimeout(resumeReplayTimerRef.current);
        resumeReplayTimerRef.current = null;
      }
      if (postCaptureTimerRef.current !== null) {
        clearTimeout(postCaptureTimerRef.current);
        postCaptureTimerRef.current = null;
        inPostCaptureBeatRef.current = false;
      }
      const silenced = audioCoach.silenceNow();
      pausedInterruptedCueRef.current =
        silenced.interrupted && silenced.lastCue && silenced.lastCue !== READY_PROMPT_CLIP
          ? silenced.lastCue
          : null;
      return;
    }

    if (wasPaused && !paused) {
      const nowMs = Date.now();
      resumeSuppressUntilRef.current = nowMs + RESUME_CUE_SUPPRESS_MS;
      tiltStabilizerRef.current = {
        ...createTiltStabilizerState(),
        suppressUntilMs: Math.max(
          tiltStabilizerRef.current.suppressUntilMs,
          nowMs + RESUME_CUE_SUPPRESS_MS
        ),
      };
      hysteresisGatesRef.current.tiltIssue.reset(false);
      lastTiltCueRef.current = null;

      // Restart ready reminder backoff from resume (at most 1 more reminder, >= 30s later)
      readyReminderRef.current = {
        count: 1,
        nextDueAt: nowMs + READY_REMINDER_POST_BRIEF_DELAY_MS,
      };

      // Restart active step prompt backoff from resume so already-heard cues don't replay immediately
      const dirState = stepDirectorStateRef.current;
      if (dirState.directorStage === 'stage2_steps') {
        const idx = dirState.currentStepIndex;
        const activeStep = dirState.steps[idx];
        if (activeStep) {
          const nextSteps = dirState.steps.map((s, i) =>
            i === idx
              ? {
                  ...s,
                  lastPromptAtMs: s.lastPromptAtMs !== null ? nowMs : null,
                  audioSettledStartMs: nowMs,
                }
              : s
          );
          stepDirectorStateRef.current = { ...dirState, steps: nextSteps };
        }
      }

      const interruptedCue = pausedInterruptedCueRef.current;
      pausedInterruptedCueRef.current = null;
      if (interruptedCue && prefsRef.current.voiceCoach && !suppressAutoShutterRef.current) {
        const resumeGen = speechPauseGenRef.current;
        resumeReplayTimerRef.current = setTimeout(() => {
          resumeReplayTimerRef.current = null;
          if (
            pausedRef.current ||
            resumeGen !== speechPauseGenRef.current ||
            !prefsRef.current.voiceCoach ||
            countdownActiveRef.current ||
            audioCoach.isSpeakingSequence() ||
            audioCoach.isActivelySpeaking()
          ) {
            return;
          }
          lastSpeechActivityAtRef.current = Date.now();
          audioCoach.speakCue(interruptedCue, false);
        }, RESUME_INTERRUPTED_REPLAY_DELAY_MS);
      }
    }
  }, [paused]);

  useEffect(() => {
    lastAnnouncedShotKeyRef.current = null;
  }, [shootId]);

  useEffect(() => {
    const needsReadyGate =
      prefs.requireReadyGesture !== false &&
      !simulator.enabled &&
      (isSkeletonGatedShot(shotRef.current) || isExpressionGatedShot(shotRef.current));
    if (!needsReadyGate) {
      isReadyForShotRef.current = true;
      readyHoldStartRef.current = null;
      if (stepDirectorStateRef.current.directorStage === 'stage1_opening') {
        stepDirectorStateRef.current = createStepDirectorState(
          resolveEffectiveShot(shotRef.current),
          {
            requireReadyGesture: false,
          }
        );
      }
    } else if (prevShotKeyRef.current === `${shotRef.current.id}:${shotIndexRef.current}`) {
      isReadyForShotRef.current = false;
      readyHoldStartRef.current = null;
      stepDirectorStateRef.current = createStepDirectorState(
        resolveEffectiveShot(shotRef.current),
        {
          requireReadyGesture: true,
        }
      );
    }
  }, [prefs.requireReadyGesture, simulator.enabled]);

  useEffect(() => {
    const nextKey = `${shot.id}:${shotIndex}`;
    const nextReadyGate =
      prefsRef.current.requireReadyGesture !== false &&
      !simRef.current.enabled &&
      (isSkeletonGatedShot(shot) || isExpressionGatedShot(shot));

    if (prevShotKeyRef.current === nextKey) {
      // Handle gating/step edits on the active shot (e.g. Skeleton/Expression Gate toggle)
      const derived = derivePoseStepsForShot(resolveEffectiveShot(shot));
      if (derived.length !== stepDirectorStateRef.current.steps.length) {
        stepDirectorStateRef.current = createStepDirectorState(resolveEffectiveShot(shot), {
          requireReadyGesture: nextReadyGate && !isReadyForShotRef.current,
        });
      }
      return;
    }

    prevShotKeyRef.current = nextKey;
    lockStartRef.current = null;
    cachedFaceBlendshapesRef.current = null;
    cachedHeadPoseRef.current = null;
    faceRoiRectRef.current = null;
    lastFramingCueRef.current = null;
    lastTiltCueRef.current = null;
    tiltStabilizerRef.current = createTiltStabilizerState();
    tiltVoiceBudgetRef.current = createCueVoiceBudget();
    exposureVoiceBudgetRef.current = createCueVoiceBudget();
    orientationVoiceBudgetRef.current = createCueVoiceBudget();
    stepCueBudgetsRef.current.clear();
    pendingStepPromptRef.current = null;
    lastSpokenStepClipRef.current = null;
    poseLostSinceMsRef.current = null;
    lastHandAboveShoulderAtMsRef.current = 0;
    prevCoreLandmarksRef.current = null;
    motionDetectedUntilRef.current = 0;
    lastMotionDetectedAtRef.current = 0;
    motionFlinchStreakRef.current = 0;
    if (postCaptureTimerRef.current !== null) {
      clearTimeout(postCaptureTimerRef.current);
      postCaptureTimerRef.current = null;
    }
    if (resumeReplayTimerRef.current !== null) {
      clearTimeout(resumeReplayTimerRef.current);
      resumeReplayTimerRef.current = null;
    }
    if (cameraOffRef.current) {
      audioCoach.silenceNow();
    }
    inPostCaptureBeatRef.current = false;
    lastLockedCaptionRef.current = null;
    prevOrientationMismatchRef.current = false;
    dialInPendingRef.current = false;
    dialInSpokenForShotRef.current = false;
    pendingUnlockBriefRef.current = nextReadyGate
      ? {
          clips: filterSpokenClipsForFreeShootTimer(
            buildPostReadyBriefClips(shot),
            shot
          ),
          at: Date.now(),
          persistent: true,
        }
      : null;
    readyReminderRef.current = {
      count: 1,
      nextDueAt: Date.now() + READY_REMINDER_POST_BRIEF_DELAY_MS,
    };
    postUnlockQuietUntilRef.current = 0;
    backTurnQuietUntilRef.current = 0;
    poseFilterRef.current.reset();
    baselineSamplerRef.current.reset();
    hysteresisGatesRef.current.framingIssue.reset(false);
    hysteresisGatesRef.current.tiltIssue.reset(false);
    hysteresisGatesRef.current.isFaceVisible.reset(false);
    hysteresisGatesRef.current.pitchDark.reset(false);
    hysteresisGatesRef.current.brightGlare.reset(false);
    hysteresisGatesRef.current.backlitExposure.reset(false);
    lastExposureSampleRef.current = 0;
    effectiveExposureRef.current = exposureCacheRef.current;
    activeCueTrackerRef.current = { key: null, count: 0, lastAdvancedAt: 0 };
    isReadyForShotRef.current = !nextReadyGate;
    readyHoldStartRef.current = null;
    stepDirectorStateRef.current = createStepDirectorState(resolveEffectiveShot(shot), {
      requireReadyGesture: nextReadyGate,
      requireHandDrop: nextReadyGate,
      notBeforeMs: nextReadyGate ? performance.now() + SHOT_TRANSITION_READY_GRACE_MS : undefined,
    });
    voiceCooldownUntilRef.current = Math.max(voiceCooldownUntilRef.current, Date.now() + 4500);

    void audioCoach.preloadClips(
      collectShotPreloadClips(shot, shotIndex, shotCountRef.current, nextReadyGate)
    );

    if (
      sessionArmedRef.current &&
      prefsRef.current.voiceCoach &&
      cameraStateRef.current === 'active' &&
      !pausedRef.current &&
      !suppressAutoShutterRef.current
    ) {
      lastAnnouncedShotKeyRef.current = `${shootIdRef.current || DEFAULT_SHOOT_ID}:${shot.id}:${shotIndex}`;
      const openingClips = filterSpokenClipsForFreeShootTimer(
        buildStage1OpeningClips(shot, shotIndex, shotCountRef.current, {
          requireReadyGesture: nextReadyGate,
        }),
        shot
      );
      const alreadyAnnouncedByHandoff = lastHandoffAnnouncedShotIdxRef.current === shotIndex;
      lastHandoffAnnouncedShotIdxRef.current = null;
      if (openingClips.length === 0) return;
      if (nextReadyGate) {
        const estDurationMs = openingClips.reduce(
          (acc, clip) => acc + Math.max(1200, clip.length * 65),
          0
        );
        readyReminderRef.current = {
          count: 1,
          nextDueAt: Date.now() + estDurationMs + READY_REMINDER_POST_BRIEF_DELAY_MS,
        };
      }
      if (!alreadyAnnouncedByHandoff) {
        void audioCoach.speakSequence(openingClips, {
          gapMs: 120,
          urgent: false,
          deferIfBusy: true,
        });
      }
    }
  }, [shot, shotIndex]);

  // Preload current shot clips on initial mount / manifest change / readyGate change
  useEffect(() => {
    const nextReadyGate =
      prefs.requireReadyGesture !== false &&
      !simulator.enabled &&
      (isSkeletonGatedShot(shot) || isExpressionGatedShot(shot));
    void audioCoach.preloadClips(
      collectShotPreloadClips(shot, shotIndex, shotCount, nextReadyGate)
    );
  }, [shot, shotIndex, shotCount, prefs.requireReadyGesture, simulator.enabled]);

  // Announce Stage 1 opening on Shot 1 start (when camera becomes active, session is armed & SetupSheet is not open)
  useEffect(() => {
    if (
      !sessionArmed ||
      !prefs.voiceCoach ||
      simulator.enabled ||
      cameraState !== 'active' ||
      paused ||
      suppressAutoShutter
    ) {
      return;
    }
    const shotKey = `${shootId || DEFAULT_SHOOT_ID}:${shot.id}:${shotIndex}`;
    if (lastAnnouncedShotKeyRef.current === shotKey) return;
    lastAnnouncedShotKeyRef.current = shotKey;
    const requireReady =
      prefs.requireReadyGesture !== false &&
      (isSkeletonGatedShot(shot) || isExpressionGatedShot(shot));
    voiceCooldownUntilRef.current = Math.max(voiceCooldownUntilRef.current, Date.now() + 4500);
    const openingClips = filterSpokenClipsForFreeShootTimer(
      buildStage1OpeningClips(shot, shotIndex, shotCount, {
        requireReadyGesture: requireReady,
      }),
      shot
    );
    if (openingClips.length === 0) return;
    if (requireReady) {
      const estDurationMs = openingClips.reduce(
        (acc, clip) => acc + Math.max(1200, clip.length * 65),
        0
      );
      readyReminderRef.current = {
        count: 1,
        nextDueAt: Date.now() + estDurationMs + READY_REMINDER_POST_BRIEF_DELAY_MS,
      };
    }
    void audioCoach.speakSequence(openingClips, { gapMs: 120, urgent: true });
  }, [
    cameraState,
    paused,
    prefs.requireReadyGesture,
    prefs.voiceCoach,
    sessionArmed,
    shootId,
    shot,
    shotCount,
    shotIndex,
    simulator.enabled,
    suppressAutoShutter,
  ]);
  const lastVideoTimeRef = useRef(-1);
  const lastInferenceTsRef = useRef(0);
  const inferenceTimestampsRef = useRef<number[]>([]);
  const inferenceResolutionRef = useRef<{ width: number; height: number } | null>(null);
  const lastExposureSampleRef = useRef(0);
  const exposureCacheRef = useRef<{ status: ExposureStatus; luminance: number }>({
    status: 'balanced',
    luminance: 132,
  });
  const effectiveExposureRef = useRef<{ status: ExposureStatus; luminance: number }>({
    status: 'balanced',
    luminance: 132,
  });

  const unmountedRef = useRef(false);
  const captureGenerationRef = useRef(0);
  const captureInFlightCountRef = useRef(0);
  const nextInferenceAtRef = useRef(0);
  const faceWarmupDeferredRef = useRef(false);
  const gpuWarmupDoneRef = useRef(false);
  const gpuSlowStreakRef = useRef(0);
  const visionInitInFlightRef = useRef<Promise<void> | null>(null);
  const delegateModeRef = useRef<'GPU' | 'CPU' | 'none'>('none');
  const contextLossCountRef = useRef(0);
  const unrecoveredContextLossCountRef = useRef(0);
  const contextLostAtRef = useRef<number | null>(null);
  const lastRecoveryDurationMsRef = useRef<number | null>(null);
  const maxRecoveryDurationMsRef = useRef(0);
  const pendingCpuRebuildRef = useRef(false);
  const consecutiveErrorsRef = useRef(0);
  const inferenceErrorCountRef = useRef(0);
  const glCleanupRef = useRef<(() => void) | null>(null);
  const trackEndedCleanupRef = useRef<(() => void) | null>(null);
  const pendingCameraRestartRef = useRef(false);
  const cameraStartInFlightRef = useRef(false);
  const startCameraRef = useRef<(() => Promise<void>) | null>(null);
  const initVisionModelsRef = useRef<((forceDelegate?: 'GPU' | 'CPU') => Promise<void>) | null>(
    null
  );

  const closeVisionModels = useCallback(() => {
    glCleanupRef.current?.();
    glCleanupRef.current = null;

    try {
      poseLandmarkerRef.current?.close();
    } catch {
      // Ignore close failures on already-disposed WASM instances
    }
    try {
      faceLandmarkerRef.current?.close();
    } catch {
      // Ignore close failures on already-disposed WASM instances
    }
    poseLandmarkerRef.current = null;
    faceLandmarkerRef.current = null;
    poseGlCanvasRef.current = null;
    faceGlCanvasRef.current = null;
  }, []);

  const initVisionModels = useCallback(
    async (forceDelegate?: 'GPU' | 'CPU') => {
      if (unmountedRef.current) return;
      if (!forceDelegate && poseLandmarkerRef.current && faceLandmarkerRef.current) {
        setModelState('ready');
        return;
      }
      if (visionInitInFlightRef.current) {
        await visionInitInFlightRef.current;
        if (!forceDelegate) return;
      }

      const runInit = async () => {
        setModelState('loading');
        try {
          const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');

          const createModels = async (delegate: 'GPU' | 'CPU') => {
            closeVisionModels();

            let poseCanvas: HTMLCanvasElement | undefined;
            let faceCanvas: HTMLCanvasElement | undefined;

            if (delegate === 'GPU' && typeof document !== 'undefined') {
              poseCanvas = document.createElement('canvas');
              faceCanvas = document.createElement('canvas');
              poseGlCanvasRef.current = poseCanvas;
              faceGlCanvasRef.current = faceCanvas;

              const onContextLost = (ev: Event) => {
                ev.preventDefault();
                contextLossCountRef.current += 1;
                if (contextLostAtRef.current === null) {
                  contextLostAtRef.current = performance.now();
                  unrecoveredContextLossCountRef.current += 1;
                }
                pendingCpuRebuildRef.current = true;
                if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                  void initVisionModelsRef.current?.('CPU');
                }
              };

              poseCanvas.addEventListener('webglcontextlost', onContextLost, false);
              faceCanvas.addEventListener('webglcontextlost', onContextLost, false);
              glCleanupRef.current = () => {
                poseCanvas?.removeEventListener('webglcontextlost', onContextLost, false);
                faceCanvas?.removeEventListener('webglcontextlost', onContextLost, false);
              };
            }

            const pose = await PoseLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: '/mediapipe/models/pose_landmarker_lite.task',
                delegate,
              },
              canvas: poseCanvas,
              runningMode: 'VIDEO',
              numPoses: 1,
            });
            if (unmountedRef.current) {
              pose.close();
              return { pose, face: pose as unknown as FaceLandmarker, delegate };
            }
            // Yield a macrotask between heavy WASM/GL model graphs so UI interactions stay responsive
            await new Promise<void>((r) => setTimeout(r, 0));
            let face: FaceLandmarker;
            try {
              face = await FaceLandmarker.createFromOptions(vision, {
                baseOptions: {
                  modelAssetPath: '/mediapipe/models/face_landmarker.task',
                  delegate,
                },
                canvas: faceCanvas,
                runningMode: 'VIDEO',
                numFaces: 1,
                outputFaceBlendshapes: true,
                outputFacialTransformationMatrixes: true,
              });
            } catch (err) {
              pose.close();
              throw err;
            }
            return { pose, face, delegate };
          };

          const preferredDelegate = selectPreferredVisionDelegate(forceDelegate);
          let created: { pose: PoseLandmarker; face: FaceLandmarker; delegate: 'GPU' | 'CPU' };
          if (preferredDelegate === 'CPU') {
            created = await createModels('CPU');
          } else {
            try {
              created = await createModels('GPU');
            } catch {
              created = await createModels('CPU');
            }
          }

          if (unmountedRef.current) {
            created.pose.close();
            created.face.close();
            return;
          }

          poseLandmarkerRef.current = created.pose;
          faceLandmarkerRef.current = created.face;
          delegateModeRef.current = created.delegate;
          consecutiveErrorsRef.current = 0;
          pendingCpuRebuildRef.current = false;
          faceWarmupDeferredRef.current = false;
          gpuWarmupDoneRef.current = false;
          gpuSlowStreakRef.current = 0;
          // Give React a render window to flush modelState='ready' before cold WASM warmup runs
          nextInferenceAtRef.current = performance.now() + 250;

          if (contextLostAtRef.current !== null) {
            const recoveryMs = Math.max(1, Math.round(performance.now() - contextLostAtRef.current));
            lastRecoveryDurationMsRef.current = recoveryMs;
            maxRecoveryDurationMsRef.current = Math.max(
              maxRecoveryDurationMsRef.current,
              recoveryMs
            );
            unrecoveredContextLossCountRef.current = Math.max(
              0,
              unrecoveredContextLossCountRef.current - 1
            );
            contextLostAtRef.current = null;
          }

          setModelState('ready');
        } catch {
          delegateModeRef.current = 'none';
          setModelState('fallback');
        }
      };

      const promise = runInit().finally(() => {
        if (visionInitInFlightRef.current === promise) {
          visionInitInFlightRef.current = null;
        }
      });
      visionInitInFlightRef.current = promise;
      await promise;
    },
    [closeVisionModels]
  );

  // Keep ref in sync for asynchronous WebGL context-lost callbacks
  useEffect(() => {
    initVisionModelsRef.current = initVisionModels;
  }, [initVisionModels]);

  // Rebuild GPU -> CPU or recover camera track when document returns to visible
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        const nativeBridge = getNativeCameraBridge();
        if (nativeBridge.isAvailable()) {
          void nativeBridge.purgeAllFrames().catch(() => {});
        }
        return;
      }
      if (pendingCpuRebuildRef.current) {
        void initVisionModels('CPU');
      }
      if (
        !unmountedRef.current &&
        !simRef.current.enabled &&
        !cameraOffRef.current &&
        !releaseCameraRef.current &&
        cameraStateRef.current !== 'denied' &&
        !cameraStartInFlightRef.current
      ) {
        if (nativePreviewActiveRef.current) {
          void getNativeCameraBridge()
            .setAnalysisMode({ mode: pausedRef.current ? 'paused' : 'pose', maxWidth: 320, maxHeight: 480, targetFps: 15 })
            .catch(() => {});
          return;
        }
        const tracks = streamRef.current?.getVideoTracks();
        const track = tracks && tracks.length > 0 ? (tracks[0] ?? null) : null;
        if (
          pendingCameraRestartRef.current ||
          (cameraStateRef.current === 'active' && (!track || track.readyState === 'ended'))
        ) {
          pendingCameraRestartRef.current = false;
          void startCameraRef.current?.();
        } else if (
          cameraStateRef.current === 'active' &&
          videoRef.current &&
          videoRef.current.paused
        ) {
          void videoRef.current.play().catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [initVisionModels]);

  // Wake Lock & Tilt Spirit Level managers (never calls DeviceOrientationEvent.requestPermission() in useEffect)
  useEffect(() => {
    const wakeMgr = createWakeLockManager({
      onStateChange: (state) => {
        if (!unmountedRef.current) setWakeLockState(state);
      },
    });
    const tiltMgr = createTiltManager({
      onTiltChange: (deg) => {
        deviceTiltDegRef.current = deg;
        if (!unmountedRef.current) setDeviceTiltDeg(deg);
      },
      onStateChange: (state) => {
        tiltStateRef.current = state;
        deviceTiltDegRef.current = state.tiltDeg;
        const targetDeg = shotRef.current?.camera.tiltDeg ?? 0;
        if (
          state.hasReceivedSample &&
          Math.abs(state.tiltDeg - targetDeg) < TILT_EXIT_TOLERANCE_DEG
        ) {
          hysteresisGatesRef.current.tiltIssue.reset(false);
          lastTiltCueRef.current = null;
          const prev = tiltStabilizerRef.current;
          tiltStabilizerRef.current = {
            ...prev,
            activeCue: null,
            activeDir: null,
            oppositeDirSinceMs: null,
          };
        }
        if (!unmountedRef.current) setTiltState(state);
      },
    });

    wakeLockManagerRef.current = wakeMgr;
    tiltManagerRef.current = tiltMgr;
    setWakeLockState(wakeMgr.getState());
    setTiltState(tiltMgr.getState());
    setDeviceTiltDeg(tiltMgr.getState().tiltDeg);

    const onOrientationChange = () => {
      const nowMs = Date.now();
      const suppressUntilMs = Math.max(
        tiltStabilizerRef.current.suppressUntilMs,
        nowMs + Math.max(TILT_SETTLE_SUPPRESS_MS, RESUME_CUE_SUPPRESS_MS)
      );
      tiltStabilizerRef.current = {
        ...createTiltStabilizerState(),
        suppressUntilMs,
      };
      resumeSuppressUntilRef.current = Math.max(
        resumeSuppressUntilRef.current,
        nowMs + RESUME_CUE_SUPPRESS_MS
      );
      hysteresisGatesRef.current.tiltIssue.reset(false);
      lastTiltCueRef.current = null;
    };
    const screenOrientation =
      typeof screen !== 'undefined' && screen.orientation ? screen.orientation : null;
    screenOrientation?.addEventListener?.('change', onOrientationChange);
    window.addEventListener?.('orientationchange', onOrientationChange);

    return () => {
      screenOrientation?.removeEventListener?.('change', onOrientationChange);
      window.removeEventListener?.('orientationchange', onOrientationChange);
      wakeMgr.dispose();
      tiltMgr.dispose();
      wakeLockManagerRef.current = null;
      tiltManagerRef.current = null;
    };
  }, []);

  // Close landmarkers cleanly on hook unmount
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      captureGenerationRef.current += 1;
      if (resumeReplayTimerRef.current !== null) {
        clearTimeout(resumeReplayTimerRef.current);
        resumeReplayTimerRef.current = null;
      }
      if (postCaptureTimerRef.current !== null) {
        clearTimeout(postCaptureTimerRef.current);
        postCaptureTimerRef.current = null;
      }
      inPostCaptureBeatRef.current = false;
      closeVisionModels();
    };
  }, [closeVisionModels]);

  const getActiveVideoTrack = useCallback((): MediaStreamTrack | null => {
    const tracks = streamRef.current?.getVideoTracks();
    if (!tracks || tracks.length === 0) return null;
    return tracks[0] ?? null;
  }, []);

  const applyLensMode = useCallback(
    async (lensMode: LensMode): Promise<LensApplyResult> => {
      const nativeBridge = getNativeCameraBridge();
      if (nativeBridge.isAvailable() && nativePreviewActiveRef.current) {
        try {
          const applied = await nativeBridge.setLensMode({ lensMode });
          appliedLensModeRef.current = lensMode;
          lensApplyResultRef.current = applied;
          if (!unmountedRef.current) {
            setLensApplyResult(applied);
          }
          return applied;
        } catch {
          const fallback: LensApplyResult = {
            appliedMode: lensMode === '2x' ? 'digital-crop' : 'native-1x',
            zoomFactor: lensMode === '2x' ? 2 : 1,
          };
          appliedLensModeRef.current = lensMode;
          lensApplyResultRef.current = fallback;
          if (!unmountedRef.current) {
            setLensApplyResult(fallback);
          }
          return fallback;
        }
      }
      const track = getActiveVideoTrack();
      const applied = await applyTrackLensMode(track, lensMode);
      appliedLensModeRef.current = lensMode;
      lensApplyResultRef.current = applied;
      if (!unmountedRef.current) {
        setLensApplyResult(applied);
      }
      return applied;
    },
    [getActiveVideoTrack]
  );

  // Dynamically apply lensMode changes onto active track without restarting getUserMedia
  useEffect(() => {
    const mode = prefs.lensMode ?? '1x';
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void applyLensMode(mode);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [prefs.lensMode, applyLensMode]);

  const updateNativePreviewRect = useCallback((rect: NativePreviewRect) => {
    const nativeBridge = getNativeCameraBridge();
    if (!nativeBridge.isAvailable() || !nativePreviewActiveRef.current) return;
    void nativeBridge.setPreviewRect(rect).catch(() => {});
  }, []);

  const stopCamera = useCallback(() => {
    captureGenerationRef.current += 1;
    pendingCameraRestartRef.current = false;
    prevCoreLandmarksRef.current = null;
    motionDetectedUntilRef.current = 0;
    lastMotionDetectedAtRef.current = 0;
    motionFlinchStreakRef.current = 0;
    if (postCaptureTimerRef.current !== null) {
      clearTimeout(postCaptureTimerRef.current);
      postCaptureTimerRef.current = null;
    }
    if (resumeReplayTimerRef.current !== null) {
      clearTimeout(resumeReplayTimerRef.current);
      resumeReplayTimerRef.current = null;
    }
    if (cameraOffRef.current) {
      audioCoach.silenceNow();
    }
    inPostCaptureBeatRef.current = false;
    pendingStepPromptRef.current = null;
    lastSpokenStepClipRef.current = null;
    trackEndedCleanupRef.current?.();
    trackEndedCleanupRef.current = null;
    nativeFrameListenerCleanupRef.current?.();
    nativeFrameListenerCleanupRef.current = null;
    if (latestNativeFrameRef.current) {
      try {
        latestNativeFrameRef.current.bitmap.close();
      } catch {
        // Ignore close errors
      }
      latestNativeFrameRef.current = null;
    }
    lastNativeFrameSeqRef.current = -1;
    nativeFrameFetchInFlightRef.current = false;
    if (nativePreviewActiveRef.current) {
      nativePreviewActiveRef.current = false;
      setIsNativeCameraActive(false);
      const nativeBridge = getNativeCameraBridge();
      void nativeBridge.purgeAllFrames().catch(() => {});
      void nativeBridge.stopPreview().catch(() => {});
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    const nativeBridge = getNativeCameraBridge();
    const useNative = nativeBridge.isAvailable();
    if (simRef.current.enabled || cameraOffRef.current || (!useNative && releaseCameraRef.current)) return;
    stopCamera();
    const startGeneration = captureGenerationRef.current;
    cameraStartInFlightRef.current = true;
    setCameraState('starting');
    setCameraError(null);

    if (useNative) {
      try {
        void initVisionModels();
        const containerRect = stageContainerRef.current?.getBoundingClientRect();
        const initialLens = prefsRef.current.lensMode ?? '1x';
        const caps = await nativeBridge.startPreview({
          facingMode: prefsRef.current.facingMode,
          lensMode: initialLens,
          analysisMode: releaseCameraRef.current
            ? 'qr'
            : pausedRef.current
              ? 'paused'
              : 'pose',
          previewRect:
            containerRect && containerRect.width > 0 && containerRect.height > 0
              ? {
                  x: Math.round(containerRect.left),
                  y: Math.round(containerRect.top),
                  width: Math.round(containerRect.width),
                  height: Math.round(containerRect.height),
                }
              : undefined,
        });

        if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
          void nativeBridge.stopPreview().catch(() => {});
          return;
        }

        nativePreviewActiveRef.current = true;
        setIsNativeCameraActive(true);

        const applied: LensApplyResult =
          initialLens === '2x'
            ? caps.hasOptical2x || caps.maxZoomRatio >= 2
              ? { appliedMode: 'hardware-zoom', zoomFactor: 2 }
              : { appliedMode: 'digital-crop', zoomFactor: 2 }
            : { appliedMode: 'native-1x', zoomFactor: 1 };
        appliedLensModeRef.current = initialLens;
        lensApplyResultRef.current = applied;
        setLensApplyResult(applied);

        const handle = await nativeBridge.addAnalysisFrameListener((event) => {
          if (
            unmountedRef.current ||
            startGeneration !== captureGenerationRef.current ||
            !nativePreviewActiveRef.current ||
            releaseCameraRef.current ||
            pausedRef.current ||
            nativeFrameFetchInFlightRef.current ||
            event.seq === lastNativeFrameSeqRef.current
          ) {
            return;
          }
          nativeFrameFetchInFlightRef.current = true;
          void (async () => {
            try {
              const res = await fetch(event.frameUrl, { cache: 'no-store' });
              if (!res.ok) return;
              const blob = await res.blob();
              if (!blob.size || unmountedRef.current || startGeneration !== captureGenerationRef.current) {
                return;
              }
              const bitmap = await createImageBitmap(blob);
              if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
                bitmap.close();
                return;
              }
              const prev = latestNativeFrameRef.current;
              latestNativeFrameRef.current = {
                seq: event.seq,
                bitmap,
                width: bitmap.width || event.width,
                height: bitmap.height || event.height,
              };
              if (prev) {
                try {
                  prev.bitmap.close();
                } catch {
                  // Ignore close errors
                }
              }
            } catch {
              // Drop transient frame fetch errors without stalling live guidance
            } finally {
              nativeFrameFetchInFlightRef.current = false;
            }
          })();
        });
        if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
          void handle.remove();
          return;
        }
        nativeFrameListenerCleanupRef.current = () => {
          void handle.remove();
        };
        pendingCameraRestartRef.current = false;
        setCameraState('active');
      } catch (err) {
        nativePreviewActiveRef.current = false;
        setIsNativeCameraActive(false);
        if (unmountedRef.current || startGeneration !== captureGenerationRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/denied|permission/i.test(msg)) {
          setCameraState('denied');
          setCameraError(
            'Camera access was blocked. Allow camera permission in Settings or use Studio Simulator.'
          );
        } else {
          setCameraState('unavailable');
          setCameraError(
            'No active camera detected on this device. You can test the full workflow in Studio Simulator.'
          );
        }
      } finally {
        if (startGeneration === captureGenerationRef.current) {
          cameraStartInFlightRef.current = false;
        }
      }
      return;
    }

    let stream: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraState('unavailable');
        setCameraError(
          'Camera API is unavailable in this browser. Switch to Studio Simulator to test.'
        );
        return;
      }

      // Preload MediaPipe WASM/models concurrently with camera initialization so startup latency overlaps
      void initVisionModels();
      const constraints = getHighResStreamConstraints(prefsRef.current.facingMode);
      stream = await navigator.mediaDevices.getUserMedia(constraints);

      if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
        return;
      }

      const track = stream.getVideoTracks()[0] ?? null;
      trackEndedCleanupRef.current?.();
      trackEndedCleanupRef.current = null;
      if (track && typeof track.addEventListener === 'function') {
        const onTrackEnded = () => {
          if (unmountedRef.current || startGeneration !== captureGenerationRef.current) return;
          if (getActiveVideoTrack() !== track) return;
          if (simRef.current.enabled || cameraOffRef.current || releaseCameraRef.current) return;
          if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
            pendingCameraRestartRef.current = true;
            return;
          }
          if (cameraStartInFlightRef.current) return;
          pendingCameraRestartRef.current = false;
          void startCameraRef.current?.();
        };
        track.addEventListener('ended', onTrackEnded);
        trackEndedCleanupRef.current = () => {
          track.removeEventListener('ended', onTrackEnded);
        };
      }

      const initialLens = prefsRef.current.lensMode ?? '1x';
      const applied = await applyTrackLensMode(track, initialLens);
      if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
        return;
      }
      appliedLensModeRef.current = initialLens;
      lensApplyResultRef.current = applied;
      setLensApplyResult(applied);
      pendingCameraRestartRef.current = false;

      setCameraState('active');
    } catch (err) {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) {
          streamRef.current = null;
        }
        if (videoRef.current && videoRef.current.srcObject === stream) {
          videoRef.current.srcObject = null;
        }
      }
      if (unmountedRef.current || startGeneration !== captureGenerationRef.current) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        pendingCameraRestartRef.current = true;
      }
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraState('denied');
        setCameraError(
          'Camera access was blocked. Allow camera permission in your browser bar or use Studio Simulator.'
        );
      } else {
        setCameraState('unavailable');
        setCameraError(
          'No active camera detected on this device. You can test the full workflow in Studio Simulator.'
        );
      }
    } finally {
      if (startGeneration === captureGenerationRef.current) {
        cameraStartInFlightRef.current = false;
      }
    }
  }, [getActiveVideoTrack, initVisionModels, stopCamera]);

  useEffect(() => {
    startCameraRef.current = startCamera;
  }, [startCamera]);

  // Start / restart camera when facingMode changes, simulator toggles, or modal releases camera.
  // On native Capacitor shells, keep preview alive when QRScannerModal opens and just switch analysisMode.
  const nativeCameraCapable = getNativeCameraBridge().isAvailable();
  const shouldReleaseCamera = cameraOff || (!nativeCameraCapable && releaseCamera);
  useEffect(() => {
    if (simulator.enabled || shouldReleaseCamera) {
      stopCamera();
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void startCamera();
      }
    });
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [prefs.facingMode, simulator.enabled, shouldReleaseCamera, startCamera, stopCamera]);

  // Switch native analysis stream between pose, qr, and paused without camera teardown
  useEffect(() => {
    if (!isNativeCameraActive || simulator.enabled) return;
    const bridge = getNativeCameraBridge();
    if (releaseCamera) {
      void bridge.setAnalysisMode({ mode: 'qr', maxWidth: 640, maxHeight: 480, targetFps: 8 }).catch(() => {});
    } else if (paused) {
      void bridge.setAnalysisMode({ mode: 'paused' }).catch(() => {});
    } else {
      void bridge.setAnalysisMode({ mode: 'pose', maxWidth: 320, maxHeight: 480, targetFps: 15 }).catch(() => {});
    }
  }, [isNativeCameraActive, simulator.enabled, releaseCamera, paused]);

  const captureSinglePhoto = useCallback(
    async (opts: {
      aspectRatio: AspectRatioKey;
      lensMode?: LensMode;
      cropToAspect?: boolean;
      allowDigitalZoomCrop?: boolean;
      deferThumbnail?: boolean;
      referenceImage?: string;
    }): Promise<CapturePhotoResult> => {
      const activeLens = opts.lensMode ?? prefsRef.current.lensMode ?? '1x';
      const track = getActiveVideoTrack();
      const zoomMode =
        activeLens === appliedLensModeRef.current
          ? lensApplyResultRef.current.appliedMode
          : activeLens === '2x'
            ? 'digital-crop'
            : 'native-1x';

      return captureHighResPhoto({
        aspectRatio: opts.aspectRatio,
        lensMode: activeLens,
        zoomMode,
        cropToAspect: opts.cropToAspect ?? false,
        allowDigitalZoomCrop: opts.allowDigitalZoomCrop ?? false,
        videoElement: videoRef.current,
        videoTrack: track,
        simulator: simRef.current.enabled,
        referenceImage: opts.referenceImage ?? shotRef.current.referenceImage,
        deferThumbnail: opts.deferThumbnail ?? false,
        fastBurst12Mp: Boolean(prefsRef.current.fastBurst12Mp),
      });
    },
    [getActiveVideoTrack]
  );

  const captureDiagnosticFrame = useCallback(
    async (opts: {
      aspectRatio: AspectRatioKey;
      lensMode?: LensMode;
      cropToAspect?: boolean;
      allowDigitalZoomCrop?: boolean;
      deferThumbnail?: boolean;
    }): Promise<CapturePhotoResult> => {
      captureInFlightCountRef.current += 1;
      try {
        return await captureSinglePhoto(opts);
      } finally {
        captureInFlightCountRef.current = Math.max(0, captureInFlightCountRef.current - 1);
      }
    },
    [captureSinglePhoto]
  );

  const allocateTakeIndices = useCallback(
    async (
      activeShootId: string,
      poseGroupKey: string,
      count: number
    ): Promise<{ indices: number[]; poseQuotaExceeded: boolean }> => {
      try {
        const persistedExisting = await frameStore.listFrames({ shootId: activeShootId });
        const ramAllocations = memoryFrameStoreRef.current
          ? memoryFrameStoreRef.current.listTakeAllocations(activeShootId)
          : [];
        const existing = [...persistedExisting, ...ramAllocations];
        if (!hasPoseQuotaForKey(existing, poseGroupKey, MAX_POSES_PER_SHOOT)) {
          return { indices: [], poseQuotaExceeded: true };
        }
        return {
          indices: allocateAvailableTakeIndices(existing, poseGroupKey, count),
          poseQuotaExceeded: false,
        };
      } catch {
        const ramAllocations = memoryFrameStoreRef.current
          ? memoryFrameStoreRef.current.listTakeAllocations(activeShootId)
          : [];
        if (ramAllocations.length > 0) {
          return {
            indices: allocateAvailableTakeIndices(ramAllocations, poseGroupKey, count),
            poseQuotaExceeded: false,
          };
        }
        return {
          indices: Array.from(
            { length: Math.min(MAX_TAKE_INDEX, Math.max(0, count)) },
            (_, idx) => idx + 1
          ),
          poseQuotaExceeded: false,
        };
      }
    },
    []
  );

  const executeShutterSequence = useCallback(
    async (withCountdown: boolean, source: 'auto' | 'manual' = 'manual') => {
      if (countdownActiveRef.current) return;
      if (source === 'auto' && suppressAutoShutterRef.current) return;
      countdownActiveRef.current = true;
      lockStartRef.current = null;

      const sequenceGen = captureGenerationRef.current;
      const isCancelled = () =>
        unmountedRef.current || sequenceGen !== captureGenerationRef.current;

      const activePrefs = prefsRef.current;
      const activeShot = shotRef.current;
      const activeShotIdx = shotIndexRef.current;
      const activeShootId = shootIdRef.current || DEFAULT_SHOOT_ID;
      const softAcceptedCount = telemetryRef.current.softAcceptedStepIds?.length ?? 0;
      const requestedBurstCount = activePrefs.burstOnLock
        ? 3
        : softAcceptedCount > 0
          ? 2
          : 1;
      const poseGroupKey =
        activeShot.poseGroupKey && POSE_GROUP_KEY_REGEX.test(activeShot.poseGroupKey)
          ? activeShot.poseGroupKey
          : sanitizePoseGroupKey(activeShot.id, activeShotIdx);

      let countedCapture = false;
      try {
        // Pre-check pose & take quotas BEFORE running any countdown so exhausted shots never loop
        const preAllocation = await allocateTakeIndices(
          activeShootId,
          poseGroupKey,
          requestedBurstCount
        );
        if (isCancelled()) return;

        if (preAllocation.poseQuotaExceeded) {
          onCaptureBlockedRef.current?.(
            `Shoot reached the ${MAX_POSES_PER_SHOOT}-pose limit — delete an unused pose to add another.`,
            { shotId: activeShot.id, reasonCode: 'pose-quota' }
          );
          cooldownUntilRef.current = Date.now() + 4000;
          return;
        }
        if (preAllocation.indices.length === 0) {
          onCaptureBlockedRef.current?.(
            `This pose reached the ${MAX_TAKE_INDEX}-take limit — delete a take or advance to the next pose.`,
            { shotId: activeShot.id, reasonCode: 'take-limit' }
          );
          cooldownUntilRef.current = Date.now() + 4000;
          return;
        }

        if (withCountdown && activeShot.freeShoot) {
          const totalSec: number = activePrefs.freeShootTimerSec ?? 3;
          for (let sec = totalSec; sec >= 1; sec -= 1) {
            if (isCancelled()) {
              setCountdown(null);
              return;
            }
            setCountdown(sec);
            if (sec <= 3) {
              audioCoach.playCountdownTick(sec === 1);
              if (activePrefs.voiceCoach) {
                audioCoach.speakCue(String(sec), true);
              }
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 950));
          }
          setCountdown(null);
          if (isCancelled()) return;
        } else if (withCountdown) {
          let countdownCheckSinceMs = activePrefs.voiceCoach
            ? Number.POSITIVE_INFINITY
            : Date.now();
          const effectiveShotForCountdown = resolveEffectiveShot(activeShot);
          const outcome = await runCountdownSequence({
            source,
            skeletonGated: isSkeletonGatedShot(activeShot),
            expressionGated: isExpressionGatedShot(activeShot),
            simulatorEnabled: simRef.current.enabled,
            voiceCoach: activePrefs.voiceCoach,
            shot: effectiveShotForCountdown,
            poseSteps: derivePoseStepsForShot(effectiveShotForCountdown),
            isCancelled,
            isAutoShutterSuppressed: () => suppressAutoShutterRef.current,
            isSubjectMoving: () => {
              const nowMs = Date.now();
              return (
                nowMs < motionDetectedUntilRef.current ||
                lastMotionDetectedAtRef.current >= countdownCheckSinceMs
              );
            },
            getTelemetry: () => telemetryRef.current,
            onStep: (step) => setCountdown(step),
            onLeadIn: async () => {
              await audioCoach.speakSequence(['Hold right there — perfect alignment'], {
                urgent: true,
              });
              if (isCancelled()) return;
              await new Promise<void>((resolve) => setTimeout(resolve, LEAD_IN_SETTLE_MS));
              lastMotionDetectedAtRef.current = 0;
              motionDetectedUntilRef.current = 0;
              motionFlinchStreakRef.current = 0;
              countdownCheckSinceMs = Date.now();
            },
            isAudioBusy: () =>
              audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking(),
            getLastSpeechActivityMs: () => lastSpeechActivityAtRef.current,
            onCountdownTick: (isFinal) => audioCoach.playCountdownTick(isFinal),
            onSpeakCue: (cue, interrupt) => audioCoach.speakCue(cue, interrupt),
            onAbort: ({ cooldownUntilMs, reason }) => {
              setCountdown(null);
              if (reason === 'movement') {
                cooldownUntilRef.current = cooldownUntilMs;
              }
            },
            onComplete: () => setCountdown(null),
          });
          if (outcome !== 'completed') return;
          if (source === 'auto' && suppressAutoShutterRef.current) return;
        }

        const expr = EXPRESSION_PROFILES[activeShot.expressionId];
        const currentTel = telemetryRef.current;
        const lensMode: LensMode = activePrefs.lensMode ?? '1x';
        const baseTs = Date.now();

        // Pause live MediaPipe inference while still capture, thumbnailing, and IndexedDB writes run
        captureInFlightCountRef.current += 1;
        countedCapture = true;

        const allocation = await allocateTakeIndices(
          activeShootId,
          poseGroupKey,
          requestedBurstCount
        );
        if (isCancelled() || (source === 'auto' && suppressAutoShutterRef.current)) return;

        if (allocation.poseQuotaExceeded) {
          onCaptureBlockedRef.current?.(
            `Shoot reached the ${MAX_POSES_PER_SHOOT}-pose limit — delete an unused pose to add another.`,
            { shotId: activeShot.id, reasonCode: 'pose-quota' }
          );
          cooldownUntilRef.current = Date.now() + 4000;
          return;
        }
        if (allocation.indices.length === 0) {
          onCaptureBlockedRef.current?.(
            `This pose reached the ${MAX_TAKE_INDEX}-take limit — delete a take or advance to the next pose.`,
            { shotId: activeShot.id, reasonCode: 'take-limit' }
          );
          cooldownUntilRef.current = Date.now() + 4000;
          return;
        }

        const allocatedTakes = allocation.indices;
        const burstCount = allocatedTakes.length;
        const burstGroupId = burstCount > 1 ? `burst-${Date.now()}` : undefined;

        const burstResult = await runSequentialBurst<CapturePhotoResult>({
          count: burstCount,
          shouldCancel: isCancelled,
          generateDeferredThumbnails: true,
          captureFrame: async (i) => {
            if (i === 1 && burstCount > 1) {
              setBurstBanner(`Burst 2/${burstCount} — breathe & soften chin`);
              if (
                activePrefs.voiceCoach &&
                burstCount === 2 &&
                !(audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking())
              ) {
                lastSpeechActivityAtRef.current = Date.now();
                audioCoach.speakCue('Softly turn your chin slightly', false);
              }
            } else if (i === 2 && burstCount > 1) {
              setBurstBanner(`Burst 3/${burstCount} — final natural frame`);
            }

            audioCoach.playShutterClick();
            setIsFlashing(true);
            const result = await captureSinglePhoto({
              aspectRatio: activeShot.camera.aspectRatio,
              lensMode,
              cropToAspect: false,
              allowDigitalZoomCrop: lensMode === '2x',
              deferThumbnail: true,
              referenceImage: activeShot.referenceImage,
            });
            setTimeout(() => {
              if (!unmountedRef.current) setIsFlashing(false);
            }, 140);
            return result;
          },
        });

        if (isCancelled() || burstResult.frames.length === 0) {
          return;
        }

        if (!sharpnessCanvasRef.current && typeof document !== 'undefined') {
          sharpnessCanvasRef.current = document.createElement('canvas');
        }
        const sharpnessAdvisories: Array<CaptureSharpnessAdvisory | null> = [];
        if (!simRef.current.enabled) {
          for (const photo of burstResult.frames) {
            sharpnessAdvisories.push(
              await evaluateThumbnailSharpness(
                photo.thumbnailBlob,
                sharpnessCanvasRef.current
              )
            );
          }
        }
        if (isCancelled()) return;

        const sanitizedLookId = sanitizeBc2LookId(activeShot.lookId);
        const records: FrameRecordInput[] = burstResult.frames.map((photo, i) => {
          const takeIndex = allocatedTakes[i]!;
          const capturedAt = baseTs + i;
          const sharpnessAdvisory = sharpnessAdvisories[i] ?? null;
          return {
            id: `frame-${capturedAt}-${i}`,
            shootId: activeShootId,
            manifestId: activeShootId,
            pairedRemoteShootId: pairedRemoteShootIdRef.current ?? null,
            shotId: activeShot.id,
            shotTitle: activeShot.title,
            shotIndex: activeShotIdx,
            poseGroupKey,
            takeIndex,
            idempotencyKey: generateIdempotencyKey(activeShootId, poseGroupKey, takeIndex),
            uploadStatus: 'pending',
            lookId: sanitizedLookId,
            captureMeta: buildBc2CaptureMeta(
              photo.width,
              photo.height,
              activeShot.lighting.keyLightLabel,
              burstCount > 1 ? `Burst ${i + 1}/${burstCount}` : undefined
            ),
            burstGroupId,
            burstIndex: burstCount > 1 ? i + 1 : undefined,
            burstTotal: burstCount > 1 ? burstCount : undefined,
            aspectRatio: activeShot.camera.aspectRatio,
            width: photo.width,
            height: photo.height,
            megapixels: photo.megapixels,
            byteSize: photo.byteSize,
            mimeType: photo.mimeType,
            captureSource: photo.captureSource,
            lensMode:
              photo.zoomMode === 'hardware-zoom' || photo.zoomMode === 'digital-crop'
                ? '2x'
                : '1x',
            postureScore: currentTel.postureScore || 88,
            expressionScore: currentTel.expressionScore || 86,
            expressionName: isExpressionGatedShot(activeShot) ? expr.shortLabel : 'Faceless',
            capturedAt,
            referenceImage: activeShot.referenceImage,
            ...(activeShot.freeShoot ? { freeShoot: true } : {}),
            ...(sharpnessAdvisory
              ? {
                  sharpnessScore: sharpnessAdvisory.sharpness,
                  softFocusWarning: sharpnessAdvisory.isSoft,
                }
              : {}),
            blob: photo.blob,
            thumbnailBlob: photo.thumbnailBlob,
          };
        });

        let capturedFrames: CapturedFrame[];
        if (studioOnlyModeRef.current && memoryFrameStoreRef.current) {
          // Studio-Only Mode: keep strictly in RAM with zero IndexedDB/storage writes
          const ramRecords = memoryFrameStoreRef.current.putFrames(records);
          capturedFrames = ramRecords.map((rec) =>
            memoryFrameStoreRef.current!.toCapturedFrame(rec)
          );
        } else {
          const storedRecords = await frameStore.putFrames(records);
          void frameStore.requestPersistentStorage();
          capturedFrames = storedRecords.map((rec) => frameStore.toCapturedFrame(rec));
        }

        if (unmountedRef.current) return;

        onCaptureFramesRef.current(capturedFrames);
        cooldownUntilRef.current = Date.now() + 4500;

        if (isCancelled()) return;

        const isFinalShot = activeShotIdx + 1 >= shotCountRef.current;
        const willAutoAdvance =
          source === 'auto' &&
          activePrefs.autoShutter &&
          !suppressAutoShutterRef.current &&
          !disableAutoAdvanceRef.current &&
          Boolean(onAdvanceShotRef.current);

        if (activePrefs.voiceCoach && (!isFinalShot || burstCount > 1 || !willAutoAdvance)) {
          await waitForSpeechQuiet({
            isAudioBusy: () =>
              audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking(),
            getLastSpeechActivityMs: () => lastSpeechActivityAtRef.current,
            quietMs: BURST_SAVED_QUIET_MS,
            maxWaitMs: BURST_SAVED_MAX_WAIT_MS,
            isCancelled,
          });
          if (isCancelled() || pausedRef.current || suppressAutoShutterRef.current) return;
          lastSpeechActivityAtRef.current = Date.now();
          const ackClip = buildPostCaptureAckClip(burstCount);
          audioCoach.speakCue(ackClip, true);
        }

        if (willAutoAdvance) {
          inPostCaptureBeatRef.current = true;
          cooldownUntilRef.current = Math.max(
            cooldownUntilRef.current,
            Date.now() + POST_CAPTURE_BREATHING_BEAT_MS + 2000
          );
          const beatPauseGen = speechPauseGenRef.current;
          const postSpeechQuiet = await waitForSpeechQuiet({
            isAudioBusy: () =>
              audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking(),
            getLastSpeechActivityMs: () => lastSpeechActivityAtRef.current,
            quietMs: BURST_SAVED_QUIET_MS,
            maxWaitMs: BURST_SAVED_MAX_WAIT_MS + 1000,
            isCancelled: () => isCancelled() || beatPauseGen !== speechPauseGenRef.current,
          });
          if (postSpeechQuiet === 'cancelled' || isCancelled()) {
            inPostCaptureBeatRef.current = false;
            return;
          }
          if (postCaptureTimerRef.current !== null) {
            clearTimeout(postCaptureTimerRef.current);
          }
          postCaptureTimerRef.current = setTimeout(() => {
            postCaptureTimerRef.current = null;
            inPostCaptureBeatRef.current = false;
            if (!isCancelled() && !pausedRef.current && !cameraOffRef.current) {
              onAdvanceShotRef.current?.();
            }
          }, POST_CAPTURE_BREATHING_BEAT_MS);
        }
      } finally {
        if (countedCapture) {
          captureInFlightCountRef.current = Math.max(0, captureInFlightCountRef.current - 1);
        }
        if (!unmountedRef.current) {
          setCountdown(null);
          setBurstBanner(null);
        }
        countdownActiveRef.current = false;
      }
    },
    [allocateTakeIndices, captureSinglePhoto]
  );

  // Main real-time inference & overlay rendering loop
  useEffect(() => {
    if (!scratchCanvasRef.current) {
      scratchCanvasRef.current = document.createElement('canvas');
    }
    if (!inferenceCanvasRef.current) {
      inferenceCanvasRef.current = document.createElement('canvas');
    }
    if (!faceRoiCanvasRef.current) {
      faceRoiCanvasRef.current = document.createElement('canvas');
      faceRoiCanvasRef.current.width = FACE_ROI_CANVAS_SIZE;
      faceRoiCanvasRef.current.height = FACE_ROI_CANVAS_SIZE;
    }

    let rafId = 0;
    let lastStateEmit = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);

      const canvas = overlayCanvasRef.current;
      const container = stageContainerRef.current;
      if (!canvas || !container) return;

      const rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      const activeShot = shotRef.current;
      const activePrefs = prefsRef.current;
      const activeSim = simRef.current;
      const exprGated = isExpressionGatedShot(activeShot);
      const isFaceHiddenShot = activeShot.gaze === 'face_hidden';
      const skelGated = isSkeletonGatedShot(activeShot);

      const currentVideo = videoRef.current;
      const currentNativeFrame = latestNativeFrameRef.current;
      const overlayVideoWidth =
        !activeSim.enabled
          ? currentNativeFrame && currentNativeFrame.width > 0
            ? currentNativeFrame.width
            : currentVideo && currentVideo.videoWidth > 0
              ? currentVideo.videoWidth
              : undefined
          : undefined;
      const overlayVideoHeight =
        !activeSim.enabled
          ? currentNativeFrame && currentNativeFrame.height > 0
            ? currentNativeFrame.height
            : currentVideo && currentVideo.videoHeight > 0
              ? currentVideo.videoHeight
              : undefined
          : undefined;

      if (pausedRef.current) {
        const overlayShot = activeShot.freeShoot
          ? { ...activeShot, requireSkeletonLock: false }
          : activeShot;
        const overlayTelemetry = activeShot.freeShoot
          ? { ...telemetryRef.current, detectedLandmarks: null }
          : telemetryRef.current;
        renderDirectorOverlayTick({
          ctx,
          width: rect.width,
          height: rect.height,
          shot: overlayShot,
          telemetry: overlayTelemetry,
          prefs: activePrefs,
          paused: true,
          videoWidth: overlayVideoWidth,
          videoHeight: overlayVideoHeight,
        });
        ctx.restore();
        return;
      }

      let nextTel: VisionTelemetry = telemetryRef.current;

      if (activeSim.enabled) {
        const expr = EXPRESSION_PROFILES[activeShot.expressionId];
        const posture = skelGated ? activeSim.postureMatch : 100;
        const expression = exprGated ? activeSim.expressionMatch : 100;
        const overall = exprGated
          ? skelGated
            ? Math.round(posture * 0.65 + expression * 0.35)
            : expression
          : posture;
        const isAligned = canAutoShutterLock(activeShot, {
          isBodyVisible: skelGated,
          postureScore: posture,
          expressionScore: expression,
        });

        const holdEval = evaluateAutoLockHold({
          isAligned,
          autoShutter: activePrefs.autoShutter,
          suppressAutoShutter: suppressAutoShutterRef.current,
          countdownActive: countdownActiveRef.current,
          nowMs: now,
          cooldownCheckMs: Date.now(),
          cooldownUntilMs: cooldownUntilRef.current,
          lockStartMs: lockStartRef.current,
        });
        lockStartRef.current = holdEval.lockStartMs;
        const lockProgress = holdEval.lockProgress;
        if (holdEval.shouldTriggerCountdown) {
          void executeShutterSequence(true, 'auto');
        }

        const simJoints = activeShot.jointTargets.map((jt, idx) => {
          const offset = Math.round((100 - posture) * (idx % 2 === 0 ? 0.45 : -0.38));
          const jScore = Math.max(25, Math.min(100, posture + (idx % 2 === 0 ? 4 : -4)));
          return {
            id: jt.id,
            label: jt.label,
            score: jScore,
            measuredDeg: jt.targetDeg + offset,
            targetDeg: jt.targetDeg,
            aligned: jScore >= 76,
            cue: jScore >= 76 ? null : offset < 0 ? jt.cueTooLow : jt.cueTooHigh,
          };
        });

        const failingJoint = skelGated ? simJoints.find((j) => !j.aligned) : undefined;
        let activeCue: string;
        if (!skelGated && !exprGated) {
          activeCue = 'Framing guide active — tap 3s Timer or Shutter when ready';
        } else if (failingJoint?.cue) {
          activeCue = failingJoint.cue;
        } else if (exprGated && expression < 75) {
          activeCue = expr.rules[0]?.cueLow || expr.moodNote;
        } else {
          activeCue = 'Hold right there — perfect alignment';
        }

        nextTel = {
          postureScore: posture,
          expressionScore: expression,
          overallScore: overall,
          isBodyVisible: skelGated,
          isFaceVisible: exprGated,
          isLocked: isAligned,
          lockProgress,
          exposureStatus: activeSim.exposureStatus,
          ambientLuminance:
            activeSim.exposureStatus === 'low-light'
              ? 44
              : activeSim.exposureStatus === 'backlit'
                ? 88
                : activeSim.exposureStatus === 'bright'
                  ? 226
                  : 138,
          activeCue,
          expressionCue: !exprGated
            ? 'Expression gating optional'
            : expression >= 75
              ? `${expr.shortLabel} locked`
              : expr.moodNote,
          joints: simJoints,
          detectedLandmarks: null,
          framingIssue: null,
          expressionGated: exprGated,
          skeletonGated: skelGated,
          inferenceFps: 0,
          inferenceResolution: null,
        };
      } else {
        const video = videoRef.current;
        const nativeFrame = nativePreviewActiveRef.current ? latestNativeFrameRef.current : null;
        const hasNativeFrame = Boolean(nativeFrame && nativeFrame.width > 0 && nativeFrame.height > 0);
        const hasWebVideo = Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
        if (hasNativeFrame || hasWebVideo) {
          const srcW = hasNativeFrame ? nativeFrame!.width : video!.videoWidth;
          const srcH = hasNativeFrame ? nativeFrame!.height : video!.videoHeight;
          const drawSrc: CanvasImageSource = hasNativeFrame ? nativeFrame!.bitmap : video!;
          const isDigitalCrop2x =
            (activePrefs.lensMode ?? '1x') === '2x' &&
            lensApplyResultRef.current.appliedMode === 'digital-crop';

          // Sample ambient luminance roughly every 200ms and update dark/glare hysteresis only on fresh samples
          if (now - lastExposureSampleRef.current > 200 && scratchCanvasRef.current) {
            lastExposureSampleRef.current = now;
            const sampled = hasNativeFrame
              ? sampleBitmapExposure(
                  nativeFrame!.bitmap,
                  scratchCanvasRef.current,
                  isDigitalCrop2x
                )
              : sampleAmbientExposure(
                  video!,
                  scratchCanvasRef.current,
                  isDigitalCrop2x
                );
            exposureCacheRef.current = sampled;
            const rawPitchDark = sampled.status === 'low-light' && sampled.luminance < 30;
            const rawBrightGlare =
              sampled.status === 'bright' && sampled.luminance >= BRIGHT_GLARE_BLOCK_LUM;
            const rawBacklit = sampled.status === 'backlit';
            const smoothedPitchDark = hysteresisGatesRef.current.pitchDark.update(rawPitchDark);
            const smoothedBrightGlare =
              hysteresisGatesRef.current.brightGlare.update(rawBrightGlare);
            const smoothedBacklit =
              hysteresisGatesRef.current.backlitExposure.update(rawBacklit);
            if (smoothedPitchDark && !rawPitchDark) {
              effectiveExposureRef.current = { status: 'low-light', luminance: 25 };
            } else if (!smoothedPitchDark && rawPitchDark) {
              effectiveExposureRef.current = { status: 'low-light', luminance: 32 };
            } else if (smoothedBrightGlare && !rawBrightGlare) {
              effectiveExposureRef.current = { status: 'bright', luminance: BRIGHT_GLARE_BLOCK_LUM };
            } else if (!smoothedBrightGlare && rawBrightGlare) {
              effectiveExposureRef.current = {
                status: 'bright',
                luminance: BRIGHT_GLARE_BLOCK_LUM - 10,
              };
            } else if (!smoothedBacklit && rawBacklit) {
              effectiveExposureRef.current = { status: 'balanced', luminance: sampled.luminance };
            } else if (smoothedBacklit && !rawBacklit && sampled.status === 'balanced') {
              effectiveExposureRef.current = { status: 'backlit', luminance: sampled.luminance };
            } else {
              effectiveExposureRef.current = sampled;
            }
          }

          const hasModels = Boolean(poseLandmarkerRef.current || faceLandmarkerRef.current);
          const perfNow = performance.now();
          const inferenceAllowed =
            captureInFlightCountRef.current === 0 &&
            !pauseInferenceRef.current &&
            (!hasModels || perfNow >= nextInferenceAtRef.current);
          const isNewFrame = hasNativeFrame
            ? nativeFrame!.seq !== lastNativeFrameSeqRef.current
            : video!.currentTime !== lastVideoTimeRef.current;

          if (isNewFrame && inferenceAllowed) {
            if (hasNativeFrame) {
              lastNativeFrameSeqRef.current = nativeFrame!.seq;
            } else {
              lastVideoTimeRef.current = video!.currentTime;
            }
            const ts = Math.max(lastInferenceTsRef.current + 1, Math.round(perfNow));
            lastInferenceTsRef.current = ts;

            let rawPoseLandmarks: NormalizedLandmark[] | null = null;
            let poseLandmarks: NormalizedLandmark[] | null = null;
            let faceBlendshapes: Category[] | null = null;
            let headPoseEuler: HeadPoseEuler | null = null;

            if (hasModels) {
              const infCanvas = inferenceCanvasRef.current;
              const cropSw = isDigitalCrop2x
                ? Math.max(1, Math.round(srcW * 0.5))
                : srcW;
              const cropSh = isDigitalCrop2x
                ? Math.max(1, Math.round(srcH * 0.5))
                : srcH;
              const cropSx = isDigitalCrop2x
                ? Math.max(0, Math.round((srcW - cropSw) / 2))
                : 0;
              const cropSy = isDigitalCrop2x
                ? Math.max(0, Math.round((srcH - cropSh) / 2))
                : 0;
              const dims = computeInferenceDimensions(cropSw, cropSh, 320, 426);
              let inferenceReady = false;

              if (infCanvas && dims.width > 0 && dims.height > 0) {
                if (infCanvas.width !== dims.width || infCanvas.height !== dims.height) {
                  infCanvas.width = dims.width;
                  infCanvas.height = dims.height;
                }
                const infCtx = infCanvas.getContext('2d', { alpha: false });
                if (infCtx) {
                  infCtx.imageSmoothingQuality = 'low';
                  infCtx.drawImage(
                    drawSrc,
                    cropSx,
                    cropSy,
                    cropSw,
                    cropSh,
                    0,
                    0,
                    dims.width,
                    dims.height
                  );
                  inferenceResolutionRef.current = dims;
                  inferenceReady = true;
                }
              }

              const inputSource: HTMLCanvasElement | HTMLVideoElement =
                inferenceReady && infCanvas ? infCanvas : (video as HTMLVideoElement);

              inferenceTickCountRef.current += 1;
              const tickNum = inferenceTickCountRef.current;

              const infStart = performance.now();
              try {
                let poseDurationMs = 0;
                if (poseLandmarkerRef.current) {
                  const pStart = performance.now();
                  const poseRes = poseLandmarkerRef.current.detectForVideo(inputSource, ts);
                  poseDurationMs = performance.now() - pStart;
                  if (poseRes.landmarks && poseRes.landmarks.length > 0) {
                    rawPoseLandmarks = poseRes.landmarks[0];
                    poseLandmarks = poseFilterRef.current.filterPoseLandmarks(
                      rawPoseLandmarks,
                      ts
                    );
                  }
                }
                const backTurnOnset =
                  (exprGated || isFaceHiddenShot) &&
                  rawPoseLandmarks !== null &&
                  (isTorsoTurnedBackwards(rawPoseLandmarks, activeShot) ||
                    areFaceLandmarksOccluded(rawPoseLandmarks));
                const clearFaceCaches = () => {
                  cachedFaceBlendshapesRef.current = null;
                  cachedHeadPoseRef.current = null;
                  faceRoiRectRef.current = null;
                  poseFilterRef.current.resetBlendshapes();
                  poseFilterRef.current.resetHeadPose();
                };
                if (!poseLandmarks && skelGated) {
                  clearFaceCaches();
                } else if (
                  backTurnOnset ||
                  (poseLandmarks !== null &&
                    shouldClearFaceCache({
                      exprGated,
                      faceHidden: isFaceHiddenShot,
                      faceCount: null,
                      torsoTurnedBackwards: isTorsoTurnedBackwards(poseLandmarks, activeShot),
                      faceLandmarksOccluded: areFaceLandmarksOccluded(poseLandmarks),
                    }))
                ) {
                  clearFaceCaches();
                  faceBlendshapes = null;
                  headPoseEuler = null;
                } else if (
                  faceLandmarkerRef.current &&
                  (exprGated || activeShot.gaze === 'face_hidden') &&
                  (poseLandmarks !== null || !skelGated)
                ) {
                  // Avoid stacking cold FaceLandmarker warmup onto the same tick as cold PoseLandmarker warmup
                  if (poseDurationMs > 300 && !faceWarmupDeferredRef.current) {
                    faceWarmupDeferredRef.current = true;
                  } else {
                    const faceCadence = activeShot.gaze === 'face_hidden' ? 3 : 2;
                    if (
                      cachedFaceBlendshapesRef.current === null ||
                      tickNum % faceCadence === 0
                    ) {
                      let faceInputSource: HTMLCanvasElement | HTMLVideoElement = inputSource;
                      if (skelGated && poseLandmarks !== null && faceRoiCanvasRef.current) {
                        const roi = computeStabilizedFaceRoi(
                          poseLandmarks,
                          { cropX: cropSx, cropY: cropSy, cropW: cropSw, cropH: cropSh },
                          faceRoiRectRef.current
                        );
                        faceRoiRectRef.current = roi;
                        if (roi) {
                          const roiCanvas = faceRoiCanvasRef.current;
                          if (
                            roiCanvas.width !== FACE_ROI_CANVAS_SIZE ||
                            roiCanvas.height !== FACE_ROI_CANVAS_SIZE
                          ) {
                            roiCanvas.width = FACE_ROI_CANVAS_SIZE;
                            roiCanvas.height = FACE_ROI_CANVAS_SIZE;
                          }
                          const roiCtx = roiCanvas.getContext('2d', { alpha: false });
                          if (roiCtx) {
                            roiCtx.imageSmoothingQuality = 'medium';
                            roiCtx.drawImage(
                              drawSrc,
                              roi.sx,
                              roi.sy,
                              roi.size,
                              roi.size,
                              0,
                              0,
                              FACE_ROI_CANVAS_SIZE,
                              FACE_ROI_CANVAS_SIZE
                            );
                            faceInputSource = roiCanvas;
                          }
                        }
                      } else {
                        faceRoiRectRef.current = null;
                      }

                      const faceRes = faceLandmarkerRef.current.detectForVideo(faceInputSource, ts);
                      const rawCats =
                        faceRes.faceBlendshapes && faceRes.faceBlendshapes.length > 0
                          ? faceRes.faceBlendshapes[0].categories
                          : [];
                      if (rawCats.length === 0) {
                        if (
                          shouldClearFaceCache({
                            exprGated,
                            faceHidden: isFaceHiddenShot,
                            faceCount: 0,
                            torsoTurnedBackwards: false,
                            faceLandmarksOccluded: false,
                          })
                        ) {
                          clearFaceCaches();
                        }
                        cachedFaceBlendshapesRef.current = [];
                        faceBlendshapes = null;
                        headPoseEuler = null;
                      } else {
                        const filteredCats =
                          poseFilterRef.current.filterBlendshapes(rawCats, ts) ?? rawCats;
                        cachedFaceBlendshapesRef.current = filteredCats;
                        faceBlendshapes = filteredCats;

                        const rawHeadPose = extractHeadPoseFromMatrix4(
                          faceRes.facialTransformationMatrixes?.[0]
                        );
                        const filteredHeadPose = poseFilterRef.current.filterHeadPose(
                          rawHeadPose,
                          ts
                        );
                        cachedHeadPoseRef.current = filteredHeadPose;
                        headPoseEuler = filteredHeadPose;
                      }
                    } else {
                      faceBlendshapes =
                        cachedFaceBlendshapesRef.current.length > 0
                          ? cachedFaceBlendshapesRef.current
                          : null;
                      headPoseEuler = cachedHeadPoseRef.current;
                    }
                  }
                }
                consecutiveErrorsRef.current = 0;

                const infEnd = performance.now();
                const infElapsedMs = infEnd - infStart;
                const cooldownMs = Math.max(4, Math.min(120, infElapsedMs * 0.12));
                nextInferenceAtRef.current = infEnd + cooldownMs;

                const buf = inferenceTimestampsRef.current;
                buf.push(infEnd);
                while (buf.length > 0 && buf[0] < infEnd - 1000) {
                  buf.shift();
                }

                // Runtime adaptive GPU -> CPU fallback if a masked software WebGL driver stalls
                if (delegateModeRef.current === 'GPU') {
                  if (!gpuWarmupDoneRef.current) {
                    gpuWarmupDoneRef.current = true;
                    if (
                      infElapsedMs > 3000 &&
                      typeof document !== 'undefined' &&
                      document.visibilityState === 'visible'
                    ) {
                      pendingCpuRebuildRef.current = true;
                      void initVisionModels('CPU');
                    }
                  } else if (infElapsedMs > 350) {
                    gpuSlowStreakRef.current += 1;
                    if (
                      gpuSlowStreakRef.current >= 2 &&
                      typeof document !== 'undefined' &&
                      document.visibilityState === 'visible'
                    ) {
                      pendingCpuRebuildRef.current = true;
                      void initVisionModels('CPU');
                    }
                  } else {
                    gpuSlowStreakRef.current = 0;
                  }
                }
              } catch {
                inferenceErrorCountRef.current += 1;
                consecutiveErrorsRef.current += 1;
                nextInferenceAtRef.current = performance.now() + 50;
                if (
                  consecutiveErrorsRef.current >= 3 &&
                  delegateModeRef.current === 'GPU' &&
                  typeof document !== 'undefined' &&
                  document.visibilityState === 'visible'
                ) {
                  pendingCpuRebuildRef.current = true;
                  void initVisionModels('CPU');
                }
              }
            }

            const motionLandmarks = rawPoseLandmarks ?? poseLandmarks;
            if (motionLandmarks) {
              if (isAnyHandAboveShoulderLine(motionLandmarks)) {
                lastHandAboveShoulderAtMsRef.current = Date.now();
              }
              const motionDelta = computeLandmarkMotionDelta(
                prevCoreLandmarksRef.current,
                motionLandmarks
              );
              const isFacelessOrBack =
                !isExpressionGatedShot(activeShot) ||
                activeShot.faceless === true ||
                activeShot.facelessMode === 'native_faceless' ||
                Boolean(telemetryRef.current.turnedBackwards);
              const flinchResult = updateMotionFlinchStreak(
                motionFlinchStreakRef.current,
                motionDelta,
                getMotionFlinchThreshold(isFacelessOrBack)
              );
              motionFlinchStreakRef.current = flinchResult.streak;
              if (flinchResult.triggered) {
                const motionNow = Date.now();
                lastMotionDetectedAtRef.current = motionNow;
                motionDetectedUntilRef.current = motionNow + MOTION_FLINCH_HOLD_MS;
              }
              prevCoreLandmarksRef.current = motionLandmarks.slice(0, 13).map((lm) => ({
                x: lm.x,
                y: lm.y,
                visibility: lm.visibility,
              }));
            } else {
              prevCoreLandmarksRef.current = null;
              motionFlinchStreakRef.current = 0;
            }

            const mirrored = isPreviewMirrored(activePrefs.facingMode, activePrefs.mirrorPreview);
            const tracker = activeCueTrackerRef.current;
            const currentDirState = stepDirectorStateRef.current;
            const activeStepEntry =
              currentDirState.directorStage === 'stage2_steps'
                ? currentDirState.steps[currentDirState.currentStepIndex]
                : undefined;

            const effectiveExposure = effectiveExposureRef.current;

            // Sample NeutralBaselineSampler during Stage 1 / Step 1 (mark_frame) while balanced, visible & calm
            const activeStepCategory = activeStepEntry?.step.category;
            const inBaselineWindow =
              currentDirState.directorStage === 'stage1_opening' ||
              (currentDirState.directorStage === 'stage2_steps' &&
                activeStepCategory === 'mark_frame');
            if (
              inBaselineWindow &&
              effectiveExposure.status === 'balanced' &&
              faceBlendshapes &&
              faceBlendshapes.length > 0
            ) {
              baselineSamplerRef.current.addSample(faceBlendshapes, { isFaceVisible: true });
            }
            const restingBaseline = baselineSamplerRef.current.hasBaseline()
              ? baselineSamplerRef.current.getBaselineOffsets()
              : null;

            const gates = hysteresisGatesRef.current;

            let activeToleranceMultiplier = 1.0;
            if (activeStepEntry) {
              activeToleranceMultiplier = STEP_TOLERANCE_MULTIPLIERS[activeStepEntry.tryIndex];
            } else if (currentDirState.directorStage === 'stage2_locked') {
              let maxCompletedTry: 1 | 2 | 3 = 1;
              for (const entry of currentDirState.steps) {
                if (entry.status === 'completed' && entry.tryIndex > maxCompletedTry) {
                  maxCompletedTry = entry.tryIndex;
                }
              }
              activeToleranceMultiplier =
                maxCompletedTry > 1
                  ? Math.max(COMPLETED_HOLD_TOLERANCE_MULTIPLIER, STEP_TOLERANCE_MULTIPLIERS[maxCompletedTry])
                  : 1.0;
            }

            const tiltReadyUnlocked =
              currentDirState.readyGate.unlocked ||
              isReadyForShotRef.current ||
              currentDirState.directorStage !== 'stage1_opening';
            const viewportAspect =
              rect.width > 0 && rect.height > 0
                ? rect.width / rect.height
                : overlayVideoWidth && overlayVideoHeight
                  ? overlayVideoWidth / overlayVideoHeight
                  : undefined;

            const rawEvaluated = evaluatePoseAndExpression(
              activeShot,
              poseLandmarks,
              faceBlendshapes,
              effectiveExposure,
              mirrored,
              {
                deviceTiltDeg: deviceTiltDegRef.current,
                hasTiltSample: tiltStateRef.current.hasReceivedSample && !tiltReadyUnlocked,
                cueRepeatCounts: tracker.key ? { key: tracker.key, count: tracker.count } : null,
                toleranceMultiplier: activeToleranceMultiplier,
                headPoseEuler,
                restingBaseline,
                softAcceptedStepIds: currentDirState.softAcceptedStepIds,
                frameAspect:
                  overlayVideoWidth && overlayVideoHeight
                    ? overlayVideoWidth / overlayVideoHeight
                    : undefined,
                viewportAspect,
              }
            );

            // Apply N-of-M hysteresis to framingIssue, tiltIssue (stabilized), and isFaceVisible
            if (rawEvaluated.framingIssue) {
              lastFramingCueRef.current = rawEvaluated.framingIssue;
            }
            const stabilizedTiltState = tiltStateRef.current.hasReceivedSample
              ? stabilizeTiltCue(
                  tiltStabilizerRef.current,
                  deviceTiltDegRef.current,
                  activeShot.camera.tiltDeg,
                  Date.now()
                )
              : createTiltStabilizerState();
            tiltStabilizerRef.current = stabilizedTiltState;
            const stabilizedTiltIssue = stabilizedTiltState.activeCue;
            if (stabilizedTiltIssue) {
              lastTiltCueRef.current = stabilizedTiltIssue;
            }
            const backTurnOnsetForTick =
              (exprGated || isFaceHiddenShot) &&
              rawPoseLandmarks !== null &&
              (isTorsoTurnedBackwards(rawPoseLandmarks, activeShot) ||
                areFaceLandmarksOccluded(rawPoseLandmarks));
            if (
              rawEvaluated.turnedBackwards ||
              backTurnOnsetForTick ||
              (rawEvaluated.expressionSuspended &&
                !rawEvaluated.isFaceVisible &&
                rawEvaluated.activeCueKey === 'framing:face-camera')
            ) {
              gates.isFaceVisible.reset(false);
            }
            if (prevOrientationMismatchRef.current && !rawEvaluated.orientationMismatch) {
              orientationVoiceBudgetRef.current = createCueVoiceBudget();
            }
            prevOrientationMismatchRef.current = Boolean(rawEvaluated.orientationMismatch);

            if (
              !stabilizedTiltIssue &&
              tiltStateRef.current.hasReceivedSample &&
              Math.abs(deviceTiltDegRef.current - activeShot.camera.tiltDeg) <
                TILT_EXIT_TOLERANCE_DEG
            ) {
              gates.tiltIssue.reset(false);
              lastTiltCueRef.current = null;
            }

            const smoothedFramingActive = gates.framingIssue.update(Boolean(rawEvaluated.framingIssue));
            const smoothedTiltActive = gates.tiltIssue.update(Boolean(stabilizedTiltIssue));
            const smoothedFaceVisible = gates.isFaceVisible.update(rawEvaluated.isFaceVisible);

            const smoothedFramingIssue = smoothedFramingActive
              ? (rawEvaluated.framingIssue ?? lastFramingCueRef.current)
              : null;
            const tiltSuppressedBySettle = Date.now() < tiltStabilizerRef.current.suppressUntilMs;
            const smoothedTiltIssue =
              !tiltSuppressedBySettle && smoothedTiltActive
                ? (stabilizedTiltIssue ?? lastTiltCueRef.current)
                : null;
            const tiltCoaching = resolveTiltCoaching(smoothedTiltIssue, tiltReadyUnlocked);

            const evaluated = {
              ...rawEvaluated,
              turnedBackwards: Boolean(
                rawEvaluated.turnedBackwards || (!isFaceHiddenShot && backTurnOnsetForTick)
              ),
              framingIssue: smoothedFramingIssue,
              tiltIssue: tiltCoaching.blockingTiltIssue,
              tiltAdvisory: tiltCoaching.advisoryTiltIssue,
              isFaceVisible: smoothedFaceVisible,
            };

            // Advance cue variation after 5.5s on the exact same persistent correction cue
            if (!evaluated.activeCueKey || !evaluated.isBodyVisible) {
              activeCueTrackerRef.current = { key: null, count: 0, lastAdvancedAt: 0 };
            } else if (evaluated.activeCueKey === tracker.key) {
              if (now - tracker.lastAdvancedAt >= 5500) {
                activeCueTrackerRef.current = {
                  key: tracker.key,
                  count: tracker.count + 1,
                  lastAdvancedAt: now,
                };
              }
            } else {
              activeCueTrackerRef.current = {
                key: evaluated.activeCueKey,
                count: 0,
                lastAdvancedAt: now,
              };
            }

            // Stage 1 Ready Gate + Stage 2 Sequential Step-by-Step Director
            const requiresReady =
              activePrefs.requireReadyGesture !== false && (skelGated || exprGated);
            const readyGestureDetected =
              requiresReady && !isReadyForShotRef.current && !suppressAutoShutterRef.current
                ? isReadyGestureRaised(poseLandmarks)
                : false;
            const prevStage = currentDirState.directorStage;
            const audioSpeakingNow =
              audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking();
            if (audioSpeakingNow) {
              lastSpeechActivityAtRef.current = Date.now();
            }
            if (evaluated.turnedBackwards) {
              backTurnQuietUntilRef.current = Date.now() + 1500;
            }
            const framingSuppressed =
              Boolean(evaluated.orientationMismatch) ||
              Boolean(evaluated.turnedBackwards) ||
              Date.now() < backTurnQuietUntilRef.current;

            const stepTick = tickStepDirector(currentDirState, {
              shot: resolveEffectiveShot(activeShot),
              telemetry: evaluated,
              rawLandmarks: poseLandmarks,
              faceBlendshapes,
              headPoseEuler,
              restingBaseline,
              isReadyGesture: readyGestureDetected,
              isAudioSpeaking: audioSpeakingNow,
              requireReadyGesture: requiresReady && !isReadyForShotRef.current,
              nowMs: now,
            });
            stepDirectorStateRef.current = stepTick.state;
            if (stepTick.emittedTelemetry.length > 0) {
              recordStepTelemetry(stepTick.emittedTelemetry);
            }

            if (prevStage !== 'stage2_locked' && stepTick.directorStage === 'stage2_locked') {
              lastMotionDetectedAtRef.current = 0;
              motionDetectedUntilRef.current = 0;
              motionFlinchStreakRef.current = 0;
            }

            if (prevStage === 'stage1_opening' && stepTick.directorStage !== 'stage1_opening') {
              const unlockedByClick = isReadyForShotRef.current || now - confirmedReadyAtRef.current < 1500;
              const wasUnarmed = !sessionArmedRef.current;
              if (wasUnarmed) {
                sessionArmedRef.current = true;
                onSessionArmedByGestureRef.current?.();
              }
              isReadyForShotRef.current = true;
              readyHoldStartRef.current = null;
              readyReminderRef.current = { count: 0, nextDueAt: 0 };
              postUnlockQuietUntilRef.current = Date.now() + 2500;
              if (!unlockedByClick) {
                audioCoach.playReadyChime();
                cooldownUntilRef.current = Math.max(cooldownUntilRef.current, Date.now() + 1200);
                voiceCooldownUntilRef.current = Math.max(
                  voiceCooldownUntilRef.current,
                  Date.now() + 1800
                );
              }
              if (
                activePrefs.voiceCoach &&
                !countdownActiveRef.current &&
                !pausedRef.current &&
                !suppressAutoShutterRef.current &&
                !inPostCaptureBeatRef.current
              ) {
                const pendingBrief = pendingUnlockBriefRef.current;
                pendingUnlockBriefRef.current = null;
                const briefValid = Boolean(
                  pendingBrief &&
                    pendingBrief.clips.length > 0 &&
                    (pendingBrief.persistent || Date.now() - pendingBrief.at < 4_000)
                );
                const freshBriefClips = briefValid
                  ? pendingBrief!.clips
                  : wasUnarmed
                    ? filterSpokenClipsForFreeShootTimer(
                        buildStage1OpeningClips(
                          activeShot,
                          shotIndexRef.current,
                          shotCountRef.current,
                          { requireReadyGesture: false }
                        ),
                        activeShot
                      )
                    : [];
                const hardBlockerAtUnlock = isHardBlockerActive(
                  resolveEffectiveShot(activeShot),
                  evaluated
                );
                const emitDialInNow = shouldEmitDialInClip({
                  hardBlockerActive: hardBlockerAtUnlock.active,
                  framingSuppressed,
                  dialInSpokenForShot: dialInSpokenForShotRef.current,
                });
                if (emitDialInNow) {
                  dialInPendingRef.current = false;
                  dialInSpokenForShotRef.current = true;
                } else if (!dialInSpokenForShotRef.current) {
                  dialInPendingRef.current = true;
                }
                const stepClips =
                  !framingSuppressed && stepTick.audioAction.type !== 'none'
                    ? stepTick.audioAction.clips
                    : [];
                if (framingSuppressed) {
                  const pending = extractPendingStepPrompt(stepTick.audioAction, Date.now());
                  if (pending) {
                    pendingStepPromptRef.current = pending;
                  }
                } else if (stepTick.audioAction.type === 'speak_prompt' && stepTick.audioAction.clips[0]) {
                  lastSpokenStepClipRef.current = stepTick.audioAction.clips[0];
                  pendingStepPromptRef.current = null;
                } else if (
                  stepTick.audioAction.type === 'speak_affirmation_and_prompt' &&
                  stepTick.audioAction.clips[1]
                ) {
                  lastSpokenStepClipRef.current = stepTick.audioAction.clips[1];
                  pendingStepPromptRef.current = null;
                }
                const clips = [
                  ...freshBriefClips,
                  ...(emitDialInNow ? ["Great, let's dial in your pose."] : []),
                  ...stepClips,
                ];
                if (!pausedRef.current && clips.length > 0) {
                  lastSpeechActivityAtRef.current = Date.now();
                  void audioCoach.speakSequence(clips, { gapMs: 150, urgent: true });
                }
              } else {
                pendingUnlockBriefRef.current = null;
              }
            } else if (!framingSuppressed) {
              if (
                dialInPendingRef.current &&
                !dialInSpokenForShotRef.current &&
                stepTick.directorStage === 'stage2_steps' &&
                activePrefs.voiceCoach &&
                !countdownActiveRef.current &&
                !pausedRef.current &&
                !suppressAutoShutterRef.current &&
                !inPostCaptureBeatRef.current
              ) {
                const hardBlockerNow = isHardBlockerActive(
                  resolveEffectiveShot(activeShot),
                  evaluated
                );
                if (
                  shouldEmitDialInClip({
                    hardBlockerActive: hardBlockerNow.active,
                    framingSuppressed,
                    dialInSpokenForShot: dialInSpokenForShotRef.current,
                  })
                ) {
                  dialInPendingRef.current = false;
                  dialInSpokenForShotRef.current = true;
                  const followClips =
                    stepTick.audioAction.type !== 'none' ? stepTick.audioAction.clips : [];
                  lastSpeechActivityAtRef.current = Date.now();
                  void audioCoach.speakSequence(
                    ["Great, let's dial in your pose.", ...followClips],
                    { gapMs: 150, urgent: true }
                  );
                } else {
                  dispatchStepAudioAction(stepTick.audioAction, false);
                }
              } else {
                dispatchStepAudioAction(stepTick.audioAction, false);
              }
            } else if (activePrefs.voiceCoach) {
              const pending = extractPendingStepPrompt(stepTick.audioAction, Date.now());
              if (pending) {
                pendingStepPromptRef.current = pending;
              }
            }

            const readyForShot = stepTick.isReadyForShot;
            const readyGestureProgress = stepTick.readyGestureProgress;
            const stageReadyForLock = stepTick.directorStage === 'stage2_locked';
            const evaluatedForLock = {
              ...evaluated,
              softAcceptedStepIds: stepTick.softAcceptedStepIds,
            };
            const isAligned =
              readyForShot && stageReadyForLock
                ? canAutoShutterLock(resolveEffectiveShot(activeShot), evaluatedForLock)
                : false;

            const holdEval = evaluateAutoLockHold({
              isAligned,
              autoShutter: activePrefs.autoShutter && readyForShot,
              suppressAutoShutter: suppressAutoShutterRef.current || !readyForShot,
              countdownActive: countdownActiveRef.current,
              isMoving: Date.now() < motionDetectedUntilRef.current,
              nowMs: now,
              cooldownCheckMs: Date.now(),
              cooldownUntilMs: cooldownUntilRef.current,
              lockStartMs: lockStartRef.current,
            });
            lockStartRef.current = holdEval.lockStartMs;
            const lockProgress = readyForShot ? holdEval.lockProgress : 0;
            if (holdEval.shouldTriggerCountdown) {
              void executeShutterSequence(true, 'auto');
            }

            const infNow = performance.now();
            const buf = inferenceTimestampsRef.current;
            while (buf.length > 0 && buf[0] < infNow - 1000) {
              buf.shift();
            }

            const softAcceptSet = new Set(stepTick.softAcceptedStepIds);
            const occludedJoint =
              stepTick.directorStage === 'stage2_steps' || stepTick.directorStage === 'stage2_locked'
                ? evaluated.joints.find(
                    (j) =>
                      j.visible === false &&
                      Boolean(j.cue) &&
                      !stepTick.state.steps.some(
                        (s) =>
                          softAcceptSet.has(s.step.id) &&
                          s.step.condition.jointIds?.includes(j.id)
                      )
                  )
                : undefined;
            const stepHasHardBlocker =
              Boolean(stepTick.activeCueKey?.startsWith('framing:')) ||
              Boolean(stepTick.activeCueKey?.startsWith('tilt:')) ||
              Boolean(stepTick.activeCueKey?.startsWith('lighting:'));
            const isSuppressed =
              suppressAutoShutterRef.current || inPostCaptureBeatRef.current;
            if (!isSuppressed && (stepTick.directorStage === 'stage2_locked' || isAligned)) {
              lastLockedCaptionRef.current = 'Hold right there — perfect alignment';
            }
            const rawEffectiveActiveCue =
              !stepHasHardBlocker && occludedJoint?.cue ? occludedJoint.cue : stepTick.activeCue;
            const effectiveActiveCue =
              isSuppressed && lastLockedCaptionRef.current
                ? lastLockedCaptionRef.current
                : rawEffectiveActiveCue;
            const effectiveActiveCueKey =
              isSuppressed && lastLockedCaptionRef.current
                ? null
                : !stepHasHardBlocker && occludedJoint?.cue
                  ? `joint:${occludedJoint.id}:occluded`
                  : stepTick.activeCueKey;

            nextTel = {
              ...evaluated,
              activeCue: effectiveActiveCue,
              activeCueKey: effectiveActiveCueKey,
              isLocked: isAligned,
              lockProgress,
              isReadyForShot: readyForShot,
              readyGestureProgress,
              expressionGated: exprGated,
              skeletonGated: skelGated,
              inferenceFps: buf.length,
              inferenceResolution: inferenceResolutionRef.current,
              directorStage: stepTick.directorStage,
              currentStepIndex: stepTick.currentStepIndex,
              totalSteps: stepTick.totalSteps,
              currentStepId: stepTick.currentStepId,
              currentStepLabel: stepTick.currentStepLabel,
              currentStepTry: stepTick.currentStepTry,
              stepStatuses: stepTick.stepStatuses,
              softAcceptedStepIds: stepTick.softAcceptedStepIds,
              mirroredPoseActive: stepTick.mirroredPoseActive,
              headPoseEuler: headPoseEuler ?? evaluated.headPoseEuler ?? null,
            };
          } else if (
            nextTel.exposureStatus !== effectiveExposureRef.current.status ||
            nextTel.ambientLuminance !== effectiveExposureRef.current.luminance
          ) {
            nextTel = {
              ...nextTel,
              exposureStatus: effectiveExposureRef.current.status,
              ambientLuminance: effectiveExposureRef.current.luminance,
              exposureAdvisory:
                effectiveExposureRef.current.status === 'backlit'
                  ? 'Backlit — turn 45° toward your window light'
                  : effectiveExposureRef.current.status === 'bright'
                    ? 'Bright glare — step out of direct light or pull a sheer curtain'
                    : effectiveExposureRef.current.status === 'low-light' &&
                        effectiveExposureRef.current.luminance < 30
                      ? 'Too dark — move closer to a window or turn on a light'
                      : effectiveExposureRef.current.status === 'low-light'
                        ? 'Low light — hold steady or step closer to a window'
                        : null,
            };
          }
        }
      }

      // Drive Voice Coach and Rear-Camera Audio Sonar (including out-of-frame recovery prompts)
      const inFrameCue =
        (skelGated && nextTel.isBodyVisible) ||
        (!skelGated && exprGated && nextTel.isFaceVisible);
      const outOfFrameCue =
        skelGated &&
        !nextTel.isBodyVisible &&
        cameraStateRef.current === 'active' &&
        modelStateRef.current === 'ready';
      const outsideBriefCooldown =
        Date.now() > Math.max(cooldownUntilRef.current, voiceCooldownUntilRef.current);

      if (!countdownActiveRef.current && !suppressAutoShutterRef.current && !pausedRef.current) {
        const audioBusy =
          audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking();
        if (audioBusy) {
          lastSpeechActivityAtRef.current = Date.now();
        }
        if (
          inFrameCue &&
          activePrefs.audioSonar &&
          nextTel.isReadyForShot !== false &&
          !nextTel.orientationMismatch &&
          !audioBusy
        ) {
          audioCoach.pulseSonar(nextTel.overallScore);
        }
        if (pendingStepPromptRef.current) {
          const curDirState = stepDirectorStateRef.current;
          const activeStepId =
            curDirState.directorStage === 'stage2_steps'
              ? curDirState.steps[curDirState.currentStepIndex]?.step.id ?? null
              : null;
          const nowPendingMs = Date.now();
          const pendingEval = evaluatePendingStepPrompt({
            pending: pendingStepPromptRef.current,
            activeStepId,
            nowMs: nowPendingMs,
            paused: pausedRef.current,
            countdownActive: countdownActiveRef.current,
            inPostCapture: inPostCaptureBeatRef.current,
            postUnlockQuietUntilMs: postUnlockQuietUntilRef.current,
            resumeSuppressUntilMs: resumeSuppressUntilRef.current,
            framingSuppressed:
              Boolean(nextTel.orientationMismatch) ||
              Boolean(nextTel.turnedBackwards) ||
              nowPendingMs < backTurnQuietUntilRef.current,
            audioBusy,
          });
          if (pendingEval.action === 'clear') {
            pendingStepPromptRef.current = null;
          }
        }
        if (sessionArmedRef.current && activePrefs.voiceCoach && outsideBriefCooldown && !audioBusy) {
          const isEnvOrBlockerCue =
            Boolean(nextTel.framingIssue) ||
            outOfFrameCue ||
            Boolean(nextTel.activeCueKey?.startsWith('lighting:')) ||
            Boolean(nextTel.activeCueKey?.endsWith(':occluded'));
          const nowVoiceMs = Date.now();
          if (skelGated && !nextTel.isBodyVisible) {
            if (poseLostSinceMsRef.current === null) {
              poseLostSinceMsRef.current = nowVoiceMs;
            } else if (nowVoiceMs - poseLostSinceMsRef.current > POSE_LOST_BUDGET_RESET_MS) {
              stepCueBudgetsRef.current.clear();
            }
          } else {
            poseLostSinceMsRef.current = null;
          }
          const inResumeSuppress = nowVoiceMs < resumeSuppressUntilRef.current;
          let readyReminderFired = false;
          if (nextTel.orientationMismatch) {
            const orientBudget = consumeCueVoiceBudget(
              orientationVoiceBudgetRef.current,
              nowVoiceMs,
              { maxSpoken: 1, backoffMs: Infinity }
            );
            if (orientBudget.allowed) {
              orientationVoiceBudgetRef.current = orientBudget.budget;
            }
          } else {
            if (
              !inResumeSuppress &&
              nextTel.isReadyForShot === false &&
              nextTel.isBodyVisible &&
              !nextTel.turnedBackwards &&
              !isReadyGestureInProgress(stepDirectorStateRef.current.readyGate, nowVoiceMs) &&
              nowVoiceMs - lastHandAboveShoulderAtMsRef.current > 1_000
            ) {
              const r = nextReadyReminder(readyReminderRef.current, nowVoiceMs);
              if (r.fire && !pausedRef.current && !suppressAutoShutterRef.current) {
                readyReminderFired = true;
                readyReminderRef.current = r.next;
                audioCoach.speakCue(READY_PROMPT_CLIP, false);
              }
            }
            if (!readyReminderFired && !inResumeSuppress) {
              const tiltCue =
                nextTel.activeCueKey === 'tilt:level'
                  ? nextTel.activeCue
                  : nextTel.tiltAdvisory ?? null;
              const exposureStatusForVoice = activeSim.enabled
                ? nextTel.exposureStatus
                : effectiveExposureRef.current.status;
              const exposureAdvisoryForVoice =
                nextTel.exposureStatus === exposureStatusForVoice && nextTel.exposureAdvisory
                  ? nextTel.exposureAdvisory
                  : exposureStatusForVoice === 'backlit'
                    ? 'Backlit — turn 45° toward your window light'
                    : exposureStatusForVoice === 'bright'
                      ? 'Bright glare — step out of direct light or pull a sheer curtain'
                      : null;
              let spokeThisTick = false;
              const pendingNow = pendingStepPromptRef.current;
              if (pendingNow) {
                const curDirState = stepDirectorStateRef.current;
                const activeStepId =
                  curDirState.directorStage === 'stage2_steps'
                    ? curDirState.steps[curDirState.currentStepIndex]?.step.id ?? null
                    : null;
                const pendingEval = evaluatePendingStepPrompt({
                  pending: pendingNow,
                  activeStepId,
                  nowMs: nowVoiceMs,
                  paused: pausedRef.current,
                  countdownActive: countdownActiveRef.current,
                  inPostCapture: inPostCaptureBeatRef.current,
                  postUnlockQuietUntilMs: postUnlockQuietUntilRef.current,
                  resumeSuppressUntilMs: resumeSuppressUntilRef.current,
                  framingSuppressed:
                    Boolean(nextTel.orientationMismatch) ||
                    Boolean(nextTel.turnedBackwards) ||
                    nowVoiceMs < backTurnQuietUntilRef.current,
                  audioBusy,
                });
                if (pendingEval.action === 'clear') {
                  pendingStepPromptRef.current = null;
                } else if (pendingEval.action === 'replay' && pendingEval.pending) {
                  const replay = pendingEval.pending;
                  pendingStepPromptRef.current = null;
                  if (
                    !shouldSuppressDuplicateStepPrompt({
                      urgent: false,
                      clip: replay.clip,
                      lastSpokenStepClip: lastSpokenStepClipRef.current,
                      postureScore: nextTel.postureScore,
                    })
                  ) {
                    const promptKey = `step:${replay.stepId}:${replay.clip}`;
                    const curBudget =
                      stepCueBudgetsRef.current.get(promptKey) ?? createCueVoiceBudget();
                    const checked = consumeStepCueVoiceBudget(curBudget, nowVoiceMs);
                    if (checked.allowed) {
                      stepCueBudgetsRef.current.set(promptKey, checked.budget);
                    }
                    lastSpokenStepClipRef.current = replay.clip;
                    lastSpeechActivityAtRef.current = nowVoiceMs;
                    void audioCoach.speakSequence([replay.clip], {
                      urgent: false,
                      deferIfBusy: true,
                    });
                    spokeThisTick = true;
                  }
                }
              }
              if (
                !spokeThisTick &&
                !nextTel.isLocked &&
                isEnvOrBlockerCue &&
                (inFrameCue || outOfFrameCue) &&
                nextTel.activeCue !== 'Hold right there — perfect alignment'
              ) {
                const envKey = nextTel.activeCueKey
                  ? `env:${nextTel.activeCueKey}:${nextTel.activeCue}`
                  : `env:${nextTel.activeCue}`;
                const envBudget = consumeStepCueVoiceBudget(
                  stepCueBudgetsRef.current.get(envKey) ?? createCueVoiceBudget(),
                  nowVoiceMs
                );
                if (envBudget.allowed) {
                  stepCueBudgetsRef.current.set(envKey, envBudget.budget);
                  if (
                    !(
                      activeShot.freeShoot &&
                      nextTel.activeCue === FRAMING_GUIDE_3S_CUE
                    )
                  ) {
                    audioCoach.speakCue(nextTel.activeCue, false);
                    spokeThisTick = true;
                  }
                }
              } else if (
                !spokeThisTick &&
                tiltCue &&
                !nextTel.isLocked &&
                (nextTel.lockProgress ?? 0) === 0 &&
                nowVoiceMs >= postUnlockQuietUntilRef.current &&
                isTiltStillOutOfLevel(
                  deviceTiltDegRef.current,
                  activeShot.camera.tiltDeg,
                  tiltStateRef.current.hasReceivedSample,
                  tiltStabilizerRef.current.suppressUntilMs,
                  nowVoiceMs
                )
              ) {
                const tiltBudget = consumeCueVoiceBudget(
                  tiltVoiceBudgetRef.current,
                  nowVoiceMs,
                  {
                    maxSpoken: TILT_VOICE_MAX_SPOKEN,
                    backoffMs: TILT_VOICE_BACKOFF_MS,
                  }
                );
                if (tiltBudget.allowed) {
                  tiltVoiceBudgetRef.current = tiltBudget.budget;
                  audioCoach.speakCue(tiltCue, false);
                  spokeThisTick = true;
                }
              }
              if (
                !spokeThisTick &&
                inFrameCue &&
                !nextTel.orientationMismatch &&
                !nextTel.turnedBackwards &&
                !nextTel.isLocked &&
                (nextTel.lockProgress ?? 0) === 0 &&
                nowVoiceMs >= postUnlockQuietUntilRef.current &&
                (exposureStatusForVoice === 'backlit' || exposureStatusForVoice === 'bright') &&
                exposureAdvisoryForVoice
              ) {
                const exposureBudget = consumeCueVoiceBudget(
                  exposureVoiceBudgetRef.current,
                  nowVoiceMs,
                  {
                    maxSpoken: EXPOSURE_ADVISORY_VOICE_MAX_SPOKEN,
                    backoffMs: EXPOSURE_ADVISORY_VOICE_BACKOFF_MS,
                  }
                );
                if (exposureBudget.allowed) {
                  exposureVoiceBudgetRef.current = exposureBudget.budget;
                  audioCoach.speakCue(exposureAdvisoryForVoice, false);
                }
              }
            }
          }
        }
      }

      telemetryRef.current = nextTel;
      const overlayShot = activeShot.freeShoot
        ? { ...activeShot, requireSkeletonLock: false }
        : activeShot;
      const overlayTelemetry = activeShot.freeShoot
        ? { ...nextTel, detectedLandmarks: null }
        : nextTel;
      renderDirectorOverlayTick({
        ctx,
        width: rect.width,
        height: rect.height,
        shot: overlayShot,
        telemetry: overlayTelemetry,
        prefs: activePrefs,
        paused: false,
        videoWidth: overlayVideoWidth,
        videoHeight: overlayVideoHeight,
      });
      ctx.restore();

      // Throttle React state updates to ~12fps for silky UI performance without re-render jank
      if (now - lastStateEmit > 85) {
        lastStateEmit = now;
        setTelemetry(nextTel);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [dispatchStepAudioAction, executeShutterSequence, initVisionModels, recordStepTelemetry]);

  const requestWakeLock = useCallback(async (): Promise<boolean> => {
    const mgr = wakeLockManagerRef.current;
    if (!mgr) return false;
    return mgr.request();
  }, []);

  const requestTiltPermission = useCallback(async (): Promise<TiltManagerState['permissionState']> => {
    const mgr = tiltManagerRef.current;
    if (!mgr) return 'unsupported';
    return mgr.requestPermission();
  }, []);

  const primeMobileSession = useCallback(() => {
    audioCoach.primeFromUserGesture();
    void wakeLockManagerRef.current?.request();
  }, []);

  const announceShotBrief = useCallback((opts?: { force?: boolean }) => {
    const currentShot = shotRef.current;
    const currentIdx = shotIndexRef.current;
    const currentShootId = shootIdRef.current || DEFAULT_SHOOT_ID;
    const shotKey = `${currentShootId}:${currentShot.id}:${currentIdx}`;
    if (!opts?.force) {
      if (!prefsRef.current.voiceCoach) return;
      if (lastAnnouncedShotKeyRef.current === shotKey) return;
    }
    const requireReady =
      prefsRef.current.requireReadyGesture !== false &&
      !simRef.current.enabled &&
      (isSkeletonGatedShot(currentShot) || isExpressionGatedShot(currentShot));
    lastAnnouncedShotKeyRef.current = shotKey;
    voiceCooldownUntilRef.current = Math.max(voiceCooldownUntilRef.current, Date.now() + 4500);
    if (opts?.force) {
      const briefClips = filterSpokenClipsForFreeShootTimer(
        buildSpokenShotBriefClips(currentShot, currentIdx, shotCountRef.current, {
          requireReadyGesture: requireReady,
        }),
        currentShot
      );
      if (briefClips.length > 0) {
        void audioCoach.speakSequence(briefClips, { urgent: true });
      }
      return;
    }
    void audioCoach.preloadClips(
      collectShotPreloadClips(currentShot, currentIdx, shotCountRef.current, requireReady)
    );
    const openingClips = filterSpokenClipsForFreeShootTimer(
      buildStage1OpeningClips(currentShot, currentIdx, shotCountRef.current, {
        requireReadyGesture: requireReady,
      }),
      currentShot
    );
    if (openingClips.length === 0) return;
    if (requireReady) {
      const estDurationMs = openingClips.reduce(
        (acc, clip) => acc + Math.max(1200, clip.length * 65),
        0
      );
      readyReminderRef.current = {
        count: 1,
        nextDueAt: Date.now() + estDurationMs + READY_REMINDER_POST_BRIEF_DELAY_MS,
      };
    }
    void audioCoach.speakSequence(openingClips, { gapMs: 120, urgent: true });
  }, []);

  const confirmReadyForShot = useCallback((opts?: { withShotBrief?: boolean }) => {
    primeMobileSession();
    const currentShot = shotRef.current;
    const currentIdx = shotIndexRef.current;
    const currentShootId = shootIdRef.current || DEFAULT_SHOOT_ID;
    const shotKey = `${currentShootId}:${currentShot.id}:${currentIdx}`;
    if (opts?.withShotBrief && prefsRef.current.voiceCoach) {
      const briefClips = buildStage1OpeningClips(
        currentShot,
        currentIdx,
        shotCountRef.current,
        { requireReadyGesture: false }
      );
      pendingUnlockBriefRef.current = { clips: briefClips, at: Date.now() };
      lastAnnouncedShotKeyRef.current = shotKey;
      void audioCoach.preloadClips(
        collectShotPreloadClips(currentShot, currentIdx, shotCountRef.current, false)
      );
    }
    isReadyForShotRef.current = true;
    readyHoldStartRef.current = null;
    readyReminderRef.current = { count: 0, nextDueAt: 0 };
    postUnlockQuietUntilRef.current = Date.now() + 2500;
    confirmedReadyAtRef.current = performance.now();
    audioCoach.playReadyChime();
    cooldownUntilRef.current = Math.max(cooldownUntilRef.current, Date.now() + 900);
    voiceCooldownUntilRef.current = Math.max(voiceCooldownUntilRef.current, Date.now() + 1800);
    if (prefsRef.current.voiceCoach && stepDirectorStateRef.current.steps.length === 0) {
      const pendingBrief = pendingUnlockBriefRef.current;
      pendingUnlockBriefRef.current = null;
      const freshBriefClips =
        pendingBrief &&
        pendingBrief.clips.length > 0 &&
        (pendingBrief.persistent || Date.now() - pendingBrief.at < 4_000)
          ? pendingBrief.clips
          : [];
      const hardBlockerAtConfirm = isHardBlockerActive(
        resolveEffectiveShot(currentShot),
        telemetryRef.current
      );
      const emitDialIn = shouldEmitDialInClip({
        hardBlockerActive: hardBlockerAtConfirm.active,
        dialInSpokenForShot: dialInSpokenForShotRef.current,
      });
      if (emitDialIn) {
        dialInPendingRef.current = false;
        dialInSpokenForShotRef.current = true;
      } else if (!dialInSpokenForShotRef.current) {
        dialInPendingRef.current = true;
      }
      const clips = [
        ...freshBriefClips,
        ...(emitDialIn ? ["Great, let's dial in your pose."] : []),
      ];
      if (clips.length > 0) {
        void audioCoach.speakSequence(clips, { gapMs: 150, urgent: true });
      }
    }
    setTelemetry((prev) => ({
      ...prev,
      isReadyForShot: true,
      readyGestureProgress: 1,
    }));
  }, [primeMobileSession]);

  const triggerManualShutter = useCallback(
    (withTimer = false) => {
      if (inPostCaptureBeatRef.current) return;
      primeMobileSession();
      void executeShutterSequence(withTimer, 'manual');
    },
    [executeShutterSequence, primeMobileSession]
  );

  const handleClickerAction = useCallback(() => {
    primeMobileSession();
    const currentState = stepDirectorStateRef.current;
    const activeShot = shotRef.current;
    const requiresReady =
      prefsRef.current.requireReadyGesture !== false &&
      !simRef.current.enabled &&
      (isSkeletonGatedShot(activeShot) || isExpressionGatedShot(activeShot));

    if (
      requiresReady &&
      (!isReadyForShotRef.current || currentState.directorStage === 'stage1_opening')
    ) {
      confirmReadyForShot();
      return;
    }

    if (activeShot.freeShoot) {
      triggerManualShutter(true);
      return;
    }

    if (
      currentState.directorStage === 'stage2_locked' ||
      currentState.directorStage === 'detail_free'
    ) {
      triggerManualShutter(false);
      return;
    }

    const isSpeaking = audioCoach.isSpeakingSequence() || audioCoach.isActivelySpeaking();
    const result = acceptCurrentStepByClicker(currentState, performance.now(), isSpeaking);
    stepDirectorStateRef.current = result.state;
    if (result.emittedTelemetry.length > 0) {
      recordStepTelemetry(result.emittedTelemetry);
    }
    if (result.audioAction.type !== 'none') {
      dispatchStepAudioAction(result.audioAction, true);
    }

    const nextActiveEntry = result.state.steps[result.state.currentStepIndex];
    const updatedTel: VisionTelemetry = {
      ...telemetryRef.current,
      directorStage: result.state.directorStage,
      currentStepIndex: result.state.currentStepIndex,
      totalSteps: result.state.steps.length,
      currentStepId:
        result.state.directorStage === 'stage2_steps' && nextActiveEntry
          ? nextActiveEntry.step.id
          : null,
      currentStepLabel:
        result.state.directorStage === 'stage2_steps' && nextActiveEntry
          ? nextActiveEntry.step.label
          : null,
      currentStepTry: nextActiveEntry ? nextActiveEntry.tryIndex : 1,
      stepStatuses: result.state.steps.map((s) => ({
        id: s.step.id,
        label: s.step.label,
        status: s.status,
      })),
      softAcceptedStepIds: [...result.state.softAcceptedStepIds],
    };
    telemetryRef.current = updatedTel;
    setTelemetry(updatedTel);

    if (result.shouldTriggerCapture) {
      triggerManualShutter(false);
    }
  }, [
    confirmReadyForShot,
    dispatchStepAudioAction,
    primeMobileSession,
    recordStepTelemetry,
    triggerManualShutter,
  ]);

  const getStreamConstraints = useCallback(() => {
    const track = getActiveVideoTrack();
    return {
      requested: getHighResStreamConstraints(prefsRef.current.facingMode),
      settings: track?.getSettings?.() ?? null,
    };
  }, [getActiveVideoTrack]);

  const getVisionDiagnostics = useCallback((): VisionDiagnosticsSnapshot => {
    const infNow = performance.now();
    const buf = inferenceTimestampsRef.current;
    while (buf.length > 0 && buf[0] < infNow - 1000) {
      buf.shift();
    }
    return {
      modelState: modelStateRef.current,
      delegateMode: delegateModeRef.current,
      inferenceFps: buf.length,
      inferenceResolution: inferenceResolutionRef.current,
      contextLossCount: contextLossCountRef.current,
      unrecoveredContextLossCount: unrecoveredContextLossCountRef.current,
      lastRecoveryDurationMs: lastRecoveryDurationMsRef.current,
      maxRecoveryDurationMs: maxRecoveryDurationMsRef.current,
      consecutiveErrors: consecutiveErrorsRef.current,
      inferenceErrorCount: inferenceErrorCountRef.current,
      memory: readMemorySnapshot(),
      stepTelemetry: [...stepTelemetryBufferRef.current],
    };
  }, []);

  const getWakeLockState = useCallback((): WakeLockState => {
    return wakeLockManagerRef.current?.getState() ?? INITIAL_WAKE_LOCK_STATE;
  }, []);

  const getTiltState = useCallback((): TiltManagerState => {
    return tiltManagerRef.current?.getState() ?? INITIAL_TILT_STATE;
  }, []);

  return {
    videoRef,
    overlayCanvasRef,
    stageContainerRef,
    isNativeCameraActive,
    updateNativePreviewRect,
    cameraState: simulator.enabled || cameraOff || releaseCamera ? 'idle' : cameraState,
    cameraError,
    modelState,
    telemetry,
    countdown,
    isFlashing,
    burstBanner,
    deviceTiltDeg,
    wakeLockState,
    tiltState,
    lensApplyResult,
    startCamera,
    triggerManualShutter,
    handleClickerAction,
    announceShotBrief,
    confirmReadyForShot,
    requestWakeLock,
    requestTiltPermission,
    primeMobileSession,
    captureDiagnosticFrame,
    applyLensMode,
    getActiveVideoTrack,
    getStreamConstraints,
    getVisionDiagnostics,
    getWakeLockState,
    getTiltState,
  };
}
