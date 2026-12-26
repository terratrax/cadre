import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { ShotDirective } from '@/src/types/shoot';
import { createAudioCoach } from '@/src/utils/audioCoach';
import {
  evaluatePoseAndExpression,
  type BlendshapeCategory,
  type NormalizedLandmark,
} from '@/src/utils/poseEngine';
import { OneEuroFilter, PoseSignalFilter } from '@/src/utils/poseSignalFilter';
import {
  ANCHOR_REGRESSION_DEBOUNCE_MS,
  createReadyGateState,
  createStepDirectorState,
  EXPRESSION_CUE_REGRESSION_GUARD_MS,
  REGRESSION_DEBOUNCE_MS,
  tickReadyGate,
  tickStepDirector,
} from '@/src/utils/stepDirector';

function makeLandmarks(
  overrides: Partial<Record<number, Partial<NormalizedLandmark>>> = {}
): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.95,
  }));
  lm[0] = { x: 0.5, y: 0.24, z: -0.05, visibility: 0.98 };
  lm[2] = { x: 0.525, y: 0.218, z: -0.05, visibility: 0.98 };
  lm[5] = { x: 0.475, y: 0.221, z: -0.05, visibility: 0.98 };
  lm[7] = { x: 0.56, y: 0.23, z: 0, visibility: 0.95 };
  lm[8] = { x: 0.44, y: 0.233, z: 0, visibility: 0.95 };
  lm[11] = { x: 0.6, y: 0.374, z: 0.06, visibility: 0.98 };
  lm[12] = { x: 0.4, y: 0.36, z: -0.06, visibility: 0.98 };
  lm[13] = { x: 0.63, y: 0.55, z: 0.06, visibility: 0.95 };
  lm[15] = { x: 0.61, y: 0.72, z: 0.05, visibility: 0.95 };
  lm[14] = { x: 0.34, y: 0.5, z: -0.08, visibility: 0.95 };
  lm[16] = { x: 0.45, y: 0.4, z: -0.1, visibility: 0.95 };
  lm[23] = { x: 0.57, y: 0.68, z: 0.04, visibility: 0.95 };
  lm[24] = { x: 0.43, y: 0.68, z: -0.04, visibility: 0.95 };
  for (const [idxStr, patch] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    lm[idx] = { ...lm[idx], ...patch };
  }
  return lm;
}

