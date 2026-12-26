import { describe, expect, it, vi } from 'vitest';
import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { LEGACY_BACK_VIEW_PACK } from '@/src/test-fixtures/legacyBackViewPack';
import type { ExpressionProfileId, ShotDirective } from '@/src/types/shoot';
import {
  areFaceLandmarksOccluded,
  buildSpokenShotBrief,
  buildStage1OpeningClips,
  canAutoShutterLock,
  computeCropRect,
  consumeCueVoiceBudget,
  createCueVoiceBudget,
  createTiltStabilizerState,
  derivePoseStepsForShot,
  drawViewfinderOverlay,
  effectiveOrientation,
  evaluateHandAnchor,
  evaluatePoseAndExpression,
  evaluateStepCondition,
  getAspectRatioNumeric,
  isExpressionGatedShot,
  isReadyGestureRaised,
  isSkeletonGatedShot,
  isTorsoTurnedBackwards,
  normalizePrintAspectRatio,
  PORTRAIT_VIEWPORT_MISMATCH_ASPECT,
  READY_PROMPT_CLIP,
  resolveSoftAcceptedGates,
  resolveTiltCoaching,
  resolveTiltDirection,
  sampleAmbientExposure,
  selectCueVariation,
  stabilizeTiltCue,
  TILT_ARROW_BY_DIRECTION,
  TILT_CUE_BY_DIRECTION,
  TILT_DIRECTION_LOCK_MS,
  TILT_GATE_TOLERANCE_DEG,
  TILT_SETTLE_SUPPRESS_MS,
  TILT_VOICE_BACKOFF_MS,
  TILT_VOICE_MAX_SPOKEN,
  THREE_QUARTER_MAX_COMPRESSION,
  THREE_QUARTER_MIN_SHOULDER_DZ,
  tiltDirectionFromCue,
  type BlendshapeCategory,
  type NormalizedLandmark,
} from './poseEngine';

function makeLandmarks(overrides: Record<number, Partial<NormalizedLandmark>> = {}): NormalizedLandmark[] {
  const arr: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.99,
  }));

  // Default geometry closely matching wle-1 (Collarbone Three-Quarter)
  const defaults: Record<number, NormalizedLandmark> = {
    0: { x: 0.49, y: 0.24, visibility: 0.99 }, // NOSE
    2: { x: 0.52, y: 0.22, visibility: 0.99 }, // LEFT_EYE
    5: { x: 0.47, y: 0.222, visibility: 0.99 }, // RIGHT_EYE
    11: { x: 0.61, y: 0.37, visibility: 0.99 }, // LEFT_SHOULDER
    12: { x: 0.4, y: 0.355, visibility: 0.99 }, // RIGHT_SHOULDER
    13: { x: 0.65, y: 0.55, visibility: 0.99 }, // LEFT_ELBOW
    14: { x: 0.34, y: 0.5, visibility: 0.99 }, // RIGHT_ELBOW
    15: { x: 0.63, y: 0.72, visibility: 0.99 }, // LEFT_WRIST
    16: { x: 0.48, y: 0.48, visibility: 0.99 }, // RIGHT_WRIST
    23: { x: 0.57, y: 0.68, visibility: 0.99 }, // LEFT_HIP
    24: { x: 0.42, y: 0.68, visibility: 0.99 }, // RIGHT_HIP
  };

  for (const [idx, lm] of Object.entries(defaults)) {
    arr[Number(idx)] = lm;
  }
  for (const [idx, patch] of Object.entries(overrides)) {
    arr[Number(idx)] = { ...arr[Number(idx)], ...patch };
  }
  return arr;
}

const ALIGNED_SOFT_EDITORIAL: BlendshapeCategory[] = [
  { categoryName: 'mouthSmileLeft', score: 0.08 },
  { categoryName: 'mouthSmileRight', score: 0.08 },
  { categoryName: 'jawOpen', score: 0.04 },
  { categoryName: 'browDownLeft', score: 0.05 },
];

const DEFAULT_EXPOSURE = { status: 'balanced' as const, luminance: 132 };

