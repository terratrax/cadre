import { describe, expect, it } from 'vitest';
import type { HeadPoseEuler } from '@/src/types/shoot';
import {
  computeOneEuroAlpha,
  computeStabilizedFaceRoi,
  DEFAULT_BLENDSHAPE_FILTER_PARAMS,
  DEFAULT_HEAD_POSE_FILTER_PARAMS,
  DEFAULT_POSE_FILTER_PARAMS,
  extractHeadPoseFromMatrix4,
  NEUTRAL_BASELINE_CATEGORIES,
  NeutralBaselineSampler,
  NOfMHysteresis,
  OneEuroFilter,
  PoseSignalFilter,
  type BlendshapeCategoryLike,
  type FaceRoiBounds,
  type NormalizedLandmarkLike,
} from './poseSignalFilter';

function makePoseLandmarks(
  overrides: Partial<Record<number, Partial<NormalizedLandmarkLike>>> = {}
): NormalizedLandmarkLike[] {
  const base: NormalizedLandmarkLike[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.9,
  }));
  // Reasonable default portrait skeleton
  base[0] = { x: 0.5, y: 0.24, z: -0.1, visibility: 0.98 }; // NOSE
  base[2] = { x: 0.53, y: 0.2, z: -0.09, visibility: 0.96 }; // LEFT_EYE
  base[5] = { x: 0.47, y: 0.2, z: -0.09, visibility: 0.96 }; // RIGHT_EYE
  base[7] = { x: 0.57, y: 0.22, z: 0.0, visibility: 0.9 }; // LEFT_EAR
  base[8] = { x: 0.43, y: 0.22, z: 0.0, visibility: 0.9 }; // RIGHT_EAR
  base[11] = { x: 0.64, y: 0.42, z: 0.02, visibility: 0.95 }; // LEFT_SHOULDER
  base[12] = { x: 0.36, y: 0.42, z: 0.02, visibility: 0.95 }; // RIGHT_SHOULDER

  for (const [idxStr, patch] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    if (patch && idx >= 0 && idx < base.length) {
      base[idx] = { ...base[idx], ...patch };
    }
  }
  return base;
}

/**
 * Builds a column-major 4x4 transformation matrix using R = Ry(yaw) * Rx(pitch) * Rz(roll)
 * matching MediaPipe Tasks Vision `facialTransformationMatrixes[0].data` layout.
 */
function buildColumnMajorMatrix4(
  yawDeg: number,
  pitchDeg: number,
  rollDeg: number,
  options?: { translation?: [number, number, number]; scale?: number; rowMajor?: boolean }
): number[] {
  const degToRad = Math.PI / 180;
  const y = yawDeg * degToRad;
  const x = pitchDeg * degToRad;
  const z = rollDeg * degToRad;

  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cx = Math.cos(x);
  const sx = Math.sin(x);
  const cz = Math.cos(z);
  const sz = Math.sin(z);

  const s = options?.scale ?? 1;
  const [tx, ty, tz] = options?.translation ?? [0, 0, -45];

  // R = Ry * Rx * Rz
  const r00 = (cy * cz + sy * sx * sz) * s;
  const r01 = (-cy * sz + sy * sx * cz) * s;
  const r02 = sy * cx * s;

  const r10 = cx * sz * s;
  const r11 = cx * cz * s;
  const r12 = -sx * s;

  const r20 = (-sy * cz + cy * sx * sz) * s;
  const r21 = (sy * sz + cy * sx * cz) * s;
  const r22 = cy * cx * s;

  if (options?.rowMajor) {
    return [
      r00, r01, r02, tx,
      r10, r11, r12, ty,
      r20, r21, r22, tz,
      0, 0, 0, 1,
    ];
  }

  return [
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    tx, ty, tz, 1,
  ];
}

