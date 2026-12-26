import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { VisionTelemetry } from '@/src/types/shoot';
import { isTorsoTurnedBackwards } from './poseEngine';
import {
  AUTO_ABORT_COOLDOWN_MS,
  AUTO_LOCK_HOLD_MS,
  buildPostCaptureAckClip,
  computeLandmarkMotionDelta,
  consumeStepCueVoiceBudget,
  CORE_MOTION_MIN_VISIBILITY,
  COUNTDOWN_SLICE_MS,
  evaluateAutoLockHold,
  evaluatePendingStepPrompt,
  EXPOSURE_ADVISORY_VOICE_BACKOFF_MS,
  EXPOSURE_ADVISORY_VOICE_MAX_SPOKEN,
  extractPendingStepPrompt,
  FACELESS_MOTION_FLINCH_MULTIPLIER,
  getMotionFlinchThreshold,
  isAnyHandAboveShoulderLine,
  isPreviewMirrored,
  isTiltStillOutOfLevel,
  LEAD_IN_QUIET_MS,
  LEAD_IN_SETTLE_MS,
  MOTION_FLINCH_CONSECUTIVE_FRAMES,
  MOTION_FLINCH_HOLD_MS,
  MOTION_FLINCH_THRESHOLD,
  nextReadyReminder,
  PENDING_STEP_PROMPT_MAX_AGE_MS,
  POSE_LOST_BUDGET_RESET_MS,
  POST_CAPTURE_BREATHING_BEAT_MS,
  READY_REMINDER_BACKOFFS_MS,
  READY_REMINDER_INITIAL_DELAY_MS,
  READY_REMINDER_MAX,
  READY_REMINDER_POST_BRIEF_DELAY_MS,
  renderDirectorOverlayTick,
  resolveSetupStartAction,
  RESUME_CUE_SUPPRESS_MS,
  RESUME_INTERRUPTED_REPLAY_DELAY_MS,
  runCountdownSequence,
  shouldAbortAutoCountdown,
  shouldClearFaceCache,
  shouldSuppressDuplicateStepPrompt,
  STEP_CUE_VOICE_BACKOFFS_MS,
  STEP_CUE_VOICE_MAX_SPOKEN,
  updateMotionFlinchStreak,
  waitForSpeechQuiet,
} from './visionDirectorState';
import { createCueVoiceBudget } from './poseEngine';

function makeTelemetry(overrides: Partial<VisionTelemetry> = {}): VisionTelemetry {
  return {
    postureScore: 92,
    expressionScore: 90,
    overallScore: 91,
    isBodyVisible: true,
    isFaceVisible: true,
    isLocked: true,
    lockProgress: 0,
    exposureStatus: 'balanced',
    ambientLuminance: 132,
    activeCue: 'Hold right there — perfect alignment',
    expressionCue: 'Editorial Gaze locked',
    joints: [],
    detectedLandmarks: null,
    framingIssue: null,
    expressionGated: true,
    skeletonGated: true,
    ...overrides,
  };
}

function makeSpyCtx() {
  const moveXs: number[] = [];
  const ctx = {
    clearRect: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn((x: number) => moveXs.push(x)),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    ellipse: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
  } as unknown as CanvasRenderingContext2D;
  return { ctx, moveXs };
}