describe('poseEngine', () => {
  it('computes centered crop rects for 4:5, 3:4, and 9:16 aspect ratios', () => {
    const rect45 = computeCropRect(1000, 1000, '4:5');
    expect(rect45.height).toBeCloseTo(920, 1);
    expect(rect45.width / rect45.height).toBeCloseTo(4 / 5, 4);
    expect(rect45.x).toBeCloseTo((1000 - rect45.width) / 2, 2);

    const rect34 = computeCropRect(600, 1200, '3:4');
    expect(rect34.width).toBeCloseTo(600 * 0.92, 1);
    expect(rect34.width / rect34.height).toBeCloseTo(3 / 4, 4);

    const rect916 = computeCropRect(1280, 720, '9:16');
    expect(rect916.height).toBeCloseTo(720 * 0.92, 1);
    expect(rect916.width / rect916.height).toBeCloseTo(9 / 16, 4);
  });

  it('reports body not visible when pose landmarks are missing or shoulders hidden', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];

    const missing = evaluatePoseAndExpression(shot, null, null, DEFAULT_EXPOSURE, false);
    expect(missing.isBodyVisible).toBe(false);
    expect(missing.postureScore).toBe(0);
    expect(missing.detectedLandmarks).toBeNull();

    const hiddenShoulders = makeLandmarks({
      11: { visibility: 0.1 },
      12: { visibility: 0.1 },
    });
    const occluded = evaluatePoseAndExpression(shot, hiddenShoulders, null, DEFAULT_EXPOSURE, false);
    expect(occluded.isBodyVisible).toBe(false);
    expect(occluded.postureScore).toBe(0);
  });

  it('scores an aligned pose and expression high and emits the lock cue', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const landmarks = makeLandmarks();

    const result = evaluatePoseAndExpression(
      shot,
      landmarks,
      ALIGNED_SOFT_EDITORIAL,
      DEFAULT_EXPOSURE,
      false
    );

    expect(result.isBodyVisible).toBe(true);
    expect(result.isFaceVisible).toBe(true);
    expect(result.postureScore).toBeGreaterThanOrEqual(85);
    expect(result.expressionScore).toBe(100);
    expect(result.activeCue).toBe('Hold right there — perfect alignment');
  });

  it('prioritizes posture cues before expression cues when a joint is misaligned', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    // Fold left wrist tightly toward left shoulder so leftElbow deviates far from target 158°
    const bentLeftArm = makeLandmarks({
      15: { x: 0.6, y: 0.38 },
    });

    const result = evaluatePoseAndExpression(
      shot,
      bentLeftArm,
      ALIGNED_SOFT_EDITORIAL,
      DEFAULT_EXPOSURE,
      false
    );

    expect(result.postureScore).toBeLessThan(85);
    const leftElbowEval = result.joints.find((j) => j.id === 'leftElbow');
    expect(leftElbowEval?.aligned).toBe(false);
    expect(result.activeCue).toBe(leftElbowEval?.cue);
  });

  it('emits an expression cue when posture is aligned but expression misses the profile', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const landmarks = makeLandmarks();
    const bigSmile: BlendshapeCategory[] = [
      { categoryName: 'mouthSmileLeft', score: 0.85 },
      { categoryName: 'mouthSmileRight', score: 0.85 },
      { categoryName: 'jawOpen', score: 0.04 },
      { categoryName: 'browDownLeft', score: 0.05 },
    ];

    const result = evaluatePoseAndExpression(shot, landmarks, bigSmile, DEFAULT_EXPOSURE, false);
    expect(result.postureScore).toBeGreaterThanOrEqual(85);
    expect(result.expressionScore).toBeLessThan(75);
    expect(result.activeCue).toContain('smile');
  });

  it('mirrors normalized X coordinates when mirrored=true', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const landmarks = makeLandmarks({ 0: { x: 0.3, y: 0.24 } });

    const mirrored = evaluatePoseAndExpression(
      shot,
      landmarks,
      ALIGNED_SOFT_EDITORIAL,
      DEFAULT_EXPOSURE,
      true
    );

    expect(mirrored.detectedLandmarks?.[0].x).toBeCloseTo(0.7, 5);
  });

  describe('gating helpers and orientation', () => {
    const baseShot = SAMPLE_SHOOT_PACKS[0].shots[0];

    it('resolves effectiveOrientation from postureOrientation or camera.framingMode', () => {
      expect(effectiveOrientation(baseShot)).toBe('standing');
      expect(effectiveOrientation(SAMPLE_SHOOT_PACKS[3].shots[0])).toBe('seated');
      expect(
        effectiveOrientation({
          ...baseShot,
          postureOrientation: 'prone_reclining',
        })
      ).toBe('prone_reclining');
    });

    it('evaluates isExpressionGatedShot and isSkeletonGatedShot flags accurately', () => {
      expect(isExpressionGatedShot(baseShot)).toBe(true);
      expect(isSkeletonGatedShot(baseShot)).toBe(true);

      expect(isExpressionGatedShot({ ...baseShot, requireExpressionLock: false })).toBe(false);
      expect(isExpressionGatedShot({ ...baseShot, faceless: true })).toBe(false);
      expect(isExpressionGatedShot({ ...baseShot, gaze: 'face_hidden' })).toBe(false);
      expect(isExpressionGatedShot({ ...baseShot, facelessMode: 'native_faceless' })).toBe(false);

      expect(isSkeletonGatedShot({ ...baseShot, requireSkeletonLock: false })).toBe(false);
    });

    it('enforces canAutoShutterLock across all four gating combinations', () => {
      // Both gated (default)
      expect(
        canAutoShutterLock(baseShot, { isBodyVisible: true, postureScore: 80, expressionScore: 76 })
      ).toBe(true);
      expect(
        canAutoShutterLock(baseShot, { isBodyVisible: true, postureScore: 80, expressionScore: 65 })
      ).toBe(false);

      // Skeleton gated, expression ungated
      const facelessShot: ShotDirective = { ...baseShot, faceless: true, requireExpressionLock: false };
      expect(
        canAutoShutterLock(facelessShot, { isBodyVisible: true, postureScore: 78, expressionScore: 65 })
      ).toBe(true);
      expect(
        canAutoShutterLock(facelessShot, { isBodyVisible: false, postureScore: 95, expressionScore: 100 })
      ).toBe(false);

      // Skeleton ungated, expression gated (e.g. tight close-up)
      const exprOnlyShot: ShotDirective = { ...baseShot, requireSkeletonLock: false };
      expect(
        canAutoShutterLock(exprOnlyShot, { isBodyVisible: false, postureScore: 0, expressionScore: 75 })
      ).toBe(true);
      expect(
        canAutoShutterLock(exprOnlyShot, { isBodyVisible: false, postureScore: 100, expressionScore: 74 })
      ).toBe(false);

      // Both ungated (framing-only): never auto-shutters blindly
      const framingOnlyShot: ShotDirective = {
        ...baseShot,
        requireSkeletonLock: false,
        requireExpressionLock: false,
      };
      expect(
        canAutoShutterLock(framingOnlyShot, { isBodyVisible: true, postureScore: 100, expressionScore: 100 })
      ).toBe(false);
    });
  });

  describe('faceless, face_hidden, and optional skeleton gating', () => {
    const baseShot = SAMPLE_SHOOT_PACKS[0].shots[0];

    it('unblocks faceless and allowLipsCrop shots when faceBlendshapes are missing', () => {
      const lipsCropShot: ShotDirective = {
        ...baseShot,
        faceless: true,
        allowLipsCrop: true,
        requireExpressionLock: false,
      };

      const result = evaluatePoseAndExpression(
        lipsCropShot,
        makeLandmarks(),
        null,
        DEFAULT_EXPOSURE,
        false
      );

      expect(result.isBodyVisible).toBe(true);
      expect(result.isFaceVisible).toBe(false);
      expect(result.expressionScore).toBe(100);
      expect(result.expressionCue).toBe('Faceless framing ready (lips crop)');
      expect(result.overallScore).toBe(result.postureScore);
      expect(result.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(lipsCropShot, result)).toBe(true);
    });

    it('unblocks face_hidden and generic requireExpressionLock=false shots without face cues', () => {
      const faceHiddenShot: ShotDirective = {
        ...baseShot,
        gaze: 'face_hidden',
      };
      const hiddenRes = evaluatePoseAndExpression(
        faceHiddenShot,
        makeLandmarks(),
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(hiddenRes.expressionScore).toBe(100);
      expect(hiddenRes.expressionCue).toBe('Back-view / face-hidden pose');
      expect(hiddenRes.overallScore).toBe(hiddenRes.postureScore);
      expect(hiddenRes.activeCue).not.toContain('light');

      const optionalExprShot: ShotDirective = {
        ...baseShot,
        requireExpressionLock: false,
      };
      const optRes = evaluatePoseAndExpression(
        optionalExprShot,
        makeLandmarks(),
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(optRes.expressionScore).toBe(100);
      expect(optRes.expressionCue).toBe('Expression gating optional');
      expect(optRes.overallScore).toBe(optRes.postureScore);
    });

    it('floors expressionScore >= 85 on auto_crop_faceless even if face is visible with mismatched expression', () => {
      const autoCropShot: ShotDirective = {
        ...baseShot,
        faceless: true,
        facelessMode: 'auto_crop_faceless',
        requireExpressionLock: false,
      };
      const bigSmile: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.9 },
        { categoryName: 'mouthSmileRight', score: 0.9 },
      ];

      const result = evaluatePoseAndExpression(
        autoCropShot,
        makeLandmarks(),
        bigSmile,
        DEFAULT_EXPOSURE,
        false
      );

      expect(result.isFaceVisible).toBe(true);
      expect(result.expressionScore).toBeGreaterThanOrEqual(85);
      expect(result.overallScore).toBe(result.postureScore);
      expect(result.activeCue).toBe('Hold right there — perfect alignment');
    });

    it('supports framing-only shots when requireSkeletonLock=false and requireExpressionLock=false', () => {
      const framingShot: ShotDirective = {
        ...baseShot,
        requireSkeletonLock: false,
        requireExpressionLock: false,
        jointTargets: [],
      };

      const result = evaluatePoseAndExpression(framingShot, null, null, DEFAULT_EXPOSURE, false);

      expect(result.isBodyVisible).toBe(false);
      expect(result.postureScore).toBe(100);
      expect(result.expressionScore).toBe(100);
      expect(result.overallScore).toBe(100);
      expect(result.activeCue).toBe('Framing guide active — tap 3s Timer or Shutter when ready');
      expect(canAutoShutterLock(framingShot, result)).toBe(false);
    });

    it('still evaluates faceBlendshapes when requireSkeletonLock=false and expression gating is enabled', () => {
      const closeUpExprShot: ShotDirective = {
        ...baseShot,
        requireSkeletonLock: false,
      };

      // Missing face still blocks expression-gated close-up and suspends expression score
      const noFace = evaluatePoseAndExpression(closeUpExprShot, null, null, DEFAULT_EXPOSURE, false);
      expect(noFace.isBodyVisible).toBe(false);
      expect(noFace.postureScore).toBe(100);
      expect(noFace.expressionScore).toBe(0);
      expect(noFace.expressionSuspended).toBe(true);
      expect(noFace.overallScore).toBe(0);
      expect(noFace.activeCue).toBe('Bring your face clearly into the light');
      expect(canAutoShutterLock(closeUpExprShot, noFace)).toBe(false);

      // Aligned face unlocks auto-shutter even without shoulders in frame
      const alignedFace = evaluatePoseAndExpression(
        closeUpExprShot,
        null,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(alignedFace.isBodyVisible).toBe(false);
      expect(alignedFace.postureScore).toBe(100);
      expect(alignedFace.expressionScore).toBe(100);
      expect(alignedFace.overallScore).toBe(100);
      expect(alignedFace.expressionCue).toBe('Editorial Gaze locked');
      expect(alignedFace.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(closeUpExprShot, alignedFace)).toBe(true);
    });

    it('skips framingCue and jointTargets scoring when requireSkeletonLock=false even if shoulders are visible', () => {
      // Misaligned left arm and oversized shoulderSpan > 0.62 that would otherwise fail skeleton checks
      const misalignedAndTooClose = makeLandmarks({
        11: { x: 0.9, y: 0.37, visibility: 0.99 },
        12: { x: 0.1, y: 0.355, visibility: 0.99 },
        15: { x: 0.6, y: 0.38, visibility: 0.99 },
      });

      const exprOnlyShot: ShotDirective = {
        ...baseShot,
        requireSkeletonLock: false,
      };

      const exprAlignedRes = evaluatePoseAndExpression(
        exprOnlyShot,
        misalignedAndTooClose,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(exprAlignedRes.isBodyVisible).toBe(true);
      expect(exprAlignedRes.postureScore).toBe(100);
      expect(exprAlignedRes.expressionScore).toBe(100);
      expect(exprAlignedRes.overallScore).toBe(100);
      expect(exprAlignedRes.joints.every((j) => j.aligned && j.score === 100)).toBe(true);
      expect(exprAlignedRes.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(exprOnlyShot, exprAlignedRes)).toBe(true);

      const bigSmile: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.85 },
        { categoryName: 'mouthSmileRight', score: 0.85 },
        { categoryName: 'jawOpen', score: 0.04 },
        { categoryName: 'browDownLeft', score: 0.05 },
      ];
      const exprMisalignedRes = evaluatePoseAndExpression(
        exprOnlyShot,
        misalignedAndTooClose,
        bigSmile,
        DEFAULT_EXPOSURE,
        false
      );
      expect(exprMisalignedRes.isBodyVisible).toBe(true);
      expect(exprMisalignedRes.postureScore).toBe(100);
      expect(exprMisalignedRes.expressionScore).toBeLessThan(75);
      expect(exprMisalignedRes.overallScore).toBe(exprMisalignedRes.expressionScore);
      expect(exprMisalignedRes.activeCue).toContain('smile');
      expect(exprMisalignedRes.activeCue).not.toContain('Step back');
      expect(canAutoShutterLock(exprOnlyShot, exprMisalignedRes)).toBe(false);

      const framingOnlyShot: ShotDirective = {
        ...baseShot,
        requireSkeletonLock: false,
        requireExpressionLock: false,
      };
      const framingVisibleRes = evaluatePoseAndExpression(
        framingOnlyShot,
        misalignedAndTooClose,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(framingVisibleRes.isBodyVisible).toBe(true);
      expect(framingVisibleRes.postureScore).toBe(100);
      expect(framingVisibleRes.expressionScore).toBe(100);
      expect(framingVisibleRes.overallScore).toBe(100);
      expect(framingVisibleRes.joints.every((j) => j.aligned && j.score === 100)).toBe(true);
      expect(framingVisibleRes.activeCue).toBe(
        'Framing guide active — tap 3s Timer or Shutter when ready'
      );
      expect(canAutoShutterLock(framingOnlyShot, framingVisibleRes)).toBe(false);
    });
  });

  describe('reclining, prone, and back-view geometry', () => {
    const baseShot = SAMPLE_SHOOT_PACKS[0].shots[0];

    it('accepts relaxed shoulder visibility (> 0.22) for prone_reclining or face_hidden with hip/elbow support', () => {
      const backShot: ShotDirective = {
        ...baseShot,
        gaze: 'face_hidden',
        faceless: true,
        requireExpressionLock: false,
      };

      const lowVisWithSupport = makeLandmarks({
        11: { visibility: 0.24 },
        12: { visibility: 0.25 },
        23: { visibility: 0.3 },
      });
      const accepted = evaluatePoseAndExpression(
        backShot,
        lowVisWithSupport,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(accepted.isBodyVisible).toBe(true);

      const lowVisWithoutSupport = makeLandmarks({
        11: { visibility: 0.24 },
        12: { visibility: 0.25 },
        13: { visibility: 0.1 },
        14: { visibility: 0.1 },
        23: { visibility: 0.1 },
        24: { visibility: 0.1 },
      });
      const rejected = evaluatePoseAndExpression(
        backShot,
        lowVisWithoutSupport,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(rejected.isBodyVisible).toBe(false);
    });

    it('normalizes back-view ±180° shoulderTilt and falls back to ears or 100-score when eyes are occluded', () => {
      const backShot: ShotDirective = {
        ...baseShot,
        gaze: 'face_hidden',
        faceless: true,
        requireExpressionLock: false,
        jointTargets: [
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 10,
            weight: 0.5,
            cueTooLow: 'Low',
            cueTooHigh: 'High',
          },
          {
            id: 'headTilt',
            label: 'Head Line',
            targetDeg: 0,
            toleranceDeg: 10,
            weight: 0.5,
            cueTooLow: 'Low',
            cueTooHigh: 'High',
          },
        ],
      };

      // Back view: LEFT landmarks are on viewer left (x < RIGHT.x), eyes occluded, ears level
      const backWithEars = makeLandmarks({
        2: { visibility: 0.1 }, // LEFT_EYE occluded
        5: { visibility: 0.1 }, // RIGHT_EYE occluded
        7: { x: 0.44, y: 0.23, visibility: 0.85 }, // LEFT_EAR
        8: { x: 0.56, y: 0.23, visibility: 0.85 }, // RIGHT_EAR
        11: { x: 0.39, y: 0.4, visibility: 0.9 }, // LEFT_SHOULDER
        12: { x: 0.61, y: 0.4, visibility: 0.9 }, // RIGHT_SHOULDER
      });

      const earRes = evaluatePoseAndExpression(backShot, backWithEars, null, DEFAULT_EXPOSURE, false);
      const shoulderEval = earRes.joints.find((j) => j.id === 'shoulderTilt');
      const headEval = earRes.joints.find((j) => j.id === 'headTilt');
      expect(shoulderEval?.measuredDeg).toBe(0);
      expect(shoulderEval?.aligned).toBe(true);
      expect(headEval?.measuredDeg).toBe(0);
      expect(headEval?.aligned).toBe(true);
      expect(earRes.postureScore).toBe(100);

      // Both eyes and ears occluded -> headTilt still aligned: true, score: 100
      const backNoEyesOrEars = makeLandmarks({
        2: { visibility: 0.1 },
        5: { visibility: 0.1 },
        7: { visibility: 0.1 },
        8: { visibility: 0.1 },
        11: { x: 0.39, y: 0.4, visibility: 0.9 },
        12: { x: 0.61, y: 0.4, visibility: 0.9 },
      });
      const noEarRes = evaluatePoseAndExpression(
        backShot,
        backNoEyesOrEars,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      const headOccluded = noEarRes.joints.find((j) => j.id === 'headTilt');
      expect(headOccluded?.aligned).toBe(true);
      expect(headOccluded?.score).toBe(100);
    });

    it('computes prone_reclining torsoLean from horizontal and uses bodySpan framing check', () => {
      const recliningShot: ShotDirective = {
        ...baseShot,
        postureOrientation: 'prone_reclining',
        faceless: true,
        requireExpressionLock: false,
        jointTargets: [
          {
            id: 'torsoLean',
            label: 'Torso Arch',
            targetDeg: 25,
            toleranceDeg: 15,
            weight: 1,
            cueTooLow: 'Prop higher',
            cueTooHigh: 'Lower chest',
          },
        ],
      };

      // Propped on elbows facing left (midShoulder higher than midHip: dy = -0.2, dx = -0.4 -> ~+27°)
      const proppedLeft = makeLandmarks({
        11: { x: 0.34, y: 0.36, visibility: 0.9 },
        12: { x: 0.26, y: 0.36, visibility: 0.9 }, // narrow foreshortened shoulderSpan = 0.08
        23: { x: 0.72, y: 0.56, visibility: 0.9 },
        24: { x: 0.68, y: 0.56, visibility: 0.9 }, // torsoLength ~ 0.45 (> 0.14)
      });
      const proppedRes = evaluatePoseAndExpression(
        recliningShot,
        proppedLeft,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      const torsoEval = proppedRes.joints.find((j) => j.id === 'torsoLean');
      expect(torsoEval?.measuredDeg).toBeGreaterThanOrEqual(20);
      expect(torsoEval?.measuredDeg).toBeLessThanOrEqual(35);
      expect(torsoEval?.aligned).toBe(true);
      // Side-lying foreshortened shoulderSpan (0.08) must NOT trigger "Step a little closer"
      expect(proppedRes.activeCue).toBe('Hold right there — perfect alignment');

      // Flat horizontal facing right -> torsoLean reads 0°
      const flatHorizontal = makeLandmarks({
        11: { x: 0.7, y: 0.5, visibility: 0.9 },
        12: { x: 0.7, y: 0.58, visibility: 0.9 },
        23: { x: 0.3, y: 0.5, visibility: 0.9 },
        24: { x: 0.3, y: 0.58, visibility: 0.9 },
      });
      const flatRes = evaluatePoseAndExpression(
        recliningShot,
        flatHorizontal,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(flatRes.joints[0].measuredDeg).toBe(0);

      // Too close when bodySpan > 0.72
      const tooClose = makeLandmarks({
        11: { x: 0.1, y: 0.4, visibility: 0.9 },
        12: { x: 0.1, y: 0.48, visibility: 0.9 },
        23: { x: 0.9, y: 0.5, visibility: 0.9 },
        24: { x: 0.9, y: 0.58, visibility: 0.9 },
      });
      const closeRes = evaluatePoseAndExpression(recliningShot, tooClose, null, DEFAULT_EXPOSURE, false);
      expect(closeRes.activeCue).toContain('Step back slightly');
    });

    it('preserves anatomical left/right sign for back-view shoulderTilt and ear headTilt (R5-A)', () => {
      const bes1 = LEGACY_BACK_VIEW_PACK.shots[0]; // bes-1: targetDeg -5, right shoulder dropped
      const exposure = DEFAULT_EXPOSURE;

      // Matching bes-1 reference: right shoulder lower (0.41 > 0.39) in back-view (left.x < right.x)
      const bes1Aligned = makeLandmarks({
        2: { visibility: 0.1 },
        5: { visibility: 0.1 },
        7: { x: 0.44, y: 0.23, visibility: 0.9 },
        8: { x: 0.56, y: 0.23, visibility: 0.9 },
        11: { x: 0.39, y: 0.39, visibility: 0.98 }, // LEFT_SHOULDER
        12: { x: 0.61, y: 0.41, visibility: 0.98 }, // RIGHT_SHOULDER (lower)
        13: { x: 0.34, y: 0.59, visibility: 0.95 },
        15: { x: 0.38, y: 0.74, visibility: 0.95 },
      });
      const alignedRes = evaluatePoseAndExpression(bes1, bes1Aligned, null, exposure, false);
      const alignedShoulder = alignedRes.joints.find((j) => j.id === 'shoulderTilt');
      expect(alignedShoulder?.measuredDeg).toBe(-5);
      expect(alignedShoulder?.score).toBe(100);
      expect(alignedRes.activeCue).toBe('Hold right there — perfect alignment');

      // Right shoulder dropped much too far (-34° < target -5°) -> cueTooLow asks to drop LEFT shoulder
      const rightTooLow = makeLandmarks({
        2: { visibility: 0.1 },
        5: { visibility: 0.1 },
        7: { x: 0.44, y: 0.21, visibility: 0.9 },
        8: { x: 0.56, y: 0.26, visibility: 0.9 }, // right ear lower -> negative headTilt
        11: { x: 0.39, y: 0.34, visibility: 0.98 },
        12: { x: 0.61, y: 0.49, visibility: 0.98 },
        13: { x: 0.34, y: 0.59, visibility: 0.95 },
        15: { x: 0.38, y: 0.74, visibility: 0.95 },
      });
      const rightTooLowRes = evaluatePoseAndExpression(bes1, rightTooLow, null, exposure, false);
      expect(rightTooLowRes.joints.find((j) => j.id === 'shoulderTilt')?.measuredDeg).toBeLessThan(-25);
      expect(rightTooLowRes.joints.find((j) => j.id === 'headTilt')?.measuredDeg).toBeLessThan(-15);
      expect(rightTooLowRes.activeCue).toBe('Drop your left shoulder slightly');

      // Left shoulder dropped (+34° > target -5°) -> cueTooHigh asks to drop RIGHT shoulder
      const leftTooLow = makeLandmarks({
        2: { visibility: 0.1 },
        5: { visibility: 0.1 },
        7: { x: 0.44, y: 0.23, visibility: 0.9 },
        8: { x: 0.56, y: 0.23, visibility: 0.9 },
        11: { x: 0.39, y: 0.49, visibility: 0.98 },
        12: { x: 0.61, y: 0.34, visibility: 0.98 },
        13: { x: 0.34, y: 0.59, visibility: 0.95 },
        15: { x: 0.38, y: 0.74, visibility: 0.95 },
      });
      const leftTooLowRes = evaluatePoseAndExpression(bes1, leftTooLow, null, exposure, false);
      expect(leftTooLowRes.joints.find((j) => j.id === 'shoulderTilt')?.measuredDeg).toBeGreaterThan(25);
      expect(leftTooLowRes.activeCue).toBe('Drop your right shoulder gently away from your ear');
    });

    it('uses 3D depth on prone_reclining (bes-2) to avoid perspective-foreshortened torsoLean and elbow collapse (R5-B)', () => {
      const bes2 = LEGACY_BACK_VIEW_PACK.shots[1];
      // 3/4 mattress-level perspective: small 2D dx between midShoulder and midHip, large depth dz = -0.48
      const threeQuarterReclining = makeLandmarks({
        11: { x: 0.551, y: 0.521, z: -0.443, visibility: 0.99 },
        12: { x: 0.378, y: 0.563, z: -0.518, visibility: 0.99 },
        14: { x: 0.399, y: 0.776, z: -0.689, visibility: 0.79 }, // RIGHT_ELBOW
        16: { x: 0.413, y: 0.672, z: -0.835, visibility: 0.62 }, // RIGHT_WRIST pointing toward camera
        23: { x: 0.535, y: 0.785, z: 0.021, visibility: 0.95 },
        24: { x: 0.426, y: 0.807, z: -0.02, visibility: 0.91 },
      });

      const res = evaluatePoseAndExpression(bes2, threeQuarterReclining, null, DEFAULT_EXPOSURE, false);
      const torsoEval = res.joints.find((j) => j.id === 'torsoLean');
      const elbowEval = res.joints.find((j) => j.id === 'rightElbow');

      expect(torsoEval?.measuredDeg).toBeGreaterThanOrEqual(20);
      expect(torsoEval?.measuredDeg).toBeLessThanOrEqual(35);
      expect(torsoEval?.aligned).toBe(true);
      expect(elbowEval?.measuredDeg).toBeGreaterThanOrEqual(80);
      expect(elbowEval?.measuredDeg).toBeLessThanOrEqual(115);
      expect(elbowEval?.aligned).toBe(true);
      expect(res.postureScore).toBeGreaterThanOrEqual(85);
      expect(canAutoShutterLock(bes2, res)).toBe(true);
    });

    it('uses 3D depth for prone_reclining (bes-2) shoulderTilt foreshortening, preserves mirror symmetry, and falls back when z is omitted', () => {
      const bes2 = LEGACY_BACK_VIEW_PACK.shots[1];
      // Observed 08-bes2-reclining.mp4 foreshortened shoulder geometry: dx ≈ 0.123, dy ≈ -0.079, dz ≈ -0.220
      const foreshortenedReclining = makeLandmarks({
        11: { x: 0.523, y: 0.481, z: -0.52, visibility: 0.99 },
        12: { x: 0.4, y: 0.56, z: -0.3, visibility: 0.99 },
        14: { x: 0.41, y: 0.77, z: -0.47, visibility: 0.85 },
        16: { x: 0.425, y: 0.67, z: -0.63, visibility: 0.8 },
        23: { x: 0.535, y: 0.785, z: 0.021, visibility: 0.95 },
        24: { x: 0.426, y: 0.807, z: -0.02, visibility: 0.91 },
      });

      const res = evaluatePoseAndExpression(bes2, foreshortenedReclining, null, DEFAULT_EXPOSURE, false);
      const shoulderEval = res.joints.find((j) => j.id === 'shoulderTilt');

      expect(shoulderEval?.measuredDeg).toBeGreaterThanOrEqual(-20);
      expect(shoulderEval?.measuredDeg).toBeLessThanOrEqual(-14);
      expect(shoulderEval?.score).toBeGreaterThanOrEqual(55);
      expect(res.postureScore).toBeGreaterThanOrEqual(78);
      expect(canAutoShutterLock(bes2, res)).toBe(true);

      // Camera-mirror symmetry: mirrored=true produces identical scores, angles, cues, and lock decision
      const mirroredRes = evaluatePoseAndExpression(
        bes2,
        foreshortenedReclining,
        null,
        DEFAULT_EXPOSURE,
        true
      );
      expect(mirroredRes.joints).toEqual(res.joints);
      expect(mirroredRes.postureScore).toBe(res.postureScore);
      expect(mirroredRes.activeCue).toBe(res.activeCue);
      expect(canAutoShutterLock(bes2, mirroredRes)).toBe(true);

      // z === undefined fallback remains 2D-compatible
      const noZReclining = makeLandmarks({
        11: { x: 0.52, y: 0.48, visibility: 0.99 },
        12: { x: 0.4, y: 0.56, visibility: 0.99 },
        14: { x: 0.41, y: 0.77, visibility: 0.85 },
        16: { x: 0.425, y: 0.67, visibility: 0.8 },
        23: { x: 0.535, y: 0.785, visibility: 0.95 },
        24: { x: 0.426, y: 0.807, visibility: 0.91 },
      });
      const noZRes = evaluatePoseAndExpression(bes2, noZReclining, null, DEFAULT_EXPOSURE, false);
      expect(noZRes.joints.find((j) => j.id === 'shoulderTilt')?.measuredDeg).toBe(-34);
    });

    it('still blocks lock when prone_reclining (bes-2) has genuine steep vertical shoulderTilt', () => {
      const bes2 = LEGACY_BACK_VIEW_PACK.shots[1];

      // Steep negative dy (-0.18) relative to 3D hypot(dx=0.12, dz=-0.20) -> -38°
      const steepNegative = makeLandmarks({
        11: { x: 0.52, y: 0.42, z: -0.5, visibility: 0.99 },
        12: { x: 0.4, y: 0.6, z: -0.3, visibility: 0.99 },
        14: { x: 0.41, y: 0.81, z: -0.47, visibility: 0.85 },
        16: { x: 0.425, y: 0.71, z: -0.63, visibility: 0.8 },
        23: { x: 0.535, y: 0.785, z: 0.021, visibility: 0.95 },
        24: { x: 0.426, y: 0.807, z: -0.02, visibility: 0.91 },
      });
      const negRes = evaluatePoseAndExpression(bes2, steepNegative, null, DEFAULT_EXPOSURE, false);
      const negShoulder = negRes.joints.find((j) => j.id === 'shoulderTilt');
      expect(negShoulder?.score).toBeLessThan(55);
      expect(negRes.activeCue).toBe('Level your shoulders across the bed');
      expect(canAutoShutterLock(bes2, negRes)).toBe(false);

      // Steep positive dy (+0.18) -> +38°
      const steepPositive = makeLandmarks({
        11: { x: 0.52, y: 0.6, z: -0.5, visibility: 0.99 },
        12: { x: 0.4, y: 0.42, z: -0.3, visibility: 0.99 },
        14: { x: 0.41, y: 0.63, z: -0.47, visibility: 0.85 },
        16: { x: 0.425, y: 0.53, z: -0.63, visibility: 0.8 },
        23: { x: 0.535, y: 0.785, z: 0.021, visibility: 0.95 },
        24: { x: 0.426, y: 0.807, z: -0.02, visibility: 0.91 },
      });
      const posRes = evaluatePoseAndExpression(bes2, steepPositive, null, DEFAULT_EXPOSURE, false);
      const posShoulder = posRes.joints.find((j) => j.id === 'shoulderTilt');
      expect(posShoulder?.score).toBeLessThan(55);
      expect(posRes.activeCue).toBe('Relax your upper shoulder downward');
      expect(canAutoShutterLock(bes2, posRes)).toBe(false);
    });

    it('applies 3D depth to prone_reclining headTilt while preserving strict 2D tilt on standing and seated poses', () => {
      const recliningHeadShot: ShotDirective = {
        ...LEGACY_BACK_VIEW_PACK.shots[1],
        jointTargets: [
          {
            id: 'headTilt',
            label: 'Head Line',
            targetDeg: 0,
            toleranceDeg: 12,
            weight: 1,
            cueTooLow: 'Tilt head left',
            cueTooHigh: 'Tilt head right',
          },
        ],
      };
      // Foreshortened eye dx = 0.03, dy = -0.015, depth dz = -0.10 -> 3D ~ -8° (2D would be -27°)
      const recliningHeadLandmarks = makeLandmarks({
        2: { x: 0.515, y: 0.28, z: -0.55, visibility: 0.99 },
        5: { x: 0.485, y: 0.295, z: -0.45, visibility: 0.99 },
        11: { x: 0.56, y: 0.45, z: -0.4, visibility: 0.99 },
        12: { x: 0.44, y: 0.45, z: -0.35, visibility: 0.99 },
      });
      const headRes = evaluatePoseAndExpression(
        recliningHeadShot,
        recliningHeadLandmarks,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      const headEval = headRes.joints.find((j) => j.id === 'headTilt');
      expect(headEval?.measuredDeg).toBe(-8);
      expect(headEval?.score).toBeGreaterThanOrEqual(76);
      expect(headEval?.aligned).toBe(true);

      // Standing (wle-2) and seated (nls-2) must stay strictly 2D even when |dz| is huge
      const turnedWithLargeDz = makeLandmarks({
        11: { x: 0.59, y: 0.49, z: -0.9, visibility: 0.99 },
        12: { x: 0.41, y: 0.41, z: 0.0, visibility: 0.99 }, // dx=0.18, dy=0.08, dz=-0.90 -> 2D 24° (not 3D 5°)
      });

      const wle2: ShotDirective = { ...SAMPLE_SHOOT_PACKS[0].shots[1], requireExpressionLock: false };
      const standingShoulder = evaluatePoseAndExpression(
        wle2,
        turnedWithLargeDz,
        null,
        DEFAULT_EXPOSURE,
        false
      ).joints.find((j) => j.id === 'shoulderTilt');
      expect(standingShoulder?.measuredDeg).toBe(24);
      expect(standingShoulder?.aligned).toBe(false);

      const nls2: ShotDirective = { ...SAMPLE_SHOOT_PACKS[2].shots[1], requireExpressionLock: false };
      const seatedShoulder = evaluatePoseAndExpression(
        nls2,
        turnedWithLargeDz,
        null,
        DEFAULT_EXPOSURE,
        false
      ).joints.find((j) => j.id === 'shoulderTilt');
      expect(seatedShoulder?.measuredDeg).toBe(24);
      expect(seatedShoulder?.aligned).toBe(false);
    });

    it('sanitizes non-finite z (NaN, ±Infinity) and rejects non-finite scores in canAutoShutterLock', () => {
      const bes2 = LEGACY_BACK_VIEW_PACK.shots[1];

      // Steep vertical shoulder tilt with non-finite z must stay finite and NOT flatten to 0° / 100
      for (const [zLeft, zRight, zElbow, zWrist, zHip] of [
        [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NEGATIVE_INFINITY, Number.NaN],
        [Number.NEGATIVE_INFINITY, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.POSITIVE_INFINITY],
      ] as const) {
        const nonFiniteLandmarks = makeLandmarks({
          11: { x: 0.52, y: 0.42, z: zLeft, visibility: 0.99 },
          12: { x: 0.4, y: 0.6, z: zRight, visibility: 0.99 },
          14: { x: 0.41, y: 0.81, z: zElbow, visibility: 0.85 },
          16: { x: 0.425, y: 0.71, z: zWrist, visibility: 0.8 },
          23: { x: 0.535, y: 0.785, z: zHip, visibility: 0.95 },
          24: { x: 0.426, y: 0.807, z: zLeft, visibility: 0.91 },
        });
        const res = evaluatePoseAndExpression(bes2, nonFiniteLandmarks, null, DEFAULT_EXPOSURE, false);

        expect(Number.isFinite(res.postureScore)).toBe(true);
        for (const joint of res.joints) {
          expect(Number.isFinite(joint.measuredDeg)).toBe(true);
          expect(Number.isFinite(joint.score)).toBe(true);
        }
        const shoulder = res.joints.find((j) => j.id === 'shoulderTilt');
        expect(shoulder?.measuredDeg).toBeLessThan(-25);
        expect(shoulder?.score).toBeLessThan(55);
        expect(canAutoShutterLock(bes2, res)).toBe(false);
      }

      const validJoint = {
        id: 'shoulderTilt' as const,
        label: 'Shoulder Balance',
        score: 95,
        measuredDeg: 0,
        targetDeg: 0,
        aligned: true,
        visible: true,
        cue: null,
      };
      const exprShot: ShotDirective = {
        ...baseShot,
        faceless: false,
        gaze: 'direct_camera',
        requireExpressionLock: true,
      };

      for (const badScore of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(
          canAutoShutterLock(bes2, {
            isBodyVisible: true,
            postureScore: badScore,
            expressionScore: 100,
            joints: [validJoint],
          })
        ).toBe(false);

        expect(
          canAutoShutterLock(bes2, {
            isBodyVisible: true,
            postureScore: 95,
            expressionScore: 100,
            joints: [{ ...validJoint, score: badScore }],
          })
        ).toBe(false);

        expect(
          canAutoShutterLock(exprShot, {
            isBodyVisible: true,
            postureScore: 95,
            expressionScore: badScore,
            joints: [validJoint],
          })
        ).toBe(false);
      }
    });

    it('avoids false "Step a little closer" on turned-torso shots (wle-2) while still flagging distant subjects (R5-C)', () => {
      const wle2 = SAMPLE_SHOOT_PACKS[0].shots[1]; // Over-Shoulder Glance (requireExpressionLock: false for pose isolation)
      const shot: ShotDirective = { ...wle2, requireExpressionLock: false };

      const turnedTorso = makeLandmarks({
        11: { x: 0.62, y: 0.45, visibility: 0.97 },
        12: { x: 0.5, y: 0.45, visibility: 0.97 }, // shoulderSpan = 0.12 < 0.14
        14: { x: 0.42, y: 0.62, visibility: 0.9 },
        16: { x: 0.46, y: 0.48, visibility: 0.9 },
        23: { x: 0.6, y: 0.88, visibility: 0.8 },
        24: { x: 0.5, y: 0.88, visibility: 0.8 }, // torsoLength = 0.43 >= 0.22
      });
      const turnedRes = evaluatePoseAndExpression(shot, turnedTorso, null, DEFAULT_EXPOSURE, false);
      expect(turnedRes.framingIssue).toBeNull();

      // Chest-up turned torso even when hips dip below visibility threshold (eyeSpan >= 0.03)
      const turnedChestUpNoHips = makeLandmarks({
        2: { x: 0.56, y: 0.26, visibility: 0.99 },
        5: { x: 0.47, y: 0.26, visibility: 0.99 }, // eyeSpan = 0.09
        11: { x: 0.62, y: 0.45, visibility: 0.97 },
        12: { x: 0.5, y: 0.45, visibility: 0.97 }, // shoulderSpan = 0.12 < 0.14
        23: { x: 0.6, y: 0.96, visibility: 0.2 },
        24: { x: 0.5, y: 0.96, visibility: 0.2 },
      });
      expect(
        evaluatePoseAndExpression(shot, turnedChestUpNoHips, null, DEFAULT_EXPOSURE, false).framingIssue
      ).toBeNull();

      const trulyDistant = makeLandmarks({
        2: { x: 0.505, y: 0.4, visibility: 0.9 },
        5: { x: 0.49, y: 0.4, visibility: 0.9 }, // eyeSpan = 0.015 < 0.03
        11: { x: 0.55, y: 0.45, visibility: 0.97 },
        12: { x: 0.45, y: 0.45, visibility: 0.97 }, // shoulderSpan = 0.10
        23: { x: 0.53, y: 0.6, visibility: 0.9 },
        24: { x: 0.47, y: 0.6, visibility: 0.9 }, // torsoLength = 0.15 < 0.22
      });
      const distantRes = evaluatePoseAndExpression(shot, trulyDistant, null, DEFAULT_EXPOSURE, false);
      expect(distantRes.framingIssue).toBe('Step a little closer toward the camera');
    });

    it('waives out-of-frame hips on chest-up shots (fsp-1) while gating hips on three-quarter shots (R5-D)', () => {
      const fsp1 = SAMPLE_SHOOT_PACKS[1].shots[1]; // framingMode: 'chest-up', includes torsoLean
      const warmSmile: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.72 },
        { categoryName: 'mouthSmileRight', score: 0.7 },
        { categoryName: 'cheekSquintLeft', score: 0.42 },
      ];
      const chestUpLandmarks = makeLandmarks({
        11: { x: 0.68, y: 0.52, visibility: 0.98 },
        12: { x: 0.34, y: 0.5, visibility: 0.98 },
        23: { x: 0.62, y: 1.09, visibility: 0.04 }, // Hips naturally below chest-up crop
        24: { x: 0.38, y: 1.09, visibility: 0.05 },
      });

      const chestRes = evaluatePoseAndExpression(fsp1, chestUpLandmarks, warmSmile, DEFAULT_EXPOSURE, false);
      const torsoChest = chestRes.joints.find((j) => j.id === 'torsoLean');
      expect(torsoChest?.visible).toBe(true);
      expect(torsoChest?.aligned).toBe(true);
      expect(chestRes.postureScore).toBeGreaterThanOrEqual(85);
      expect(chestRes.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(fsp1, chestRes)).toBe(true);

      // Three-quarter shot (wle-3) still requires hips in view for torsoLean
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const threeQuarterRes = evaluatePoseAndExpression(
        { ...wle3, requireExpressionLock: false },
        chestUpLandmarks,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      const torsoThreeQ = threeQuarterRes.joints.find((j) => j.id === 'torsoLean');
      expect(torsoThreeQ?.visible).toBe(false);
      expect(torsoThreeQ?.cue).toBe('Step back slightly so your hips are in view');
      expect(canAutoShutterLock(wle3, threeQuarterRes)).toBe(false);
    });

    it('accepts seated lap-resting wrist visibility (>= 0.30) while rejecting truly occluded arms (< 0.30) (R5-F)', () => {
      const nls1 = SAMPLE_SHOOT_PACKS[3].shots[0]; // Seated Candid Laugh
      const laughBlendshapes: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.76 },
        { categoryName: 'mouthSmileRight', score: 0.74 },
        { categoryName: 'jawOpen', score: 0.34 },
      ];
      const lapArmLandmarks = makeLandmarks({
        11: { x: 0.65, y: 0.43, visibility: 0.99 },
        12: { x: 0.41, y: 0.41, visibility: 0.99 },
        13: { x: 0.66, y: 0.63, visibility: 0.9 },
        14: { x: 0.34, y: 0.59, visibility: 0.8 },
        15: { x: 0.52, y: 0.66, visibility: 0.7 },
        16: { x: 0.48, y: 0.64, visibility: 0.36 }, // Partially tucked in lap
        23: { x: 0.61, y: 0.74, visibility: 0.95 },
        24: { x: 0.4, y: 0.74, visibility: 0.95 },
      });
      const visibleRes = evaluatePoseAndExpression(
        nls1,
        lapArmLandmarks,
        laughBlendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      expect(visibleRes.joints.find((j) => j.id === 'rightElbow')?.visible).toBe(true);
      expect(visibleRes.postureScore).toBeGreaterThanOrEqual(85);
      expect(canAutoShutterLock(nls1, visibleRes)).toBe(true);

      const occludedSeated = makeLandmarks({
        ...Object.fromEntries(
          [11, 12, 13, 14, 15, 23, 24].map((idx) => [idx, lapArmLandmarks[idx]])
        ),
        16: { x: 0.48, y: 0.64, visibility: 0.12 },
      });
      const occludedRes = evaluatePoseAndExpression(
        nls1,
        occludedSeated,
        laughBlendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      expect(occludedRes.joints.find((j) => j.id === 'rightElbow')?.visible).toBe(false);
      expect(canAutoShutterLock(nls1, occludedRes)).toBe(false);
    });
  });

  describe('drawViewfinderOverlay skeleton gating', () => {
    function createMockCtx() {
      const strokeColors: string[] = [];
      const ctx = {
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(() => {
          strokeColors.push(String(ctx.strokeStyle));
        }),
        ellipse: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        setLineDash: vi.fn(),
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
      } as unknown as CanvasRenderingContext2D;
      return { ctx, strokeColors };
    }

    it('draws brackets & rule-of-thirds always, and draws ghost skeleton only when skeleton-gated and opacity > 0', () => {
      const gatedShot = SAMPLE_SHOOT_PACKS[0].shots[0];
      const ungatedShot: ShotDirective = { ...gatedShot, requireSkeletonLock: false };
      const tel = {
        ...evaluatePoseAndExpression(ungatedShot, null, null, DEFAULT_EXPOSURE, false),
        isLocked: false,
        lockProgress: 0,
      };

      const { ctx: ctxUngated } = createMockCtx();
      drawViewfinderOverlay(ctxUngated, 600, 800, ungatedShot, tel, 0.7);
      expect(ctxUngated.moveTo).toHaveBeenCalled();
      expect(ctxUngated.ellipse).not.toHaveBeenCalled();
      expect(ctxUngated.arc).not.toHaveBeenCalled();

      const { ctx: ctxZeroOpacity } = createMockCtx();
      drawViewfinderOverlay(ctxZeroOpacity, 600, 800, gatedShot, tel, 0);
      expect(ctxZeroOpacity.moveTo).toHaveBeenCalled();
      expect(ctxZeroOpacity.ellipse).not.toHaveBeenCalled();

      const { ctx: ctxGated } = createMockCtx();
      drawViewfinderOverlay(ctxGated, 600, 800, gatedShot, tel, 0.7);
      expect(ctxGated.ellipse).toHaveBeenCalledTimes(1);
      expect(ctxGated.arc).toHaveBeenCalled();
    });

    it('keeps framing-only brackets neutral when overallScore is 100 and isLocked is false', () => {
      const framingOnlyShot = LEGACY_BACK_VIEW_PACK.shots[2];
      const framingTel = {
        ...evaluatePoseAndExpression(framingOnlyShot, null, null, DEFAULT_EXPOSURE, false),
        isLocked: false,
        lockProgress: 0,
      };
      expect(framingTel.overallScore).toBe(100);

      const { ctx: ctxFraming, strokeColors: framingColors } = createMockCtx();
      drawViewfinderOverlay(ctxFraming, 600, 800, framingOnlyShot, framingTel, 0.7);
      expect(framingColors[0]).toBe('rgba(245, 243, 239, 0.72)');
      expect(framingColors).not.toContain('#10B981');

      const gatedShot = SAMPLE_SHOOT_PACKS[0].shots[0];
      const { ctx: ctxGated, strokeColors: gatedColors } = createMockCtx();
      drawViewfinderOverlay(ctxGated, 600, 800, gatedShot, framingTel, 0.7);
      expect(gatedColors[0]).toBe('#10B981');
    });
  });

  describe('SAMPLE_SHOOT_PACKS legacy back-view pack', () => {
    it('preserves packs 0..2 and appends legacy-back-view-session at index 3', () => {
      expect(SAMPLE_SHOOT_PACKS[0].id).toBe('window-light-editorial');
      expect(SAMPLE_SHOOT_PACKS[1].id).toBe('executive-headshots');
      expect(SAMPLE_SHOOT_PACKS[2].id).toBe('modeling-comp-card');
      expect(SAMPLE_SHOOT_PACKS[3].id).toBe('natural-lifestyle-portraits');
      expect(SAMPLE_SHOOT_PACKS[4].id).toBe('free-shoot-timer');

      const backView = LEGACY_BACK_VIEW_PACK;
      expect(backView).toBeDefined();
      expect(backView.id).toBe('legacy-back-view-session');
      expect(backView.shots).toHaveLength(3);

      expect(backView.shots[0].gaze).toBe('face_hidden');
      expect(backView.shots[0].faceless).toBe(true);
      expect(backView.shots[0].facelessMode).toBe('native_faceless');
      expect(backView.shots[0].requireExpressionLock).toBe(false);

      expect(backView.shots[1].postureOrientation).toBe('prone_reclining');
      expect(backView.shots[1].faceless).toBe(true);
      expect(backView.shots[1].allowLipsCrop).toBe(false);
      expect(backView.shots[1].camera.aspectRatio).toBe('4:3');
      expect(backView.shots[1].requireExpressionLock).toBe(false);

      expect(backView.shots[2].requireSkeletonLock).toBe(false);
      expect(backView.shots[2].requireExpressionLock).toBe(false);
    });

    it('supports all 7 BC2 print aspects, normalizes 16:9/9:16, and gates non-frontal gazes safely', () => {
      for (const aspect of ['1:1', '4:5', '5:4', '3:4', '4:3', '2:3', '3:2'] as const) {
        expect(Number.isFinite(getAspectRatioNumeric(aspect))).toBe(true);
        expect(normalizePrintAspectRatio(aspect)).toBe(aspect);
      }
      expect(normalizePrintAspectRatio('16:9')).toBe('3:2');
      expect(normalizePrintAspectRatio('9:16')).toBe('2:3');
      expect(normalizePrintAspectRatio('unknown')).toBe('3:4');

      const base = SAMPLE_SHOOT_PACKS[0].shots[0];
      expect(isExpressionGatedShot({ ...base, gaze: 'direct_camera' })).toBe(true);
      expect(isExpressionGatedShot({ ...base, gaze: 'off_camera_window' })).toBe(true);
      expect(isExpressionGatedShot({ ...base, gaze: 'over_shoulder_camera' })).toBe(true);
      expect(isExpressionGatedShot({ ...base, gaze: 'eyes_down_closed' })).toBe(false);
      expect(isExpressionGatedShot({ ...base, gaze: 'detail_crop' })).toBe(false);
      expect(isExpressionGatedShot({ ...base, gaze: 'over_shoulder_away' })).toBe(false);
      expect(isExpressionGatedShot({ ...base, gaze: 'face_hidden' })).toBe(false);
    });
  });

  describe('eyes-free rear-camera coaching & plain expression cues', () => {
    it('uses plain physical brow instruction instead of unclear jargon on serene-chin-tilt', () => {
      const sereneShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        expressionId: 'serene-chin-tilt',
      };
      const landmarks = makeLandmarks();
      const tenseBrowBlendshapes: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.1 },
        { categoryName: 'browDownLeft', score: 0.72 },
        { categoryName: 'jawOpen', score: 0.05 },
      ];
      const res = evaluatePoseAndExpression(
        sereneShot,
        landmarks,
        tenseBrowBlendshapes,
        { status: 'balanced', luminance: 132 },
        false
      );
      expect(res.activeCue).not.toContain('Smooth out your forehead');
      expect(res.activeCue).toContain('Relax your eyebrows');
    });

    it('gives subject-relative left/right centering cues symmetrically for rear and front cameras', () => {
      const shot = { ...SAMPLE_SHOOT_PACKS[0].shots[0], requireExpressionLock: false };
      const exposure = { status: 'balanced' as const, luminance: 132 };

      // Subject on left edge of raw sensor frame (x ~ 0.12) -> step left on rear camera (mirrored=false)
      const leftEdgeRear = makeLandmarks({
        11: { x: 0.22, y: 0.37, visibility: 0.99 },
        12: { x: 0.02, y: 0.37, visibility: 0.99 },
      });
      const resRearLeft = evaluatePoseAndExpression(shot, leftEdgeRear, null, exposure, false);
      expect(resRearLeft.activeCue).toBe('Take one small step to your left');

      // Same raw sensor position with front camera mirror preview (mirrored=true) -> still step left
      const resFrontLeft = evaluatePoseAndExpression(shot, leftEdgeRear, null, exposure, true);
      expect(resFrontLeft.activeCue).toBe('Take one small step to your left');

      // Subject on right edge of raw sensor frame (x ~ 0.88) -> step right
      const rightEdgeRaw = makeLandmarks({
        11: { x: 0.98, y: 0.37, visibility: 0.99 },
        12: { x: 0.78, y: 0.37, visibility: 0.99 },
      });
      const resRearRight = evaluatePoseAndExpression(shot, rightEdgeRaw, null, exposure, false);
      expect(resRearRight.activeCue).toBe('Take one small step to your right');
      const resFrontRight = evaluatePoseAndExpression(shot, rightEdgeRaw, null, exposure, true);
      expect(resFrontRight.activeCue).toBe('Take one small step to your right');
    });

    it('inverts left/right centering cues for back-view poses while keeping mirrored=true/false symmetric', () => {
      const backViewShot = LEGACY_BACK_VIEW_PACK.shots[0]; // bes-1 (gaze: 'face_hidden')
      const standingFrontalMetaShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        gaze: 'direct_camera',
        requireExpressionLock: false,
      };
      const exposure = { status: 'balanced' as const, luminance: 132 };

      // Back-view subject near camera-left edge (x ~ 0.12, left shoulder x < right shoulder x)
      // Must step to THEIR RIGHT to move toward center (x -> 0.5)
      const backLeftEdge = makeLandmarks({
        11: { x: 0.02, y: 0.39, visibility: 0.99 }, // LEFT_SHOULDER
        12: { x: 0.22, y: 0.39, visibility: 0.99 }, // RIGHT_SHOULDER
      });
      expect(evaluatePoseAndExpression(backViewShot, backLeftEdge, null, exposure, false).activeCue).toBe(
        'Take one small step to your right'
      );
      expect(evaluatePoseAndExpression(backViewShot, backLeftEdge, null, exposure, true).activeCue).toBe(
        'Take one small step to your right'
      );

      // Back-view subject near camera-right edge (x ~ 0.88) -> step to THEIR LEFT
      const backRightEdge = makeLandmarks({
        11: { x: 0.78, y: 0.39, visibility: 0.99 },
        12: { x: 0.98, y: 0.39, visibility: 0.99 },
      });
      expect(evaluatePoseAndExpression(backViewShot, backRightEdge, null, exposure, false).activeCue).toBe(
        'Take one small step to your left'
      );
      expect(evaluatePoseAndExpression(backViewShot, backRightEdge, null, exposure, true).activeCue).toBe(
        'Take one small step to your left'
      );

      // Explicit away / over_shoulder_away gaze triggers back-facing inversion even if shoulders are close
      for (const gaze of ['away', 'over_shoulder_away'] as const) {
        const awayShot: ShotDirective = { ...standingFrontalMetaShot, gaze };
        expect(evaluatePoseAndExpression(awayShot, backLeftEdge, null, exposure, false).activeCue).toBe(
          'Take one small step to your right'
        );
        expect(evaluatePoseAndExpression(awayShot, backRightEdge, null, exposure, true).activeCue).toBe(
          'Take one small step to your left'
        );
      }

      // Anatomical shoulder fallback (LEFT_SHOULDER.x < RIGHT_SHOULDER.x - 0.02) on standing shot
      expect(
        evaluatePoseAndExpression(standingFrontalMetaShot, backLeftEdge, null, exposure, false).activeCue
      ).toBe('Take one small step to your right');
      expect(
        evaluatePoseAndExpression(standingFrontalMetaShot, backRightEdge, null, exposure, true).activeCue
      ).toBe('Take one small step to your left');
    });

    it('does not trigger anatomical back-view centering inversion on prone_reclining poses', () => {
      const recliningShot: ShotDirective = {
        ...LEGACY_BACK_VIEW_PACK.shots[1], // bes-2 prone_reclining
        requireExpressionLock: false,
      };
      const exposure = { status: 'balanced' as const, luminance: 132 };

      // Prone/reclining landmarks where LEFT_SHOULDER.x < RIGHT_SHOULDER.x - 0.02
      const recliningLeftEdge = makeLandmarks({
        11: { x: 0.05, y: 0.43, visibility: 0.99 },
        12: { x: 0.25, y: 0.44, visibility: 0.99 },
        23: { x: 0.45, y: 0.59, visibility: 0.99 },
        24: { x: 0.48, y: 0.62, visibility: 0.99 },
      });
      expect(evaluatePoseAndExpression(recliningShot, recliningLeftEdge, null, exposure, false).activeCue).toBe(
        'Take one small step to your left'
      );
      expect(evaluatePoseAndExpression(recliningShot, recliningLeftEdge, null, exposure, true).activeCue).toBe(
        'Take one small step to your left'
      );

      const recliningRightEdge = makeLandmarks({
        11: { x: 0.75, y: 0.43, visibility: 0.99 },
        12: { x: 0.95, y: 0.44, visibility: 0.99 },
        23: { x: 0.45, y: 0.59, visibility: 0.99 },
        24: { x: 0.48, y: 0.62, visibility: 0.99 },
      });
      expect(evaluatePoseAndExpression(recliningShot, recliningRightEdge, null, exposure, false).activeCue).toBe(
        'Take one small step to your right'
      );
      expect(evaluatePoseAndExpression(recliningShot, recliningRightEdge, null, exposure, true).activeCue).toBe(
        'Take one small step to your right'
      );
    });

    it('builds step-by-step spoken briefs for expression-gated and faceless shots', () => {
      const frontalShot = SAMPLE_SHOOT_PACKS[0].shots[0];
      const frontalScript = buildSpokenShotBrief(frontalShot, 0, 3);
      expect(frontalScript).toContain('Shot 1 of 3:');
      if (frontalShot.startingPosition) {
        expect(frontalScript).toContain(frontalShot.startingPosition);
      }
      expect(frontalScript).toContain(frontalShot.poseBrief);
      expect(frontalScript).toContain('Expression:');

      const withReadyScript = buildSpokenShotBrief(frontalShot, 0, 3, {
        requireReadyGesture: true,
      });
      expect(withReadyScript).toContain("Raise one hand above your head when you're ready.");

      const facelessShot = LEGACY_BACK_VIEW_PACK.shots[0];
      const facelessScript = buildSpokenShotBrief(facelessShot, 2, 3);
      expect(facelessScript).toContain('Shot 3 of 3:');
      expect(facelessScript).toContain('Faceless pose');
    });

    it('detects raised-hand ready gesture only above nose/shoulders and rotates cue variations', () => {
      // Hand at collarbone (below nose) must NOT trigger ready gesture
      const handAtCollarbone = makeLandmarks({
        0: { x: 0.5, y: 0.25, visibility: 0.99 },
        11: { x: 0.62, y: 0.36, visibility: 0.99 },
        12: { x: 0.38, y: 0.36, visibility: 0.99 },
        15: { x: 0.6, y: 0.65, visibility: 0.99 },
        16: { x: 0.48, y: 0.38, visibility: 0.99 },
      });
      expect(isReadyGestureRaised(handAtCollarbone)).toBe(false);

      // Right wrist clearly above head (nose y=0.25, wrist y=0.14) triggers ready gesture
      const handOverhead = makeLandmarks({
        0: { x: 0.5, y: 0.25, visibility: 0.99 },
        11: { x: 0.62, y: 0.36, visibility: 0.99 },
        12: { x: 0.38, y: 0.36, visibility: 0.99 },
        16: { x: 0.4, y: 0.14, visibility: 0.99 },
      });
      expect(isReadyGestureRaised(handOverhead)).toBe(true);

      // Back-view shot (nose hidden, hand raised well above shoulder) also triggers ready gesture
      const backViewOverhead = makeLandmarks({
        0: { x: 0.5, y: 0.25, visibility: 0.05 },
        11: { x: 0.4, y: 0.4, visibility: 0.95 },
        12: { x: 0.6, y: 0.4, visibility: 0.95 },
        15: { x: 0.36, y: 0.18, visibility: 0.95 },
      });
      expect(isReadyGestureRaised(backViewOverhead)).toBe(true);

      // Cue variation cycling & integration in evaluatePoseAndExpression
      expect(selectCueVariation('Primary', ['Alt 1', 'Alt 2'], 0)).toBe('Primary');
      expect(selectCueVariation('Primary', ['Alt 1', 'Alt 2'], 1)).toBe('Alt 1');
      expect(selectCueVariation('Primary', ['Alt 1', 'Alt 2'], 2)).toBe('Alt 2');
      expect(selectCueVariation('Primary', ['Alt 1', 'Alt 2'], 3)).toBe('Primary');

      const tiltedLeft = makeLandmarks({
        11: { x: 0.61, y: 0.45, visibility: 0.99 },
        12: { x: 0.4, y: 0.3, visibility: 0.99 },
        2: { x: 0.52, y: 0.22, visibility: 0.99 },
        5: { x: 0.47, y: 0.22, visibility: 0.99 },
      });
      const firstCue = evaluatePoseAndExpression(
        SAMPLE_SHOOT_PACKS[1].shots[0],
        tiltedLeft,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(firstCue.activeCueKey).toBe('joint:shoulderTilt:high');
      const altCue = evaluatePoseAndExpression(
        SAMPLE_SHOOT_PACKS[1].shots[0],
        tiltedLeft,
        null,
        DEFAULT_EXPOSURE,
        false,
        { cueRepeatCounts: { key: firstCue.activeCueKey!, count: 1 } }
      );
      expect(altCue.activeCue).not.toBe(firstCue.activeCue);
    });

    it('keeps joint angle signs identical between rear and mirrored front camera while mirroring ghost overlay', () => {
      const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
      const tiltedLandmarks = makeLandmarks({
        11: { x: 0.61, y: 0.43, visibility: 0.99 }, // tilted left shoulder down
        12: { x: 0.4, y: 0.32, visibility: 0.99 },
        2: { x: 0.52, y: 0.25, visibility: 0.99 },
        5: { x: 0.47, y: 0.2, visibility: 0.99 },
      });

      const rear = evaluatePoseAndExpression(
        shot,
        tiltedLandmarks,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      const front = evaluatePoseAndExpression(
        shot,
        tiltedLandmarks,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        true
      );

      expect(front.postureScore).toBe(rear.postureScore);
      expect(front.activeCue).toBe(rear.activeCue);
      expect(front.joints.map((j) => j.measuredDeg)).toEqual(
        rear.joints.map((j) => j.measuredDeg)
      );
      expect(front.detectedLandmarks?.[11].x).toBeCloseTo(1 - 0.61, 5);

      const moveXsUnmirrored: number[] = [];
      const moveXsMirrored: number[] = [];
      const makeSpyCtx = (out: number[]) =>
        ({
          clearRect: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          rect: vi.fn(),
          clip: vi.fn(),
          fillRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn((x: number) => out.push(x)),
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
        }) as unknown as CanvasRenderingContext2D;

      const tel = { ...rear, isLocked: false, lockProgress: 0 };
      drawViewfinderOverlay(makeSpyCtx(moveXsUnmirrored), 600, 800, shot, tel, 0.7, false);
      drawViewfinderOverlay(makeSpyCtx(moveXsMirrored), 600, 800, shot, tel, 0.7, true);

      // Ghost skeleton neck line (index 5 moveTo: 2 corner + 2 grid + 1 neck before skeleton? Wait: check nose moveTo differs)
      expect(moveXsMirrored.length).toBe(moveXsUnmirrored.length);
      expect(moveXsMirrored.some((x, idx) => Math.abs(x - moveXsUnmirrored[idx]) > 1)).toBe(true);
    });
  });

  describe('anti-garbage auto-shutter guards & cue clarity', () => {
    const baseShot = SAMPLE_SHOOT_PACKS[0].shots[0];

    it('sets framingIssue and blocks auto-shutter when subject is too close or off-center', () => {
      const tooClose = makeLandmarks({
        11: { x: 0.85, y: 0.37, visibility: 0.99 },
        12: { x: 0.15, y: 0.37, visibility: 0.99 },
      });
      const resClose = evaluatePoseAndExpression(
        baseShot,
        tooClose,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(resClose.framingIssue).toContain('Step back');
      expect(canAutoShutterLock(baseShot, resClose)).toBe(false);

      const offCenter = makeLandmarks({
        11: { x: 0.25, y: 0.37, visibility: 0.99 },
        12: { x: 0.05, y: 0.37, visibility: 0.99 },
      });
      const resOffCenter = evaluatePoseAndExpression(
        baseShot,
        offCenter,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(resOffCenter.framingIssue).toContain('step to your left');
      expect(canAutoShutterLock(baseShot, resOffCenter)).toBe(false);
    });

    it('marks low-visibility elbow/wrist as visible=false, avoids hallucinated angles, and blocks lock', () => {
      const invisibleRightWrist = makeLandmarks({
        16: { x: 0.1, y: 0.9, visibility: 0.12 },
      });
      const res = evaluatePoseAndExpression(
        baseShot,
        invisibleRightWrist,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      const rightElbow = res.joints.find((j) => j.id === 'rightElbow');
      expect(rightElbow?.visible).toBe(false);
      expect(rightElbow?.aligned).toBe(false);
      expect(rightElbow?.cue).toBe('Step back slightly so your right arm is in view');
      expect(canAutoShutterLock(baseShot, res)).toBe(false);
    });

    it('blocks auto-shutter when any single targeted joint scores below 55 even if postureScore >= 78', () => {
      const syntheticHighAvgOneBadJoint = {
        isBodyVisible: true,
        postureScore: 84,
        expressionScore: 95,
        framingIssue: null,
        exposureStatus: 'balanced' as const,
        ambientLuminance: 132,
        joints: [
          { id: 'leftElbow' as const, label: 'Left Arm', score: 25, measuredDeg: 70, targetDeg: 158, aligned: false, visible: true, cue: 'Fix left arm' },
          { id: 'rightElbow' as const, label: 'Right Arm', score: 100, measuredDeg: 58, targetDeg: 58, aligned: true, visible: true, cue: null },
        ],
      };
      expect(canAutoShutterLock(baseShot, syntheticHighAvgOneBadJoint)).toBe(false);
    });

    it('blocks pitch-dark lighting (< 30 lum) while allowing moody backView low-light (30..57 lum)', () => {
      const landmarks = makeLandmarks();
      const pitchDark = evaluatePoseAndExpression(
        baseShot,
        landmarks,
        ALIGNED_SOFT_EDITORIAL,
        { status: 'low-light', luminance: 18 },
        false
      );
      expect(pitchDark.activeCue).toContain('Too dark');
      expect(canAutoShutterLock(baseShot, pitchDark)).toBe(false);

      const moodyLowKey = evaluatePoseAndExpression(
        baseShot,
        landmarks,
        ALIGNED_SOFT_EDITORIAL,
        { status: 'low-light', luminance: 48 },
        false
      );
      expect(moodyLowKey.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(baseShot, moodyLowKey)).toBe(true);
    });

    it('contains zero confusing chin-on-headTilt or ambiguous front/back cues across SAMPLE_SHOOT_PACKS', () => {
      for (const pack of SAMPLE_SHOOT_PACKS) {
        for (const shot of pack.shots) {
          for (const target of shot.jointTargets) {
            const combined = `${target.cueTooLow} ${target.cueTooHigh}`.toLowerCase();
            if (target.id === 'headTilt') {
              expect(combined).not.toContain('chin');
            }
            expect(combined).not.toContain('breathing room');
            expect(combined).not.toContain('front shoulder');
            expect(combined).not.toContain('back shoulder');
          }
        }
      }
    });
  });

  describe('EXPRESSION_PROFILES full 6-profile coverage', () => {
    const baseShot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const alignedLandmarks = makeLandmarks();

    const profileCases: Array<{
      id: ExpressionProfileId;
      aligned: BlendshapeCategory[];
      violated: BlendshapeCategory[];
      expectedCueSubstring: string;
    }> = [
      {
        id: 'soft-editorial',
        aligned: ALIGNED_SOFT_EDITORIAL,
        violated: [
          { categoryName: 'mouthSmileLeft', score: 0.85 },
          { categoryName: 'mouthSmileRight', score: 0.85 },
          { categoryName: 'jawOpen', score: 0.04 },
          { categoryName: 'browDownLeft', score: 0.05 },
        ],
        expectedCueSubstring: 'Drop your smile into a calm, relaxed face',
      },
      {
        id: 'warm-smile',
        aligned: [
          { categoryName: 'mouthSmileLeft', score: 0.68 },
          { categoryName: 'mouthSmileRight', score: 0.66 },
          { categoryName: 'cheekSquintLeft', score: 0.45 },
        ],
        violated: [
          { categoryName: 'mouthSmileLeft', score: 0.02 },
          { categoryName: 'mouthSmileRight', score: 0.08 },
          { categoryName: 'cheekSquintLeft', score: 0.02 },
        ],
        expectedCueSubstring: 'Lift into a fuller, warmer smile',
      },
      {
        id: 'confident-smize',
        aligned: [
          { categoryName: 'mouthSmileLeft', score: 0.3 },
          { categoryName: 'mouthSmileRight', score: 0.3 },
          { categoryName: 'eyeSquintLeft', score: 0.28 },
          { categoryName: 'jawOpen', score: 0.04 },
        ],
        violated: [
          { categoryName: 'mouthSmileLeft', score: 0.95 },
          { categoryName: 'mouthSmileRight', score: 0.9 },
          { categoryName: 'eyeSquintLeft', score: 0.88 },
          { categoryName: 'jawOpen', score: 0.04 },
        ],
        expectedCueSubstring: 'Close your lips into a small, gentle smile',
      },
      {
        id: 'over-shoulder-allure',
        aligned: [
          { categoryName: 'mouthSmileLeft', score: 0.22 },
          { categoryName: 'mouthSmileRight', score: 0.22 },
          { categoryName: 'browInnerUp', score: 0.06 },
          { categoryName: 'jawOpen', score: 0.04 },
        ],
        violated: [
          { categoryName: 'mouthSmileLeft', score: 0.9 },
          { categoryName: 'mouthSmileRight', score: 0.82 },
          { categoryName: 'browInnerUp', score: 0.68 },
          { categoryName: 'jawOpen', score: 0.04 },
        ],
        expectedCueSubstring: 'Soften your smile into a quiet gaze',
      },
      {
        id: 'serene-chin-tilt',
        aligned: [
          { categoryName: 'mouthSmileLeft', score: 0.12 },
          { categoryName: 'browDownLeft', score: 0.05 },
          { categoryName: 'jawOpen', score: 0.04 },
        ],
        violated: [
          { categoryName: 'mouthSmileLeft', score: 0.12 },
          { categoryName: 'browDownLeft', score: 0.72 },
          { categoryName: 'jawOpen', score: 0.04 },
        ],
        expectedCueSubstring: 'Relax your eyebrows',
      },
      {
        id: 'candid-laugh',
        aligned: [
          { categoryName: 'mouthSmileLeft', score: 0.76 },
          { categoryName: 'mouthSmileRight', score: 0.74 },
          { categoryName: 'jawOpen', score: 0.34 },
        ],
        violated: [
          { categoryName: 'mouthSmileLeft', score: 0.05 },
          { categoryName: 'mouthSmileRight', score: 0.08 },
          { categoryName: 'jawOpen', score: 0.02 },
        ],
        expectedCueSubstring: 'Give a bigger, open candid laugh',
      },
    ];

    it('covers every profile in EXPRESSION_PROFILES with aligned lock and violated cue assertions', () => {
      const allProfileIds = Object.keys(EXPRESSION_PROFILES) as ExpressionProfileId[];
      expect(profileCases.map((c) => c.id).sort()).toEqual([...allProfileIds].sort());

      for (const testCase of profileCases) {
        const shot: ShotDirective = {
          ...baseShot,
          expressionId: testCase.id,
          faceless: false,
          gaze: 'direct_camera',
          requireSkeletonLock: true,
          requireExpressionLock: true,
        };
        const profile = EXPRESSION_PROFILES[testCase.id];

        const alignedRes = evaluatePoseAndExpression(
          shot,
          alignedLandmarks,
          testCase.aligned,
          DEFAULT_EXPOSURE,
          false
        );
        expect(alignedRes.expressionScore).toBeGreaterThanOrEqual(75);
        expect(alignedRes.expressionCue).toBe(`${profile.shortLabel} locked`);
        expect(alignedRes.activeCue).toBe('Hold right there — perfect alignment');
        expect(canAutoShutterLock(shot, alignedRes)).toBe(true);

        const violatedRes = evaluatePoseAndExpression(
          shot,
          alignedLandmarks,
          testCase.violated,
          DEFAULT_EXPOSURE,
          false
        );
        expect(violatedRes.expressionScore).toBeLessThan(75);
        expect(violatedRes.activeCue).toContain(testCase.expectedCueSubstring);
        expect(canAutoShutterLock(shot, violatedRes)).toBe(false);
      }
    });

    it('detects high jawOpen and browInnerUp rule violations across candid-laugh and over-shoulder-allure', () => {
      const laughShot: ShotDirective = {
        ...baseShot,
        expressionId: 'candid-laugh',
        gaze: 'direct_camera',
        requireExpressionLock: true,
      };
      const wideJawRes = evaluatePoseAndExpression(
        laughShot,
        alignedLandmarks,
        [
          { categoryName: 'mouthSmileLeft', score: 0.2 },
          { categoryName: 'mouthSmileRight', score: 0.2 },
          { categoryName: 'jawOpen', score: 1.0 },
        ],
        DEFAULT_EXPOSURE,
        false
      );
      expect(wideJawRes.expressionScore).toBeLessThan(75);
      expect(wideJawRes.activeCue).toBe('Ease your jaw slightly for a natural laugh');
      expect(canAutoShutterLock(laughShot, wideJawRes)).toBe(false);

      const allureShot: ShotDirective = {
        ...baseShot,
        expressionId: 'over-shoulder-allure',
        gaze: 'over_shoulder_camera',
        requireExpressionLock: true,
      };
      const raisedBrowRes = evaluatePoseAndExpression(
        allureShot,
        alignedLandmarks,
        [
          { categoryName: 'mouthSmileLeft', score: 0.2 },
          { categoryName: 'mouthSmileRight', score: 0.2 },
          { categoryName: 'browInnerUp', score: 0.92 },
          { categoryName: 'jawOpen', score: 0.5 },
        ],
        DEFAULT_EXPOSURE,
        false
      );
      expect(raisedBrowRes.expressionScore).toBeLessThan(75);
      expect(raisedBrowRes.activeCue).toBe('Relax your eyebrows down instead of raising them');
      expect(canAutoShutterLock(allureShot, raisedBrowRes)).toBe(false);
    });
  });

  describe('sampleAmbientExposure', () => {
    function makeMockExposureRig(
      videoWidth: number,
      pixelLuminanceFn: (x: number, y: number) => number,
      withContext = true
    ) {
      const rgba = new Uint8ClampedArray(32 * 32 * 4);
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const lum = pixelLuminanceFn(x, y);
          const idx = (y * 32 + x) * 4;
          rgba[idx] = lum;
          rgba[idx + 1] = lum;
          rgba[idx + 2] = lum;
          rgba[idx + 3] = 255;
        }
      }

      const drawImage = vi.fn();
      const getImageData = vi.fn(() => ({ data: rgba, width: 32, height: 32 }));
      const getContext = vi.fn(() =>
        withContext ? ({ drawImage, getImageData } as unknown as CanvasRenderingContext2D) : null
      );

      const canvas = {
        width: 0,
        height: 0,
        getContext,
      } as unknown as HTMLCanvasElement;

      const video = { videoWidth } as unknown as HTMLVideoElement;
      return { video, canvas, drawImage, getImageData, getContext };
    }

    const isCenterPixel = (x: number, y: number) => x >= 9 && x <= 22 && y >= 6 && y <= 24;

    it('falls back to balanced 128 when 2d context is unavailable or videoWidth is 0', () => {
      const noCtx = makeMockExposureRig(640, () => 20, false);
      expect(sampleAmbientExposure(noCtx.video, noCtx.canvas)).toEqual({
        status: 'balanced',
        luminance: 128,
      });
      expect(noCtx.canvas.width).toBe(32);
      expect(noCtx.canvas.height).toBe(32);

      const zeroWidth = makeMockExposureRig(0, () => 20, true);
      expect(sampleAmbientExposure(zeroWidth.video, zeroWidth.canvas)).toEqual({
        status: 'balanced',
        luminance: 128,
      });
      expect(zeroWidth.drawImage).not.toHaveBeenCalled();
    });

    it('detects backlit frames and prioritizes backlit over low-light at threshold boundaries', () => {
      // Dark center (< 58) with bright border -> backlit (not low-light)
      const backlitOverLowLight = makeMockExposureRig(640, (x, y) =>
        isCenterPixel(x, y) ? 40 : 200
      );
      expect(sampleAmbientExposure(backlitOverLowLight.video, backlitOverLowLight.canvas)).toEqual({
        status: 'backlit',
        luminance: 120,
      });

      // Exact diff boundary: borderLum - centerLum === 52 (not > 52) -> balanced
      const diff52 = makeMockExposureRig(640, (x, y) => (isCenterPixel(x, y) ? 100 : 152));
      expect(sampleAmbientExposure(diff52.video, diff52.canvas).status).toBe('balanced');

      // Exact diff boundary: borderLum - centerLum === 53 (> 52) and centerLum === 104 (< 105) -> backlit
      const diff53 = makeMockExposureRig(640, (x, y) => (isCenterPixel(x, y) ? 104 : 157));
      expect(sampleAmbientExposure(diff53.video, diff53.canvas).status).toBe('backlit');

      // Exact centerLum upper boundary: centerLum === 105 (not < 105) -> balanced even with bright border
      const center105 = makeMockExposureRig(640, (x, y) => (isCenterPixel(x, y) ? 105 : 220));
      expect(sampleAmbientExposure(center105.video, center105.canvas).status).toBe('balanced');
    });

    it('classifies low-light, balanced, and bright frames at exact luminance boundaries', () => {
      const low57 = makeMockExposureRig(640, () => 57);
      expect(sampleAmbientExposure(low57.video, low57.canvas)).toEqual({
        status: 'low-light',
        luminance: 57,
      });

      const balanced58 = makeMockExposureRig(640, () => 58);
      expect(sampleAmbientExposure(balanced58.video, balanced58.canvas)).toEqual({
        status: 'balanced',
        luminance: 58,
      });

      const balanced132 = makeMockExposureRig(640, () => 132);
      expect(sampleAmbientExposure(balanced132.video, balanced132.canvas)).toEqual({
        status: 'balanced',
        luminance: 132,
      });

      const balanced215 = makeMockExposureRig(640, () => 215);
      expect(sampleAmbientExposure(balanced215.video, balanced215.canvas)).toEqual({
        status: 'balanced',
        luminance: 215,
      });

      const bright216 = makeMockExposureRig(640, () => 216);
      expect(sampleAmbientExposure(bright216.video, bright216.canvas)).toEqual({
        status: 'bright',
        luminance: 216,
      });
    });
  });

  describe('UAT UX & Coaching Fixes (wrong-dir, tilt gate, exposure, wle-2 crop, object-cover, threshold >= 75)', () => {
    const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
    const wle2 = SAMPLE_SHOOT_PACKS[0].shots[1];
    const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
    const bes1 = LEGACY_BACK_VIEW_PACK.shots[0];

    it('rejects frontal faces on face_hidden (bes-1) ONLY when isFaceVisible is true', () => {
      const frontalShoulders = makeLandmarks();
      const visibleFace: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.1 },
      ];
      const rejected = evaluatePoseAndExpression(
        bes1,
        frontalShoulders,
        visibleFace,
        DEFAULT_EXPOSURE,
        false
      );
      expect(rejected.isFaceVisible).toBe(true);
      expect(rejected.framingIssue).toBe('Turn your back toward the camera');
      expect(rejected.activeCue).toBe('Turn your back toward the camera');
      expect(canAutoShutterLock(bes1, rejected)).toBe(false);

      // When faceBlendshapes is null, frontal shoulder order alone never triggers rejection
      const noFace = evaluatePoseAndExpression(
        bes1,
        frontalShoulders,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(noFace.isFaceVisible).toBe(false);
      expect(noFace.framingIssue).not.toBe('Turn your back toward the camera');
    });

    it('coaches backwards poses on frontal expression-gated shots with Turn to face the camera', () => {
      const backwardsShoulders = makeLandmarks({
        11: { x: 0.39, y: 0.37, visibility: 0.99 }, // LEFT_SHOULDER on camera-left
        12: { x: 0.61, y: 0.37, visibility: 0.99 }, // RIGHT_SHOULDER on camera-right
      });
      const res = evaluatePoseAndExpression(
        wle1,
        backwardsShoulders,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(res.framingIssue).toBe('Turn to face the camera');
      expect(res.activeCue).toBe('Turn to face the camera');
      expect(canAutoShutterLock(wle1, res)).toBe(false);
    });

    it('gates off-level phone tilt > 10° only when hasTiltSample is true', () => {
      const landmarks = makeLandmarks({
        13: { x: 0.67, y: 0.54, visibility: 0.99 },
        14: { x: 0.36, y: 0.52, visibility: 0.99 },
        15: { x: 0.62, y: 0.69, visibility: 0.99 },
        16: { x: 0.41, y: 0.67, visibility: 0.99 },
      });
      // Without tilt sample (desktop/headless), extreme tiltDeg never blocks
      const desktopNoSample = evaluatePoseAndExpression(
        wle3,
        landmarks,
        [{ categoryName: 'mouthSmileLeft', score: 0.1 }, { categoryName: 'browDownLeft', score: 0.05 }, { categoryName: 'jawOpen', score: 0.05 }],
        DEFAULT_EXPOSURE,
        false,
        { deviceTiltDeg: 30, hasTiltSample: false }
      );
      expect(desktopNoSample.tiltIssue).toBeNull();
      expect(canAutoShutterLock(wle3, desktopNoSample)).toBe(true);

      // With hasTiltSample=true and +25° vs +4° target (delta 21° > 10°), blocks & emits tilt cue
      const tiltedUp = evaluatePoseAndExpression(
        wle3,
        landmarks,
        [{ categoryName: 'mouthSmileLeft', score: 0.1 }, { categoryName: 'browDownLeft', score: 0.05 }, { categoryName: 'jawOpen', score: 0.05 }],
        DEFAULT_EXPOSURE,
        false,
        { deviceTiltDeg: 25, hasTiltSample: true }
      );
      expect(tiltedUp.tiltIssue).toBe('Tilt phone slightly down to level');
      expect(tiltedUp.activeCue).toBe('Tilt phone slightly down to level');
      expect(canAutoShutterLock(wle3, tiltedUp)).toBe(false);

      // With -15° vs +4° target (delta 19° > 10°), cues tilting phone up
      const tiltedDown = evaluatePoseAndExpression(
        wle3,
        landmarks,
        [{ categoryName: 'mouthSmileLeft', score: 0.1 }, { categoryName: 'browDownLeft', score: 0.05 }, { categoryName: 'jawOpen', score: 0.05 }],
        DEFAULT_EXPOSURE,
        false,
        { deviceTiltDeg: -15, hasTiltSample: true }
      );
      expect(tiltedDown.tiltIssue).toBe('Tilt phone slightly up to level');
      expect(canAutoShutterLock(wle3, tiltedDown)).toBe(false);
    });

    it('emits backlit and bright glare cues while preserving lum=48 moody lock', () => {
      const landmarks = makeLandmarks();
      const backlit = evaluatePoseAndExpression(
        wle1,
        landmarks,
        ALIGNED_SOFT_EDITORIAL,
        { status: 'backlit', luminance: 120 },
        false
      );
      expect(backlit.activeCue).toContain('Backlit');
      expect(backlit.exposureAdvisory).toContain('Backlit');

      const brightGlare = evaluatePoseAndExpression(
        wle1,
        landmarks,
        ALIGNED_SOFT_EDITORIAL,
        { status: 'bright', luminance: 228 },
        false
      );
      expect(brightGlare.activeCue).toContain('Bright glare');
      expect(canAutoShutterLock(wle1, brightGlare)).toBe(false);
    });

    it('avoids false elbow-occlusion stall on chest-up wle-2 when right elbow is cropped/occluded', () => {
      const chestUpCroppedElbow = makeLandmarks({
        11: { x: 0.62, y: 0.45, visibility: 0.99 },
        12: { x: 0.39, y: 0.43, visibility: 0.99 },
        14: { x: 0.33, y: 1.08, visibility: 0.2 }, // cropped below chest-up frame
        16: { x: 0.43, y: 0.45, visibility: 0.2 },
      });
      const allureBlendshapes: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.22 },
        { categoryName: 'mouthSmileRight', score: 0.22 },
        { categoryName: 'browInnerUp', score: 0.05 },
        { categoryName: 'jawOpen', score: 0.04 },
      ];
      const res = evaluatePoseAndExpression(
        wle2,
        chestUpCroppedElbow,
        allureBlendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      const rightElbow = res.joints.find((j) => j.id === 'rightElbow');
      expect(rightElbow?.visible).toBe(true);
      expect(rightElbow?.aligned).toBe(true);
      expect(res.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(wle2, res)).toBe(true);
    });

    it('standardizes expression lock threshold to >= 75 and accepts neutral 0.0 on serene-chin-tilt', () => {
      // Neutral 0.0 face on serene-chin-tilt locks at 100
      const neutralRes = evaluatePoseAndExpression(
        wle3,
        makeLandmarks(),
        [
          { categoryName: 'mouthSmileLeft', score: 0.0 },
          { categoryName: 'browDownLeft', score: 0.0 },
          { categoryName: 'jawOpen', score: 0.0 },
        ],
        DEFAULT_EXPOSURE,
        false
      );
      expect(neutralRes.expressionScore).toBe(100);
      expect(neutralRes.expressionCue).toBe('Serene Tilt locked');

      const boundary75Shot: ShotDirective = {
        ...wle1,
        expressionId: 'soft-editorial',
      };
      const score75Blendshapes: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.28 + 0.147 },
        { categoryName: 'mouthSmileRight', score: 0.28 + 0.147 },
        { categoryName: 'jawOpen', score: 0.24 + 0.147 },
        { categoryName: 'browDownLeft', score: 0.22 + 0.147 },
      ];
      const res75 = evaluatePoseAndExpression(
        boundary75Shot,
        makeLandmarks(),
        score75Blendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      expect(res75.expressionScore).toBe(75);
      expect(res75.expressionCue).toBe('Editorial Gaze locked');
      expect(res75.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(boundary75Shot, res75)).toBe(true);

      const score74Blendshapes: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.28 + 0.153 },
        { categoryName: 'mouthSmileRight', score: 0.28 + 0.153 },
        { categoryName: 'jawOpen', score: 0.24 + 0.153 },
        { categoryName: 'browDownLeft', score: 0.22 + 0.153 },
      ];
      const res74 = evaluatePoseAndExpression(
        boundary75Shot,
        makeLandmarks(),
        score74Blendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      expect(res74.expressionScore).toBe(74);
      expect(res74.expressionCue).not.toBe('Editorial Gaze locked');
      expect(res74.activeCue).not.toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(boundary75Shot, res74)).toBe(false);
    });

    it('maps live landmarks through object-cover transform when videoWidth and videoHeight are passed', () => {
      const arcs: Array<[number, number]> = [];
      const ctx = {
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        ellipse: vi.fn(),
        arc: vi.fn((x: number, y: number) => arcs.push([x, y])),
        fill: vi.fn(),
        setLineDash: vi.fn(),
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
      } as unknown as CanvasRenderingContext2D;

      const lm = makeLandmarks({
        11: { x: 0.5, y: 0.5, visibility: 0.99 },
        12: { x: 0.25, y: 0.5, visibility: 0.99 },
      });
      const tel = {
        postureScore: 90,
        expressionScore: 90,
        overallScore: 90,
        isBodyVisible: true,
        isFaceVisible: true,
        isLocked: false,
        lockProgress: 0,
        exposureStatus: 'balanced' as const,
        ambientLuminance: 130,
        activeCue: 'Hold right there — perfect alignment',
        expressionCue: 'Editorial Gaze locked',
        joints: [],
        detectedLandmarks: lm,
      };

      drawViewfinderOverlay(ctx, 412, 694, wle1, tel, 0.7, false, 960, 1280);
      const hasMappedRightShoulder = arcs.some(
        ([x, y]) => Math.abs(x - 75.875) < 0.05 && Math.abs(y - 347) < 0.05
      );
      expect(hasMappedRightShoulder).toBe(true);
    });

    it('keeps SAMPLE_SHOOT_PACKS photographerCredit shot counts accurate', () => {
      for (const pack of SAMPLE_SHOOT_PACKS) {
        expect(pack.photographerCredit).toContain(
          pack.shots.length === 1 ? '1 Shot' : `${pack.shots.length} Shots`
        );
      }
    });

    it('samples only the center 50%x50% region in sampleAmbientExposure when digitalCrop2x is true', () => {
      const drawImage = vi.fn();
      const data = new Uint8ClampedArray(32 * 32 * 4).fill(140);
      const mockCanvas = {
        width: 32,
        height: 32,
        getContext: () => ({
          drawImage,
          getImageData: () => ({ data }),
        }),
      } as unknown as HTMLCanvasElement;
      const mockVideo = { videoWidth: 960, videoHeight: 1280 } as HTMLVideoElement;

      const full = sampleAmbientExposure(mockVideo, mockCanvas, false);
      expect(full).toEqual({ status: 'balanced', luminance: 140 });
      expect(drawImage).toHaveBeenLastCalledWith(mockVideo, 0, 0, 32, 32);

      const cropped = sampleAmbientExposure(mockVideo, mockCanvas, true);
      expect(cropped).toEqual({ status: 'balanced', luminance: 140 });
      expect(drawImage).toHaveBeenLastCalledWith(mockVideo, 240, 320, 480, 640, 0, 0, 32, 32);
    });
  });

  describe('R3/R4 Layer B: Stage 1 opening, forgiving ready gate, step derivation, geometric resilience & soft-accept', () => {
    const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
    const wle2 = SAMPLE_SHOOT_PACKS[0].shots[1];
    const bes1 = LEGACY_BACK_VIEW_PACK.shots[0];
    const bes3 = LEGACY_BACK_VIEW_PACK.shots[2];

    it('composes concise atomic Stage 1 opening clips deferring startingPosition until after ready unlock', () => {
      const withReady = buildStage1OpeningClips(wle1, 0, 3, { requireReadyGesture: true });
      expect(withReady).toEqual([
        'Shot 1 of 3.',
        "Raise your hand when you're ready.",
      ]);

      const withoutReady = buildStage1OpeningClips(wle1, 1, 3, { requireReadyGesture: false });
      expect(withoutReady).toEqual(['Shot 2 of 3.', wle1.startingPosition]);

      const noStartPos: ShotDirective = {
        ...wle1,
        startingPosition: undefined,
        poseBrief: '  Stand tall in window light.  ',
      };
      expect(buildStage1OpeningClips(noStartPos, 0, 0)).toEqual([
        'Shot 1 of 1.',
        'Stand tall in window light.',
      ]);
    });

    it('supports forgiving wrist visibility (>=0.35), ear-height wave, and high-elbow overhead fallback while rejecting collarbone/chin poses', () => {
      // Ear/nose-level wave at relaxed visibility 0.36
      const earLevelWave = makeLandmarks({
        0: { x: 0.5, y: 0.25, visibility: 0.99 },
        11: { x: 0.62, y: 0.38, visibility: 0.99 },
        12: { x: 0.38, y: 0.38, visibility: 0.99 },
        16: { x: 0.34, y: 0.29, visibility: 0.36 }, // nose.y + 0.04 <= nose.y + 0.05
      });
      expect(isReadyGestureRaised(earLevelWave)).toBe(true);

      // Shoulder-top wave when nose is hidden (e.g. back-view)
      const backShoulderWave = makeLandmarks({
        0: { x: 0.5, y: 0.25, visibility: 0.1 },
        11: { x: 0.4, y: 0.4, visibility: 0.9 },
        12: { x: 0.6, y: 0.42, visibility: 0.9 },
        15: { x: 0.35, y: 0.31, visibility: 0.38 }, // <= 0.40 - 0.08
      });
      expect(isReadyGestureRaised(backShoulderWave)).toBe(true);

      // High-elbow overhead fallback when wrist clips off top edge (y < 0.06 or out of bounds)
      const clippedOverheadWrist = makeLandmarks({
        0: { x: 0.5, y: 0.26, visibility: 0.99 },
        11: { x: 0.62, y: 0.38, visibility: 0.99 },
        12: { x: 0.38, y: 0.38, visibility: 0.99 },
        14: { x: 0.35, y: 0.28, visibility: 0.42 }, // elbow <= nose.y + 0.08
        16: { x: 0.36, y: -0.07, visibility: 0.2 }, // wrist clipped above frame
      });
      expect(isReadyGestureRaised(clippedOverheadWrist)).toBe(true);

      // High-elbow overhead fallback when wrist has low visibility at y=0.04
      const lowVisHighElbow = makeLandmarks({
        0: { x: 0.5, y: 0.26, visibility: 0.1 },
        11: { x: 0.62, y: 0.38, visibility: 0.99 },
        12: { x: 0.38, y: 0.38, visibility: 0.99 },
        13: { x: 0.66, y: 0.33, visibility: 0.4 }, // <= highestShoulderY - 0.04 (0.34)
        15: { x: 0.64, y: 0.04, visibility: 0.2 },
      });
      expect(isReadyGestureRaised(lowVisHighElbow)).toBe(true);

      // Collarbone & chin poses still return false
      const chinPose = makeLandmarks({
        0: { x: 0.5, y: 0.24, visibility: 0.99 },
        11: { x: 0.62, y: 0.4, visibility: 0.99 },
        12: { x: 0.38, y: 0.4, visibility: 0.99 },
        14: { x: 0.34, y: 0.56, visibility: 0.99 },
        16: { x: 0.46, y: 0.35, visibility: 0.99 },
      });
      expect(isReadyGestureRaised(chinPose)).toBe(false);
    });

    it('derives ordered PoseStep[] for shots without explicit steps and [] for detail-framing shots', () => {
      // Explicit steps returned verbatim
      expect(derivePoseStepsForShot(wle1)).toBe(wle1.steps);

      // Detail-framing returns []
      expect(derivePoseStepsForShot({ ...bes3, steps: undefined })).toEqual([]);

      // Shot without explicit steps derives ordered categories
      const derivedShot: ShotDirective = {
        ...wle1,
        steps: undefined,
      };
      const derived = derivePoseStepsForShot(derivedShot);
      expect(derived.map((s) => s.category)).toEqual([
        'mark_frame',
        'base_turn',
        'shoulders',
        'hands_arms',
        'head_gaze',
        'breath_expression',
      ]);
      expect(derived.find((s) => s.category === 'hands_arms')?.condition).toMatchObject({
        kind: 'hand_anchor',
        anchorTarget: 'collarbone',
      });

      // Faceless back-view omits breath_expression
      const derivedBack = derivePoseStepsForShot({ ...bes1, steps: undefined });
      expect(derivedBack.map((s) => s.category)).toEqual([
        'mark_frame',
        'base_turn',
        'shoulders',
        'hands_arms',
        'head_gaze',
      ]);
      expect(derivedBack.find((s) => s.category === 'base_turn')?.condition.expectedFacing).toBe(
        'back'
      );

      // Over-shoulder shot derives chin anchor
      const derivedWle2 = derivePoseStepsForShot({ ...wle2, steps: undefined });
      expect(derivedWle2.find((s) => s.category === 'hands_arms')?.condition).toMatchObject({
        kind: 'hand_anchor',
        anchorTarget: 'chin',
      });

      // wle-3 ("tilt your chin lightly" + 145° relaxed elbows) derives relaxed_side, NOT chin
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const derivedWle3 = derivePoseStepsForShot({ ...wle3, steps: undefined });
      expect(derivedWle3.find((s) => s.category === 'hands_arms')?.condition).toMatchObject({
        kind: 'hand_anchor',
        anchorTarget: 'relaxed_side',
      });

      // vc-07-abort-recovery-like shot (wle-1 poseBrief mentions "collarbone" but overrides elbows to 168°)
      const vc07Like: ShotDirective = {
        ...wle1,
        steps: undefined,
        jointTargets: [
          {
            id: 'leftElbow',
            label: 'Left Arm',
            targetDeg: 168,
            toleranceDeg: 30,
            weight: 0.5,
            cueTooLow: 'Relax left arm',
            cueTooHigh: 'Soften left elbow',
          },
          {
            id: 'rightElbow',
            label: 'Right Arm',
            targetDeg: 168,
            toleranceDeg: 30,
            weight: 0.5,
            cueTooLow: 'Relax right arm',
            cueTooHigh: 'Soften right elbow',
          },
        ],
      };
      const derivedVc07 = derivePoseStepsForShot(vc07Like);
      expect(derivedVc07.find((s) => s.category === 'hands_arms')?.condition).toMatchObject({
        kind: 'hand_anchor',
        anchorTarget: 'relaxed_side',
      });
    });

    it('scales joint and expression tolerances progressively across 1.0x -> 1.35x -> 1.75x and accepts jawOpen <= 0.24', () => {
      // jawOpen = 0.23 passes soft-editorial at 1.0x now (threshold updated 0.14 -> 0.24)
      const partedLips = evaluatePoseAndExpression(
        wle1,
        makeLandmarks(),
        [
          { categoryName: 'mouthSmileLeft', score: 0.08 },
          { categoryName: 'mouthSmileRight', score: 0.08 },
          { categoryName: 'jawOpen', score: 0.23 },
          { categoryName: 'browDownLeft', score: 0.05 },
        ],
        DEFAULT_EXPOSURE,
        false
      );
      expect(partedLips.expressionScore).toBe(100);

      // Tilted shoulder (18° vs target 4°, tol 10°) fails 1.0x, improves at 1.35x, passes at 1.75x
      const tiltedShoulders = makeLandmarks({
        11: { x: 0.61, y: 0.4, visibility: 0.99 },
        12: { x: 0.4, y: 0.33, visibility: 0.99 }, // dy=0.07, dx=0.21 -> +18° (diff 14°)
      });
      const try1 = evaluatePoseAndExpression(
        wle1,
        tiltedShoulders,
        [
          { categoryName: 'mouthSmileLeft', score: 0.7 }, // excess 0.42
          { categoryName: 'mouthSmileRight', score: 0.7 },
          { categoryName: 'jawOpen', score: 0.05 },
          { categoryName: 'browDownLeft', score: 0.05 },
        ],
        DEFAULT_EXPOSURE,
        false,
        { toleranceMultiplier: 1.0 }
      );
      expect(try1.joints.find((j) => j.id === 'shoulderTilt')?.aligned).toBe(false);
      expect(try1.expressionScore).toBeLessThan(75);

      const try2 = evaluatePoseAndExpression(
        wle1,
        tiltedShoulders,
        [
          { categoryName: 'mouthSmileLeft', score: 0.7 },
          { categoryName: 'mouthSmileRight', score: 0.7 },
          { categoryName: 'jawOpen', score: 0.05 },
          { categoryName: 'browDownLeft', score: 0.05 },
        ],
        DEFAULT_EXPOSURE,
        false,
        { toleranceMultiplier: 1.35 }
      );
      expect(try2.joints.find((j) => j.id === 'shoulderTilt')?.score).toBeGreaterThan(
        try1.joints.find((j) => j.id === 'shoulderTilt')!.score
      );
      expect(try2.expressionScore).toBeGreaterThan(try1.expressionScore);

      const try3 = evaluatePoseAndExpression(
        wle1,
        tiltedShoulders,
        [
          { categoryName: 'mouthSmileLeft', score: 0.7 },
          { categoryName: 'mouthSmileRight', score: 0.7 },
          { categoryName: 'jawOpen', score: 0.05 },
          { categoryName: 'browDownLeft', score: 0.05 },
        ],
        DEFAULT_EXPOSURE,
        false,
        { toleranceMultiplier: 1.75 }
      );
      expect(try3.joints.find((j) => j.id === 'shoulderTilt')?.aligned).toBe(true);
      expect(try3.expressionScore).toBeGreaterThanOrEqual(75);
    });

    it('evaluates semantic hand anchors across collarbone, chin, hip, lap, forearm, waist, and relaxed_side', () => {
      const collarboneLm = makeLandmarks({ 16: { x: 0.46, y: 0.4, visibility: 0.95 } });
      expect(evaluateHandAnchor(collarboneLm, 'collarbone', 'right', false).aligned).toBe(true);
      expect(evaluateHandAnchor(collarboneLm, 'relaxed_side', 'right', false).aligned).toBe(false);

      const chinLm = makeLandmarks({ 16: { x: 0.47, y: 0.3, visibility: 0.95 } });
      expect(evaluateHandAnchor(chinLm, 'chin', 'right', false).aligned).toBe(true);

      const hipLm = makeLandmarks({ 15: { x: 0.58, y: 0.68, visibility: 0.95 } });
      expect(evaluateHandAnchor(hipLm, 'hip', 'left', false).aligned).toBe(true);

      const waistLm = makeLandmarks({ 15: { x: 0.59, y: 0.56, visibility: 0.95 } });
      expect(evaluateHandAnchor(waistLm, 'waist', 'left', false).aligned).toBe(true);

      const lapLm = makeLandmarks({
        15: { x: 0.52, y: 0.64, visibility: 0.9 },
        16: { x: 0.48, y: 0.64, visibility: 0.9 },
      });
      expect(evaluateHandAnchor(lapLm, 'lap', 'either', true).aligned).toBe(true);

      const forearmLm = makeLandmarks({
        12: { x: 0.26, y: 0.44, visibility: 0.95 },
        14: { x: 0.22, y: 0.59, visibility: 0.95 },
        16: { x: 0.28, y: 0.56, visibility: 0.95 },
      });
      expect(evaluateHandAnchor(forearmLm, 'forearm', 'right', false).aligned).toBe(true);

      // Mirrored hand anchor on left wrist when anchorSide='right' with allowMirror=true vs false
      const mirroredCollarbone = makeLandmarks({
        15: { x: 0.54, y: 0.4, visibility: 0.95 },
        16: { x: 0.38, y: 0.72, visibility: 0.95 },
      });
      expect(evaluateHandAnchor(mirroredCollarbone, 'collarbone', 'right', false).aligned).toBe(
        false
      );
      expect(evaluateHandAnchor(mirroredCollarbone, 'collarbone', 'right', true).aligned).toBe(true);
    });

    it('uses shoulder-span compression and distinguishes self-occlusion from frame-edge clipping', () => {
      // Turned pose with compressed shoulderSpan (0.11 < 0.14) and z-depth (dz=0.14), torsoLength=0.25:
      // must NOT fire 'Step a little closer', and far-side arm occluded inside [0.08, 0.92] abstains
      const turnedSelfOccluded = makeLandmarks({
        11: { x: 0.55, y: 0.37, z: 0.14, visibility: 0.95 },
        12: { x: 0.44, y: 0.37, z: 0.0, visibility: 0.95 }, // span=0.11, dz=0.14
        13: { x: 0.54, y: 0.52, z: 0.16, visibility: 0.12 }, // far-side elbow occluded inside frame
        15: { x: 0.52, y: 0.62, z: 0.16, visibility: 0.1 }, // far-side wrist occluded inside frame
        23: { x: 0.53, y: 0.62, z: 0.08, visibility: 0.9 },
        24: { x: 0.45, y: 0.62, z: 0.0, visibility: 0.9 },
      });
      const turnedRes = evaluatePoseAndExpression(
        wle1,
        turnedSelfOccluded,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(turnedRes.framingIssue).toBeNull();
      const leftElbow = turnedRes.joints.find((j) => j.id === 'leftElbow');
      expect(leftElbow?.visible).toBe(true);
      expect(leftElbow?.aligned).toBe(true);
      expect(leftElbow?.cue).toBeNull();

      // Same turned pose when arm is genuinely edge-clipped (x = 0.98 > 0.97) STILL flags occlusion!
      const edgeClippedTurned = makeLandmarks({
        ...Object.fromEntries(turnedSelfOccluded.map((l, i) => [i, l])),
        13: { x: 0.95, y: 0.52, z: 0.16, visibility: 0.2 },
        15: { x: 0.985, y: 0.62, z: 0.16, visibility: 0.1 },
      });
      const clippedRes = evaluatePoseAndExpression(
        wle1,
        edgeClippedTurned,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      const clippedLeft = clippedRes.joints.find((j) => j.id === 'leftElbow');
      expect(clippedLeft?.visible).toBe(false);
      expect(clippedLeft?.cue).toBe('Step back slightly so your left arm is in view');
    });

    it('does not misclassify frontal single-side occlusion with shoulderDz noise as a turned pose (wle-3)', () => {
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const sereneBlendshapes: BlendshapeCategory[] = [
        { categoryName: 'mouthSmileLeft', score: 0.05 },
        { categoryName: 'browDownLeft', score: 0.04 },
        { categoryName: 'jawOpen', score: 0.04 },
      ];

      // Case A: left shoulder visibility drops (< 0.45) with noisy MediaPipe z depth (shoulderDz=0.14)
      const frontalLowShoulderVis = makeLandmarks({
        11: { x: 0.56, y: 0.36, z: 0.14, visibility: 0.38 },
        12: { x: 0.4, y: 0.34, z: 0.0, visibility: 0.95 },
        13: { x: 0.58, y: 0.54, z: 0.14, visibility: 0.15 }, // inside [0.08, 0.92]
        15: { x: 0.56, y: 0.68, z: 0.14, visibility: 0.12 },
        14: { x: 0.36, y: 0.52, visibility: 0.95 },
        16: { x: 0.41, y: 0.67, visibility: 0.95 },
        23: { x: 0.58, y: 0.67, visibility: 0.9 },
        24: { x: 0.43, y: 0.67, visibility: 0.9 },
      });
      const lowVisRes = evaluatePoseAndExpression(
        wle3,
        frontalLowShoulderVis,
        sereneBlendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      expect(lowVisRes.joints.find((j) => j.id === 'leftElbow')?.visible).toBe(false);
      expect(lowVisRes.activeCue).toBe('Step back slightly so your left arm is in view');
      expect(canAutoShutterLock(wle3, lowVisRes)).toBe(false);

      // Case B: both shoulders >= 0.45 but face/eyes clearly face forward while box occludes left arm & injects z/compression noise
      const frontalBoxOccludedArm = makeLandmarks({
        2: { x: 0.535, y: 0.21, visibility: 0.99 },
        5: { x: 0.485, y: 0.21, visibility: 0.99 }, // eyeSpan = 0.05 >= 0.03 (facing forward)
        11: { x: 0.52, y: 0.36, z: 0.14, visibility: 0.62 },
        12: { x: 0.41, y: 0.34, z: 0.0, visibility: 0.96 }, // compressed span=0.11, dz=0.14
        13: { x: 0.54, y: 0.54, z: 0.14, visibility: 0.12 }, // inside [0.08, 0.92]
        15: { x: 0.52, y: 0.68, z: 0.14, visibility: 0.1 },
        14: { x: 0.36, y: 0.52, visibility: 0.95 },
        16: { x: 0.41, y: 0.67, visibility: 0.95 },
        23: { x: 0.58, y: 0.67, visibility: 0.9 },
        24: { x: 0.43, y: 0.67, visibility: 0.9 },
      });
      const forwardRes = evaluatePoseAndExpression(
        wle3,
        frontalBoxOccludedArm,
        sereneBlendshapes,
        DEFAULT_EXPOSURE,
        false,
        { headPoseEuler: { yawDeg: 4, pitchDeg: 2, rollDeg: 0 } }
      );
      expect(forwardRes.joints.find((j) => j.id === 'leftElbow')?.visible).toBe(false);
      expect(forwardRes.activeCue).toBe('Step back slightly so your left arm is in view');
      expect(canAutoShutterLock(wle3, forwardRes)).toBe(false);

      // Case C: explicit turned gaze (over_shoulder_camera) still abstains on far-side occluded limb inside [0.08, 0.92]
      const overShoulderShot: ShotDirective = {
        ...wle3,
        gaze: 'over_shoulder_camera',
      };
      const turnedAbstainRes = evaluatePoseAndExpression(
        overShoulderShot,
        frontalBoxOccludedArm,
        sereneBlendshapes,
        DEFAULT_EXPOSURE,
        false
      );
      const abstainedLeft = turnedAbstainRes.joints.find((j) => j.id === 'leftElbow');
      expect(abstainedLeft?.visible).toBe(true);
      expect(abstainedLeft?.aligned).toBe(true);
      expect(abstainedLeft?.cue).toBeNull();
    });

    it('accepts mirrored left/right poses in good light and coaches window-light turn when heavily shadowed', () => {
      // Mirror wle-1: left wrist to collarbone (~58°), right arm relaxed down (~158°), reversed shoulder/head tilt
      const mirroredWle1 = makeLandmarks({
        2: { x: 0.52, y: 0.222, visibility: 0.99 },
        5: { x: 0.47, y: 0.22, visibility: 0.99 },
        11: { x: 0.6, y: 0.355, visibility: 0.99 }, // LEFT higher -> -4° shoulderTilt
        12: { x: 0.39, y: 0.37, visibility: 0.99 },
        13: { x: 0.66, y: 0.5, visibility: 0.99 },
        14: { x: 0.35, y: 0.55, visibility: 0.99 },
        15: { x: 0.52, y: 0.48, visibility: 0.99 }, // LEFT wrist at collarbone
        16: { x: 0.37, y: 0.72, visibility: 0.99 }, // RIGHT arm relaxed
      });

      const litMirrored = evaluatePoseAndExpression(
        wle1,
        mirroredWle1,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(litMirrored.mirroredPoseActive).toBe(true);
      expect(litMirrored.postureScore).toBeGreaterThanOrEqual(85);
      expect(litMirrored.activeCue).toBe('Hold right there — perfect alignment');
      expect(canAutoShutterLock(wle1, litMirrored)).toBe(true);

      // Heavily shadowed (low-light lum 38 < 45 or backlit) rejects mirror and coaches window light
      const shadowedMirrored = evaluatePoseAndExpression(
        wle1,
        mirroredWle1,
        ALIGNED_SOFT_EDITORIAL,
        { status: 'low-light', luminance: 38 },
        false
      );
      expect(shadowedMirrored.mirroredPoseActive).toBe(false);
      expect(shadowedMirrored.activeCue).toBe('Turn slightly toward your window light');
      expect(canAutoShutterLock(wle1, shadowedMirrored)).toBe(false);

      const backlitMirrored = evaluatePoseAndExpression(
        wle1,
        mirroredWle1,
        ALIGNED_SOFT_EDITORIAL,
        { status: 'backlit', luminance: 110 },
        false
      );
      expect(backlitMirrored.mirroredPoseActive).toBe(false);
      expect(backlitMirrored.activeCue).toBe('Turn slightly toward your window light');
    });

    it('evaluates 3D head pose, relative eyeLook gaze checks, and clamped neutral resting baseline', () => {
      const restingBaseline = {
        browDownLeft: 0.18, // clamped to max 0.12 compensation
        jawOpen: 0.08,
        eyeLookOutLeft: 0.1,
      };
      // Natural resting browDownLeft=0.33 (vs max 0.22): 0.33 - 0.12 = 0.21 <= 0.22 -> passes!
      const withBaseline = evaluatePoseAndExpression(
        wle1,
        makeLandmarks(),
        [
          { categoryName: 'mouthSmileLeft', score: 0.05 },
          { categoryName: 'mouthSmileRight', score: 0.05 },
          { categoryName: 'jawOpen', score: 0.15 },
          { categoryName: 'browDownLeft', score: 0.33 },
        ],
        DEFAULT_EXPOSURE,
        false,
        { restingBaseline }
      );
      expect(withBaseline.expressionScore).toBe(100);

      // 3D head_pose_gaze step evaluation
      const headStep = wle1.steps!.find((s) => s.category === 'head_gaze')!;
      const goodHeadTel = evaluatePoseAndExpression(
        wle1,
        makeLandmarks(),
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { headPoseEuler: { yawDeg: 10, pitchDeg: 5, rollDeg: -2 } }
      );
      expect(
        evaluateStepCondition(headStep, {
          shot: wle1,
          telemetry: goodHeadTel,
          rawLandmarks: makeLandmarks(),
          faceBlendshapes: [
            ...ALIGNED_SOFT_EDITORIAL,
            { categoryName: 'eyeLookOutLeft', score: 0.25 }, // 0.25 - 0.10 baseline = 0.15 <= 0.35
          ],
          restingBaseline,
        }).passed
      ).toBe(true);

      // Excessive yaw (> 28°) fails head_pose_gaze
      const turnedHeadTel = evaluatePoseAndExpression(
        wle1,
        makeLandmarks(),
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { headPoseEuler: { yawDeg: 42, pitchDeg: 5, rollDeg: 0 } }
      );
      const yawFail = evaluateStepCondition(headStep, {
        shot: wle1,
        telemetry: turnedHeadTel,
        rawLandmarks: makeLandmarks(),
        faceBlendshapes: ALIGNED_SOFT_EDITORIAL,
      });
      expect(yawFail.passed).toBe(false);
      expect(yawFail.cue).toBe('Bring your chin slightly back toward the camera');

      // Excessive off-camera eye look (> 0.35 above baseline) fails direct_camera gaze when maxYawDeg < 40 (wle-1: 28)
      const eyeLookFail = evaluateStepCondition(headStep, {
        shot: wle1,
        telemetry: goodHeadTel,
        rawLandmarks: makeLandmarks(),
        faceBlendshapes: [
          ...ALIGNED_SOFT_EDITORIAL,
          { categoryName: 'eyeLookOutLeft', score: 0.58 }, // 0.58 - 0.10 = 0.48 > 0.35
        ],
        restingBaseline,
      });
      expect(eyeLookFail.passed).toBe(false);
      expect(eyeLookFail.cue).toBe('Look calmly toward the camera lens');

      // Sunlit chin-tilt (wle-3 / serene-chin-tilt) derives maxYawDeg: 45 and does not fail eye_gaze when maxYawDeg >= 40
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const derivedWle3Head = derivePoseStepsForShot({ ...wle3, steps: undefined }).find(
        (s) => s.category === 'head_gaze'
      )!;
      expect(derivedWle3Head.condition.maxYawDeg).toBe(45);
      const wle3HeadTel = evaluatePoseAndExpression(
        wle3,
        makeLandmarks({
          2: { x: 0.535, y: 0.21, visibility: 0.99 },
          5: { x: 0.485, y: 0.215, visibility: 0.99 },
        }),
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { headPoseEuler: { yawDeg: 32, pitchDeg: 6, rollDeg: -6 } }
      );
      expect(
        evaluateStepCondition(derivedWle3Head, {
          shot: wle3,
          telemetry: wle3HeadTel,
          rawLandmarks: makeLandmarks(),
          faceBlendshapes: [
            ...ALIGNED_SOFT_EDITORIAL,
            { categoryName: 'eyeLookOutLeft', score: 0.58 },
          ],
          restingBaseline,
        }).passed
      ).toBe(true);
    });

    it('wires softAcceptedStepIds into resolveSoftAcceptedGates and canAutoShutterLock while preserving hard blockers', () => {
      const gates = resolveSoftAcceptedGates(wle1, ['wle-1-hands', 'wle-1-expr']);
      expect(gates.joints.has('rightElbow')).toBe(true);
      expect(gates.joints.has('leftElbow')).toBe(true);
      expect(gates.expression).toBe(true);

      // Misaligned right elbow + low expression score normally blocks auto-shutter
      const misalignedTel = {
        isBodyVisible: true,
        isFaceVisible: true,
        postureScore: 68,
        expressionScore: 62,
        framingIssue: null,
        tiltIssue: null,
        exposureStatus: 'balanced' as const,
        ambientLuminance: 132,
        joints: [
          {
            id: 'rightElbow' as const,
            label: 'Right Arm',
            score: 35,
            measuredDeg: 130,
            targetDeg: 58,
            aligned: false,
            visible: true,
            cue: 'Bring your right hand up near your collarbone',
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
        ],
      };

      expect(canAutoShutterLock(wle1, misalignedTel)).toBe(false);
      expect(
        canAutoShutterLock(wle1, {
          ...misalignedTel,
          softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
        })
      ).toBe(true);

      // Hard blockers ALWAYS block even when all steps are soft-accepted
      expect(
        canAutoShutterLock(wle1, {
          ...misalignedTel,
          isBodyVisible: false,
          softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
        })
      ).toBe(false);
      expect(
        canAutoShutterLock(wle1, {
          ...misalignedTel,
          framingIssue: 'Take one small step to your left',
          softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
        })
      ).toBe(false);
      expect(
        canAutoShutterLock(wle1, {
          ...misalignedTel,
          exposureStatus: 'low-light',
          ambientLuminance: 20,
          softAcceptedStepIds: ['wle-1-hands', 'wle-1-expr'],
        })
      ).toBe(false);
    });
  });

  describe('F-03 honest face/orientation/tilt guards & READY_PROMPT_CLIP', () => {
    it('expression-gated + turnedBackwards ignores spurious blendshapes, caps postureScore <= 40, and blocks lock', () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const backTurned = makeLandmarks({
        11: { x: 0.39, y: 0.37, visibility: 0.99 },
        12: { x: 0.61, y: 0.37, visibility: 0.99 },
      });
      const res = evaluatePoseAndExpression(
        wle1,
        backTurned,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false
      );
      expect(res.isFaceVisible).toBe(false);
      expect(res.expressionScore).toBe(0);
      expect(res.expressionSuspended).toBe(true);
      expect(res.postureScore).toBeLessThanOrEqual(40);
      expect(res.activeCue).toBe('Turn to face the camera');
      expect(canAutoShutterLock(wle1, res)).toBe(false);
    });

    it('face_hidden shot is unaffected by expression suspension', () => {
      const backShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        gaze: 'face_hidden',
        faceless: true,
        requireExpressionLock: false,
      };
      const backTurned = makeLandmarks({
        11: { x: 0.39, y: 0.37, visibility: 0.99 },
        12: { x: 0.61, y: 0.37, visibility: 0.99 },
      });
      const res = evaluatePoseAndExpression(backShot, backTurned, null, DEFAULT_EXPOSURE, false);
      expect(res.expressionSuspended).toBe(false);
      expect(res.expressionScore).toBe(100);
      expect(res.postureScore).toBeGreaterThan(40);
    });

    it('portrait shot with landscape frameAspect and head off-frame sets framingIssue and orientationMismatch', () => {
      const portraitShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        camera: {
          ...SAMPLE_SHOOT_PACKS[0].shots[0].camera,
          aspectRatio: '4:5',
        },
      };
      const croppedHead = makeLandmarks({
        0: { x: 0.5, y: 0.01, visibility: 0.3 },
        2: { x: 0.52, y: -0.02, visibility: 0.3 },
        5: { x: 0.48, y: -0.02, visibility: 0.3 },
      });
      const res = evaluatePoseAndExpression(
        portraitShot,
        croppedHead,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { frameAspect: 863 / 304 }
      );
      expect(res.orientationMismatch).toBe(true);
      expect(res.framingIssue).toBe('Step into the frame until your shoulders and head are visible');
      expect(res.postureScore).toBeLessThanOrEqual(40);
      expect(res.expressionSuspended).toBe(true);
    });

    it('stabilizeTiltCue keeps direction locked for 1200ms, exits below 6°, and suppresses for 1500ms after >25° jump', () => {
      let st = createTiltStabilizerState();
      st = stabilizeTiltCue(st, 12, 0, 0);
      expect(st.activeCue).toBe('Tilt phone slightly down to level');

      // Deadband: at +7° (between 6 and 10), keep active cue
      st = stabilizeTiltCue(st, 7, 0, 100);
      expect(st.activeCue).toBe('Tilt phone slightly down to level');

      // Opposite sign (-12°) before 1200ms keeps previous direction locked
      st = stabilizeTiltCue(st, -12, 0, 200);
      expect(st.activeCue).toBe('Tilt phone slightly down to level');
      st = stabilizeTiltCue(st, -12, 0, 200 + TILT_DIRECTION_LOCK_MS - 1);
      expect(st.activeCue).toBe('Tilt phone slightly down to level');

      // After 1200ms opposite sign switches direction
      st = stabilizeTiltCue(st, -12, 0, 200 + TILT_DIRECTION_LOCK_MS);
      expect(st.activeCue).toBe('Tilt phone slightly up to level');

      // Exit below 6°
      st = stabilizeTiltCue(st, -5, 0, 2000);
      expect(st.activeCue).toBeNull();

      // Settling debounce after >25° jump within 300ms suppresses for 1500ms
      st = stabilizeTiltCue(st, 25, 0, 2100);
      expect(st.activeCue).toBeNull();
      st = stabilizeTiltCue(st, 25, 0, 2100 + TILT_SETTLE_SUPPRESS_MS - 1);
      expect(st.activeCue).toBeNull();
      st = stabilizeTiltCue(st, 25, 0, 2100 + TILT_SETTLE_SUPPRESS_MS);
      expect(st.activeCue).toBe('Tilt phone slightly down to level');
    });

    it('buildStage1OpeningClips ready clip equals READY_PROMPT_CLIP', () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const clips = buildStage1OpeningClips(wle1, 0, 3, { requireReadyGesture: true });
      expect(clips).toEqual(['Shot 1 of 3.', READY_PROMPT_CLIP]);
    });

    it('buildStage1OpeningClips(requireReadyGesture:false) never contains READY_PROMPT_CLIP', () => {
      for (const pack of SAMPLE_SHOOT_PACKS) {
        pack.shots.forEach((shot, idx) => {
          const clips = buildStage1OpeningClips(shot, idx, pack.shots.length, {
            requireReadyGesture: false,
          });
          expect(clips).not.toContain(READY_PROMPT_CLIP);
        });
      }
    });

    it('consumeCueVoiceBudget allows at most TILT_VOICE_MAX_SPOKEN=2 utterances spaced >= 25 s', () => {
      expect(TILT_VOICE_MAX_SPOKEN).toBe(2);
      expect(TILT_VOICE_BACKOFF_MS).toBe(25_000);
      let budget = createCueVoiceBudget();
      const allowedAt: number[] = [];
      const t0 = 1_000;
      for (let t = t0; t <= t0 + 180_000; t += 100) {
        const res = consumeCueVoiceBudget(budget, t, {
          maxSpoken: TILT_VOICE_MAX_SPOKEN,
          backoffMs: TILT_VOICE_BACKOFF_MS,
        });
        if (res.allowed) {
          allowedAt.push(t);
          budget = res.budget;
        }
      }
      expect(allowedAt).toEqual([t0, t0 + 25_000]);
    });

    it('createCueVoiceBudget resets the budget (per-shot reset)', () => {
      let budget = createCueVoiceBudget();
      budget = consumeCueVoiceBudget(budget, 0, {
        maxSpoken: TILT_VOICE_MAX_SPOKEN,
        backoffMs: TILT_VOICE_BACKOFF_MS,
      }).budget;
      budget = consumeCueVoiceBudget(budget, 25_000, {
        maxSpoken: TILT_VOICE_MAX_SPOKEN,
        backoffMs: TILT_VOICE_BACKOFF_MS,
      }).budget;
      expect(
        consumeCueVoiceBudget(budget, 100_000, {
          maxSpoken: TILT_VOICE_MAX_SPOKEN,
          backoffMs: TILT_VOICE_BACKOFF_MS,
        }).allowed
      ).toBe(false);

      const reset = createCueVoiceBudget();
      expect(
        consumeCueVoiceBudget(reset, 100_000, {
          maxSpoken: TILT_VOICE_MAX_SPOKEN,
          backoffMs: TILT_VOICE_BACKOFF_MS,
        }).allowed
      ).toBe(true);
    });

    it('resolveTiltCoaching keeps tilt advisory but non-blocking once readyGate is unlocked', () => {
      const cue = 'Tilt phone slightly down to level';
      expect(resolveTiltCoaching(cue, true)).toEqual({
        blockingTiltIssue: null,
        advisoryTiltIssue: cue,
      });
      expect(resolveTiltCoaching(cue, false)).toEqual({
        blockingTiltIssue: cue,
        advisoryTiltIssue: cue,
      });
      expect(resolveTiltCoaching(null, true)).toEqual({
        blockingTiltIssue: null,
        advisoryTiltIssue: null,
      });
      expect(resolveTiltCoaching(null, false)).toEqual({
        blockingTiltIssue: null,
        advisoryTiltIssue: null,
      });
    });

    it('portrait shot in 863x304 viewport with 540x720 stream sets orientationMismatch, suspends pose and expression', () => {
      const portraitShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        camera: {
          ...SAMPLE_SHOOT_PACKS[0].shots[0].camera,
          aspectRatio: '4:5',
        },
      };
      expect(863 / 304).toBeGreaterThan(PORTRAIT_VIEWPORT_MISMATCH_ASPECT);
      const lm = makeLandmarks();
      const res = evaluatePoseAndExpression(
        portraitShot,
        lm,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { frameAspect: 540 / 720, viewportAspect: 863 / 304 }
      );
      expect(res.orientationMismatch).toBe(true);
      expect(res.postureSuspended).toBe(true);
      expect(res.expressionSuspended).toBe(true);
      expect(res.overallScore).toBe(0);
      expect(res.postureScore).toBeLessThanOrEqual(40);
      expect(res.activeCueKey).toBe('framing:orientation');
      expect(res.framingIssue).toBeNull();
      expect(canAutoShutterLock(portraitShot, res)).toBe(false);
    });

    it('portrait viewport (390/844) and landscape shots are never flagged', () => {
      const portraitShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        camera: {
          ...SAMPLE_SHOOT_PACKS[0].shots[0].camera,
          aspectRatio: '4:5',
        },
      };
      const landscapeShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        camera: {
          ...SAMPLE_SHOOT_PACKS[0].shots[0].camera,
          aspectRatio: '3:2',
        },
      };
      const lm = makeLandmarks();
      const portraitRes = evaluatePoseAndExpression(
        portraitShot,
        lm,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { frameAspect: 540 / 720, viewportAspect: 390 / 844 }
      );
      expect(portraitRes.orientationMismatch).toBe(false);
      expect(portraitRes.postureSuspended).toBe(false);

      const landscapeRes = evaluatePoseAndExpression(
        landscapeShot,
        lm,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { frameAspect: 540 / 720, viewportAspect: 863 / 304 }
      );
      expect(landscapeRes.orientationMismatch).toBe(false);
      expect(landscapeRes.postureSuspended).toBe(false);
    });

    it('drawViewfinderOverlay skips ghost and live skeleton strokes when orientationMismatch and clips to canvas', () => {
      const portraitShot = SAMPLE_SHOOT_PACKS[0].shots[0];
      const lm = makeLandmarks();
      const baseTel = evaluatePoseAndExpression(
        portraitShot,
        lm,
        ALIGNED_SOFT_EDITORIAL,
        DEFAULT_EXPOSURE,
        false,
        { frameAspect: 540 / 720, viewportAspect: 863 / 304 }
      );
      const calls: string[] = [];
      const mockCtx = {
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(() => calls.push('clip')),
        fillRect: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        setLineDash: vi.fn(),
        moveTo: vi.fn(() => calls.push('moveTo')),
        lineTo: vi.fn(() => calls.push('lineTo')),
        ellipse: vi.fn(() => calls.push('ellipse')),
        arc: vi.fn(() => calls.push('arc')),
      } as unknown as CanvasRenderingContext2D;

      drawViewfinderOverlay(
        mockCtx,
        863,
        304,
        portraitShot,
        { ...baseTel, isLocked: false, lockProgress: 0, orientationMismatch: true },
        0.7,
        false,
        540,
        720
      );

      expect(mockCtx.clip).toHaveBeenCalledTimes(1);
      expect(mockCtx.ellipse).not.toHaveBeenCalled();
      expect(mockCtx.arc).not.toHaveBeenCalled();
      // Only 4 corner brackets (2 lineTo each = 8) + 4 rule-of-thirds lines (1 lineTo each = 4) = 12
      expect(mockCtx.lineTo).toHaveBeenCalledTimes(12);
    });

    it('exprGated frontal shot with null blendshapes and occluded nose/eyes (shoulders not crossed) emits Turn to face the camera immediately', () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const occludedFront = makeLandmarks({
        0: { x: 0.49, y: 0.24, visibility: 0.1 },
        2: { x: 0.52, y: 0.22, visibility: 0.15 },
        5: { x: 0.47, y: 0.22, visibility: 0.12 },
        11: { x: 0.61, y: 0.37, visibility: 0.99 },
        12: { x: 0.39, y: 0.37, visibility: 0.99 },
      });
      expect(isTorsoTurnedBackwards(occludedFront, wle1)).toBe(false);
      expect(areFaceLandmarksOccluded(occludedFront)).toBe(true);

      const res = evaluatePoseAndExpression(wle1, occludedFront, null, DEFAULT_EXPOSURE, false);
      expect(res.expressionSuspended).toBe(true);
      expect(res.isFaceVisible).toBe(false);
      expect(res.activeCue).toBe('Turn to face the camera');
      expect(res.activeCueKey).toBe('framing:face-camera');
      expect(res.postureScore).toBeLessThanOrEqual(40);
      expect(canAutoShutterLock(wle1, res)).toBe(false);
    });

    it('null blendshapes with VISIBLE nose/eyes stays on Bring your face clearly into the light (no false turn-around)', () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const visibleFaceNoBlendshapes = makeLandmarks({
        0: { x: 0.49, y: 0.24, visibility: 0.9 },
        2: { x: 0.52, y: 0.22, visibility: 0.9 },
        5: { x: 0.47, y: 0.22, visibility: 0.9 },
      });
      expect(areFaceLandmarksOccluded(visibleFaceNoBlendshapes)).toBe(false);

      const res = evaluatePoseAndExpression(
        wle1,
        visibleFaceNoBlendshapes,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(res.activeCue).not.toBe('Turn to face the camera');
      expect(res.expressionCue).toBe('Bring your face clearly into the light');
    });

    it('face_hidden shot with occluded face landmarks is unaffected', () => {
      const backShot: ShotDirective = {
        ...SAMPLE_SHOOT_PACKS[0].shots[0],
        gaze: 'face_hidden',
        faceless: true,
        requireExpressionLock: false,
      };
      const occludedBack = makeLandmarks({
        0: { x: 0.49, y: 0.24, visibility: 0.1 },
        2: { x: 0.52, y: 0.22, visibility: 0.1 },
        5: { x: 0.47, y: 0.22, visibility: 0.1 },
        11: { x: 0.61, y: 0.37, visibility: 0.99 },
        12: { x: 0.39, y: 0.37, visibility: 0.99 },
      });
      const res = evaluatePoseAndExpression(backShot, occludedBack, null, DEFAULT_EXPOSURE, false);
      expect(res.expressionSuspended).toBe(false);
      expect(res.activeCue).not.toBe('Turn to face the camera');
      expect(res.postureScore).toBeGreaterThan(40);
      expect(res.turnedBackwards).toBe(false);
    });

    it('evaluatePoseAndExpression sets turnedBackwards=true for an expression-gated shot with a back-facing torso, false for face_hidden shots (F-13)', () => {
      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const backFacingTorso = makeLandmarks({
        0: { x: 0.49, y: 0.24, visibility: 0.1 },
        2: { x: 0.52, y: 0.22, visibility: 0.1 },
        5: { x: 0.47, y: 0.22, visibility: 0.1 },
        11: { x: 0.35, y: 0.37, visibility: 0.99 },
        12: { x: 0.65, y: 0.37, visibility: 0.99 },
      });
      const exprRes = evaluatePoseAndExpression(
        wle1,
        backFacingTorso,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(exprRes.turnedBackwards).toBe(true);

      const backShot: ShotDirective = {
        ...wle1,
        gaze: 'face_hidden',
        faceless: true,
        requireExpressionLock: false,
      };
      const hiddenRes = evaluatePoseAndExpression(
        backShot,
        backFacingTorso,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(hiddenRes.turnedBackwards).toBe(false);
    });
  });

  describe('F-14 single-source tilt direction helpers', () => {
    it('tiltDirectionFromCue round-trips TILT_CUE_BY_DIRECTION and returns null for unrelated cues', () => {
      expect(tiltDirectionFromCue(TILT_CUE_BY_DIRECTION.up)).toBe('up');
      expect(tiltDirectionFromCue(TILT_CUE_BY_DIRECTION.down)).toBe('down');
      expect(tiltDirectionFromCue('Hold right there — perfect alignment')).toBeNull();
      expect(tiltDirectionFromCue(null)).toBeNull();
      expect(tiltDirectionFromCue(undefined)).toBeNull();
    });

    it('stabilizeTiltCue activeCue direction always equals tiltDirectionFromCue mapping, e.g. -18° vs target 0 yields the up cue and arrow ↑', () => {
      const stabilized = stabilizeTiltCue(createTiltStabilizerState(), -18, 0, 1000);
      expect(stabilized.activeCue).toBe(TILT_CUE_BY_DIRECTION.up);
      expect(tiltDirectionFromCue(stabilized.activeCue)).toBe('up');
      expect(TILT_ARROW_BY_DIRECTION[tiltDirectionFromCue(stabilized.activeCue)!]).toBe('↑');

      const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
      const shotTarget0: ShotDirective = {
        ...wle1,
        camera: { ...wle1.camera, tiltDeg: 0 },
      };
      const lm = makeLandmarks({
        11: { x: 0.6, y: 0.37, visibility: 0.99 },
        12: { x: 0.4, y: 0.37, visibility: 0.99 },
      });
      for (let d = -30; d <= 30; d += 1) {
        const res = evaluatePoseAndExpression(shotTarget0, lm, null, DEFAULT_EXPOSURE, false, {
          deviceTiltDeg: d,
          hasTiltSample: true,
        });
        if (Math.abs(d) <= TILT_GATE_TOLERANCE_DEG) {
          expect(res.tiltIssue).toBeNull();
        } else {
          const dir = resolveTiltDirection(d, 0);
          expect(dir).not.toBeNull();
          expect(res.tiltIssue).toBe(TILT_CUE_BY_DIRECTION[dir!]);
          expect(tiltDirectionFromCue(res.tiltIssue)).toBe(dir);
        }
      }
    });
  });

  describe('run-01b iter-01 (F-B01, F-B02, F-B03b)', () => {
    const wle1 = SAMPLE_SHOOT_PACKS[0].shots[0];
    const wle1BaseStep = wle1.steps![1]; // torso_orientation three_quarter
    const wle1HandsStep = wle1.steps![3]; // hand_anchor collarbone

    it('three_quarter torso_orientation FAILS a square-on neutral stance even at try-2/3/hold multipliers', () => {
      const flatLm = makeLandmarks({
        11: { x: 0.61, y: 0.37, z: 0.0, visibility: 0.99 },
        12: { x: 0.4, y: 0.355, z: 0.02, visibility: 0.99 }, // dz = 0.02, span = 0.21
        23: { x: 0.57, y: 0.68, z: 0.0, visibility: 0.99 },
        24: { x: 0.43, y: 0.68, z: 0.0, visibility: 0.99 },
      });
      const tel = evaluatePoseAndExpression(wle1, flatLm, null, DEFAULT_EXPOSURE, false, {
        headPoseEuler: { yawDeg: 15, pitchDeg: 0, rollDeg: 0 },
      });
      for (const mult of [1.0, 1.35, 1.5, 1.75]) {
        const res = evaluateStepCondition(
          wle1BaseStep,
          {
            shot: wle1,
            telemetry: tel,
            rawLandmarks: flatLm,
            faceBlendshapes: null,
            headPoseEuler: { yawDeg: 15, pitchDeg: 0, rollDeg: 0 },
          },
          mult
        );
        expect(res.passed).toBe(false);
        expect(res.cue).toBe(wle1BaseStep.prompts[0]);
      }
      expect(THREE_QUARTER_MIN_SHOULDER_DZ).toBe(0.08);
      expect(THREE_QUARTER_MAX_COMPRESSION).toBe(0.9);
    });

    it('three_quarter PASSES a 35-45deg turned torso via depth or width compression, never head yaw alone', () => {
      // (i) Depth case: dz = 0.12 with head yaw 0
      const depthLm = makeLandmarks({
        11: { x: 0.6, y: 0.37, z: 0.06, visibility: 0.99 },
        12: { x: 0.4, y: 0.355, z: -0.06, visibility: 0.99 },
        23: { x: 0.57, y: 0.68, z: 0.04, visibility: 0.99 },
        24: { x: 0.43, y: 0.68, z: -0.04, visibility: 0.99 },
      });
      const depthTel = evaluatePoseAndExpression(wle1, depthLm, null, DEFAULT_EXPOSURE, false, {
        headPoseEuler: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      });
      expect(
        evaluateStepCondition(
          wle1BaseStep,
          {
            shot: wle1,
            telemetry: depthTel,
            rawLandmarks: depthLm,
            faceBlendshapes: null,
            headPoseEuler: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
          },
          1.0
        ).passed
      ).toBe(true);

      // (ii) Width case: shoulder span compressed to 0.155 (ratio ~ 0.76) with dz = 0.03
      const widthLm = makeLandmarks({
        11: { x: 0.5775, y: 0.37, z: 0.015, visibility: 0.99 },
        12: { x: 0.4225, y: 0.355, z: -0.015, visibility: 0.99 },
        23: { x: 0.57, y: 0.68, z: 0.0, visibility: 0.99 },
        24: { x: 0.43, y: 0.68, z: 0.0, visibility: 0.99 },
      });
      const widthTel = evaluatePoseAndExpression(wle1, widthLm, null, DEFAULT_EXPOSURE, false);
      expect(
        evaluateStepCondition(
          wle1BaseStep,
          { shot: wle1, telemetry: widthTel, rawLandmarks: widthLm, faceBlendshapes: null },
          1.0
        ).passed
      ).toBe(true);

      // (iii) Head-at-camera / torso-turned case: yaw 2deg with dz 0.10
      const headCamLm = makeLandmarks({
        11: { x: 0.6, y: 0.37, z: 0.05, visibility: 0.99 },
        12: { x: 0.4, y: 0.355, z: -0.05, visibility: 0.99 },
      });
      const headCamTel = evaluatePoseAndExpression(wle1, headCamLm, null, DEFAULT_EXPOSURE, false, {
        headPoseEuler: { yawDeg: 2, pitchDeg: 0, rollDeg: 0 },
      });
      expect(
        evaluateStepCondition(
          wle1BaseStep,
          {
            shot: wle1,
            telemetry: headCamTel,
            rawLandmarks: headCamLm,
            faceBlendshapes: null,
            headPoseEuler: { yawDeg: 2, pitchDeg: 0, rollDeg: 0 },
          },
          1.0
        ).passed
      ).toBe(true);

      // (iv) Head-turned / torso-flat case: yaw 25deg with dz 0.02 and ratio ~1.03
      const headOnlyLm = makeLandmarks({
        11: { x: 0.61, y: 0.37, z: 0.0, visibility: 0.99 },
        12: { x: 0.4, y: 0.355, z: 0.02, visibility: 0.99 },
        23: { x: 0.57, y: 0.68, z: 0.0, visibility: 0.99 },
        24: { x: 0.43, y: 0.68, z: 0.0, visibility: 0.99 },
      });
      const headOnlyTel = evaluatePoseAndExpression(
        wle1,
        headOnlyLm,
        null,
        DEFAULT_EXPOSURE,
        false,
        { headPoseEuler: { yawDeg: 25, pitchDeg: 0, rollDeg: 0 } }
      );
      expect(
        evaluateStepCondition(
          wle1BaseStep,
          {
            shot: wle1,
            telemetry: headOnlyTel,
            rawLandmarks: headOnlyLm,
            faceBlendshapes: null,
            headPoseEuler: { yawDeg: 25, pitchDeg: 0, rollDeg: 0 },
          },
          1.0
        ).passed
      ).toBe(false);
    });

    it('three_quarter ignores noisy shoulderDz when a shoulder is low-visibility', () => {
      const lowVisLm = makeLandmarks({
        11: { x: 0.61, y: 0.37, z: 0.14, visibility: 0.3 },
        12: { x: 0.4, y: 0.355, z: 0.0, visibility: 0.99 },
        23: { x: 0.57, y: 0.68, z: 0.0, visibility: 0.99 },
        24: { x: 0.43, y: 0.68, z: 0.0, visibility: 0.99 },
      });
      const tel = evaluatePoseAndExpression(wle1, lowVisLm, null, DEFAULT_EXPOSURE, false);
      expect(
        evaluateStepCondition(
          wle1BaseStep,
          { shot: wle1, telemetry: tel, rawLandmarks: lowVisLm, faceBlendshapes: null },
          1.0
        ).passed
      ).toBe(false);
    });

    it('collarbone hand_anchor rejects arms-down poses and low-visibility wrists while keeping relaxed_side fallback', () => {
      const armsDownLm = makeLandmarks({
        14: { x: 0.36, y: 0.55, visibility: 0.99 },
        16: { x: 0.37, y: 0.72, visibility: 0.99 },
      });
      expect(evaluateHandAnchor(armsDownLm, 'collarbone', 'right', true, 1.75).aligned).toBe(false);

      // Wrist just inside distance radius at 1.75x but sitting below elbow
      const belowElbowLm = makeLandmarks({
        14: { x: 0.38, y: 0.46, visibility: 0.99 },
        16: { x: 0.46, y: 0.49, visibility: 0.99 },
      });
      expect(evaluateHandAnchor(belowElbowLm, 'collarbone', 'right', true, 1.75).aligned).toBe(
        false
      );

      // Collarbone with low-visibility wrists inside frame must NOT fall back to abstained elbows
      const occludedWristsLm = makeLandmarks({
        13: { x: 0.65, y: 0.55, visibility: 0.1 },
        14: { x: 0.35, y: 0.55, visibility: 0.1 },
        15: { x: 0.62, y: 0.7, visibility: 0.1 },
        16: { x: 0.38, y: 0.7, visibility: 0.1 },
      });
      const occludedTel = evaluatePoseAndExpression(
        wle1,
        occludedWristsLm,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      const handsRes = evaluateStepCondition(
        wle1HandsStep,
        { shot: wle1, telemetry: occludedTel, rawLandmarks: occludedWristsLm, faceBlendshapes: null },
        1.0
      );
      expect(handsRes.passed).toBe(false);
      expect(handsRes.cue).toBe(wle1HandsStep.prompts[0]);

      // relaxed_side with matchedSide === null (self-occluded turned pose, wrists vis 0.1 inside frame)
      // still allows the jointCheck fallback when elbows abstain
      const wle3 = SAMPLE_SHOOT_PACKS[0].shots[2];
      const wle3HandsStep = wle3.steps![2]; // relaxed_side
      const relaxedFallbackLm = makeLandmarks({
        11: { x: 0.55, y: 0.37, z: 0.14, visibility: 0.95 },
        12: { x: 0.44, y: 0.37, z: 0.0, visibility: 0.95 },
        13: { x: 0.54, y: 0.52, z: 0.16, visibility: 0.12 },
        14: { x: 0.45, y: 0.52, z: 0.0, visibility: 0.12 },
        15: { x: 0.52, y: 0.62, z: 0.16, visibility: 0.1 },
        16: { x: 0.45, y: 0.62, z: 0.0, visibility: 0.1 },
        23: { x: 0.53, y: 0.62, z: 0.08, visibility: 0.9 },
        24: { x: 0.45, y: 0.62, z: 0.0, visibility: 0.9 },
      });
      const relaxedFallbackTel = evaluatePoseAndExpression(
        wle3,
        relaxedFallbackLm,
        null,
        DEFAULT_EXPOSURE,
        false,
        { headPoseEuler: { yawDeg: 30, pitchDeg: 0, rollDeg: 0 } }
      );
      expect(
        evaluateStepCondition(
          wle3HandsStep,
          {
            shot: wle3,
            telemetry: relaxedFallbackTel,
            rawLandmarks: relaxedFallbackLm,
            faceBlendshapes: null,
          },
          1.0
        ).passed
      ).toBe(true);
    });

    it('stabilizeTiltCue suppresses cues during post-rotation window and never flashes stale opposite arrow', () => {
      const now = 10_000;
      const base = {
        ...createTiltStabilizerState(),
        suppressUntilMs: now + TILT_SETTLE_SUPPRESS_MS,
      };
      const during1 = stabilizeTiltCue(base, 45, 0, now + 100);
      expect(during1.activeCue).toBeNull();
      const during2 = stabilizeTiltCue(during1, -18, 0, now + 450); // gap 350ms > TILT_SETTLE_WINDOW_MS (300ms)
      expect(during2.activeCue).toBeNull();

      // After settle window expires, a +18° sample (above target 0) yields ↓ (down), never ↑ (up)
      const after = stabilizeTiltCue(during2, 18, 0, now + TILT_SETTLE_SUPPRESS_MS + 10);
      expect(after.activeCue).toBe(TILT_CUE_BY_DIRECTION.down);
      expect(tiltDirectionFromCue(after.activeCue)).toBe('down');
      expect(TILT_ARROW_BY_DIRECTION[tiltDirectionFromCue(after.activeCue)!]).toBe('↓');
    });

    it('uses shoulder+hip headroom allowance instead of nose visibility on faceless back-view shots', () => {
      const bes1 = LEGACY_BACK_VIEW_PACK.shots[0];
      expect(bes1.facelessMode).toBe('native_faceless');

      // Well-framed back view where nose flickers low visibility and high y
      const backViewGood = makeLandmarks({
        0: { x: 0.5, y: 0.02, z: 0.05, visibility: 0.15 },
        2: { x: 0.47, y: -0.02, z: 0.05, visibility: 0.1 },
        5: { x: 0.53, y: -0.02, z: 0.05, visibility: 0.1 },
        11: { x: 0.4, y: 0.36, z: 0, visibility: 0.98 },
        12: { x: 0.6, y: 0.36, z: 0, visibility: 0.98 },
        23: { x: 0.43, y: 0.68, z: 0, visibility: 0.95 },
        24: { x: 0.57, y: 0.68, z: 0, visibility: 0.95 },
      });
      const goodRes = evaluatePoseAndExpression(
        bes1,
        backViewGood,
        null,
        DEFAULT_EXPOSURE,
        false,
        { frameAspect: 16 / 9 }
      );
      expect(goodRes.framingIssue).toBeNull();
      expect(goodRes.orientationMismatch).toBe(false);

      // Actually cropped back view (shoulders pushed near top edge)
      const backViewCropped = makeLandmarks({
        0: { x: 0.5, y: 0.2, z: 0.05, visibility: 0.9 },
        11: { x: 0.4, y: 0.12, z: 0, visibility: 0.98 },
        12: { x: 0.6, y: 0.12, z: 0, visibility: 0.98 },
        23: { x: 0.43, y: 0.48, z: 0, visibility: 0.95 },
        24: { x: 0.57, y: 0.48, z: 0, visibility: 0.95 },
      });
      const croppedRes = evaluatePoseAndExpression(
        bes1,
        backViewCropped,
        null,
        DEFAULT_EXPOSURE,
        false
      );
      expect(croppedRes.framingIssue).toBe(
        'Take half a step back so the top of your head stays in frame'
      );
    });
  });
});
