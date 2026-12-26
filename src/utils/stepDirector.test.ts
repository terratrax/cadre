import { describe, expect, it } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { LEGACY_BACK_VIEW_PACK } from '@/src/test-fixtures/legacyBackViewPack';
import type { ShotDirective, StepTelemetryRecord } from '@/src/types/shoot';
import {
  evaluatePoseAndExpression,
  isReadyGestureRaised,
  type BlendshapeCategory,
  type NormalizedLandmark,
} from '@/src/utils/poseEngine';
import {
  acceptCurrentStepByClicker,
  ANCHOR_REGRESSION_DEBOUNCE_MS,
  appendStepTelemetryRecord,
  COMPLETED_HOLD_TOLERANCE_MULTIPLIER,
  createReadyGateState,
  createStepDirectorState,
  EXPRESSION_CUE_REGRESSION_GUARD_MS,
  isHardBlockerActive,
  isReadyGestureInProgress,
  LONG_STILLNESS_AUTO_ACCEPT_MS,
  READY_RESET_GAP_MS,
  READY_WINDOW_MS,
  REGRESSION_DEBOUNCE_MS,
  resolveStepAffirmation,
  shouldEmitDialInClip,
  SHOT_TRANSITION_READY_GRACE_MS,
  STEP_ATTEMPT_WINDOW_MS,
  STEP_AUDIO_SETTLE_GRACE_MS,
  STEP_AUTOSKIP_MET_MS,
  STEP_CONFIRM_WINDOW_MS,
  STEP_PROMPT_AUDIBLE_SETTLE_MS,
  STEP_SEQUENCE_GAP_MS,
  STEP_TELEMETRY_BUFFER_MAX,
  tickReadyGate,
  tickStepDirector,
} from '@/src/utils/stepDirector';

const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
const bes3 = LEGACY_BACK_VIEW_PACK.shots[2];

const DEFAULT_EXPOSURE = { status: 'balanced' as const, luminance: 132 };

const ALIGNED_SOFT_EDITORIAL: BlendshapeCategory[] = [
  { categoryName: 'mouthSmileLeft', score: 0.05 },
  { categoryName: 'mouthSmileRight', score: 0.05 },
  { categoryName: 'jawOpen', score: 0.05 },
  { categoryName: 'browDownLeft', score: 0.05 },
  { categoryName: 'browDownRight', score: 0.05 },
  { categoryName: 'browInnerUp', score: 0.05 },
  { categoryName: 'eyeSquintLeft', score: 0.05 },
  { categoryName: 'eyeSquintRight', score: 0.05 },
];

const POOR_SMILE: BlendshapeCategory[] = [
  { categoryName: 'mouthSmileLeft', score: 0.75 },
  { categoryName: 'mouthSmileRight', score: 0.75 },
  { categoryName: 'jawOpen', score: 0.5 },
];

/**
 * Generates synthetic MediaPipe 33-landmark skeleton that satisfies wle-1 canonical pose:
 * - Three-quarter turn (shoulderDz >= 0.08, slight shoulder compression)
 * - shoulderTilt ~ 4 deg, headTilt ~ -3 deg
 * - rightElbow ~ 58 deg, rightWrist near collarbone
 * - leftElbow ~ 158 deg, leftWrist relaxed near hip
 */
function makeWle1AlignedLandmarks(overrides?: Partial<Record<number, Partial<NormalizedLandmark>>>): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.95,
  }));
  // Nose & eyes (headTilt ~ -3 deg -> leftEye slightly higher than rightEye)
  lm[0] = { x: 0.5, y: 0.24, z: -0.05, visibility: 0.98 };
  lm[2] = { x: 0.525, y: 0.218, z: -0.05, visibility: 0.98 }; // leftEye
  lm[5] = { x: 0.475, y: 0.221, z: -0.05, visibility: 0.98 }; // rightEye
  lm[7] = { x: 0.56, y: 0.23, z: 0, visibility: 0.95 };
  lm[8] = { x: 0.44, y: 0.233, z: 0, visibility: 0.95 };

  // Shoulders (leftShoulder x=0.60, rightShoulder x=0.40, span=0.20, shoulderTilt ~ +4 deg -> left slightly lower)
  lm[11] = { x: 0.6, y: 0.374, z: 0.06, visibility: 0.98 }; // leftShoulder
  lm[12] = { x: 0.4, y: 0.36, z: -0.06, visibility: 0.98 }; // rightShoulder (dz = 0.12)

  // Left arm relaxed (~158 deg)
  lm[13] = { x: 0.63, y: 0.55, z: 0.06, visibility: 0.95 }; // leftElbow
  lm[15] = { x: 0.61, y: 0.72, z: 0.05, visibility: 0.95 }; // leftWrist

  // Right arm collarbone (~58 deg): shoulder(0.40,0.36) -> elbow(0.34,0.50) -> wrist(0.45,0.40)
  lm[14] = { x: 0.34, y: 0.5, z: -0.08, visibility: 0.95 }; // rightElbow
  lm[16] = { x: 0.45, y: 0.4, z: -0.1, visibility: 0.95 }; // rightWrist near collarbone

  // Hips
  lm[23] = { x: 0.57, y: 0.68, z: 0.04, visibility: 0.95 };
  lm[24] = { x: 0.43, y: 0.68, z: -0.04, visibility: 0.95 };

  if (overrides) {
    for (const [idxStr, patch] of Object.entries(overrides)) {
      const idx = Number(idxStr);
      lm[idx] = { ...lm[idx], ...patch };
    }
  }
  return lm;
}

function evalFrame(
  shot: ShotDirective,
  lm: NormalizedLandmark[] | null,
  blendshapes: BlendshapeCategory[] | null,
  opts?: {
    exposure?: { status: 'balanced' | 'backlit' | 'low-light' | 'bright'; luminance: number };
    toleranceMultiplier?: number;
    deviceTiltDeg?: number;
    hasTiltSample?: boolean;
    headPoseEuler?: { yawDeg: number; pitchDeg: number; rollDeg: number } | null;
  }
) {
  return evaluatePoseAndExpression(
    shot,
    lm,
    blendshapes,
    opts?.exposure ?? DEFAULT_EXPOSURE,
    false,
    {
      toleranceMultiplier: opts?.toleranceMultiplier,
      deviceTiltDeg: opts?.deviceTiltDeg,
      hasTiltSample: opts?.hasTiltSample,
      headPoseEuler: opts?.headPoseEuler,
    }
  );
}