describe('visionDirectorState', () => {
  describe('isPreviewMirrored & renderDirectorOverlayTick', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const telemetry = makeTelemetry();

    it('computes preview mirroring from facingMode and mirrorPreview', () => {
      expect(isPreviewMirrored('user', true)).toBe(true);
      expect(isPreviewMirrored('user', false)).toBe(false);
      expect(isPreviewMirrored('environment', true)).toBe(false);
      expect(isPreviewMirrored('environment', false)).toBe(false);
    });

    it('preserves mirrored=true when paused=true in front-camera mirrored mode', () => {
      const drawSpy = vi.fn();
      const { ctx: dummyCtx } = makeSpyCtx();

      expect(
        renderDirectorOverlayTick({
          ctx: dummyCtx,
          width: 600,
          height: 800,
          shot,
          telemetry,
          prefs: { facingMode: 'user', mirrorPreview: true, skeletonOpacity: 0.7 },
          paused: true,
          drawOverlay: drawSpy,
        })
      ).toBe(true);
      expect(drawSpy).toHaveBeenLastCalledWith(
        dummyCtx,
        600,
        800,
        shot,
        telemetry,
        0.7,
        true
      );

      expect(
        renderDirectorOverlayTick({
          ctx: dummyCtx,
          width: 600,
          height: 800,
          shot,
          telemetry,
          prefs: { facingMode: 'environment', mirrorPreview: true, skeletonOpacity: 0.7 },
          paused: true,
          drawOverlay: drawSpy,
        })
      ).toBe(false);
      expect(drawSpy).toHaveBeenLastCalledWith(
        dummyCtx,
        600,
        800,
        shot,
        telemetry,
        0.7,
        false
      );

      expect(
        renderDirectorOverlayTick({
          ctx: dummyCtx,
          width: 600,
          height: 800,
          shot,
          telemetry,
          prefs: { facingMode: 'user', mirrorPreview: false, skeletonOpacity: 0.7 },
          paused: true,
          drawOverlay: drawSpy,
        })
      ).toBe(false);
      expect(drawSpy).toHaveBeenLastCalledWith(
        dummyCtx,
        600,
        800,
        shot,
        telemetry,
        0.7,
        false
      );
    });

    it('renders identical mirrored canvas coordinates between paused and active overlay ticks', () => {
      const pausedMirrored = makeSpyCtx();
      const activeMirrored = makeSpyCtx();
      const pausedUnmirrored = makeSpyCtx();

      renderDirectorOverlayTick({
        ctx: pausedMirrored.ctx,
        width: 600,
        height: 800,
        shot,
        telemetry,
        prefs: { facingMode: 'user', mirrorPreview: true, skeletonOpacity: 0.7 },
        paused: true,
      });
      renderDirectorOverlayTick({
        ctx: activeMirrored.ctx,
        width: 600,
        height: 800,
        shot,
        telemetry,
        prefs: { facingMode: 'user', mirrorPreview: true, skeletonOpacity: 0.7 },
        paused: false,
      });
      renderDirectorOverlayTick({
        ctx: pausedUnmirrored.ctx,
        width: 600,
        height: 800,
        shot,
        telemetry,
        prefs: { facingMode: 'environment', mirrorPreview: true, skeletonOpacity: 0.7 },
        paused: true,
      });

      expect(pausedMirrored.moveXs).toEqual(activeMirrored.moveXs);
      expect(
        pausedMirrored.moveXs.some((x, idx) => Math.abs(x - pausedUnmirrored.moveXs[idx]!) > 1)
      ).toBe(true);
    });

    it('forwards videoWidth and videoHeight to drawOverlay when provided', () => {
      const drawSpy = vi.fn();
      const { ctx } = makeSpyCtx();
      renderDirectorOverlayTick({
        ctx,
        width: 412,
        height: 694,
        shot,
        telemetry,
        prefs: { facingMode: 'environment', mirrorPreview: true, skeletonOpacity: 0.75 },
        videoWidth: 960,
        videoHeight: 1280,
        drawOverlay: drawSpy,
      });
      expect(drawSpy).toHaveBeenLastCalledWith(
        ctx,
        412,
        694,
        shot,
        telemetry,
        0.75,
        false,
        960,
        1280
      );
    });
  });

  describe('shouldAbortAutoCountdown', () => {
    it('never aborts manual countdowns or unsuppressed simulator countdowns', () => {
      const badTelemetry = makeTelemetry({
        isBodyVisible: false,
        isFaceVisible: false,
        postureScore: 10,
        framingIssue: 'Step back',
      });

      expect(
        shouldAbortAutoCountdown({
          source: 'manual',
          suppressAutoShutter: true,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: true,
          telemetry: badTelemetry,
        })
      ).toBe(false);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: true,
          skeletonGated: true,
          expressionGated: true,
          telemetry: badTelemetry,
        })
      ).toBe(false);
    });

    it('aborts on suppressAutoShutter, skeleton gating failures, or missing face when expression-gated', () => {
      const goodTel = makeTelemetry();

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: true,
          simulatorEnabled: true,
          skeletonGated: true,
          expressionGated: true,
          telemetry: goodTel,
        })
      ).toBe(true);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: false,
          telemetry: makeTelemetry({ isBodyVisible: false }),
        })
      ).toBe(true);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: false,
          telemetry: makeTelemetry({ framingIssue: 'Take one small step to your right' }),
        })
      ).toBe(true);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: false,
          telemetry: makeTelemetry({ postureScore: 64 }),
        })
      ).toBe(true);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: false,
          telemetry: makeTelemetry({ postureScore: 65 }),
        })
      ).toBe(false);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: false,
          expressionGated: true,
          telemetry: makeTelemetry({ isFaceVisible: false, isBodyVisible: false, postureScore: 0 }),
        })
      ).toBe(true);

      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: false,
          expressionGated: false,
          telemetry: makeTelemetry({ isFaceVisible: false, isBodyVisible: false, postureScore: 0 }),
        })
      ).toBe(false);

      // Aborts when any required joint leaves frame (visible === false) even if postureScore >= 65 (R5-E)
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: true,
          telemetry: makeTelemetry({
            postureScore: 73,
            joints: [
              {
                id: 'rightElbow',
                label: 'Right Arm',
                score: 40,
                measuredDeg: 0,
                targetDeg: 95,
                aligned: false,
                visible: false,
                cue: 'Step back slightly so your right arm is in view',
              },
            ],
          }),
        })
      ).toBe(true);

      // Aborts when scene turns pitch-dark (< 30 lum) mid-countdown (R5-E)
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: false,
          telemetry: makeTelemetry({
            exposureStatus: 'low-light',
            ambientLuminance: 21,
          }),
        })
      ).toBe(true);

      // Aborts when phone tilts off-level mid-countdown
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: false,
          telemetry: makeTelemetry({
            tiltIssue: 'Tilt phone slightly down to level',
          }),
        })
      ).toBe(true);
    });

    it('ignores soft-accepted joints and expression during countdown while preserving hard-blocker aborts', async () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const jointsWithSoftRightArm = [
        {
          id: 'rightElbow' as const,
          label: 'Right Arm',
          score: 35,
          measuredDeg: 130,
          targetDeg: 58,
          aligned: false,
          visible: false,
          cue: 'Step back slightly so your right arm is in view',
        },
        {
          id: 'leftElbow' as const,
          label: 'Left Arm',
          score: 95,
          measuredDeg: 155,
          targetDeg: 158,
          aligned: true,
          visible: true,
          cue: null,
        },
        {
          id: 'shoulderTilt' as const,
          label: 'Shoulders',
          score: 95,
          measuredDeg: 4,
          targetDeg: 4,
          aligned: true,
          visible: true,
          cue: null,
        },
        {
          id: 'headTilt' as const,
          label: 'Head Tilt',
          score: 95,
          measuredDeg: -3,
          targetDeg: -3,
          aligned: true,
          visible: true,
          cue: null,
        },
      ];

      // Without softAcceptedStepIds, low/invisible rightElbow aborts
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: true,
          shot: wle1,
          telemetry: makeTelemetry({
            postureScore: 60,
            isFaceVisible: false,
            joints: jointsWithSoftRightArm,
          }),
        })
      ).toBe(true);

      // With wle-1-hands and wle-1-expr soft-accepted, neither soft rightElbow nor !isFaceVisible aborts
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: true,
          shot: wle1,
          telemetry: makeTelemetry({
            postureScore: 60,
            isFaceVisible: false,
            softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
            joints: jointsWithSoftRightArm,
          }),
        })
      ).toBe(false);

      // Non-soft-accepted joint drop still aborts (effective posture < 65)
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: true,
          shot: wle1,
          telemetry: makeTelemetry({
            postureScore: 45,
            softAcceptedStepIds: ['wle-1-hands'],
            joints: [
              ...jointsWithSoftRightArm.slice(0, 2),
              {
                id: 'shoulderTilt' as const,
                label: 'Shoulders',
                score: 20,
                measuredDeg: 28,
                targetDeg: 4,
                aligned: false,
                visible: true,
                cue: 'Drop your right shoulder slightly to level out',
              },
              {
                id: 'headTilt' as const,
                label: 'Head Tilt',
                score: 25,
                measuredDeg: 24,
                targetDeg: -3,
                aligned: false,
                visible: true,
                cue: 'Tilt your head slightly to your left',
              },
            ],
          }),
        })
      ).toBe(true);

      // Hard blockers ALWAYS abort even when steps are soft-accepted
      for (const blockerPatch of [
        { isBodyVisible: false },
        { framingIssue: 'Take one small step to your left' },
        { tiltIssue: 'Tilt phone slightly up to level' },
        { exposureStatus: 'low-light' as const, ambientLuminance: 22 },
        { exposureStatus: 'bright' as const, ambientLuminance: 230 },
      ]) {
        expect(
          shouldAbortAutoCountdown({
            source: 'auto',
            suppressAutoShutter: false,
            simulatorEnabled: false,
            skeletonGated: true,
            expressionGated: true,
            shot: wle1,
            telemetry: makeTelemetry({
              postureScore: 60,
              isFaceVisible: false,
              softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
              joints: jointsWithSoftRightArm,
              ...blockerPatch,
            }),
          })
        ).toBe(true);
      }

      // runCountdownSequence forwards shot so soft-accepted telemetry completes countdown
      let completed = false;
      const outcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: false,
        shot: wle1,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () =>
          makeTelemetry({
            postureScore: 60,
            isFaceVisible: false,
            softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
            joints: jointsWithSoftRightArm,
          }),
        onStep: vi.fn(),
        onAbort: vi.fn(),
        onComplete: () => {
          completed = true;
        },
        delayFn: async () => {},
      });
      expect(outcome).toBe('completed');
      expect(completed).toBe(true);
    });
  });

  describe('evaluateAutoLockHold & runCountdownSequence', () => {
    it('requires continuous 1200ms hold, resets lockProgress on alignment drop, and respects cooldown', () => {
      const start = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 1000,
        cooldownUntilMs: 0,
        lockStartMs: null,
      });
      expect(start).toEqual({
        lockStartMs: 1000,
        lockProgress: 0,
        shouldTriggerCountdown: false,
      });

      const mid = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 1600,
        cooldownUntilMs: 0,
        lockStartMs: start.lockStartMs,
      });
      expect(mid.lockProgress).toBeCloseTo(0.5, 5);
      expect(mid.shouldTriggerCountdown).toBe(false);

      // Alignment drops mid-hold -> resets progress and lockStartMs
      const dropped = evaluateAutoLockHold({
        isAligned: false,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 1900,
        cooldownUntilMs: 0,
        lockStartMs: mid.lockStartMs,
      });
      expect(dropped).toEqual({
        lockStartMs: null,
        lockProgress: 0,
        shouldTriggerCountdown: false,
      });

      // Re-aligned at 2000ms -> requires full 1200ms (triggers at 3200ms)
      const reStart = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 2000,
        cooldownUntilMs: 0,
        lockStartMs: dropped.lockStartMs,
      });
      const at3199 = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 3199,
        cooldownUntilMs: 0,
        lockStartMs: reStart.lockStartMs,
      });
      expect(at3199.shouldTriggerCountdown).toBe(false);

      const at3200 = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 3200,
        cooldownUntilMs: 0,
        lockStartMs: reStart.lockStartMs,
      });
      expect(at3200.lockProgress).toBe(1);
      expect(at3200.shouldTriggerCountdown).toBe(true);

      // Cooldown blocks re-arming until strictly past cooldownUntilMs
      const blockedAtBoundary = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: 5000,
        cooldownUntilMs: 5000,
        lockStartMs: null,
      });
      expect(blockedAtBoundary).toEqual({
        lockStartMs: null,
        lockProgress: 0,
        shouldTriggerCountdown: false,
      });
    });

    it('emits 3 -> 2 -> 1 (2x410ms slices), aborts mid-countdown with 1800ms cooldown and zero capture, then recovers to capture', async () => {
      let clockMs = 10_000;
      const delays: number[] = [];
      const steps: number[] = [];
      const ticks: Array<{ isFinal: boolean; step: number }> = [];
      const spokenCues: string[] = [];
      const aborts: Array<{ cooldownUntilMs: number; reason: string }> = [];
      let captureCount = 0;

      let liveTelemetry = makeTelemetry();
      let lockStartMs: number | null = null;
      let cooldownUntilMs = 0;

      // 1. Hold continuously for 1200ms
      const holdInit = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: clockMs,
        cooldownUntilMs,
        lockStartMs,
      });
      lockStartMs = holdInit.lockStartMs;
      clockMs += AUTO_LOCK_HOLD_MS;
      const holdReady = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: clockMs,
        cooldownUntilMs,
        lockStartMs,
      });
      expect(holdReady.shouldTriggerCountdown).toBe(true);
      lockStartMs = null;

      // 2. Start countdown; abort during step 2 slice 1 due to abrupt movement
      let sliceCounter = 0;
      const abortOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () => liveTelemetry,
        onStep: (step) => steps.push(step),
        onCountdownTick: (isFinal, step) => ticks.push({ isFinal, step }),
        onSpeakCue: (cue) => spokenCues.push(cue),
        onAbort: (info) => {
          aborts.push(info);
          cooldownUntilMs = info.cooldownUntilMs;
        },
        onComplete: () => {
          captureCount += 1;
        },
        delayFn: async (ms) => {
          delays.push(ms);
          clockMs += ms;
          sliceCounter += 1;
          // Move out of posture alignment on the 3rd slice (during step 2)
          if (sliceCounter === 3) {
            liveTelemetry = makeTelemetry({ postureScore: 48, isBodyVisible: true });
          }
        },
        nowFn: () => clockMs,
      });

      expect(abortOutcome).toBe('aborted');
      expect(steps).toEqual([3, 2]);
      expect(delays).toEqual([COUNTDOWN_SLICE_MS, COUNTDOWN_SLICE_MS, COUNTDOWN_SLICE_MS]);
      expect(captureCount).toBe(0);
      expect(spokenCues).toEqual(['3', '2', 'Moved — hold still and try again']);
      expect(aborts).toHaveLength(1);
      expect(aborts[0]).toEqual({
        cooldownUntilMs: clockMs + AUTO_ABORT_COOLDOWN_MS,
        reason: 'movement',
      });

      // 3. Return to aligned pose immediately, but verify 1800ms cooldown blocks re-arming
      liveTelemetry = makeTelemetry();
      clockMs += 900; // halfway through 1800ms cooldown
      const duringCooldown = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: clockMs,
        cooldownUntilMs,
        lockStartMs,
      });
      expect(duringCooldown.lockStartMs).toBeNull();
      expect(duringCooldown.lockProgress).toBe(0);
      expect(duringCooldown.shouldTriggerCountdown).toBe(false);

      // 4. Advance past cooldown, hold 1200ms, complete uninterrupted 3 -> 2 -> 1 -> capture
      clockMs = cooldownUntilMs + 1;
      const recoveryStart = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: clockMs,
        cooldownUntilMs,
        lockStartMs,
      });
      expect(recoveryStart.lockStartMs).toBe(clockMs);

      clockMs += AUTO_LOCK_HOLD_MS;
      const recoveryReady = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        nowMs: clockMs,
        cooldownUntilMs,
        lockStartMs: recoveryStart.lockStartMs,
      });
      expect(recoveryReady.shouldTriggerCountdown).toBe(true);

      const recoverySteps: number[] = [];
      const recoverySpoken: string[] = [];
      const recoveryDelays: number[] = [];

      const recoveryOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () => liveTelemetry,
        onStep: (step) => recoverySteps.push(step),
        onCountdownTick: (isFinal, step) => ticks.push({ isFinal, step }),
        onSpeakCue: (cue) => recoverySpoken.push(cue),
        onAbort: (info) => aborts.push(info),
        onComplete: () => {
          captureCount += 1;
        },
        delayFn: async (ms) => {
          recoveryDelays.push(ms);
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(recoveryOutcome).toBe('completed');
      expect(recoverySteps).toEqual([3, 2, 1]);
      expect(recoveryDelays).toEqual(Array(6).fill(COUNTDOWN_SLICE_MS));
      expect(recoverySpoken).toEqual(['3', '2', '1']);
      expect(captureCount).toBe(1);
      expect(aborts).toHaveLength(1);
      expect(ticks.at(-1)).toEqual({ isFinal: true, step: 1 });
    });

    it('stops cleanly without speaking movement cue when cancelled or suppressed', async () => {
      const spoken: string[] = [];
      const aborts: Array<{ cooldownUntilMs: number; reason: string }> = [];
      let suppressed = false;

      const suppressedOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => suppressed,
        getTelemetry: () => makeTelemetry(),
        onStep: vi.fn(),
        onSpeakCue: (cue) => spoken.push(cue),
        onAbort: (info) => aborts.push(info),
        onComplete: vi.fn(),
        delayFn: async () => {
          suppressed = true;
        },
        nowFn: () => 5000,
      });

      expect(suppressedOutcome).toBe('aborted');
      expect(aborts).toEqual([{ cooldownUntilMs: 6800, reason: 'suppressed' }]);
      expect(spoken).toEqual(['3']); // no 'Moved — hold still and try again'

      const onComplete = vi.fn();
      const onAbort = vi.fn();
      const cancelledOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: false,
        isCancelled: () => true,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () => makeTelemetry(),
        onStep: vi.fn(),
        onAbort,
        onComplete,
        delayFn: async () => {},
      });

      expect(cancelledOutcome).toBe('cancelled');
      expect(onAbort).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();

      // Final-boundary suppression guard before onComplete()
      let calls = 0;
      const boundaryOnComplete = vi.fn();
      const boundaryAborts: Array<{ cooldownUntilMs: number; reason: string }> = [];
      const boundaryOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: false,
        steps: [1],
        slicesPerStep: 0,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => {
          calls += 1;
          return calls >= 2;
        },
        getTelemetry: () => makeTelemetry(),
        onStep: vi.fn(),
        onAbort: (info) => boundaryAborts.push(info),
        onComplete: boundaryOnComplete,
        nowFn: () => 5000,
      });

      expect(boundaryOutcome).toBe('aborted');
      expect(boundaryOnComplete).not.toHaveBeenCalled();
      expect(boundaryAborts).toEqual([{ cooldownUntilMs: 6800, reason: 'suppressed' }]);
    });

    it('awaits onLeadIn before first digit and spaces digits by 1000ms using drift-corrected deadlines', async () => {
      let clockMs = 10_000;
      const events: Array<{ label: string; at: number }> = [];
      const delays: number[] = [];

      const outcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () => makeTelemetry(),
        onLeadIn: async () => {
          events.push({ label: 'lead-in', at: clockMs });
          clockMs += 250;
        },
        onStep: () => {},
        onSpeakCue: (cue) => {
          events.push({ label: cue, at: clockMs });
          // Simulate 40ms jitter inside speakCue; drift correction should subtract it
          clockMs += 40;
        },
        onAbort: vi.fn(),
        onComplete: () => {
          events.push({ label: 'complete', at: clockMs });
        },
        delayFn: async (ms) => {
          delays.push(ms);
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(outcome).toBe('completed');
      expect(COUNTDOWN_SLICE_MS).toBe(500);
      expect(events[0]).toEqual({ label: 'lead-in', at: 10_000 });
      expect(events[1]).toEqual({ label: '3', at: 10_250 });
      expect(events[2]).toEqual({ label: '2', at: 11_250 });
      expect(events[3]).toEqual({ label: '1', at: 12_250 });
      expect(events[4]).toEqual({ label: 'complete', at: 13_250 });
      expect(delays).toEqual([460, 500, 460, 500, 460, 500]);
    });
  });

  describe('shouldClearFaceCache', () => {
    it('returns true for faceCount 0, torso crossover or occluded face landmarks on expression-gated shots, and false for non-expression-gated shots', () => {
      expect(
        shouldClearFaceCache({
          exprGated: true,
          faceCount: 0,
          torsoTurnedBackwards: false,
          faceLandmarksOccluded: false,
        })
      ).toBe(true);
      expect(
        shouldClearFaceCache({
          exprGated: true,
          faceCount: null,
          torsoTurnedBackwards: true,
          faceLandmarksOccluded: false,
        })
      ).toBe(true);
      expect(
        shouldClearFaceCache({
          exprGated: true,
          faceCount: null,
          torsoTurnedBackwards: false,
          faceLandmarksOccluded: true,
        })
      ).toBe(true);
      expect(
        shouldClearFaceCache({
          exprGated: true,
          faceCount: 1,
          torsoTurnedBackwards: false,
          faceLandmarksOccluded: false,
        })
      ).toBe(false);
      expect(
        shouldClearFaceCache({
          exprGated: false,
          faceCount: 0,
          torsoTurnedBackwards: true,
          faceLandmarksOccluded: true,
        })
      ).toBe(false);
    });

    it('clears face cache for faceHidden shots even when exprGated is false', () => {
      expect(
        shouldClearFaceCache({
          exprGated: false,
          faceHidden: true,
          faceCount: 0,
          torsoTurnedBackwards: false,
          faceLandmarksOccluded: false,
        })
      ).toBe(true);
      expect(
        shouldClearFaceCache({
          exprGated: false,
          faceHidden: true,
          faceCount: null,
          torsoTurnedBackwards: true,
          faceLandmarksOccluded: false,
        })
      ).toBe(true);
      expect(
        shouldClearFaceCache({
          exprGated: false,
          faceHidden: true,
          faceCount: null,
          torsoTurnedBackwards: false,
          faceLandmarksOccluded: true,
        })
      ).toBe(true);
      expect(
        shouldClearFaceCache({
          exprGated: false,
          faceHidden: true,
          faceCount: 1,
          torsoTurnedBackwards: false,
          faceLandmarksOccluded: false,
        })
      ).toBe(false);
      expect(
        shouldClearFaceCache({
          exprGated: false,
          faceHidden: false,
          faceCount: 0,
          torsoTurnedBackwards: true,
          faceLandmarksOccluded: true,
        })
      ).toBe(false);
    });
  });

  describe('resolveSetupStartAction', () => {
    it('returns confirm_ready_with_brief when the ready gate is active, and close_and_brief otherwise', () => {
      expect(resolveSetupStartAction({ readyGateActive: true })).toBe(
        'confirm_ready_with_brief'
      );
      expect(resolveSetupStartAction({ readyGateActive: false })).toBe('close_and_brief');
    });
  });

  describe('waitForSpeechQuiet & runCountdownSequence quiet gate (F-11)', () => {
    it('waitForSpeechQuiet resolves quiet only after >= 1800ms of continuous idle', async () => {
      let clockMs = 0;
      const result = await waitForSpeechQuiet({
        isAudioBusy: () => clockMs <= 1000,
        quietMs: LEAD_IN_QUIET_MS,
        maxWaitMs: 8000,
        pollMs: 100,
        delayFn: async (ms) => {
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(result).toBe('quiet');
      expect(clockMs).toBeGreaterThanOrEqual(2800);
    });

    it('waitForSpeechQuiet honours getLastSpeechActivityMs', async () => {
      const startMs = 5000;
      let clockMs = startMs;
      const result = await waitForSpeechQuiet({
        isAudioBusy: () => false,
        getLastSpeechActivityMs: () => startMs - 500,
        quietMs: LEAD_IN_QUIET_MS,
        maxWaitMs: 8000,
        pollMs: 100,
        delayFn: async (ms) => {
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(result).toBe('quiet');
      expect(clockMs).toBeGreaterThanOrEqual(startMs + 1300);
    });

    it('waitForSpeechQuiet times out at maxWaitMs and returns cancelled when isCancelled flips', async () => {
      let clockMs = 0;
      const timedOut = await waitForSpeechQuiet({
        isAudioBusy: () => true,
        quietMs: LEAD_IN_QUIET_MS,
        maxWaitMs: 1500,
        pollMs: 100,
        delayFn: async (ms) => {
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });
      expect(timedOut).toBe('timeout');
      expect(clockMs).toBe(1500);

      let cancelClockMs = 0;
      const cancelled = await waitForSpeechQuiet({
        isAudioBusy: () => true,
        quietMs: LEAD_IN_QUIET_MS,
        maxWaitMs: 8000,
        pollMs: 100,
        isCancelled: () => cancelClockMs >= 300,
        delayFn: async (ms) => {
          cancelClockMs += ms;
        },
        nowFn: () => cancelClockMs,
      });
      expect(cancelled).toBe('cancelled');
      expect(cancelClockMs).toBe(300);
    });

    it('runCountdownSequence delays onLeadIn until audio has been idle LEAD_IN_QUIET_MS', async () => {
      let clockMs = 0;
      let leadInAt: number | null = null;
      let firstTickAt: number | null = null;

      const outcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () => makeTelemetry(),
        isAudioBusy: () => clockMs <= 1200,
        onLeadIn: () => {
          leadInAt = clockMs;
        },
        onStep: () => {},
        onCountdownTick: () => {
          if (firstTickAt === null) firstTickAt = clockMs;
        },
        onAbort: vi.fn(),
        onComplete: vi.fn(),
        delayFn: async (ms) => {
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(outcome).toBe('completed');
      expect(leadInAt).not.toBeNull();
      expect(leadInAt!).toBeGreaterThanOrEqual(3000);
      expect(firstTickAt).not.toBeNull();
      expect(firstTickAt!).toBeGreaterThanOrEqual(leadInAt!);
    });

    it('runCountdownSequence aborts with reason suppressed if auto-shutter becomes suppressed during the quiet wait', async () => {
      let clockMs = 0;
      const onLeadIn = vi.fn();
      const onAbort = vi.fn();

      const outcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => clockMs >= 500,
        getTelemetry: () => makeTelemetry(),
        isAudioBusy: () => clockMs <= 1000,
        onLeadIn,
        onStep: vi.fn(),
        onAbort,
        onComplete: vi.fn(),
        delayFn: async (ms) => {
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(outcome).toBe('aborted');
      expect(onLeadIn).not.toHaveBeenCalled();
      expect(onAbort).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'suppressed' })
      );
    });

    it('runCountdownSequence without isAudioBusy calls onLeadIn immediately', async () => {
      let clockMs = 1000;
      let leadInAt: number | null = null;

      const outcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        getTelemetry: () => makeTelemetry(),
        onLeadIn: () => {
          leadInAt = clockMs;
        },
        onStep: vi.fn(),
        onAbort: vi.fn(),
        onComplete: vi.fn(),
        delayFn: async (ms) => {
          clockMs += ms;
        },
        nowFn: () => clockMs,
      });

      expect(outcome).toBe('completed');
      expect(leadInAt).toBe(1000);
    });
  });

  describe('nextReadyReminder (F-15)', () => {
    it('READY_REMINDER_BACKOFFS_MS equals [18000, 30000, 45000] and READY_REMINDER_INITIAL_DELAY_MS equals 18000', () => {
      expect(READY_REMINDER_BACKOFFS_MS).toEqual([18_000, 30_000, 45_000]);
      expect(READY_REMINDER_INITIAL_DELAY_MS).toBe(18_000);
      expect(READY_REMINDER_MAX).toBe(2);
    });

    it('fires at most READY_REMINDER_MAX=2 times with 18s/30s spacing', () => {
      const t0 = 10_000;
      let state = { count: 0, nextDueAt: t0 + READY_REMINDER_INITIAL_DELAY_MS };
      const firedAt: number[] = [];

      for (let now = t0; now <= t0 + 300_000; now += 250) {
        const res = nextReadyReminder(state, now);
        if (res.fire) {
          firedAt.push(now);
        }
        state = res.next;
      }

      expect(firedAt).toEqual([t0 + 18_000, t0 + 48_000]);
    });

    it('skipping nextReadyReminder while gesture is in progress does not consume a reminder count (F-B04)', () => {
      const t0 = 10_000;
      const state = { count: 0, nextDueAt: t0 + READY_REMINDER_INITIAL_DELAY_MS };
      const gestureInProgress = true;
      let nextState = state;
      if (!gestureInProgress) {
        nextState = nextReadyReminder(state, t0 + 18_000).next;
      }
      expect(nextState.count).toBe(0);
      const afterDrop = nextReadyReminder(nextState, t0 + 25_000);
      expect(afterDrop.fire).toBe(true);
      expect(afterDrop.next.count).toBe(1);
    });
  });

  describe('raw back-turn onset face cache clear (F-B03a)', () => {
    it('shouldClearFaceCache returns true on onset frame with faceCount null and torsoTurnedBackwards true', () => {
      expect(
        shouldClearFaceCache({
          exprGated: true,
          faceCount: null,
          torsoTurnedBackwards: true,
          faceLandmarksOccluded: false,
        })
      ).toBe(true);
    });

    it('isTorsoTurnedBackwards detects raw crossed shoulders even when smoothed shoulders remain uncrossed', () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const base = () =>
        Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
      const rawCrossed = base();
      rawCrossed[11] = { x: 0.4, y: 0.37, z: 0, visibility: 0.99 }; // LEFT_SHOULDER crossed left
      rawCrossed[12] = { x: 0.6, y: 0.37, z: 0, visibility: 0.99 }; // RIGHT_SHOULDER crossed right

      const filteredStillUncrossed = base();
      filteredStillUncrossed[11] = { x: 0.58, y: 0.37, z: 0, visibility: 0.99 };
      filteredStillUncrossed[12] = { x: 0.42, y: 0.37, z: 0, visibility: 0.99 };

      expect(isTorsoTurnedBackwards(rawCrossed, wle1)).toBe(true);
      expect(isTorsoTurnedBackwards(filteredStillUncrossed, wle1)).toBe(false);
    });
  });

  describe('run-01b iter-02 viewfinder fixes', () => {
    it('isTiltStillOutOfLevel clears immediately at 0deg, during settle suppression, or without a sample, and flags -18deg', () => {
      expect(isTiltStillOutOfLevel(0, 0, true, 0, 5000)).toBe(false);
      expect(isTiltStillOutOfLevel(-5.9, 0, true, 0, 5000)).toBe(false);
      expect(isTiltStillOutOfLevel(-18, 0, true, 6000, 5000)).toBe(false);
      expect(isTiltStillOutOfLevel(-18, 0, false, 0, 5000)).toBe(false);
      expect(isTiltStillOutOfLevel(Number.NaN, 0, true, 0, 5000)).toBe(false);
      expect(isTiltStillOutOfLevel(-18, Number.NaN, true, 0, 5000)).toBe(false);
      expect(isTiltStillOutOfLevel(-18, 0, true, 0, 5000)).toBe(true);
    });

    it('exports calm exposure advisory voice budget constants', () => {
      expect(EXPOSURE_ADVISORY_VOICE_MAX_SPOKEN).toBe(2);
      expect(EXPOSURE_ADVISORY_VOICE_BACKOFF_MS).toBe(25_000);
      expect(MOTION_FLINCH_THRESHOLD).toBe(0.035);
      expect(MOTION_FLINCH_HOLD_MS).toBe(700);
    });

    it('computeLandmarkMotionDelta ignores small breathing, flags flinches >= 0.035, and skips low-visibility landmarks', () => {
      const makePose = (
        nose: { x: number; y: number; visibility?: number },
        lShoulder: { x: number; y: number; visibility?: number },
        rShoulder: { x: number; y: number; visibility?: number }
      ) => {
        const arr = Array.from({ length: 13 }, () => ({ x: 0.5, y: 0.5, visibility: 0.99 }));
        arr[0] = { visibility: 0.99, ...nose };
        arr[11] = { visibility: 0.99, ...lShoulder };
        arr[12] = { visibility: 0.99, ...rShoulder };
        return arr;
      };

      const base = makePose(
        { x: 0.5, y: 0.2 },
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.4 }
      );
      const breathing = makePose(
        { x: 0.5, y: 0.204 },
        { x: 0.402, y: 0.402 },
        { x: 0.6, y: 0.403 }
      );
      expect(computeLandmarkMotionDelta(base, breathing)).toBeLessThan(MOTION_FLINCH_THRESHOLD);
      expect(computeLandmarkMotionDelta(base, breathing)).toBeCloseTo(0.004, 4);

      const flinch = makePose(
        { x: 0.5, y: 0.2 },
        { x: 0.436, y: 0.4 },
        { x: 0.6, y: 0.4 }
      );
      expect(computeLandmarkMotionDelta(base, flinch)).toBeGreaterThanOrEqual(
        MOTION_FLINCH_THRESHOLD
      );

      const lowVisFlinch = makePose(
        { x: 0.5, y: 0.2 },
        { x: 0.55, y: 0.4, visibility: 0.2 },
        { x: 0.6, y: 0.4 }
      );
      expect(computeLandmarkMotionDelta(base, lowVisFlinch)).toBe(0);
      expect(computeLandmarkMotionDelta(null, flinch)).toBe(0);
      expect(computeLandmarkMotionDelta(base, null)).toBe(0);
    });

    it('evaluateAutoLockHold resets lockStartMs, lockProgress, and shouldTriggerCountdown when isMoving is true', () => {
      const result = evaluateAutoLockHold({
        isAligned: true,
        autoShutter: true,
        suppressAutoShutter: false,
        countdownActive: false,
        isMoving: true,
        nowMs: 3000,
        cooldownUntilMs: 0,
        lockStartMs: 1000,
      });
      expect(result).toEqual({
        lockStartMs: null,
        lockProgress: 0,
        shouldTriggerCountdown: false,
      });
    });

    it('shouldAbortAutoCountdown returns true when isMoving is true for auto non-simulator runs', () => {
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: false,
          skeletonGated: true,
          expressionGated: true,
          isMoving: true,
          telemetry: makeTelemetry(),
        })
      ).toBe(true);
      expect(
        shouldAbortAutoCountdown({
          source: 'auto',
          suppressAutoShutter: false,
          simulatorEnabled: true,
          skeletonGated: true,
          expressionGated: true,
          isMoving: true,
          telemetry: makeTelemetry(),
        })
      ).toBe(false);
    });

    it('runCountdownSequence aborts and speaks movement cue when isSubjectMoving flips true during lead-in or countdown', async () => {
      let movingDuringLeadIn = false;
      const leadInSpoken: Array<{ cue: string; interrupt: boolean }> = [];
      const leadInAborts: Array<{ cooldownUntilMs: number; reason: string }> = [];
      const leadInSteps: number[] = [];

      const leadInOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        isSubjectMoving: () => movingDuringLeadIn,
        getTelemetry: () => makeTelemetry(),
        onLeadIn: async () => {
          movingDuringLeadIn = true;
        },
        onStep: (step) => leadInSteps.push(step),
        onSpeakCue: (cue, interrupt) => leadInSpoken.push({ cue, interrupt }),
        onAbort: (info) => leadInAborts.push(info),
        onComplete: vi.fn(),
        delayFn: async () => {},
        nowFn: () => 10_000,
      });

      expect(leadInOutcome).toBe('aborted');
      expect(leadInSteps).toEqual([]);
      expect(leadInSpoken).toEqual([
        { cue: 'Moved — hold still and try again', interrupt: true },
      ]);
      expect(leadInAborts).toEqual([
        { cooldownUntilMs: 10_000 + AUTO_ABORT_COOLDOWN_MS, reason: 'movement' },
      ]);

      let movingDuringCountdown = false;
      let sliceCount = 0;
      const cdSpoken: Array<{ cue: string; interrupt: boolean }> = [];
      const cdAborts: Array<{ cooldownUntilMs: number; reason: string }> = [];
      const cdSteps: number[] = [];

      const cdOutcome = await runCountdownSequence({
        source: 'auto',
        skeletonGated: true,
        expressionGated: true,
        simulatorEnabled: false,
        voiceCoach: true,
        isCancelled: () => false,
        isAutoShutterSuppressed: () => false,
        isSubjectMoving: () => movingDuringCountdown,
        getTelemetry: () => makeTelemetry(),
        onStep: (step) => cdSteps.push(step),
        onSpeakCue: (cue, interrupt) => cdSpoken.push({ cue, interrupt }),
        onAbort: (info) => cdAborts.push(info),
        onComplete: vi.fn(),
        delayFn: async () => {
          sliceCount += 1;
          if (sliceCount === 2) {
            movingDuringCountdown = true;
          }
        },
        nowFn: () => 20_000,
      });

      expect(cdOutcome).toBe('aborted');
      expect(cdSteps).toEqual([3]);
      expect(cdSpoken).toEqual([
        { cue: '3', interrupt: true },
        { cue: 'Moved — hold still and try again', interrupt: true },
      ]);
      expect(cdAborts).toEqual([
        { cooldownUntilMs: 20_000 + AUTO_ABORT_COOLDOWN_MS, reason: 'movement' },
      ]);
    });
  });

  describe('run-02a iter-01 viewfinder guards (F-002/F-003)', () => {
    it('exports breathing beat, resume suppression, lead-in settle, and faceless flinch multiplier constants', () => {
      expect(POST_CAPTURE_BREATHING_BEAT_MS).toBe(4_500);
      expect(RESUME_CUE_SUPPRESS_MS).toBe(2_500);
      expect(RESUME_INTERRUPTED_REPLAY_DELAY_MS).toBe(1_200);
      expect(LEAD_IN_SETTLE_MS).toBe(300);
      expect(READY_REMINDER_POST_BRIEF_DELAY_MS).toBe(30_000);
      expect(MOTION_FLINCH_THRESHOLD).toBe(0.035);
      expect(FACELESS_MOTION_FLINCH_MULTIPLIER).toBe(1.4);
      expect(MOTION_FLINCH_CONSECUTIVE_FRAMES).toBe(2);
      expect(CORE_MOTION_MIN_VISIBILITY).toBe(0.5);
      expect(POSE_LOST_BUDGET_RESET_MS).toBe(3_000);
      expect(STEP_CUE_VOICE_MAX_SPOKEN).toBe(3);
      expect(STEP_CUE_VOICE_BACKOFFS_MS).toEqual([12_000, 20_000]);
    });

    it('requires 2 consecutive frames over threshold and applies 1.4x multiplier on faceless/back-view shots', () => {
      const normalThreshold = getMotionFlinchThreshold(false);
      const facelessThreshold = getMotionFlinchThreshold(true);
      expect(normalThreshold).toBeCloseTo(0.035, 5);
      expect(facelessThreshold).toBeCloseTo(0.049, 5);

      // Single jitter frame does NOT trigger
      const frame1 = updateMotionFlinchStreak(0, 0.04, normalThreshold);
      expect(frame1).toEqual({ streak: 1, triggered: false });
      // Calm frame resets streak
      expect(updateMotionFlinchStreak(frame1.streak, 0.01, normalThreshold)).toEqual({
        streak: 0,
        triggered: false,
      });
      // Two consecutive frames trigger
      const s1 = updateMotionFlinchStreak(0, 0.04, normalThreshold);
      const s2 = updateMotionFlinchStreak(s1.streak, 0.038, normalThreshold);
      expect(s2).toEqual({ streak: 2, triggered: true });
      // Same 0.04 jitter does NOT trigger on faceless/back-view shot (threshold 0.049)
      expect(updateMotionFlinchStreak(0, 0.04, facelessThreshold)).toEqual({
        streak: 0,
        triggered: false,
      });
    });

    it('excludes landmarks with visibility < 0.5 in computeLandmarkMotionDelta', () => {
      const makePose = (vis: number, dx: number) => {
        const arr = Array.from({ length: 13 }, () => ({ x: 0.5, y: 0.5, visibility: 0.99 }));
        arr[0] = { x: 0.5 + dx, y: 0.2, visibility: vis };
        arr[11] = { x: 0.4, y: 0.4, visibility: 0.99 };
        arr[12] = { x: 0.6, y: 0.4, visibility: 0.99 };
        return arr;
      };
      expect(computeLandmarkMotionDelta(makePose(0.99, 0), makePose(0.49, 0.2))).toBe(0);
      expect(computeLandmarkMotionDelta(makePose(0.99, 0), makePose(0.5, 0.2))).toBeCloseTo(0.2, 4);
    });

    it('caps step cue repeats with 12s then 20s backoff and allows at most 1 ready reminder after shot brief (>= 30s)', () => {
      let budget = createCueVoiceBudget();
      // Initial speak at t=0
      const r1 = consumeStepCueVoiceBudget(budget, 0);
      expect(r1.allowed).toBe(true);
      budget = r1.budget;
      // Blocked before 12s
      expect(consumeStepCueVoiceBudget(budget, 11_999).allowed).toBe(false);
      // Repeat #1 allowed at 12s
      const r2 = consumeStepCueVoiceBudget(budget, 12_000);
      expect(r2.allowed).toBe(true);
      budget = r2.budget;
      // Blocked before +20s (32s)
      expect(consumeStepCueVoiceBudget(budget, 31_999).allowed).toBe(false);
      // Repeat #2 allowed at 32s
      const r3 = consumeStepCueVoiceBudget(budget, 32_000);
      expect(r3.allowed).toBe(true);
      budget = r3.budget;
      // After 2 repeats, visual-only forever until reset
      expect(consumeStepCueVoiceBudget(budget, 120_000).allowed).toBe(false);

      // Shot brief READY_PROMPT_CLIP counts as reminder #1 (count: 1, nextDueAt: t0 + 30_000)
      const briefState = { count: 1, nextDueAt: 10_000 + READY_REMINDER_POST_BRIEF_DELAY_MS };
      expect(nextReadyReminder(briefState, 39_999).fire).toBe(false);
      const reminder2 = nextReadyReminder(briefState, 40_000);
      expect(reminder2.fire).toBe(true);
      expect(reminder2.next.count).toBe(2);
      expect(nextReadyReminder(reminder2.next, 200_000).fire).toBe(false);
    });

    it('isAnyHandAboveShoulderLine detects rising hand above shoulder line with adequate visibility', () => {
      const makeLm = (lWristY: number, lWristVis = 0.9) => {
        const arr = Array.from({ length: 17 }, () => ({ x: 0.5, y: 0.8, visibility: 0.9 }));
        arr[11] = { x: 0.6, y: 0.4, visibility: 0.9 }; // left shoulder
        arr[12] = { x: 0.4, y: 0.4, visibility: 0.9 }; // right shoulder
        arr[15] = { x: 0.62, y: lWristY, visibility: lWristVis }; // left wrist
        arr[16] = { x: 0.38, y: 0.7, visibility: 0.9 }; // right wrist
        return arr;
      };
      expect(isAnyHandAboveShoulderLine(makeLm(0.5))).toBe(false);
      expect(isAnyHandAboveShoulderLine(makeLm(0.35))).toBe(true);
      expect(isAnyHandAboveShoulderLine(makeLm(0.35, 0.2))).toBe(false);
      expect(isAnyHandAboveShoulderLine(null)).toBe(false);
    });
  });

  describe('TRI-001 pending step prompt delivery and hold-aware duplicate suppression', () => {
    it('queues a turn prompt emitted while framingSuppressed or inResumeQuiet and replays it once gates clear', () => {
      const pending = extractPendingStepPrompt(
        {
          type: 'speak_affirmation_and_prompt',
          clips: ['Nice.', 'Turn your body slightly to the side'],
          nextStepId: 'step-turn',
        },
        10_000
      );
      expect(pending).toEqual({
        stepId: 'step-turn',
        clip: 'Turn your body slightly to the side',
        at: 10_000,
      });

      // Blocked while framingSuppressed
      const blockedByFraming = evaluatePendingStepPrompt({
        pending,
        activeStepId: 'step-turn',
        nowMs: 11_000,
        paused: false,
        countdownActive: false,
        inPostCapture: false,
        postUnlockQuietUntilMs: 0,
        resumeSuppressUntilMs: 0,
        framingSuppressed: true,
        audioBusy: false,
      });
      expect(blockedByFraming).toEqual({ action: 'none', pending });

      // Blocked while inResumeQuiet
      const blockedByResume = evaluatePendingStepPrompt({
        pending,
        activeStepId: 'step-turn',
        nowMs: 11_500,
        paused: false,
        countdownActive: false,
        inPostCapture: false,
        postUnlockQuietUntilMs: 0,
        resumeSuppressUntilMs: 12_000,
        framingSuppressed: false,
        audioBusy: false,
      });
      expect(blockedByResume).toEqual({ action: 'none', pending });

      // Replays once gates clear and audio is idle
      const ready = evaluatePendingStepPrompt({
        pending,
        activeStepId: 'step-turn',
        nowMs: 12_000,
        paused: false,
        countdownActive: false,
        inPostCapture: false,
        postUnlockQuietUntilMs: 0,
        resumeSuppressUntilMs: 12_000,
        framingSuppressed: false,
        audioBusy: false,
      });
      expect(ready).toEqual({ action: 'replay', pending });
    });

    it('clears pending turn prompt when the active step changes or after 8s', () => {
      const pending = extractPendingStepPrompt(
        {
          type: 'speak_prompt',
          clips: ['Turn your body slightly to the side'],
          stepId: 'step-turn',
        },
        1_000
      );

      expect(
        evaluatePendingStepPrompt({
          pending,
          activeStepId: 'step-other',
          nowMs: 2_000,
          paused: false,
          countdownActive: false,
          inPostCapture: false,
          postUnlockQuietUntilMs: 0,
          resumeSuppressUntilMs: 0,
          framingSuppressed: false,
          audioBusy: false,
        })
      ).toEqual({ action: 'clear', pending: null });

      expect(
        evaluatePendingStepPrompt({
          pending,
          activeStepId: 'step-turn',
          nowMs: 1_000 + PENDING_STEP_PROMPT_MAX_AGE_MS + 1,
          paused: false,
          countdownActive: false,
          inPostCapture: false,
          postUnlockQuietUntilMs: 0,
          resumeSuppressUntilMs: 0,
          framingSuppressed: false,
          audioBusy: false,
        })
      ).toEqual({ action: 'clear', pending: null });
    });

    it('gives pending turn prompt priority over env speakCue and suppresses duplicate clips at postureScore >= 90', () => {
      const pending = extractPendingStepPrompt(
        {
          type: 'speak_prompt',
          clips: ['Turn your body slightly to the side'],
          stepId: 'step-turn',
        },
        5_000
      );
      let spokeThisTick = false;
      const envSpeakCue = vi.fn();

      const pendingEval = evaluatePendingStepPrompt({
        pending,
        activeStepId: 'step-turn',
        nowMs: 5_500,
        paused: false,
        countdownActive: false,
        inPostCapture: false,
        postUnlockQuietUntilMs: 0,
        resumeSuppressUntilMs: 0,
        framingSuppressed: false,
        audioBusy: false,
      });
      if (pendingEval.action === 'replay') {
        spokeThisTick = true;
      }
      if (!spokeThisTick) {
        envSpeakCue('Step back slightly');
      }
      expect(spokeThisTick).toBe(true);
      expect(envSpeakCue).not.toHaveBeenCalled();

      expect(
        shouldSuppressDuplicateStepPrompt({
          urgent: false,
          clip: 'Rest your hand softly by your collarbone',
          lastSpokenStepClip: 'Rest your hand softly by your collarbone',
          postureScore: 90,
        })
      ).toBe(true);
      expect(
        shouldSuppressDuplicateStepPrompt({
          urgent: false,
          clip: 'Rest your hand softly by your collarbone',
          lastSpokenStepClip: 'Rest your hand softly by your collarbone',
          postureScore: 89,
        })
      ).toBe(false);
      expect(
        shouldSuppressDuplicateStepPrompt({
          urgent: true,
          clip: 'Rest your hand softly by your collarbone',
          lastSpokenStepClip: 'Rest your hand softly by your collarbone',
          postureScore: 96,
        })
      ).toBe(false);
    });
  });

  describe('buildPostCaptureAckClip', () => {
    it('speaks only the capture ack and never a premature shot index', () => {
      expect(buildPostCaptureAckClip(1)).toBe('Got it.');
      expect(buildPostCaptureAckClip(3)).toBe('Burst saved.');
      expect(buildPostCaptureAckClip(1)).not.toMatch(/Shot \d+ of \d+/i);
      expect(buildPostCaptureAckClip(3)).not.toMatch(/Shot \d+ of \d+/i);
    });
  });
});