describe('OneEuroFilter & computeOneEuroAlpha', () => {
  it('computes the exact One-Euro alpha formula', () => {
    const cutoff = 1.5;
    const dt = 1 / 30;
    const expected = 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    expect(computeOneEuroAlpha(cutoff, dt)).toBeCloseTo(expected, 10);
  });

  it('passes through the first sample, smooths stationary jitter, and tracks fast motion with low lag', () => {
    const fLowBeta = new OneEuroFilter({ minCutoff: 1.0, beta: 0.0, dCutoff: 1.0 });
    const fHighBeta = new OneEuroFilter({ minCutoff: 1.0, beta: 0.8, dCutoff: 1.0 });

    // First sample passes through untouched
    expect(fLowBeta.filter(0.5, 1000)).toBe(0.5);
    expect(fHighBeta.filter(0.5, 1000)).toBe(0.5);

    // Stationary noisy signal around 0.5
    const jitter = [0.54, 0.46, 0.53, 0.47, 0.52, 0.48, 0.51, 0.49];
    const outputs: number[] = [];
    jitter.forEach((v, idx) => {
      const ts = 1033 + idx * 33;
      outputs.push(fLowBeta.filter(v, ts));
      fHighBeta.filter(v, ts);
    });
    const maxDeviation = Math.max(...outputs.map((v) => Math.abs(v - 0.5)));
    expect(maxDeviation).toBeLessThan(0.025);

    // Rapid step movement -> higher beta tracks faster with less lag
    const stepLow = fLowBeta.filter(1.5, 1300);
    const stepHigh = fHighBeta.filter(1.5, 1300);
    expect(stepHigh).toBeGreaterThan(stepLow);
  });

  it('handles duplicate/backward timestamps, non-finite inputs, and reset() safely', () => {
    const f = new OneEuroFilter({ minCutoff: 1.2, beta: 0.02, dCutoff: 1.0 });
    expect(f.filter(0.25, 100)).toBe(0.25);
    expect(f.filter(0.99, 100)).toBe(0.25); // dt == 0 holds previous filtered value
    expect(f.filter(0.99, 90)).toBe(0.25); // dt < 0 holds previous filtered value
    expect(f.filter(Number.NaN, 120)).toBe(0.25);
    expect(f.filter(999, Number.NaN)).toBe(0.25); // non-finite timestamp holds previous filtered value

    f.reset();
    expect(f.isInitialized()).toBe(false);
    expect(f.filter(0.9, 200)).toBe(0.9);
  });
});