describe('stepDirector', () => {
  describe('Stage 1 forgiving ready gate rolling window', () => {
    it('unlocks after >= 250ms positive span with >= 65% positive ticks even with dropped frames at 5-9 FPS', () => {
      let gate = createReadyGateState(false);

      // 5-8 FPS (~140ms per frame) with 1 dropped detection inside 320ms window
      gate = tickReadyGate(gate, true, 1000);
      expect(gate.unlocked).toBe(false);

      gate = tickReadyGate(gate, false, 1130); // dropped frame (130ms <= 250ms reset gap)
      expect(gate.unlocked).toBe(false);
      expect(gate.progress).toBeGreaterThan(0);

      gate = tickReadyGate(gate, true, 1260); // 2/3 = 66.7% >= 65%, span = 260ms >= 250ms
      expect(gate.unlocked).toBe(true);
      expect(gate.progress).toBe(1);
    });

    it('rejects < 65% positive ticks and resets only when missing continuously > 250ms', () => {
      let gate = createReadyGateState(false);
      gate = tickReadyGate(gate, true, 100);
      gate = tickReadyGate(gate, false, 180);
      gate = tickReadyGate(gate, false, 260);
      gate = tickReadyGate(gate, true, 360); // 2/4 = 50% < 65%
      expect(gate.unlocked).toBe(false);

      // Missing continuously > READY_RESET_GAP_MS resets progress to 0
      gate = tickReadyGate(gate, false, 360 + READY_RESET_GAP_MS + 10);
      expect(gate.unlocked).toBe(false);
      expect(gate.progress).toBe(0);
      expect(gate.samples).toHaveLength(0);
    });

    it('respects READY_WINDOW_MS and ignores leading false samples before first positive', () => {
      let gate = createReadyGateState(false);
      gate = tickReadyGate(gate, false, 0);
      gate = tickReadyGate(gate, false, 100);
      gate = tickReadyGate(gate, true, 200);
      expect(gate.samples).toHaveLength(1);
      gate = tickReadyGate(gate, true, 200 + READY_WINDOW_MS);
      expect(gate.unlocked).toBe(true);
    });

    it('requires a held-over raised hand to lower before unlocking on shot transition', () => {
      let gate = createReadyGateState(false, { requireHandDrop: true });
      gate = tickReadyGate(gate, true, 1000);
      gate = tickReadyGate(gate, true, 1300);
      gate = tickReadyGate(gate, true, 1600);
      expect(gate.unlocked).toBe(false);
      expect(gate.progress).toBe(0);
      expect(gate.samples).toHaveLength(0);
      expect(gate.requireHandDrop).toBe(true);

      // Dropping the hand clears the latch
      gate = tickReadyGate(gate, false, 1700);
      expect(gate.unlocked).toBe(false);
      expect(gate.requireHandDrop).toBe(false);

      // Fresh raise unlocks normally
      gate = tickReadyGate(gate, true, 1900);
      expect(gate.unlocked).toBe(false);
      gate = tickReadyGate(gate, true, 1900 + READY_WINDOW_MS);
      expect(gate.unlocked).toBe(true);
    });

    it('defers ready-gate accumulation until notBeforeMs grace elapses and clears requireHandDrop during grace', () => {
      const startMs = 2000;
      const notBeforeMs = startMs + SHOT_TRANSITION_READY_GRACE_MS;
      let gate = createReadyGateState(false, { requireHandDrop: true, notBeforeMs });

      // Hand still raised during grace — stays locked with zero samples
      gate = tickReadyGate(gate, true, startMs + 200);
      expect(gate.unlocked).toBe(false);
      expect(gate.samples).toHaveLength(0);
      expect(gate.requireHandDrop).toBe(true);

      // Lowering hand during grace clears requireHandDrop while preserving notBeforeMs
      gate = tickReadyGate(gate, false, startMs + 400);
      expect(gate.requireHandDrop).toBe(false);
      expect(gate.notBeforeMs).toBe(notBeforeMs);

      // Raising again still inside grace does not accumulate early
      gate = tickReadyGate(gate, true, notBeforeMs - 100);
      expect(gate.unlocked).toBe(false);
      expect(gate.samples).toHaveLength(0);

      // Once notBeforeMs passes, accumulation starts fresh and unlocks cleanly
      gate = tickReadyGate(gate, true, notBeforeMs);
      expect(gate.unlocked).toBe(false);
      expect(gate.samples).toHaveLength(1);
      gate = tickReadyGate(gate, true, notBeforeMs + READY_WINDOW_MS);
      expect(gate.unlocked).toBe(true);
    });
  });

  describe('Parallel continuous auto-skip & 6-second non-looping speed', () => {
    it('tracks all steps in parallel from Stage 2 entry and skips already-met steps in a single tick', () => {
      const lm = makeWle1AlignedLandmarks();
      const tel = evalFrame(wle1, lm, ALIGNED_SOFT_EDITORIAL, {
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
      });

      let state = createStepDirectorState(wle1, { requireReadyGesture: false });
      expect(state.directorStage).toBe('stage2_steps');

      // Simulate 5-8 FPS ticks from t=0..500ms while user holds the target pose
      // Even if Stage 1 audio was speaking until t=450ms, parallel tracking accumulates!
      let res = tickStepDirector(state, {
        shot: wle1,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 0,
      });
      state = res.state;
      expect(res.audioAction.type).toBe('speak_prompt');
      expect(res.currentStepId).toBe('wle-1-mark');

      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 250,
      });
      state = res.state;
      expect(res.directorStage).toBe('stage2_steps');

      // At t = 500ms (STEP_AUTOSKIP_MET_MS), audio stops -> step 0 completes AND steps 1..5 all auto-skip in ONE tick!
      const tStart = 0;
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_AUTOSKIP_MET_MS,
      });

      expect(res.directorStage).toBe('stage2_steps');
      expect(res.stepStatuses[0].status).toBe('completed');
      // torso_orientation (index 1) and expression_lock (index 5) are never parallel auto-skipped
      expect(res.stepStatuses[1].status).toBe('active');
      expect(res.stepStatuses[2].status).toBe('pending');
      expect(res.stepStatuses[3].status).toBe('pending');
      expect(res.stepStatuses[4].status).toBe('pending');
      expect(res.stepStatuses[5].status).toBe('pending');
      expect(res.audioAction).toEqual({
        type: 'speak_affirmation_and_prompt',
        clips: ['Good.', wle1.steps![1].prompts[0]],
        gapMs: STEP_SEQUENCE_GAP_MS,
        completedStepId: 'wle-1-mark',
        nextStepId: 'wle-1-base',
        tryIndex: 1,
      });
      // Total elapsed well under 6s (500ms here)
      expect(STEP_AUTOSKIP_MET_MS - tStart).toBeLessThan(6000);
    });

    it('confirms an already-satisfied step in 500-650ms even while isAudioSpeaking stays true, while gating attempt-failure timers on !isAudioSpeaking + 900ms', () => {
      const lm = makeWle1AlignedLandmarks();
      const alignedTel = evalFrame(wle1, lm, ALIGNED_SOFT_EDITORIAL, {
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
      });

      // Case A: Already-aligned pose confirms cleanly at 650ms even while 3.5s audio is still speaking
      const alignedState = createStepDirectorState(wle1, { requireReadyGesture: false });
      let res = tickStepDirector(alignedState, {
        shot: wle1,
        telemetry: alignedTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 0,
      });
      expect(res.directorStage).toBe('stage2_steps');

      res = tickStepDirector(res.state, {
        shot: wle1,
        telemetry: alignedTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS,
      });
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.stepStatuses[0].status).toBe('completed');
      expect(res.stepStatuses[1].status).toBe('active');

      // Case B: Unsatisfied pose still does NOT advance try or soft-accept while isAudioSpeaking is true,
      // and strictly waits for !isAudioSpeaking + 900ms settle + 2800ms attempt window.
      const badLm = makeWle1AlignedLandmarks({
        14: { x: 0.38, y: 0.54, z: -0.02, visibility: 0.95 },
        16: { x: 0.37, y: 0.73, z: -0.02, visibility: 0.95 },
      });
      const badTel = evalFrame(wle1, badLm, ALIGNED_SOFT_EDITORIAL, {
        headPoseEuler: { yawDeg: 8, pitchDeg: 3, rollDeg: -2 },
      });
      const handsOnlyShot: ShotDirective = {
        ...wle1,
        steps: [wle1.steps![3]],
      };
      let failState = createStepDirectorState(handsOnlyShot, { requireReadyGesture: false });
      let failRes = tickStepDirector(failState, {
        shot: handsOnlyShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 0,
      });
      failState = failRes.state;

      // Audio stays speaking for 4,000ms (> 900 + 2800ms) -> still Try 1!
      failRes = tickStepDirector(failState, {
        shot: handsOnlyShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 4000,
      });
      expect(failRes.currentStepTry).toBe(1);

      // Audio stops at 4000ms -> 900ms settle + 2800ms attempt = 7700ms
      failRes = tickStepDirector(failRes.state, {
        shot: handsOnlyShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 4000,
      });
      expect(failRes.currentStepTry).toBe(1);

      failRes = tickStepDirector(failRes.state, {
        shot: handsOnlyShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 4000 + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS - 1,
      });
      expect(failRes.currentStepTry).toBe(1);

      failRes = tickStepDirector(failRes.state, {
        shot: handsOnlyShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 4000 + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS,
      });
      expect(failRes.currentStepTry).toBe(2);
    });
  });

  describe('Settle grace, confirmation window, 3 tries, progressive tolerance & soft-accept', () => {
    it('waits !isAudioSpeaking + 900ms settle grace before starting 2,800ms attempt windows, never repeats prompts, and soft-accepts on Try 3', () => {
      // Misaligned right elbow (straight arm ~ 170 deg vs target 58 deg)
      const badLm = makeWle1AlignedLandmarks({
        14: { x: 0.38, y: 0.54, z: -0.02, visibility: 0.95 },
        16: { x: 0.37, y: 0.73, z: -0.02, visibility: 0.95 },
      });

      let state = createStepDirectorState(wle1, { requireReadyGesture: false });
      const headPose = { yawDeg: 8, pitchDeg: 3, rollDeg: -2 };
      const goodLm = makeWle1AlignedLandmarks();

      // First complete Mark & Frame, Base Turn, Shoulders, so we reach Hands & Arms cleanly
      // Actually use badLm with aligned shoulders/head/expression and walk through steps 0..2 first:
      const prepTel = evalFrame(wle1, badLm, ALIGNED_SOFT_EDITORIAL, { headPoseEuler: headPose });
      let res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      state = res.state;
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 650,
      });
      state = res.state;

      // Should land on wle-1-base (torso_orientation is never auto-skipped)
      expect(res.currentStepId).toBe('wle-1-base');
      expect(res.currentStepTry).toBe(1);
      expect(res.audioAction).toEqual({
        type: 'speak_affirmation_and_prompt',
        clips: ['Good.', wle1.steps![1].prompts[0]],
        gapMs: STEP_SEQUENCE_GAP_MS,
        completedStepId: 'wle-1-mark',
        nextStepId: 'wle-1-base',
        tryIndex: 1,
      });

      // Confirm wle-1-base (torso_orientation) with a 2-tick 650ms window -> shoulders (step 2) auto-skips to wle-1-hands!
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 700,
      });
      state = res.state;
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 1350,
      });
      state = res.state;
      expect(res.currentStepId).toBe('wle-1-hands');
      expect(res.currentStepTry).toBe(1);

      // Audio speaks until t = 1650ms
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 1600,
      });
      state = res.state;
      expect(res.currentStepTry).toBe(1);

      // Audio stops at t = 1650ms -> settle grace until 1650 + 900 = 2550ms
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 1650,
      });
      state = res.state;

      // Just before settle + attempt window expires (1650 + 900 + 2800 - 10 = 5340) -> still Try 1
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 1650 + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS - 10,
      });
      state = res.state;
      expect(res.currentStepTry).toBe(1);

      // At t = 5350 -> advances silently to Try 2 (within 6000ms prompt repeat cooldown)
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 1650 + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS,
      });
      state = res.state;
      expect(res.currentStepTry).toBe(2);
      expect(res.audioAction.type).toBe('none');

      // Advance Try 2 -> Try 3 (note: move slightly at t=7000 so long-stillness does not fire)
      const movedBadLm = makeWle1AlignedLandmarks({
        14: { x: 0.38, y: 0.54, z: -0.02, visibility: 0.95 },
        16: { x: 0.35, y: 0.72, z: -0.02, visibility: 0.95 },
      });
      const movedTel = evalFrame(wle1, movedBadLm, ALIGNED_SOFT_EDITORIAL, { headPoseEuler: headPose });
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: movedTel,
        rawLandmarks: movedBadLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 5350 + 1600,
      });
      state = res.state;

      const try3At = 5350 + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS;
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: try3At,
      });
      state = res.state;
      expect(res.currentStepTry).toBe(3);
      // After >= 6000ms with no compliance motion, repeats the canonical first-spoken prompt once
      expect(res.audioAction).toEqual({
        type: 'speak_prompt',
        clips: [wle1.steps![3].prompts[0]],
        stepId: 'wle-1-hands',
        tryIndex: 3,
      });

      // Ensure all 3 spoken prompts are distinct
      expect(new Set(wle1.steps![3].prompts).size).toBe(3);

      // User moves mid-Try 3 (so long-stillness does not trigger) before Try 3 window expires
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: movedTel,
        rawLandmarks: movedBadLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: try3At + 1800,
      });
      state = res.state;

      // Expire Try 3 on hanging hand_anchor -> F-12 holds step active on Try 3 instead of soft-accepting
      const softAt = try3At + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS;
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: prepTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: softAt,
      });
      expect(res.softAcceptedStepIds).not.toContain('wle-1-hands');
      expect(res.currentStepId).toBe('wle-1-hands');
      expect(res.currentStepTry).toBe(3);
      expect(goodLm.length).toBe(33);
    });

    it('enforces >= 70% pass ratio on confirmation rolling window and supports progressive 1.75x tolerance on Try 3', () => {
      // Create a custom 1-step joint_target shot so we can isolate confirmation window & 1.75x tolerance
      const singleStepShot: ShotDirective = {
        ...wle1,
        id: 'test-tol',
        jointTargets: [
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 10,
            weight: 1,
            cueTooLow: 'Lower left',
            cueTooHigh: 'Lower right',
          },
        ],
        steps: [
          {
            id: 'test-shoulders',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: ['Prompt 1', 'Prompt 2', 'Prompt 3'],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
        ],
      };

      const lm = makeWle1AlignedLandmarks();
      const passTel = evalFrame(singleStepShot, lm, ALIGNED_SOFT_EDITORIAL);
      // Force shoulderTilt to 14 deg -> fails 1.0x (tol 10 -> score 52 < 76), fails 1.35x (tol 13.5 -> score 71 < 76), PASSES 1.75x (tol 17.5 -> score 86 >= 76)!
      const makeTelWithDeg = (deg: number) => ({
        ...passTel,
        joints: [
          {
            id: 'shoulderTilt' as const,
            label: 'Shoulders',
            score: 50,
            measuredDeg: deg,
            targetDeg: 0,
            aligned: false,
            visible: true,
            cue: 'Lower right',
          },
        ],
      });

      // Verify < 70% ratio does not confirm on Try 1
      let state = createStepDirectorState(singleStepShot, { requireReadyGesture: false });
      const goodTel = makeTelWithDeg(2);
      const badTel = makeTelWithDeg(14);
      let res = tickStepDirector(state, {
        shot: singleStepShot,
        telemetry: goodTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 200,
      });
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 400,
      });
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: goodTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS,
      });
      // 2/4 = 50% < 70% -> still active!
      expect(res.directorStage).toBe('stage2_steps');

      // Now advance with badTel (14 deg) across Try 1 -> Try 2 -> Try 3
      state = createStepDirectorState(singleStepShot, { requireReadyGesture: false });
      res = tickStepDirector(state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      // Advance to Try 2
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS,
      });
      expect(res.currentStepTry).toBe(2);

      // Advance to Try 3 (with slight landmark shift so stillness doesn't fire)
      const lmShifted = makeWle1AlignedLandmarks({ 11: { x: 0.63, y: 0.38, z: 0.06, visibility: 0.98 } });
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: lmShifted,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 7400,
      });
      expect(res.currentStepTry).toBe(3);

      // On Try 3 (1.75x tolerance), 14 deg PASSES! Confirm after 650ms hold
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: lmShifted,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 7400 + STEP_CONFIRM_WINDOW_MS,
      });
      expect(res.directorStage).toBe('stage2_locked');
      expect(res.stepStatuses[0].status).toBe('completed');
      expect(res.emittedTelemetry[0].tries).toBe(3);
    });
  });

  describe('Compliance-motion confirmation & long-stillness auto-accept', () => {
    it('confirms Try 2 via directional delta >= 6 deg toward targetDeg + 1.0s stillness', () => {
      const singleStepShot: ShotDirective = {
        ...wle1,
        id: 'test-compliance',
        jointTargets: [
          {
            id: 'rightElbow',
            label: 'Right Arm',
            targetDeg: 58,
            toleranceDeg: 10,
            weight: 1,
            cueTooLow: 'Open elbow',
            cueTooHigh: 'Bend elbow',
          },
        ],
        steps: [
          {
            id: 'comp-arm',
            category: 'hands_arms',
            label: 'Right Arm',
            prompts: ['P1', 'P2', 'P3'],
            microAffirmation: 'Lovely.',
            condition: { kind: 'joint_target', jointIds: ['rightElbow'] },
          },
        ],
      };

      const lm = makeWle1AlignedLandmarks();
      const baseTel = evalFrame(singleStepShot, lm, ALIGNED_SOFT_EDITORIAL);
      const makeArmTel = (deg: number) => ({
        ...baseTel,
        joints: [
          {
            id: 'rightElbow' as const,
            label: 'Right Arm',
            score: 30,
            measuredDeg: deg,
            targetDeg: 58,
            aligned: false,
            visible: true,
            cue: 'Bend elbow',
          },
        ],
      });

      const state = createStepDirectorState(singleStepShot, { requireReadyGesture: false });
      // Enter Try 1 at 120 deg
      let res = tickStepDirector(state, {
        shot: singleStepShot,
        telemetry: makeArmTel(120),
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      // Advance to Try 2 at t=3700 (still at 120 deg)
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: makeArmTel(120),
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3700,
      });
      expect(res.currentStepTry).toBe(2);

      // Tick on Try 2 records initial angle 120 deg
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: makeArmTel(120),
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3800,
      });

      // User bends elbow 10 deg toward 58 (120 -> 110, still outside 1.35x tolerance!), then holds still for 1.0s
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: makeArmTel(110),
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 4000,
      });
      expect(res.directorStage).toBe('stage2_steps');

      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: makeArmTel(109),
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 4500,
      });
      expect(res.directorStage).toBe('stage2_steps');

      // At t=5500 (1000ms stillness hold starting from 4500 at 109 deg), compliance-motion confirms!
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: makeArmTel(109),
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 5500,
      });
      expect(res.directorStage).toBe('stage2_locked');
      expect(res.stepStatuses[0].status).toBe('completed');
      expect(res.emittedTelemetry[0].outcome).toBe('completed');
    });

    it('soft-accepts via long-stillness (3,500ms) during Try 2-3 even across active audio prompts when no hard blocker is active', () => {
      const exprShot: ShotDirective = {
        ...wle1,
        id: 'test-stillness',
        requireSkeletonLock: false,
        requireExpressionLock: true,
        steps: [
          {
            id: 'expr-only',
            category: 'breath_expression',
            label: 'Breath & Gaze',
            prompts: ['P1', 'P2', 'P3'],
            microAffirmation: 'Perfect.',
            condition: { kind: 'expression_lock' },
          },
        ],
      };

      const lm = makeWle1AlignedLandmarks();
      const poorExprTel = evalFrame(exprShot, lm, POOR_SMILE);

      const state = createStepDirectorState(exprShot, { requireReadyGesture: false });
      let res = tickStepDirector(state, {
        shot: exprShot,
        telemetry: poorExprTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      // Advance to Try 2 at 3700ms
      res = tickStepDirector(res.state, {
        shot: exprShot,
        telemetry: poorExprTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3700,
      });
      expect(res.currentStepTry).toBe(2);

      // Hold completely still with tiny micro-jitter (< 0.015) across 3500ms while Try 2 audio is speaking for 2000ms
      const slightlyMovedLm = makeWle1AlignedLandmarks({
        0: { x: 0.503, y: 0.242, z: -0.05, visibility: 0.98 },
      });
      res = tickStepDirector(res.state, {
        shot: exprShot,
        telemetry: poorExprTel,
        rawLandmarks: slightlyMovedLm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: true,
        requireReadyGesture: false,
        nowMs: 3700 + 2000,
      });
      expect(res.directorStage).toBe('stage2_steps');

      expect(LONG_STILLNESS_AUTO_ACCEPT_MS).toBe(3_500);
      res = tickStepDirector(res.state, {
        shot: exprShot,
        telemetry: poorExprTel,
        rawLandmarks: slightlyMovedLm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3700 + LONG_STILLNESS_AUTO_ACCEPT_MS,
      });
      // F-02: long-stillness never soft-accepts expression_lock
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.stepStatuses[0].status).toBe('active');
      expect(res.softAcceptedStepIds).toEqual([]);
    });

    it('try3 timeout does not soft-accept expression_lock when face is not visible', () => {
      const lm = makeWle1AlignedLandmarks();
      const exprShot: ShotDirective = {
        ...wle1,
        steps: [
          {
            id: 'expr-only',
            category: 'breath_expression',
            label: 'Smile',
            prompts: ['Soft smile.', 'Relax cheeks.', 'Tiny smile.'],
            microAffirmation: 'Lovely.',
            condition: { kind: 'expression_lock' },
          },
        ],
      };
      const noFaceTel = evalFrame(exprShot, lm, null);
      let state = createStepDirectorState(exprShot, { requireReadyGesture: false });
      let res = tickStepDirector(state, {
        shot: exprShot,
        telemetry: noFaceTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      state = res.state;
      // Advance Try 1 -> Try 2 -> Try 3 -> try3 timeout
      res = tickStepDirector(state, {
        shot: exprShot,
        telemetry: noFaceTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3700,
      });
      res = tickStepDirector(res.state, {
        shot: exprShot,
        telemetry: noFaceTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 7400,
      });
      res = tickStepDirector(res.state, {
        shot: exprShot,
        telemetry: noFaceTel,
        rawLandmarks: lm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 11_100,
      });
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.currentStepTry).toBe(3);
      expect(res.stepStatuses[0].status).toBe('active');
      expect(res.softAcceptedStepIds).toEqual([]);
    });

    it('try escalation stays silent while compliance motion is detected or within 6000ms and repeats canonical first prompt at most once', () => {
      const badLm = makeWle1AlignedLandmarks({
        14: { x: 0.38, y: 0.54, z: -0.02, visibility: 0.95 },
        16: { x: 0.37, y: 0.73, z: -0.02, visibility: 0.95 },
      });
      const headPose = { yawDeg: 8, pitchDeg: 3, rollDeg: -2 };
      const badTel = evalFrame(wle1, badLm, ALIGNED_SOFT_EDITORIAL, { headPoseEuler: headPose });
      const singleStepShot: ShotDirective = {
        ...wle1,
        steps: [wle1.steps![3]],
      };
      let res = tickStepDirector(createStepDirectorState(singleStepShot, { requireReadyGesture: false }), {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      // Try 1 -> Try 2 at 3700ms (< 6000ms since prompt at 0ms) -> silent
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3700,
      });
      expect(res.currentStepTry).toBe(2);
      expect(res.audioAction.type).toBe('none');

      // Try 2 -> Try 3 at 7400ms (>= 6000ms, no compliance motion) -> repeats canonical prompt[0]
      res = tickStepDirector(res.state, {
        shot: singleStepShot,
        telemetry: badTel,
        rawLandmarks: badLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: headPose,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 7400,
      });
      expect(res.currentStepTry).toBe(3);
      expect(res.audioAction).toEqual({
        type: 'speak_prompt',
        clips: [wle1.steps![3].prompts[0]],
        stepId: wle1.steps![3].id,
        tryIndex: 3,
      });
    });
  });

  describe('Completed-step 1.5x hold envelope, hard-blocker precedence & soft-accept immunity', () => {
    it('does not regress completed step within 1.5x envelope, regresses only after 800ms > 1.5x violation, and never regresses soft_accepted without hard blocker', () => {
      const twoStepShot: ShotDirective = {
        ...wle1,
        id: 'test-hold',
        jointTargets: [
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 10,
            weight: 1,
            cueTooLow: 'Drop left',
            cueTooHigh: 'Drop right',
          },
        ],
        steps: [
          {
            id: 'step-shoulders',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: ['S1', 'S2', 'S3'],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
          {
            id: 'step-expr',
            category: 'breath_expression',
            label: 'Breath & Gaze',
            prompts: ['E1', 'E2', 'E3'],
            microAffirmation: 'Perfect.',
            condition: { kind: 'expression_lock' },
          },
        ],
      };

      const lm = makeWle1AlignedLandmarks();
      const baseTel = evalFrame(twoStepShot, lm, POOR_SMILE);
      const makeShoulderTel = (deg: number) => ({
        ...baseTel,
        joints: [
          {
            id: 'shoulderTilt' as const,
            label: 'Shoulders',
            score: Math.abs(deg) <= 10 ? 95 : 50,
            measuredDeg: deg,
            targetDeg: 0,
            aligned: Math.abs(deg) <= 10,
            visible: true,
            cue: Math.abs(deg) <= 10 ? null : 'Drop right',
          },
        ],
      });

      // Complete step 0 (shoulders = 0 deg)
      const state = createStepDirectorState(twoStepShot, { requireReadyGesture: false });
      let res = tickStepDirector(state, {
        shot: twoStepShot,
        telemetry: makeShoulderTel(0),
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: makeShoulderTel(0),
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 650,
      });
      expect(res.currentStepId).toBe('step-expr');
      expect(res.stepStatuses[0].status).toBe('completed');

      // Drift to 11 deg: fails 1.0x (10 deg), PASSES 1.5x (15 deg -> score 81 >= 76)! Must NOT regress even after 2000ms
      const within15xTel = makeShoulderTel(11);
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: within15xTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 2650,
      });
      expect(res.currentStepId).toBe('step-expr');
      expect(COMPLETED_HOLD_TOLERANCE_MULTIPLIER).toBe(1.5);

      // Violate 1.5x (22 deg) for 2400ms (< 2500ms ANCHOR_REGRESSION_DEBOUNCE_MS while expr is active) -> still does NOT regress
      const outside15xTel = makeShoulderTel(22);
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: outside15xTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3000,
      });
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: outside15xTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3000 + ANCHOR_REGRESSION_DEBOUNCE_MS - 100,
      });
      expect(res.currentStepId).toBe('step-expr');
      expect(REGRESSION_DEBOUNCE_MS).toBe(800);

      // Continue violating 1.5x at 3000 + ANCHOR_REGRESSION_DEBOUNCE_MS (5500ms, also >= 4s expr guard) -> REGRESSES to step-shoulders!
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: outside15xTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 3000 + ANCHOR_REGRESSION_DEBOUNCE_MS,
      });
      expect(res.currentStepId).toBe('step-shoulders');
      expect(res.stepStatuses[0].status).toBe('active');
      // F-12: Re-entering a regressed step always re-uses its canonical first-spoken prompt ('S1')
      if (res.audioAction.type === 'speak_prompt') {
        expect(res.audioAction.clips[0]).toBe('S1');
      }

      // Now soft-accept step-shoulders via clicker and complete/soft-accept step-expr
      const clicked1 = acceptCurrentStepByClicker(res.state, 4000);
      expect(clicked1.state.softAcceptedStepIds).toContain('step-shoulders');
      const clicked2 = acceptCurrentStepByClicker(clicked1.state, 4100);
      expect(clicked2.state.directorStage).toBe('stage2_locked');

      // Extreme shoulder violation (22 deg) must NOT regress soft_accepted step without hard blocker
      res = tickStepDirector(clicked2.state, {
        shot: twoStepShot,
        telemetry: outside15xTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 6000,
      });
      expect(res.directorStage).toBe('stage2_locked');

      // Hard blocker (framingIssue) blips shorter than ANCHOR_REGRESSION_DEBOUNCE_MS do NOT regress stage2_locked
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: { ...outside15xTel, framingIssue: 'Take one small step to your left' },
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 6500,
      });
      expect(res.directorStage).toBe('stage2_locked');
      expect(res.audioAction.type).toBe('none');

      // Sustained framingIssue >= ANCHOR_REGRESSION_DEBOUNCE_MS (2500ms) DOES regress out of stage2_locked!
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: { ...outside15xTel, framingIssue: 'Take one small step to your left' },
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 6500 + ANCHOR_REGRESSION_DEBOUNCE_MS,
      });
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.activeCue).toBe('Take one small step to your left');
    });

    it('gives activeCue strict precedence to hard blockers and active-step limb occlusion over step prompts', () => {
      // Missing left arm on frontal wle-3 -> occludedCue must surface on hands_arms step
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const missingLeftArmLm = makeWle1AlignedLandmarks({
        13: { x: 0.99, y: 0.55, z: 0, visibility: 0.1 },
        15: { x: 0.99, y: 0.72, z: 0, visibility: 0.1 },
      });
      const tel = evalFrame(wle3, missingLeftArmLm, ALIGNED_SOFT_EDITORIAL);
      const handsStep = wle3.steps!.find((s) => s.category === 'hands_arms')!;
      const singleHandsShot: ShotDirective = {
        ...wle3,
        steps: [handsStep],
      };

      const state = createStepDirectorState(singleHandsShot, { requireReadyGesture: false });
      const res = tickStepDirector(state, {
        shot: singleHandsShot,
        telemetry: tel,
        rawLandmarks: missingLeftArmLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      expect(res.activeCue).toBe('Step back slightly so your left arm is in view');

      // Hard blocker (pitchDark) takes top priority
      const darkRes = tickStepDirector(res.state, {
        shot: singleHandsShot,
        telemetry: { ...tel, exposureStatus: 'low-light', ambientLuminance: 18 },
        rawLandmarks: missingLeftArmLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 100,
      });
      expect(darkRes.activeCue).toBe('Too dark — move closer to a window or turn on a light');
    });
  });

  describe('Detail-free mode, clicker override & telemetry buffer', () => {
    it('enters detail_free when steps.length === 0 and triggers capture on clicker', () => {
      const state = createStepDirectorState(bes3, { requireReadyGesture: true });
      expect(state.directorStage).toBe('detail_free');

      const tel = evalFrame(bes3, null, null);
      const tickRes = tickStepDirector(state, {
        shot: bes3,
        telemetry: tel,
        rawLandmarks: null,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        nowMs: 100,
      });
      expect(tickRes.directorStage).toBe('detail_free');
      expect(tickRes.isReadyForShot).toBe(true);

      const clickRes = acceptCurrentStepByClicker(tickRes.state, 200);
      expect(clickRes.shouldTriggerCapture).toBe(true);
    });

    it('clicker unlocks Stage 1, soft-accepts active step with clicker_override, and triggers capture on final step', () => {
      let state = createStepDirectorState(wle1, { requireReadyGesture: true });
      expect(state.directorStage).toBe('stage1_opening');

      // Clicker in Stage 1 -> unlocks to Stage 2 step 0
      const unlockRes = acceptCurrentStepByClicker(state, 100);
      expect(unlockRes.shouldTriggerCapture).toBe(false);
      expect(unlockRes.state.directorStage).toBe('stage2_steps');
      expect(unlockRes.state.currentStepIndex).toBe(0);
      expect(unlockRes.audioAction.type).toBe('speak_prompt');
      state = unlockRes.state;

      // Clicker through steps 0..4 -> advances without capture
      for (let i = 0; i < wle1.steps!.length - 1; i += 1) {
        const stepClick = acceptCurrentStepByClicker(state, 200 + i * 100);
        expect(stepClick.shouldTriggerCapture).toBe(false);
        expect(stepClick.emittedTelemetry[0]).toMatchObject({
          outcome: 'clicker_accepted',
          softAcceptReason: 'clicker_override',
        });
        state = stepClick.state;
      }

      // Final step click -> soft-accepts final step AND requests capture
      const finalClick = acceptCurrentStepByClicker(state, 1000);
      expect(finalClick.shouldTriggerCapture).toBe(true);
      expect(finalClick.state.directorStage).toBe('stage2_locked');
      expect(finalClick.emittedTelemetry[0].softAcceptReason).toBe('clicker_override');
    });

    it('caps step telemetry buffer at STEP_TELEMETRY_BUFFER_MAX = 100', () => {
      let buf: StepTelemetryRecord[] = [];
      for (let i = 0; i < 120; i += 1) {
        buf = appendStepTelemetryRecord(buf, {
          shotId: 'wle-1',
          stepId: `step-${i}`,
          stepCategory: 'mark_frame',
          outcome: 'completed',
          tries: 1,
          durationMs: 500,
          softAcceptReason: null,
          mirroredAccepted: false,
          abstainedJoints: [],
          hadHardBlocker: false,
        });
      }
      expect(buf).toHaveLength(STEP_TELEMETRY_BUFFER_MAX);
      expect(buf[0].stepId).toBe('step-20');
      expect(buf[99].stepId).toBe('step-119');
    });

    it('integrates isReadyGestureRaised in Stage 1 -> Stage 2 transition', () => {
      const raisedLm = makeWle1AlignedLandmarks({
        16: { x: 0.44, y: 0.12, z: -0.05, visibility: 0.9 },
      });
      expect(isReadyGestureRaised(raisedLm)).toBe(true);
      const tel = evalFrame(wle1, raisedLm, ALIGNED_SOFT_EDITORIAL);

      const state = createStepDirectorState(wle1, { requireReadyGesture: true });
      let res = tickStepDirector(state, {
        shot: wle1,
        telemetry: tel,
        rawLandmarks: raisedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: true,
        isAudioSpeaking: false,
        requireReadyGesture: true,
        nowMs: 0,
      });
      expect(res.directorStage).toBe('stage1_opening');

      res = tickStepDirector(res.state, {
        shot: wle1,
        telemetry: tel,
        rawLandmarks: raisedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: true,
        isAudioSpeaking: false,
        requireReadyGesture: true,
        nowMs: 260,
      });
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.isReadyForShot).toBe(true);
      expect(res.audioAction.type).toBe('speak_prompt');
    });

    it('Stage 2 advances pose steps while tiltAdvisory is set and tiltIssue is null, and Stage 1 still unlocks with tiltIssue set', () => {
      const alignedLm = makeWle1AlignedLandmarks();
      const raisedLm = makeWle1AlignedLandmarks({
        15: { x: 0.65, y: 0.12, visibility: 0.99 },
        13: { x: 0.66, y: 0.28, visibility: 0.99 },
      });
      const stage1Tel = {
        ...evalFrame(wle1, raisedLm, ALIGNED_SOFT_EDITORIAL),
        tiltIssue: 'Tilt phone slightly down to level',
        tiltAdvisory: 'Tilt phone slightly down to level',
      };

      // Stage 1 still unlocks on ready gesture even when tiltIssue is set
      const state = createStepDirectorState(wle1, { requireReadyGesture: true });
      let res = tickStepDirector(state, {
        shot: wle1,
        telemetry: stage1Tel,
        rawLandmarks: raisedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: true,
        isAudioSpeaking: false,
        requireReadyGesture: true,
        nowMs: 0,
      });
      expect(res.directorStage).toBe('stage1_opening');
      res = tickStepDirector(res.state, {
        shot: wle1,
        telemetry: stage1Tel,
        rawLandmarks: raisedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: true,
        isAudioSpeaking: false,
        requireReadyGesture: true,
        nowMs: 260,
      });
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.isReadyForShot).toBe(true);

      // In Stage 2, advisory-only tilt (tiltIssue = null) does not block step progression or lock
      const stage2Tel = {
        ...evalFrame(wle1, alignedLm, ALIGNED_SOFT_EDITORIAL),
        tiltIssue: null,
        tiltAdvisory: 'Tilt phone slightly down to level',
      };
      let t = 400;
      for (let i = 0; i < 40 && res.directorStage !== 'stage2_locked'; i++) {
        res = tickStepDirector(res.state, {
          shot: wle1,
          telemetry: stage2Tel,
          rawLandmarks: alignedLm,
          faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: t,
        });
        expect(res.activeCueKey?.startsWith('tilt:') ?? false).toBe(false);
        t += 600;
      }
      expect(res.directorStage).toBe('stage2_locked');
    });

    it('orientationMismatch is a hard blocker with key framing:orientation and does not advance steps', () => {
      const alignedLm = makeWle1AlignedLandmarks();
      const mismatchTel = {
        ...evalFrame(wle1, alignedLm, ALIGNED_SOFT_EDITORIAL),
        orientationMismatch: true,
        postureSuspended: true,
        expressionSuspended: true,
        overallScore: 0,
      };
      const state = createStepDirectorState(wle1, { requireReadyGesture: false });
      const res1 = tickStepDirector(state, {
        shot: wle1,
        telemetry: mismatchTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      expect(res1.activeCueKey).toBe('framing:orientation');
      expect(res1.currentStepIndex).toBe(0);

      const res2 = tickStepDirector(res1.state, {
        shot: wle1,
        telemetry: mismatchTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS + 1000,
      });
      expect(res2.activeCueKey).toBe('framing:orientation');
      expect(res2.currentStepIndex).toBe(0);
      expect(res2.directorStage).toBe('stage2_steps');
    });

    it('orientationMismatch pauses attempt timers (no soft-accept while landscape) (F-13)', () => {
      const alignedLm = makeWle1AlignedLandmarks();
      const hangingRightArm = makeWle1AlignedLandmarks({
        14: { x: 0.36, y: 0.54, z: -0.04, visibility: 0.95 },
        16: { x: 0.37, y: 0.72, z: -0.04, visibility: 0.95 },
      });
      const mismatchTel = {
        ...evalFrame(wle1, hangingRightArm, ALIGNED_SOFT_EDITORIAL),
        orientationMismatch: true,
        postureSuspended: true,
        expressionSuspended: true,
        overallScore: 0,
      };
      const jointShot: ShotDirective = {
        ...wle1,
        id: 'test-orient-pause',
        steps: [
          {
            id: 'step-shoulders',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: ['S1', 'S2', 'S3'],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
        ],
      };
      const state = createStepDirectorState(jointShot, { requireReadyGesture: false });
      let res = tickStepDirector(state, {
        shot: jointShot,
        telemetry: evalFrame(jointShot, alignedLm, ALIGNED_SOFT_EDITORIAL),
        rawLandmarks: alignedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      for (let t = 500; t <= 20_000; t += 1000) {
        res = tickStepDirector(res.state, {
          shot: jointShot,
          telemetry: mismatchTel,
          rawLandmarks: hangingRightArm,
          faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: t,
        });
      }
      expect(res.state.steps[0].status).toBe('active');
      expect(res.softAcceptedStepIds).toEqual([]);
      expect(res.state.steps[0].tryIndex).toBe(1);
    });

    it('turnedBackwards is a hard blocker with cue Turn to face the camera and pauses attempt timers (F-13)', () => {
      const fsp1 = SAMPLE_SHOOT_PACKS[2].shots[0];
      const alignedLm = makeWle1AlignedLandmarks();
      const turnedTel = {
        ...evalFrame(fsp1, alignedLm, null),
        turnedBackwards: true,
        framingIssue: null,
        isFaceVisible: false,
        expressionSuspended: true,
      };
      const state = createStepDirectorState(fsp1, { requireReadyGesture: false });
      let res = tickStepDirector(state, {
        shot: fsp1,
        telemetry: turnedTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: null,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      expect(res.activeCueKey).toBe('framing:face-camera');
      expect(res.activeCue).toBe('Turn to face the camera');

      const seenClips: string[] = [];
      for (let t = 500; t <= 5500; t += 500) {
        res = tickStepDirector(res.state, {
          shot: fsp1,
          telemetry: turnedTel,
          rawLandmarks: alignedLm,
          faceBlendshapes: null,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: t,
        });
        expect(res.activeCueKey).toBe('framing:face-camera');
        expect(res.activeCue).toBe('Turn to face the camera');
        if (res.audioAction.type !== 'none') {
          seenClips.push(...res.audioAction.clips);
        }
      }
      expect(
        seenClips.some((c) =>
          c.includes('Center your chest and head in the frame with clean space above your hair.')
        )
      ).toBe(false);
      expect(res.state.steps[0].tryIndex).toBe(1);
    });
  });

  describe('F-12 hand_anchor soft-accept guard, Perfect. reservation, and canonical retry wording', () => {
    const wle1HandsStep = wle1.steps!.find((s) => s.id === 'wle-1-hands')!;
    const handsOnlyShot: ShotDirective = {
      ...wle1,
      id: 'test-wle1-hands-only',
      requireExpressionLock: false,
      steps: [wle1HandsStep],
    };

    const makeHangingHandsLm = () =>
      makeWle1AlignedLandmarks({
        13: { x: 0.63, y: 0.55, z: 0.05, visibility: 0.95 },
        15: { x: 0.62, y: 0.72, z: 0.05, visibility: 0.95 },
        14: { x: 0.37, y: 0.55, z: -0.05, visibility: 0.95 },
        16: { x: 0.38, y: 0.72, z: -0.05, visibility: 0.95 },
      });

    it('hand_anchor step is NOT long-stillness soft-accepted while arms hang at sides', () => {
      const lm = makeHangingHandsLm();
      const tel = evalFrame(handsOnlyShot, lm, ALIGNED_SOFT_EDITORIAL);
      const state = createStepDirectorState(handsOnlyShot, { requireReadyGesture: false });

      let res = tickStepDirector(state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });

      // Advance to try 2
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100,
      });
      expect(res.currentStepTry).toBe(2);

      // Hold still past LONG_STILLNESS_AUTO_ACCEPT_MS + 1000
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs:
          STEP_AUDIO_SETTLE_GRACE_MS +
          STEP_ATTEMPT_WINDOW_MS +
          100 +
          LONG_STILLNESS_AUTO_ACCEPT_MS +
          1000,
      });
      expect(res.state.steps[0].status).toBe('active');
      expect(res.softAcceptedStepIds).not.toContain('wle-1-hands');
    });

    it('hand_anchor step is NOT try3 soft-accepted without an attempt; canonical prompt is re-spoken', () => {
      const lm = makeHangingHandsLm();
      const tel = evalFrame(handsOnlyShot, lm, ALIGNED_SOFT_EDITORIAL);
      const state = createStepDirectorState(handsOnlyShot, { requireReadyGesture: false });

      let t = 0;
      let res = tickStepDirector(state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      // Advance try 1 -> 2
      t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.currentStepTry).toBe(2);
      // Advance try 2 -> 3
      t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.currentStepTry).toBe(3);

      // Advance past try 3 expiry (also ensure >= 6000ms since last prompt)
      t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 2500;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: tel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.state.steps[0].status).toBe('active');
      expect(res.currentStepTry).toBe(3);
      expect(res.softAcceptedStepIds).not.toContain('wle-1-hands');
      expect(res.audioAction).toEqual({
        type: 'speak_prompt',
        clips: [wle1HandsStep.prompts[0]],
        stepId: 'wle-1-hands',
        tryIndex: 3,
      });
    });

    it('hand_anchor IS soft-accepted on try3 once the hand moved toward the collarbone (compliance progress + wrist above elbow)', () => {
      const hangingLm = makeHangingHandsLm();
      const hangingTel = evalFrame(handsOnlyShot, hangingLm, ALIGNED_SOFT_EDITORIAL);
      // Raised toward collarbone (wrist above elbow: y=0.45 < elbow.y=0.55) but still outside strict 1x anchor tolerance
      const movingUpLm = makeWle1AlignedLandmarks({
        14: { x: 0.3, y: 0.56, z: -0.05, visibility: 0.95 },
        16: { x: 0.25, y: 0.45, z: -0.05, visibility: 0.95 },
      });
      const movingUpTel = evalFrame(handsOnlyShot, movingUpLm, ALIGNED_SOFT_EDITORIAL);

      const state = createStepDirectorState(handsOnlyShot, { requireReadyGesture: false });
      let t = 0;
      let res = tickStepDirector(state, {
        shot: handsOnlyShot,
        telemetry: hangingTel,
        rawLandmarks: hangingLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      // Advance to try 2 (initializes compliance tracker with hanging distance)
      t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: hangingTel,
        rawLandmarks: hangingLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.currentStepTry).toBe(2);
      // Advance to try 3 while moving upward (wrist above elbow, progress >= COMPLIANCE_ANCHOR_DELTA)
      t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: movingUpTel,
        rawLandmarks: movingUpLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.currentStepTry).toBe(3);

      // Expire try 3 with directional progress + wrist above elbow
      t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: movingUpTel,
        rawLandmarks: movingUpLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.state.steps[0].status).toBe('soft_accepted');
      expect(res.softAcceptedStepIds).toContain('wle-1-hands');
    });

    it('joint_target step still soft-accepts on try3 timeout', () => {
      const jointShot: ShotDirective = {
        ...wle1,
        id: 'test-joint-try3',
        requireExpressionLock: false,
        steps: [
          {
            id: 'step-shoulders',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: ['S1', 'S2', 'S3'],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
        ],
      };
      const tiltedLm = makeWle1AlignedLandmarks({
        11: { x: 0.6, y: 0.5, z: 0.06, visibility: 0.98 },
        12: { x: 0.4, y: 0.34, z: -0.06, visibility: 0.98 },
      });
      const tel = evalFrame(jointShot, tiltedLm, ALIGNED_SOFT_EDITORIAL);
      const state = createStepDirectorState(jointShot, { requireReadyGesture: false });
      let t = 0;
      let res = tickStepDirector(state, {
        shot: jointShot,
        telemetry: tel,
        rawLandmarks: tiltedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      for (let i = 0; i < 3; i++) {
        t += STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
        res = tickStepDirector(res.state, {
          shot: jointShot,
          telemetry: tel,
          rawLandmarks: tiltedLm,
          faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: t,
        });
      }
      expect(res.state.steps[0].status).toBe('soft_accepted');
    });

    it('regressed step re-enters with its canonical first-spoken prompt, never an alternate variant', () => {
      const twoStepShot: ShotDirective = {
        ...wle1,
        id: 'test-regress-canonical',
        requireExpressionLock: false,
        steps: [
          wle1HandsStep,
          {
            id: 'step-shoulders-after',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: ['S1', 'S2', 'S3'],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
        ],
      };
      const alignedLm = makeWle1AlignedLandmarks();
      const alignedTel = evalFrame(twoStepShot, alignedLm, ALIGNED_SOFT_EDITORIAL);
      const hangingLm = makeHangingHandsLm();
      const hangingTel = evalFrame(twoStepShot, hangingLm, ALIGNED_SOFT_EDITORIAL);

      const state = createStepDirectorState(twoStepShot, { requireReadyGesture: false });
      // Activate step 0 (wle-1-hands)
      let res = tickStepDirector(state, {
        shot: twoStepShot,
        telemetry: alignedTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      // Confirm step 0 within STEP_CONFIRM_WINDOW_MS (650ms) and >= 500ms span
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: alignedTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS - 100,
      });
      expect(res.currentStepIndex).toBe(1);

      // Drop hand for longer than REGRESSION_DEBOUNCE_MS
      const startDropMs = STEP_CONFIRM_WINDOW_MS;
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: hangingTel,
        rawLandmarks: hangingLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: startDropMs,
      });
      res = tickStepDirector(res.state, {
        shot: twoStepShot,
        telemetry: hangingTel,
        rawLandmarks: hangingLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: startDropMs + ANCHOR_REGRESSION_DEBOUNCE_MS + 100,
      });
      expect(res.currentStepIndex).toBe(0);
      expect(res.audioAction).toEqual({
        type: 'speak_prompt',
        clips: [wle1HandsStep.prompts[0]],
        stepId: 'wle-1-hands',
        tryIndex: 1,
      });
      expect(res.audioAction.type === 'speak_prompt' ? res.audioAction.clips[0] : '').not.toContain(
        'brushing dust'
      );
    });

    it('Perfect. is never spoken on an intermediate step', () => {
      expect(resolveStepAffirmation('Perfect.', false)).toBe('Nice.');
      expect(resolveStepAffirmation('Perfect.', true)).toBe('Perfect.');
      expect(resolveStepAffirmation('Lovely.', false)).toBe('Lovely.');

      const perfFirstShot: ShotDirective = {
        ...wle1,
        id: 'test-perfect-intermediate',
        requireExpressionLock: true,
        steps: [
          {
            id: 'step-perf-1',
            category: 'shoulders',
            label: 'First',
            prompts: ['P1', 'P1b', 'P1c'],
            microAffirmation: 'Perfect.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
          {
            id: 'step-perf-2',
            category: 'breath_expression',
            label: 'Second',
            prompts: ['P2', 'P2b', 'P2c'],
            microAffirmation: 'Perfect.',
            condition: { kind: 'expression_lock' },
          },
        ],
      };

      const lm = makeWle1AlignedLandmarks();
      const poorTel = evalFrame(perfFirstShot, lm, POOR_SMILE);
      const alignedTel = evalFrame(perfFirstShot, lm, ALIGNED_SOFT_EDITORIAL);
      const state = createStepDirectorState(perfFirstShot, { requireReadyGesture: false });
      let res = tickStepDirector(state, {
        shot: perfFirstShot,
        telemetry: poorTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      // Complete intermediate step -> must say 'Nice.' instead of 'Perfect.'
      res = tickStepDirector(res.state, {
        shot: perfFirstShot,
        telemetry: poorTel,
        rawLandmarks: lm,
        faceBlendshapes: POOR_SMILE,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS - 100,
      });
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.audioAction.type).toBe('speak_affirmation_and_prompt');
      if (res.audioAction.type === 'speak_affirmation_and_prompt') {
        expect(res.audioAction.clips[0]).toBe('Nice.');
      }

      // Complete final step -> must speak 'Perfect.'
      res = tickStepDirector(res.state, {
        shot: perfFirstShot,
        telemetry: alignedTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS,
      });
      res = tickStepDirector(res.state, {
        shot: perfFirstShot,
        telemetry: alignedTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: STEP_CONFIRM_WINDOW_MS + 550,
      });
      expect(res.directorStage).toBe('stage2_locked');
      expect(res.audioAction).toMatchObject({
        type: 'speak_affirmation',
        clips: ['Perfect.'],
      });
    });
  });

  describe('run-01b iter-01 regressions (F-B01..F-B05)', () => {
    it('F-B01: wle-1-base stays active and re-voices the turn cue on a square-on stance', () => {
      const flatLm = makeWle1AlignedLandmarks({
        11: { x: 0.61, y: 0.374, z: 0, visibility: 0.98 },
        12: { x: 0.39, y: 0.36, z: 0, visibility: 0.98 },
      });
      const flatTel = evalFrame(wle1, flatLm, ALIGNED_SOFT_EDITORIAL, {
        headPoseEuler: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      });
      let state = createStepDirectorState(wle1, { requireReadyGesture: false });
      // Confirm mark step first
      let res = tickStepDirector(state, {
        shot: wle1,
        telemetry: flatTel,
        rawLandmarks: flatLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 0,
      });
      res = tickStepDirector(res.state, {
        shot: wle1,
        telemetry: flatTel,
        rawLandmarks: flatLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: 650,
      });
      expect(res.currentStepId).toBe('wle-1-base');
      expect(wle1.steps![1].prompts[0]).toBe(
        'Turn your body slightly toward the window into an easy three-quarter angle.'
      );
      if (res.audioAction.type === 'speak_affirmation_and_prompt') {
        expect(wle1.steps![1].prompts).toContain(res.audioAction.clips[1]);
      }

      // Tick past settle + attempt window on flat stance
      state = res.state;
      const tAfter = 650 + STEP_AUDIO_SETTLE_GRACE_MS + STEP_ATTEMPT_WINDOW_MS + 100;
      res = tickStepDirector(state, {
        shot: wle1,
        telemetry: flatTel,
        rawLandmarks: flatLm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        headPoseEuler: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: tAfter,
      });
      expect(res.currentStepId).toBe('wle-1-base');
      expect(res.stepStatuses[1].status).not.toBe('completed');
      expect(res.audioAction.type).not.toBe('speak_affirmation');
      if (res.audioAction.type === 'speak_prompt') {
        expect(wle1.steps![1].prompts).toContain(res.audioAction.clips[0]);
      }
    });

    it('F-B02: completed wle-1-hands does not ping-pong once wle-1-expr is active until unmistakable 2500ms drop', () => {
      const alignedLm = makeWle1AlignedLandmarks();
      const alignedHead = { yawDeg: 8, pitchDeg: 3, rollDeg: -2 };
      const alignedTel = evalFrame(wle1, alignedLm, ALIGNED_SOFT_EDITORIAL, {
        headPoseEuler: alignedHead,
      });
      const poorExprTel = evalFrame(wle1, alignedLm, POOR_SMILE, {
        headPoseEuler: alignedHead,
      });
      const droppedLm = makeWle1AlignedLandmarks({
        14: { x: 0.36, y: 0.55, z: -0.02, visibility: 0.95 },
        16: { x: 0.37, y: 0.72, z: -0.02, visibility: 0.95 },
      });
      const droppedTel = evalFrame(wle1, droppedLm, POOR_SMILE, {
        headPoseEuler: alignedHead,
      });

      let state = createStepDirectorState(wle1, { requireReadyGesture: false });
      let t = 0;
      const tick = (lm: NormalizedLandmark[], tel: ReturnType<typeof evalFrame>, bs: BlendshapeCategory[], ms: number) => {
        const r = tickStepDirector(state, {
          shot: wle1,
          telemetry: tel,
          rawLandmarks: lm,
          faceBlendshapes: bs,
          headPoseEuler: alignedHead,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: ms,
        });
        state = r.state;
        return r;
      };

      // Walk through mark -> base with hand DOWN so wle-1-hands is NOT auto-skipped (it must become 'completed')
      let res = tick(droppedLm, droppedTel, POOR_SMILE, t);
      while (res.currentStepId !== 'wle-1-hands' && t < 5000) {
        t += 550;
        res = tick(droppedLm, droppedTel, POOR_SMILE, t);
      }
      expect(res.currentStepId).toBe('wle-1-hands');

      // Raise hand to collarbone to COMPLETE wle-1-hands and advance into wle-1-expr
      while (res.currentStepId !== 'wle-1-expr' && t < 8000) {
        t += 550;
        res = tick(alignedLm, poorExprTel, POOR_SMILE, t);
      }
      expect(res.currentStepId).toBe('wle-1-expr');
      expect(res.stepStatuses[3].status).toBe('completed');
      expect(alignedTel.postureScore).toBeGreaterThanOrEqual(80);

      // Unmistakable drop for 2400ms (with intermittent passing frame) must NOT regress
      const dropStart = t + 100;
      res = tick(droppedLm, droppedTel, POOR_SMILE, dropStart);
      expect(res.currentStepId).toBe('wle-1-expr');
      res = tick(droppedLm, droppedTel, POOR_SMILE, dropStart + 1800);
      expect(res.currentStepId).toBe('wle-1-expr');
      res = tick(alignedLm, poorExprTel, POOR_SMILE, dropStart + 1900); // passing frame clears violation
      expect(res.currentStepId).toBe('wle-1-expr');
      res = tick(droppedLm, droppedTel, POOR_SMILE, dropStart + ANCHOR_REGRESSION_DEBOUNCE_MS);
      expect(res.currentStepId).toBe('wle-1-expr');

      // Continuous drop for >= ANCHOR_REGRESSION_DEBOUNCE_MS regresses cleanly to wle-1-hands
      res = tick(droppedLm, droppedTel, POOR_SMILE, dropStart + ANCHOR_REGRESSION_DEBOUNCE_MS + 2500);
      expect(res.currentStepId).toBe('wle-1-hands');
      expect(res.audioAction).toEqual({
        type: 'speak_prompt',
        clips: [wle1.steps![3].prompts[0]],
        stepId: 'wle-1-hands',
        tryIndex: 1,
      });
    });

    it('F-B03a: turnedBackwards on a single tick blocks expression cues', () => {
      const alignedLm = makeWle1AlignedLandmarks();
      const alignedHead = { yawDeg: 8, pitchDeg: 3, rollDeg: -2 };
      const poorExprTel = evalFrame(wle1, alignedLm, POOR_SMILE, {
        headPoseEuler: alignedHead,
      });
      let state = createStepDirectorState(wle1, { requireReadyGesture: false });
      let t = 0;
      let res = tickStepDirector(state, {
        shot: wle1,
        telemetry: poorExprTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: POOR_SMILE,
        headPoseEuler: alignedHead,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      state = res.state;
      while (res.currentStepId !== 'wle-1-expr' && t < 8000) {
        t += 550;
        res = tickStepDirector(state, {
          shot: wle1,
          telemetry: poorExprTel,
          rawLandmarks: alignedLm,
          faceBlendshapes: POOR_SMILE,
          headPoseEuler: alignedHead,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: t,
        });
        state = res.state;
      }
      expect(res.currentStepId).toBe('wle-1-expr');

      const backTurnTel = { ...poorExprTel, turnedBackwards: true };
      const backRes = tickStepDirector(state, {
        shot: wle1,
        telemetry: backTurnTel,
        rawLandmarks: alignedLm,
        faceBlendshapes: POOR_SMILE,
        headPoseEuler: alignedHead,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t + 150,
      });
      expect(backRes.activeCue).toBe('Turn to face the camera');
      if ('clips' in backRes.audioAction) {
        for (const clip of backRes.audioAction.clips) {
          expect(wle1.steps![5].prompts).not.toContain(clip);
        }
      }
      expect(backRes.stepStatuses[5].status).not.toBe('completed');
    });

    it('F-B04: tickReadyGate tolerates a 400ms single-frame dropout and isReadyGestureInProgress reports accurately', () => {
      let gate = createReadyGateState(false);
      gate = tickReadyGate(gate, true, 0);
      gate = tickReadyGate(gate, true, 120);
      gate = tickReadyGate(gate, true, 240);
      expect(isReadyGestureInProgress(gate, 240)).toBe(true);

      // Single dropout at 400ms (gap = 160ms) must NOT reset
      gate = tickReadyGate(gate, false, 400);
      expect(gate.progress).toBeGreaterThan(0);

      // Re-acquiring at 520/640 unlocks without resetting
      gate = tickReadyGate(gate, true, 520);
      gate = tickReadyGate(gate, true, 640);
      expect(gate.unlocked).toBe(true);
      expect(isReadyGestureInProgress(gate, 640)).toBe(false);

      // Empty gate
      expect(isReadyGestureInProgress(createReadyGateState(false), 1000)).toBe(false);

      // Negative gap > READY_RESET_GAP_MS (700ms) still resets
      let dropGate = createReadyGateState(false);
      dropGate = tickReadyGate(dropGate, true, 0);
      dropGate = tickReadyGate(dropGate, false, READY_RESET_GAP_MS + 1);
      expect(dropGate.progress).toBe(0);
      expect(dropGate.lastPositiveTs).toBeNull();
    });

    it('F-B05: wle-3 voices base and expression prompts and waits 900ms post-speech before confirming', () => {
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const lm = makeWle1AlignedLandmarks({
        11: { x: 0.61, y: 0.36, z: 0.0, visibility: 0.98 },
        12: { x: 0.39, y: 0.36, z: 0.0, visibility: 0.98 },
        13: { x: 0.64, y: 0.54, z: 0.0, visibility: 0.98 },
        14: { x: 0.36, y: 0.54, z: 0.0, visibility: 0.98 },
        15: { x: 0.63, y: 0.72, z: 0.0, visibility: 0.98 },
        16: { x: 0.37, y: 0.72, z: 0.0, visibility: 0.98 },
      });
      const head = { yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
      const tel = evalFrame(wle3, lm, ALIGNED_SOFT_EDITORIAL, { headPoseEuler: head });

      let state = createStepDirectorState(wle3, { requireReadyGesture: false });
      const tick = (ms: number, speaking: boolean) => {
        const r = tickStepDirector(state, {
          shot: wle3,
          telemetry: tel,
          rawLandmarks: lm,
          faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
          headPoseEuler: head,
          isReadyGesture: false,
          isAudioSpeaking: speaking,
          requireReadyGesture: false,
          nowMs: ms,
        });
        state = r.state;
        return r;
      };

      // Mark step completes at 500ms while audio is speaking (0..1500ms) -> activates wle-3-base with activatedWhileSpeaking=true
      tick(0, true);
      let res = tick(500, true);
      expect(res.currentStepId).toBe('wle-3-base');
      expect(res.audioAction).toEqual({
        type: 'speak_affirmation_and_prompt',
        clips: ['Good.', 'Face forward and shift your weight gently onto your back hip for an easy lean.'],
        gapMs: STEP_SEQUENCE_GAP_MS,
        completedStepId: 'wle-3-mark',
        nextStepId: 'wle-3-base',
        tryIndex: 1,
      });

      // Still speaking at 1500ms -> wle-3-base must NOT complete
      res = tick(1500, true);
      expect(res.currentStepId).toBe('wle-3-base');

      // Speech stops at 1600ms; at 1600 + 800ms (< 900ms) still NOT completed
      res = tick(1600, false);
      expect(res.currentStepId).toBe('wle-3-base');
      res = tick(1600 + 350, false);
      expect(res.currentStepId).toBe('wle-3-base');
      res = tick(1600 + STEP_PROMPT_AUDIBLE_SETTLE_MS - 100, false);
      expect(res.currentStepId).toBe('wle-3-base');

      // At 1600 + 900ms -> wle-3-base completes, hands+head auto-skip, wle-3-expr activates
      res = tick(1600 + STEP_PROMPT_AUDIBLE_SETTLE_MS, false);
      expect(res.currentStepId).toBe('wle-3-expr');
      expect(res.audioAction.type).toBe('speak_affirmation_and_prompt');
      if (res.audioAction.type === 'speak_affirmation_and_prompt') {
        expect(wle3.steps![4].prompts).toContain(res.audioAction.clips[1]);
      }

      // Complete wle-3-expr (needs 2 ticks >= 500ms after activation) and check telemetry records
      tick(1600 + STEP_PROMPT_AUDIBLE_SETTLE_MS + 100, false);
      tick(1600 + STEP_PROMPT_AUDIBLE_SETTLE_MS + 600, false);
      const baseOutcomes = new Map(
        state.telemetryHistory.map((rec) => [rec.stepId, rec.outcome])
      );
      expect(baseOutcomes.get('wle-3-base')).toBe('completed');
      expect(baseOutcomes.get('wle-3-expr')).toBe('completed');

      // Also verify wle-3-expr itself waits 900ms post-speech when activated while speaking
      // (wle-3-base activated in silence, then speech begins before wle-3-base finishes -> wle-3-expr activates while speaking)
      let exprSpeakingState = createStepDirectorState(wle3, { requireReadyGesture: false });
      const tickExpr = (ms: number, speaking: boolean) => {
        const r = tickStepDirector(exprSpeakingState, {
          shot: wle3,
          telemetry: tel,
          rawLandmarks: lm,
          faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
          headPoseEuler: head,
          isReadyGesture: false,
          isAudioSpeaking: speaking,
          requireReadyGesture: false,
          nowMs: ms,
        });
        exprSpeakingState = r.state;
        return r;
      };
      tickExpr(0, false);
      tickExpr(650, false); // mark completes -> wle-3-base activates in silence (activatedWhileSpeaking=false, confirmSamples=[])
      tickExpr(700, false);
      const exprAct = tickExpr(1200, true); // base completes while audio is speaking -> wle-3-expr activatedWhileSpeaking=true
      expect(exprAct.currentStepId).toBe('wle-3-expr');
      expect(exprAct.audioAction.type).toBe('speak_affirmation_and_prompt');
      expect(tickExpr(1900, true).currentStepId).toBe('wle-3-expr');
      expect(tickExpr(2000, false).currentStepId).toBe('wle-3-expr'); // settleStart = 2000
      expect(tickExpr(2350, false).currentStepId).toBe('wle-3-expr');
      expect(tickExpr(2000 + STEP_PROMPT_AUDIBLE_SETTLE_MS - 100, false).currentStepId).toBe('wle-3-expr');
      expect(tickExpr(2000 + STEP_PROMPT_AUDIBLE_SETTLE_MS, false).directorStage).toBe('stage2_locked');

      const outcomesByStep = new Map(
        exprSpeakingState.telemetryHistory.map((rec) => [rec.stepId, rec.outcome])
      );
      expect(outcomesByStep.get('wle-3-base')).toBe('completed');
      expect(outcomesByStep.get('wle-3-expr')).toBe('completed');
    });

    it('run-02a F-002: Shot 1 expression cue at 77.9s blocks collarbone/body regression while playing and within 4s after, and enforces 2.5s debounce across all body steps', () => {
      const alignedLm = makeWle1AlignedLandmarks();
      const alignedHead = { yawDeg: 8, pitchDeg: 3, rollDeg: -2 };
      const poorExprTel = evalFrame(wle1, alignedLm, POOR_SMILE, {
        headPoseEuler: alignedHead,
      });
      const droppedLm = makeWle1AlignedLandmarks({
        14: { x: 0.36, y: 0.55, z: -0.02, visibility: 0.95 },
        16: { x: 0.37, y: 0.72, z: -0.02, visibility: 0.95 },
      });
      const droppedTel = evalFrame(wle1, droppedLm, POOR_SMILE, {
        headPoseEuler: alignedHead,
      });

      let state = createStepDirectorState(wle1, { requireReadyGesture: false });
      let t = 70_000;
      const tick = (
        lm: NormalizedLandmark[],
        tel: ReturnType<typeof evalFrame>,
        ms: number,
        speaking = false
      ) => {
        const r = tickStepDirector(state, {
          shot: wle1,
          telemetry: tel,
          rawLandmarks: lm,
          faceBlendshapes: POOR_SMILE,
          headPoseEuler: alignedHead,
          isReadyGesture: false,
          isAudioSpeaking: speaking,
          requireReadyGesture: false,
          nowMs: ms,
        });
        state = r.state;
        return r;
      };

      // Walk through mark -> base -> hands with hand down so wle-1-hands is completed (not skipped)
      let res = tick(droppedLm, droppedTel, t);
      while (res.currentStepId !== 'wle-1-hands' && t < 76_000) {
        t += 550;
        res = tick(droppedLm, droppedTel, t);
      }
      expect(res.currentStepId).toBe('wle-1-hands');

      // Complete wle-1-hands and start expression cue at 77.9s (77_900ms)
      while (res.currentStepId !== 'wle-1-expr' && t < 77_900) {
        t += 550;
        res = tick(alignedLm, poorExprTel, t);
      }
      if (res.currentStepId !== 'wle-1-expr') {
        res = tick(alignedLm, poorExprTel, 77_900);
      }
      expect(res.currentStepId).toBe('wle-1-expr');
      // Simulate expression cue speaking from 77.9s through 80.5s
      tick(alignedLm, poorExprTel, 77_900, true);
      res = tick(droppedLm, droppedTel, 80_500, true);
      expect(res.currentStepId).toBe('wle-1-expr');
      expect(res.audioAction.type).toBe('none');

      // At 83.0s (2.5s after cue finished < 4s EXPRESSION_CUE_REGRESSION_GUARD_MS), collarbone must NOT replay
      expect(EXPRESSION_CUE_REGRESSION_GUARD_MS).toBe(4_000);
      res = tick(droppedLm, droppedTel, 83_000, false);
      expect(res.currentStepId).toBe('wle-1-expr');
      expect(res.audioAction.type).toBe('none');

      // Shoulder regression debounce is also 2.5s (ANCHOR_REGRESSION_DEBOUNCE_MS) once in expression step
      const shoulderBadLm = makeWle1AlignedLandmarks({
        11: { x: 0.61, y: 0.31, z: -0.05, visibility: 0.98 },
        12: { x: 0.39, y: 0.44, z: 0.05, visibility: 0.98 },
      });
      const shoulderBadTel = evalFrame(wle1, shoulderBadLm, POOR_SMILE, {
        headPoseEuler: alignedHead,
      });
      // Advance cleanly past 4s cooldown with aligned pose so violationStartMs is fresh
      res = tick(alignedLm, poorExprTel, 86_000, false);
      expect(res.currentStepId).toBe('wle-1-expr');
      // Start bad shoulder at 88.0s; at 90.0s (2.0s < 2.5s) must NOT regress
      tick(shoulderBadLm, shoulderBadTel, 88_000, false);
      res = tick(shoulderBadLm, shoulderBadTel, 90_000, false);
      expect(res.currentStepId).toBe('wle-1-expr');
      // Brief recovery at 90.2s resets debounce; at 92.3s (2.1s < 2.5s) must NOT regress
      tick(alignedLm, poorExprTel, 90_200, false);
      tick(shoulderBadLm, shoulderBadTel, 90_500, false);
      res = tick(shoulderBadLm, shoulderBadTel, 92_300, false);
      expect(res.currentStepId).toBe('wle-1-expr');
    });
  });

  describe('run-02a iter-02 TRI-001 regressions (legacy back-view loop & single affirmation)', () => {
    it('replays legacy back-view native_faceless trace with framingIssue toggling every ~2.6s: speaks "Good." at most once and stays locked for countdown', () => {
      const bes1 = LEGACY_BACK_VIEW_PACK.shots[0];
      expect(bes1.facelessMode).toBe('native_faceless');

      // Back-view aligned landmarks (leftShoulder.x < rightShoulder.x, shoulders level, left arm relaxed, ears level)
      const lm: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
        x: 0.5,
        y: 0.5,
        z: 0,
        visibility: 0.95,
      }));
      lm[0] = { x: 0.5, y: 0.22, z: 0.05, visibility: 0.1 }; // occluded nose on back view
      lm[2] = { x: 0.47, y: 0.21, z: 0.05, visibility: 0.1 };
      lm[5] = { x: 0.53, y: 0.21, z: 0.05, visibility: 0.1 };
      lm[7] = { x: 0.44, y: 0.22, z: 0, visibility: 0.9 };
      lm[8] = { x: 0.56, y: 0.22, z: 0, visibility: 0.9 };
      lm[11] = { x: 0.4, y: 0.36, z: 0, visibility: 0.98 }; // leftShoulder (x < rightShoulder.x -> back view)
      lm[12] = { x: 0.6, y: 0.368, z: 0, visibility: 0.98 }; // rightShoulder
      lm[13] = { x: 0.36, y: 0.54, z: 0, visibility: 0.95 }; // leftElbow
      lm[15] = { x: 0.38, y: 0.71, z: 0, visibility: 0.95 }; // leftWrist
      lm[14] = { x: 0.64, y: 0.54, z: 0, visibility: 0.95 };
      lm[16] = { x: 0.62, y: 0.71, z: 0, visibility: 0.95 };
      lm[23] = { x: 0.43, y: 0.68, z: 0, visibility: 0.95 };
      lm[24] = { x: 0.57, y: 0.68, z: 0, visibility: 0.95 };

      const baseTel = evalFrame(bes1, lm, null);
      const lockedTel: typeof baseTel = {
        ...baseTel,
        postureScore: 100,
        expressionScore: 100,
        overallScore: 100,
        framingIssue: null,
      };
      const blipTel: typeof baseTel = {
        ...lockedTel,
        framingIssue: 'Take half a step back so the top of your head stays in frame',
      };

      let state = createStepDirectorState(bes1, { requireReadyGesture: false });
      const spokenClips: string[] = [];
      let t = 0;

      const step = (tel: typeof lockedTel, ms: number) => {
        const r = tickStepDirector(state, {
          shot: bes1,
          telemetry: tel,
          rawLandmarks: lm,
          faceBlendshapes: null,
          isReadyGesture: false,
          isAudioSpeaking: false,
          requireReadyGesture: false,
          nowMs: ms,
        });
        state = r.state;
        if ('clips' in r.audioAction) {
          spokenClips.push(...r.audioAction.clips);
        }
        return r;
      };

      // Walk cleanly through all steps to stage2_locked
      let res = step(lockedTel, t);
      while (res.directorStage !== 'stage2_locked' && t < 20_000) {
        t += 550;
        res = step(lockedTel, t);
      }
      expect(res.directorStage).toBe('stage2_locked');

      // Now replay 3 framingIssue blips (each lasting < 2.5s) toggling every ~2.6s
      for (let cycle = 0; cycle < 3; cycle += 1) {
        t += 1300;
        res = step(blipTel, t);
        expect(res.directorStage).toBe('stage2_locked');
        expect(res.audioAction.type).toBe('none');
        t += 1300;
        res = step(lockedTel, t);
        expect(res.directorStage).toBe('stage2_locked');
      }

      // Even if a framingIssue holds long enough (>= 2.5s) to trigger a real regression to step 0
      // and step 0 re-completes, 'Good.' must STILL only be spoken once for the entire shot!
      t += 500;
      step(blipTel, t);
      t += ANCHOR_REGRESSION_DEBOUNCE_MS;
      res = step(blipTel, t);
      expect(res.directorStage).toBe('stage2_steps');
      expect(res.currentStepIndex).toBe(0);

      // Recover and re-complete step 0 (two ticks spanning >= 500ms within 650ms confirm window)
      t += 300;
      step(lockedTel, t);
      t += 550;
      res = step(lockedTel, t);
      expect(res.stepStatuses[0].status).toBe('completed');

      const goodCount = spokenClips.filter((c) => c === 'Good.').length;
      expect(goodCount).toBeLessThanOrEqual(1);
    });
  });

  describe('TRI-001 hold-aware canonical repeat suppression', () => {
    const wle1HandsStep = wle1.steps!.find((s) => s.id === 'wle-1-hands')!;
    const handsOnlyShot: ShotDirective = {
      ...wle1,
      id: 'test-tri001-hands-only',
      requireExpressionLock: false,
      steps: [{ ...wle1HandsStep, id: 'test-tri001-hands-only-hands' }],
    };
    const makeHangingHandsLm = () =>
      makeWle1AlignedLandmarks({
        13: { x: 0.63, y: 0.55, z: 0.05, visibility: 0.95 },
        15: { x: 0.62, y: 0.72, z: 0.05, visibility: 0.95 },
        14: { x: 0.37, y: 0.55, z: -0.05, visibility: 0.95 },
        16: { x: 0.38, y: 0.72, z: -0.05, visibility: 0.95 },
      });

    it('does not emit try-escalation or hand_anchor canonical repeat while postureScore >= 90', () => {
      const lm = makeHangingHandsLm();
      const baseTel = evalFrame(handsOnlyShot, lm, ALIGNED_SOFT_EDITORIAL);
      const highPostureTel = { ...baseTel, postureScore: 91 };
      const state = createStepDirectorState(handsOnlyShot, { requireReadyGesture: false });

      let t = 0;
      let res = tickStepDirector(state, {
        shot: handsOnlyShot,
        telemetry: highPostureTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      // First activation prompt is allowed
      expect(res.audioAction.type).toBe('speak_prompt');

      // Advance try 1 -> 2 (>= 6s after initial prompt so only postureScore >= 90 blocks repeat)
      t += 6_500;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: highPostureTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.currentStepTry).toBe(2);
      expect(res.audioAction.type).toBe('none');

      // Advance try 2 -> 3
      t += 6_500;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: highPostureTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.currentStepTry).toBe(3);
      expect(res.audioAction.type).toBe('none');

      // Expire try 3 on unattempted hand_anchor while still postureScore >= 90
      t += 6_500;
      res = tickStepDirector(res.state, {
        shot: handsOnlyShot,
        telemetry: highPostureTel,
        rawLandmarks: lm,
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
        isReadyGesture: false,
        isAudioSpeaking: false,
        requireReadyGesture: false,
        nowMs: t,
      });
      expect(res.audioAction.type).toBe('none');
      expect(res.state.steps[0].promptRepeatCount).toBe(0);
    });

    it('suppresses the dial-in transition clip while a framing hard-blocker is active and emits it once cleared', () => {
      const blocked = isHardBlockerActive(wle1, {
        postureScore: 0,
        expressionScore: 0,
        isBodyVisible: false,
        isFaceVisible: false,
        exposureStatus: 'balanced',
        ambientLuminance: 132,
        framingIssue: 'Step slightly back so your shoulders fit in frame',
        tiltIssue: null,
        orientationMismatch: false,
        turnedBackwards: false,
        joints: [],
      });
      expect(blocked.active).toBe(true);
      expect(
        shouldEmitDialInClip({
          hardBlockerActive: blocked.active,
          dialInSpokenForShot: false,
        })
      ).toBe(false);

      const cleared = isHardBlockerActive(wle1, {
        postureScore: 80,
        expressionScore: 80,
        isBodyVisible: true,
        isFaceVisible: true,
        exposureStatus: 'balanced',
        ambientLuminance: 132,
        framingIssue: null,
        tiltIssue: null,
        orientationMismatch: false,
        turnedBackwards: false,
        joints: [],
      });
      expect(cleared.active).toBe(false);
      expect(
        shouldEmitDialInClip({
          hardBlockerActive: cleared.active,
          dialInSpokenForShot: false,
        })
      ).toBe(true);
      expect(
        shouldEmitDialInClip({
          hardBlockerActive: cleared.active,
          dialInSpokenForShot: true,
        })
      ).toBe(false);
    });
  });
});