describe('Gate 2 Challenger Regression Tests', () => {
  const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
  const editorialFace: BlendshapeCategory[] = [
    { categoryName: 'mouthSmileLeft', score: 0.05 },
    { categoryName: 'mouthSmileRight', score: 0.05 },
    { categoryName: 'jawOpen', score: 0.05 },
    { categoryName: 'browDownLeft', score: 0.05 },
  ];
  const poorFace: BlendshapeCategory[] = [
    { categoryName: 'mouthSmileLeft', score: 0.9 },
    { categoryName: 'mouthSmileRight', score: 0.9 },
    { categoryName: 'jawOpen', score: 0.8 },
    { categoryName: 'browDownLeft', score: 0.8 },
  ];

  it('unlocks Stage 1 ready gate at 5 FPS (200ms frame interval) with 0 or 1 dropped frame', () => {
    let gateContinuous = createReadyGateState(false);
    gateContinuous = tickReadyGate(gateContinuous, true, 0);
    gateContinuous = tickReadyGate(gateContinuous, true, 200);
    gateContinuous = tickReadyGate(gateContinuous, true, 400);
    gateContinuous = tickReadyGate(gateContinuous, true, 600);
    expect(gateContinuous.unlocked).toBe(true);

    let gateDropped = createReadyGateState(false);
    gateDropped = tickReadyGate(gateDropped, true, 0);
    gateDropped = tickReadyGate(gateDropped, false, 200);
    gateDropped = tickReadyGate(gateDropped, true, 400);
    gateDropped = tickReadyGate(gateDropped, true, 600);
    expect(gateDropped.unlocked).toBe(true);
  });

  it('does not jump forward to a later completed step on 1.5x hold violation and strand an earlier active step', () => {
    const threeStepShot: ShotDirective = {
      ...wle1,
      id: 'reg-strand',
      jointTargets: [
        {
          id: 'shoulderTilt',
          label: 'Shoulders',
          targetDeg: 0,
          toleranceDeg: 10,
          weight: 0.5,
          cueTooLow: 'L',
          cueTooHigh: 'R',
        },
        {
          id: 'headTilt',
          label: 'Head',
          targetDeg: 0,
          toleranceDeg: 10,
          weight: 0.5,
          cueTooLow: 'L',
          cueTooHigh: 'R',
        },
      ],
      steps: [
        {
          id: 's-shoulders',
          category: 'shoulders',
          label: 'Shoulders',
          prompts: ['S1', 'S2', 'S3'],
          microAffirmation: 'Soft.',
          condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
        },
        {
          id: 's-head',
          category: 'head_gaze',
          label: 'Head',
          prompts: ['H1', 'H2', 'H3'],
          microAffirmation: 'Nice.',
          condition: { kind: 'joint_target', jointIds: ['headTilt'] },
        },
        {
          id: 's-expr',
          category: 'breath_expression',
          label: 'Expr',
          prompts: ['E1', 'E2', 'E3'],
          microAffirmation: 'Perfect.',
          condition: { kind: 'expression_lock' },
        },
      ],
    };

    const lm = makeLandmarks();
    const baseTel = evaluatePoseAndExpression(
      threeStepShot,
      lm,
      poorFace,
      { status: 'balanced', luminance: 130 },
      false
    );
    const makeTel = (shDeg: number, hdDeg: number, exprBad = true) => ({
      ...baseTel,
      isFaceVisible: true,
      expressionScore: exprBad ? 30 : 95,
      joints: [
        {
          id: 'shoulderTilt' as const,
          label: 'Shoulders',
          score: Math.abs(shDeg) <= 10 ? 95 : 30,
          measuredDeg: shDeg,
          targetDeg: 0,
          aligned: Math.abs(shDeg) <= 10,
          visible: true,
          cue: null,
        },
        {
          id: 'headTilt' as const,
          label: 'Head',
          score: Math.abs(hdDeg) <= 10 ? 95 : 30,
          measuredDeg: hdDeg,
          targetDeg: 0,
          aligned: Math.abs(hdDeg) <= 10,
          visible: true,
          cue: null,
        },
      ],
    });

    const state = createStepDirectorState(threeStepShot, { requireReadyGesture: false });
    let res = tickStepDirector(state, {
      shot: threeStepShot,
      telemetry: makeTel(0, 25, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 0,
    });
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(0, 25, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 650,
    });
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(0, 0, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 1000,
    });
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(0, 0, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 1650,
    });
    // Regress step 0 (s-shoulders): while s-expr is active, monotonic guard requires
    // >= ANCHOR_REGRESSION_DEBOUNCE_MS (2500ms) AND >= EXPRESSION_CUE_REGRESSION_GUARD_MS (4000ms)
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(25, 0, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 2000,
    });
    const regressMs = Math.max(
      2000 + ANCHOR_REGRESSION_DEBOUNCE_MS,
      1650 + EXPRESSION_CUE_REGRESSION_GUARD_MS
    );
    expect(regressMs).toBeGreaterThanOrEqual(2000 + REGRESSION_DEBOUNCE_MS);
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(25, 0, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: regressMs,
    });
    expect(res.currentStepId).toBe('s-shoulders');

    // Step 1 (k > currentStepIndex) violates 1.5x while step 0 is active
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(25, 25, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 3000,
    });
    res = tickStepDirector(res.state, {
      shot: threeStepShot,
      telemetry: makeTel(25, 25, true),
      rawLandmarks: lm,
      faceBlendshapes: poorFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 3000 + REGRESSION_DEBOUNCE_MS,
    });
    expect(res.currentStepId).toBe('s-shoulders');
  });

  it('preserves mirrored-shadow window-light cue in Stage 2 stepDirector activeCue', () => {
    const mirroredWle1 = makeLandmarks({
      2: { x: 0.52, y: 0.222, visibility: 0.99 },
      5: { x: 0.47, y: 0.22, visibility: 0.99 },
      11: { x: 0.6, y: 0.355, visibility: 0.99 },
      12: { x: 0.39, y: 0.37, visibility: 0.99 },
      13: { x: 0.66, y: 0.5, visibility: 0.99 },
      14: { x: 0.35, y: 0.55, visibility: 0.99 },
      15: { x: 0.52, y: 0.48, visibility: 0.99 },
      16: { x: 0.37, y: 0.72, visibility: 0.99 },
    });

    const shadowedTel = evaluatePoseAndExpression(
      wle1,
      mirroredWle1,
      editorialFace,
      { status: 'low-light', luminance: 38 },
      false
    );
    expect(shadowedTel.activeCueKey).toBe('lighting:mirrored-shadow');

    const handsOnlyShot: ShotDirective = { ...wle1, steps: [wle1.steps![3]] };
    const s = createStepDirectorState(handsOnlyShot, { requireReadyGesture: false });
    const res = tickStepDirector(s, {
      shot: handsOnlyShot,
      telemetry: shadowedTel,
      rawLandmarks: mirroredWle1,
      faceBlendshapes: editorialFace,
      isReadyGesture: false,
      isAudioSpeaking: false,
      requireReadyGesture: false,
      nowMs: 0,
    });
    expect(res.activeCue).toBe('Turn slightly toward your window light');
  });

  it('reports isSpeakingSequence() true while non-urgent speakSequence is active', async () => {
    vi.useFakeTimers();
    const sources: Array<{ onended?: (() => void) | null }> = [];
    class MockCtx {
      state = 'running';
      currentTime = 0;
      sampleRate = 44100;
      destination = {};
      resume = vi.fn(async () => {});
      createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      }));
      createOscillator = vi.fn(() => ({
        type: 'sine',
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }));
      createBuffer = vi.fn(() => ({ duration: 0.1, getChannelData: () => new Float32Array(10) }));
      createBiquadFilter = vi.fn(() => ({
        type: 'bandpass',
        frequency: { value: 0 },
        Q: { value: 0 },
        connect: vi.fn(),
      }));
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(10),
      }));
      createBufferSource = vi.fn(() => {
        const src = {
          buffer: null,
          onended: null as (() => void) | null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        sources.push(src);
        return src;
      });
    }
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(300),
    })) as unknown as typeof fetch;

    const coach = createAudioCoach({
      window: { AudioContext: MockCtx as unknown as never },
      studioVoiceManifest: { A: '/a.mp3', B: '/b.mp3' },
      fetchFn,
    });

    const p = coach.speakSequence(['A', 'B'], { urgent: false });
    expect(coach.isSpeakingSequence()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    sources[0]?.onended?.();
    await vi.advanceTimersByTimeAsync(150);
    await vi.advanceTimersByTimeAsync(0);
    sources[1]?.onended?.();
    await p;
    expect(coach.isSpeakingSequence()).toBe(false);
    coach.dispose();
    vi.useRealTimers();
  });

  it('rejects non-finite timestamps after OneEuroFilter init and NaN z/visibility in PoseSignalFilter', () => {
    const f = new OneEuroFilter({ minCutoff: 1.2, beta: 0.02, dCutoff: 1.0 });
    expect(f.filter(0.5, 100)).toBe(0.5);
    const v1 = f.filter(0.6, 150);
    expect(f.filter(999, Number.NaN)).toBe(v1);

    const psf = new PoseSignalFilter();
    psf.filterPoseLandmarks(makeLandmarks({ 0: { x: 0.5, y: 0.25, z: -0.05, visibility: 0.9 } }), 100);
    const out = psf.filterPoseLandmarks(
      makeLandmarks({
        0: { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN, visibility: Number.NaN },
      }),
      150
    )!;
    expect(Number.isFinite(out[0].z)).toBe(true);
    expect(Number.isFinite(out[0].visibility)).toBe(true);
  });
});