describe('PoseSignalFilter', () => {
  it('uses specified default filter parameters for pose, blendshapes, and head Euler angles', () => {
    expect(DEFAULT_POSE_FILTER_PARAMS).toEqual({ minCutoff: 1.2, beta: 0.02, dCutoff: 1.0 });
    expect(DEFAULT_BLENDSHAPE_FILTER_PARAMS).toEqual({ minCutoff: 1.8, beta: 0.04, dCutoff: 1.0 });
    expect(DEFAULT_HEAD_POSE_FILTER_PARAMS).toEqual({ minCutoff: 1.0, beta: 0.03, dCutoff: 1.0 });
  });

  it('smooths pose landmarks, preserves raw visibility, and resets channel after >500ms low visibility', () => {
    const filter = new PoseSignalFilter();
    expect(filter.filterPoseLandmarks(null, 100)).toBeNull();

    const lm1 = makePoseLandmarks({ 15: { x: 0.2, y: 0.6, z: -0.05, visibility: 0.9 } });
    const out1 = filter.filterPoseLandmarks(lm1, 1000)!;
    expect(out1[15].x).toBe(0.2);
    expect(out1[15].visibility).toBe(0.9);

    // Brief (< 500ms) visibility dropout does NOT reset channel
    const lmDrop1 = makePoseLandmarks({ 15: { x: 0.9, y: 0.9, z: 0.2, visibility: 0.1 } });
    const outDrop1 = filter.filterPoseLandmarks(lmDrop1, 1100)!;
    expect(outDrop1[15].visibility).toBe(0.1);

    const lmRecoverQuick = makePoseLandmarks({ 15: { x: 0.22, y: 0.6, z: -0.05, visibility: 0.85 } });
    const outQuick = filter.filterPoseLandmarks(lmRecoverQuick, 1200)!;
    // Still smoothed from 0.2 toward 0.22 (did not reset)
    expect(outQuick[15].x).toBeGreaterThan(0.2);
    expect(outQuick[15].x).toBeLessThan(0.22);

    // Prolonged (> 500ms) low visibility < 0.2 resets channel so reappearance does not lag
    filter.filterPoseLandmarks(
      makePoseLandmarks({ 15: { x: 0.1, y: 0.1, visibility: 0.15 } }),
      2000
    );
    filter.filterPoseLandmarks(
      makePoseLandmarks({ 15: { x: 0.1, y: 0.1, visibility: 0.12 } }),
      2550
    );
    const outAfterReset = filter.filterPoseLandmarks(
      makePoseLandmarks({ 15: { x: 0.75, y: 0.4, z: 0.01, visibility: 0.92 } }),
      2600
    )!;
    expect(outAfterReset[15].x).toBe(0.75);
    expect(outAfterReset[15].y).toBe(0.4);
    expect(outAfterReset[15].visibility).toBe(0.92);
  });

  it('smooths face blendshapes and head Euler angles and resets all channels on reset()', () => {
    const filter = new PoseSignalFilter();
    const cats1: BlendshapeCategoryLike[] = [
      { categoryName: 'mouthSmileLeft', score: 0.2, index: 44, displayName: 'mouthSmileLeft' },
      { categoryName: 'jawOpen', score: 0.1 },
    ];
    const b1 = filter.filterBlendshapes(cats1, 100)!;
    expect(b1[0].score).toBe(0.2);
    expect(b1[0].index).toBe(44);

    const b2 = filter.filterBlendshapes(
      [
        { categoryName: 'mouthSmileLeft', score: 0.8, index: 44, displayName: 'mouthSmileLeft' },
        { categoryName: 'jawOpen', score: 0.6 },
      ],
      133
    )!;
    expect(b2[0].score).toBeGreaterThan(0.2);
    expect(b2[0].score).toBeLessThan(0.8);

    const pose1: HeadPoseEuler = { yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
    expect(filter.filterHeadPose(pose1, 100)).toEqual({ yawDeg: 0, pitchDeg: 0, rollDeg: 0 });
    const pose2 = filter.filterHeadPose({ yawDeg: 30, pitchDeg: -10, rollDeg: 8 }, 133)!;
    expect(pose2.yawDeg).toBeGreaterThan(0);
    expect(pose2.yawDeg).toBeLessThan(30);

    // Shot switch reset makes next sample pass through immediately
    filter.reset();
    const bReset = filter.filterBlendshapes([{ categoryName: 'mouthSmileLeft', score: 0.65 }], 200)!;
    expect(bReset[0].score).toBe(0.65);
    expect(filter.filterHeadPose({ yawDeg: -25, pitchDeg: 5, rollDeg: -3 }, 200)).toEqual({
      yawDeg: -25,
      pitchDeg: 5,
      rollDeg: -3,
    });
  });

  it('sanitizes non-finite landmark coordinates and visibility without leaking NaN', () => {
    const filter = new PoseSignalFilter();
    filter.filterPoseLandmarks(
      makePoseLandmarks({ 0: { x: 0.45, y: 0.25, z: -0.05, visibility: 0.9 } }),
      100
    );

    const out = filter.filterPoseLandmarks(
      makePoseLandmarks({
        0: { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN, visibility: Number.NaN },
        1: { x: Number.NaN, y: 0.2, z: Number.POSITIVE_INFINITY, visibility: 0.9 },
      }),
      150
    )!;

    expect(out[0].x).toBe(0.45);
    expect(out[0].y).toBe(0.25);
    expect(out[0].z).toBe(-0.05);
    expect(out[0].visibility).toBe(0);
    expect(Number.isFinite(out[1].x)).toBe(true);
    expect(Number.isFinite(out[1].z)).toBe(true);
  });
});

describe('NOfMHysteresis', () => {
  it('suppresses 1-frame enter glitches and 1-2 frame exit dropouts using 2-of-3 / 3-of-4 defaults', () => {
    const h = new NOfMHysteresis({
      enterCount: 2,
      enterWindow: 3,
      exitCount: 3,
      exitWindow: 4,
    });

    expect(h.getState()).toBe(false);
    // 1-frame glitch should NOT enter
    expect(h.update(true)).toBe(false);
    expect(h.update(false)).toBe(false);
    // 2nd true inside 3-frame window [true, false, true] enters
    expect(h.update(true)).toBe(true);

    // 1-2 false frames should NOT exit (needs 3-of-4)
    expect(h.update(false)).toBe(true);
    expect(h.update(false)).toBe(true);
    expect(h.update(true)).toBe(true); // [false, false, true]
    expect(h.update(false)).toBe(false); // [false, false, true, false] -> 3 of 4 exits
    expect(h.getState()).toBe(false);
  });

  it('requires 3 false frames out of 4 to exit after entering and resets cleanly', () => {
    const h = new NOfMHysteresis();
    expect(h.update(true)).toBe(false);
    expect(h.update(true)).toBe(true); // entered 2-of-3

    // 2 false + 2 true keeps state true
    expect(h.update(false)).toBe(true);
    expect(h.update(false)).toBe(true);
    expect(h.update(true)).toBe(true);
    expect(h.update(true)).toBe(true);

    // Now 3 consecutive false exits
    expect(h.update(false)).toBe(true);
    expect(h.update(false)).toBe(true);
    expect(h.update(false)).toBe(false);

    h.reset(true);
    expect(h.getState()).toBe(true);
  });
});

describe('computeStabilizedFaceRoi', () => {
  const fullHdBounds: FaceRoiBounds = { cropX: 0, cropY: 0, cropW: 1920, cropH: 1080 };

  it('returns null when pose landmarks are missing or lack face/head anchors', () => {
    expect(computeStabilizedFaceRoi(null, fullHdBounds)).toBeNull();
    const noFace = makePoseLandmarks({
      0: { visibility: 0.05 },
      2: { visibility: 0.05 },
      5: { visibility: 0.05 },
      7: { visibility: 0.05 },
      8: { visibility: 0.05 },
    });
    expect(computeStabilizedFaceRoi(noFace, fullHdBounds)).toBeNull();
  });

  it('computes ROI size from eye/ear/shoulder spans clamped to [160, min(cropW, cropH)] inside crop bounds', () => {
    // eyeSpan = 0.06 * 1920 = 115.2px -> *5.2 = 599px
    // earSpan = 0.14 * 1920 = 268.8px -> *2.5 = 672px
    // shoulderSpan = 0.28 * 1920 = 537.6px -> *0.65 = 349.4px
    // max = 672px
    const lm = makePoseLandmarks();
    const roi = computeStabilizedFaceRoi(lm, fullHdBounds);
    expect(roi).not.toBeNull();
    expect(roi!.size).toBe(672);
    expect(roi!.sx).toBeGreaterThanOrEqual(0);
    expect(roi!.sy).toBeGreaterThanOrEqual(0);
    expect(roi!.sx + roi!.size).toBeLessThanOrEqual(1920);
    expect(roi!.sy + roi!.size).toBeLessThanOrEqual(1080);

    // Distant subject: clamps up to 160px minimum
    const tinyLm = makePoseLandmarks({
      0: { x: 0.5, y: 0.5, visibility: 0.9 },
      2: { x: 0.505, y: 0.495, visibility: 0.9 },
      5: { x: 0.495, y: 0.495, visibility: 0.9 },
      7: { x: 0.51, y: 0.5, visibility: 0.9 },
      8: { x: 0.49, y: 0.5, visibility: 0.9 },
      11: { x: 0.52, y: 0.55, visibility: 0.9 },
      12: { x: 0.48, y: 0.55, visibility: 0.9 },
    });
    const tinyRoi = computeStabilizedFaceRoi(tinyLm, fullHdBounds);
    expect(tinyRoi).not.toBeNull();
    expect(tinyRoi!.size).toBe(160);
  });

  it('clamps ROI within 2x digital crop bounds and edge-clamps without overflow', () => {
    const crop2xBounds: FaceRoiBounds = { cropX: 480, cropY: 270, cropW: 960, cropH: 540 };
    const topLeftLm = makePoseLandmarks({
      0: { x: 0.02, y: 0.02, visibility: 0.95 },
      2: { x: 0.04, y: 0.01, visibility: 0.95 },
      5: { x: 0.01, y: 0.01, visibility: 0.95 },
      7: { x: 0.05, y: 0.02, visibility: 0.9 },
      8: { x: 0.0, y: 0.02, visibility: 0.9 },
      11: { x: 0.12, y: 0.2, visibility: 0.9 },
      12: { x: 0.0, y: 0.2, visibility: 0.9 },
    });
    const roi = computeStabilizedFaceRoi(topLeftLm, crop2xBounds);
    expect(roi).not.toBeNull();
    expect(roi!.sx).toBe(480);
    expect(roi!.sy).toBe(270);
    expect(roi!.sx + roi!.size).toBeLessThanOrEqual(480 + 960);
    expect(roi!.sy + roi!.size).toBeLessThanOrEqual(270 + 540);
  });

  it('applies hysteresis lock for small jitter and unlocks when center (>12%) or size (>18%) shifts significantly', () => {
    const lm0 = makePoseLandmarks({
      0: { x: 0.5, y: 0.3, visibility: 0.98 },
      2: { x: 0.52, y: 0.28, visibility: 0.96 },
      5: { x: 0.48, y: 0.28, visibility: 0.96 },
      7: { x: 0.54, y: 0.29, visibility: 0.9 },
      8: { x: 0.46, y: 0.29, visibility: 0.9 },
      11: { x: 0.6, y: 0.45, visibility: 0.95 },
      12: { x: 0.4, y: 0.45, visibility: 0.95 },
    });
    const roi0 = computeStabilizedFaceRoi(lm0, fullHdBounds)!;
    // size = max(eyeSpan=0.04*1920*5.2=399.36, earSpan=0.08*1920*2.5=384, shoulder=0.2*1920*0.65=249.6) = 399
    expect(roi0.size).toBe(399);

    // Small shift (~2% of size, well under 12% center & 18% size hysteresis) -> returns exact previousRoi
    const lmJitter = makePoseLandmarks({
      0: { x: 0.504, y: 0.303, visibility: 0.98 },
      2: { x: 0.524, y: 0.283, visibility: 0.96 },
      5: { x: 0.484, y: 0.283, visibility: 0.96 },
      7: { x: 0.544, y: 0.293, visibility: 0.9 },
      8: { x: 0.464, y: 0.293, visibility: 0.9 },
      11: { x: 0.604, y: 0.453, visibility: 0.95 },
      12: { x: 0.404, y: 0.453, visibility: 0.95 },
    });
    const roiLocked = computeStabilizedFaceRoi(lmJitter, fullHdBounds, roi0);
    expect(roiLocked).toBe(roi0);

    // Large center shift (> 0.12 * 384 = 46px; 0.04 * 1920 = 76.8px) -> updates ROI
    const lmMoved = makePoseLandmarks({
      0: { x: 0.54, y: 0.3, visibility: 0.98 },
      2: { x: 0.56, y: 0.28, visibility: 0.96 },
      5: { x: 0.52, y: 0.28, visibility: 0.96 },
      7: { x: 0.58, y: 0.29, visibility: 0.9 },
      8: { x: 0.5, y: 0.29, visibility: 0.9 },
      11: { x: 0.64, y: 0.45, visibility: 0.95 },
      12: { x: 0.44, y: 0.45, visibility: 0.95 },
    });
    const roiMoved = computeStabilizedFaceRoi(lmMoved, fullHdBounds, roi0)!;
    expect(roiMoved).not.toBe(roi0);
    expect(roiMoved.cx).toBeGreaterThan(roi0.cx + 46);

    // Large size shift (> 18%) -> updates ROI
    const lmCloser = makePoseLandmarks({
      0: { x: 0.5, y: 0.3, visibility: 0.98 },
      2: { x: 0.53, y: 0.28, visibility: 0.96 },
      5: { x: 0.47, y: 0.28, visibility: 0.96 },
      7: { x: 0.56, y: 0.29, visibility: 0.9 },
      8: { x: 0.44, y: 0.29, visibility: 0.9 },
      11: { x: 0.62, y: 0.45, visibility: 0.95 },
      12: { x: 0.38, y: 0.45, visibility: 0.95 },
    });
    const roiZoomed = computeStabilizedFaceRoi(lmCloser, fullHdBounds, roi0)!;
    expect(roiZoomed).not.toBe(roi0);
    expect(roiZoomed.size).toBeGreaterThan(roi0.size * 1.18);
  });
});

describe('extractHeadPoseFromMatrix4', () => {
  it('returns zero angles for identity matrix and null for invalid inputs', () => {
    const identity = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ];
    expect(extractHeadPoseFromMatrix4({ rows: 4, columns: 4, data: identity })).toEqual({
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
    });
    expect(extractHeadPoseFromMatrix4(null)).toBeNull();
    expect(extractHeadPoseFromMatrix4([1, 2, 3])).toBeNull();
    expect(
      extractHeadPoseFromMatrix4([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, Number.NaN, 0,
        0, 0, 0, 1,
      ])
    ).toBeNull();
  });

  it('extracts pure yaw, pitch, roll, and combined YXZ rotations from MediaPipe column-major Matrix', () => {
    const yawOnly = extractHeadPoseFromMatrix4({
      rows: 4,
      columns: 4,
      data: buildColumnMajorMatrix4(35, 0, 0),
    })!;
    expect(yawOnly.yawDeg).toBeCloseTo(35, 4);
    expect(yawOnly.pitchDeg).toBeCloseTo(0, 4);
    expect(yawOnly.rollDeg).toBeCloseTo(0, 4);

    const pitchOnly = extractHeadPoseFromMatrix4(buildColumnMajorMatrix4(0, -18, 0))!;
    expect(pitchOnly.yawDeg).toBeCloseTo(0, 4);
    expect(pitchOnly.pitchDeg).toBeCloseTo(-18, 4);
    expect(pitchOnly.rollDeg).toBeCloseTo(0, 4);

    const rollOnly = extractHeadPoseFromMatrix4(buildColumnMajorMatrix4(0, 0, 22))!;
    expect(rollOnly.yawDeg).toBeCloseTo(0, 4);
    expect(rollOnly.pitchDeg).toBeCloseTo(0, 4);
    expect(rollOnly.rollDeg).toBeCloseTo(22, 4);

    const combined = extractHeadPoseFromMatrix4({
      rows: 4,
      columns: 4,
      data: buildColumnMajorMatrix4(-42, 16, -11, {
        translation: [12.5, -4.2, -55.0],
        scale: 1.5,
      }),
    })!;
    expect(combined.yawDeg).toBeCloseTo(-42, 4);
    expect(combined.pitchDeg).toBeCloseTo(16, 4);
    expect(combined.rollDeg).toBeCloseTo(-11, 4);
  });

  it('supports optional row-major layout and handles gimbal lock cleanly', () => {
    const rowMajor = extractHeadPoseFromMatrix4(
      buildColumnMajorMatrix4(28, -12, 9, { rowMajor: true }),
      { layout: 'row-major' }
    )!;
    expect(rowMajor.yawDeg).toBeCloseTo(28, 4);
    expect(rowMajor.pitchDeg).toBeCloseTo(-12, 4);
    expect(rowMajor.rollDeg).toBeCloseTo(9, 4);

    const gimbal = extractHeadPoseFromMatrix4(buildColumnMajorMatrix4(15, 90, 0))!;
    expect(gimbal.pitchDeg).toBeCloseTo(90, 3);
    expect(Number.isFinite(gimbal.yawDeg)).toBe(true);
    expect(Number.isFinite(gimbal.rollDeg)).toBe(true);
  });
});

describe('NeutralBaselineSampler', () => {
  it('samples resting averages only when face is visible and calm (mouthSmile < 0.35 && jawOpen < 0.30)', () => {
    const sampler = new NeutralBaselineSampler();
    expect(sampler.hasBaseline()).toBe(false);
    expect(sampler.getBaselineOffsets()).toEqual({});

    // Rejected: face hidden
    expect(
      sampler.addSample([{ categoryName: 'browDownLeft', score: 0.1 }], { isFaceVisible: false })
    ).toBe(false);

    // Rejected: smiling >= 0.35
    expect(
      sampler.addSample([
        { categoryName: 'mouthSmileLeft', score: 0.38 },
        { categoryName: 'jawOpen', score: 0.05 },
      ])
    ).toBe(false);

    // Rejected: jawOpen >= 0.30
    expect(
      sampler.addSample([
        { categoryName: 'mouthSmileLeft', score: 0.1 },
        { categoryName: 'jawOpen', score: 0.32 },
      ])
    ).toBe(false);

    expect(sampler.getSampleCount()).toBe(0);

    // Accepted calm samples
    expect(
      sampler.addSample([
        { categoryName: 'mouthSmileLeft', score: 0.06 },
        { categoryName: 'mouthSmileRight', score: 0.08 },
        { categoryName: 'jawOpen', score: 0.1 },
        { categoryName: 'browDownLeft', score: 0.16 },
        { categoryName: 'eyeLookInLeft', score: 0.04 },
      ])
    ).toBe(true);
    expect(
      sampler.addSample([
        { categoryName: 'mouthSmileLeft', score: 0.1 },
        { categoryName: 'mouthSmileRight', score: 0.04 },
        { categoryName: 'jawOpen', score: 0.2 },
        { categoryName: 'browDownLeft', score: 0.2 },
        { categoryName: 'eyeLookInLeft', score: 0.08 },
      ])
    ).toBe(true);

    expect(sampler.getSampleCount()).toBe(2);
    expect(sampler.hasBaseline(2)).toBe(true);

    const offsets = sampler.getBaselineOffsets();
    for (const cat of NEUTRAL_BASELINE_CATEGORIES) {
      expect(typeof offsets[cat]).toBe('number');
    }
    expect(offsets.mouthSmileLeft).toBeCloseTo(0.08, 6);
    expect(offsets.jawOpen).toBeCloseTo(0.15, 6);
    expect(offsets.browDownLeft).toBeCloseTo(0.18, 6);
    expect(offsets.eyeLookInLeft).toBeCloseTo(0.06, 6);
  });

  it('compensates blendshapes capped at maxComp (0.12) and resets cleanly', () => {
    const sampler = new NeutralBaselineSampler();
    sampler.addSample([
      { categoryName: 'jawOpen', score: 0.22 }, // capped to 0.12
      { categoryName: 'browDownLeft', score: 0.09 }, // exact 0.09
      { categoryName: 'eyeLookOutRight', score: 0.05 }, // exact 0.05
    ]);

    const compensated = sampler.compensateBlendshapes([
      { categoryName: 'jawOpen', score: 0.25 },
      { categoryName: 'browDownLeft', score: 0.05 }, // floored at 0
      { categoryName: 'eyeLookOutRight', score: 0.18 },
      { categoryName: 'cheekSquintLeft', score: 0.3 }, // not in baseline categories -> unchanged
    ])!;

    expect(compensated.find((c) => c.categoryName === 'jawOpen')!.score).toBeCloseTo(0.13, 6);
    expect(compensated.find((c) => c.categoryName === 'browDownLeft')!.score).toBe(0);
    expect(compensated.find((c) => c.categoryName === 'eyeLookOutRight')!.score).toBeCloseTo(
      0.13,
      6
    );
    expect(compensated.find((c) => c.categoryName === 'cheekSquintLeft')!.score).toBe(0.3);

    sampler.reset();
    expect(sampler.getSampleCount()).toBe(0);
    const afterReset = sampler.compensateBlendshapes([{ categoryName: 'jawOpen', score: 0.25 }])!;
    expect(afterReset[0].score).toBe(0.25);
  });
});
