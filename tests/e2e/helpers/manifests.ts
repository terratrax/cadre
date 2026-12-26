import { SAMPLE_SHOOT_PACKS } from '../../../src/data/samplePacks';
import type { QRShootManifest } from '../../../src/types/shoot';

function toBase64Url(json: string): string {
  return Buffer.from(json, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Builds a deterministic 2-shot manifest designed around BC2 `pose-standing-frontal.jpg`
 * and `pose-back-faceless.jpg` so real MediaPipe PoseLandmarker scores >= 78% and
 * exercises auto-shutter hold -> countdown -> capture -> auto-advance.
 */
export function buildCalibratedE2EManifest(): QRShootManifest {
  const baseShot1 = SAMPLE_SHOOT_PACKS[0].shots[0];
  const baseShot2 = SAMPLE_SHOOT_PACKS[3]?.shots[0] ?? SAMPLE_SHOOT_PACKS[0].shots[1];

  return {
    schemaVersion: '1.0',
    id: 'e2e-calibrated-shoot',
    shootTitle: 'E2E Calibrated Shoot',
    sourceLabel: 'Cadre E2E Suite',
    photographerCredit: 'Automated E2E · 2 Shots',
    shots: [
      {
        ...baseShot1,
        id: 'e2e-frontal-lock',
        title: 'Frontal Standing Lock',
        lookId: 'cat-013',
        poseGroupKey: 'e2e-frontal-lock',
        requireSkeletonLock: true,
        requireExpressionLock: false,
        // Generous tolerance so real MediaPipe landmark detection on pose-standing-frontal.jpg
        // deterministically exceeds postureScore >= 78% and triggers real auto-shutter hold.
        jointTargets: [
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 45,
            weight: 0.5,
            cueTooLow: 'Level shoulders slightly',
            cueTooHigh: 'Level shoulders slightly',
          },
          {
            id: 'headTilt',
            label: 'Head Line',
            targetDeg: 0,
            toleranceDeg: 45,
            weight: 0.5,
            cueTooLow: 'Straighten head',
            cueTooHigh: 'Straighten head',
          },
        ],
        camera: {
          ...baseShot1.camera,
          aspectRatio: '3:4',
        },
      },
      {
        ...baseShot2,
        id: 'e2e-back-faceless',
        title: 'Back View Faceless',
        lookId: 'cat-210',
        poseGroupKey: 'e2e-back-faceless',
        faceless: true,
        facelessMode: 'native_faceless',
        gaze: 'face_hidden',
        allowLipsCrop: false,
        requireSkeletonLock: true,
        requireExpressionLock: false,
        camera: {
          ...baseShot2.camera,
          aspectRatio: '4:3',
        },
      },
    ],
  };
}

export function encodeShootUrlParam(
  manifest: QRShootManifest,
  options?: { preserveSteps?: boolean; stripSteps?: boolean }
): string {
  const stripSteps = options?.stripSteps === true || !options?.preserveSteps;
  const isLargeMultiShot = manifest.shots.length > 2;
  const compactShots = (shots: QRShootManifest['shots'], dropSteps: boolean, dropAlts: boolean) =>
    shots.map((shot) => ({
      ...shot,
      ...(dropAlts ? { startingPosition: undefined } : {}),
      ...(dropSteps ? { steps: undefined } : {}),
      ...(dropAlts
        ? {
            jointTargets: shot.jointTargets.map(
              ({ altCuesTooLow: _low, altCuesTooHigh: _high, ...rest }) => rest
            ),
          }
        : {}),
    }));

  const payload = isLargeMultiShot
    ? {
        ...manifest,
        shots: compactShots(manifest.shots, stripSteps, true),
      }
    : stripSteps
      ? {
          ...manifest,
          shots: compactShots(manifest.shots, true, false),
        }
      : manifest;

  return `/?shoot=${toBase64Url(JSON.stringify(payload))}`;
}

function getShotById(id: string) {
  const shot = SAMPLE_SHOOT_PACKS.flatMap((p) => p.shots).find((s) => s.id === id);
  if (!shot) {
    throw new Error(`Sample shot "${id}" not found in SAMPLE_SHOOT_PACKS`);
  }
  return shot;
}

/**
 * 6-shot manifest exercising full guided lock (requireExpressionLock: true)
 * across all 6 EXPRESSION_PROFILES paired with the synthetic .mp4 corpus.
 */
export function buildVideoCorpusSixExpressionsManifest(): QRShootManifest {
  const wle1 = getShotById('wle-1');
  const fsp1 = getShotById('fsp-1');
  const fsp2 = getShotById('fsp-2');
  const wle2 = getShotById('wle-2');
  const wle3 = getShotById('wle-3');
  const nls1 = getShotById('nls-1');

  return {
    schemaVersion: '1.0',
    id: 'e2e-video-six-expressions',
    shootTitle: 'E2E Video Corpus · 6 Expressions',
    sourceLabel: 'Cadre Video Corpus',
    photographerCredit: 'Automated E2E · 6 Shots',
    shots: [
      {
        ...wle1,
        id: 'vc-01-soft-editorial',
        poseGroupKey: 'vc-01-soft-editorial',
        requireSkeletonLock: true,
        requireExpressionLock: true,
        // 01-soft-editorial.mp4 mirrors the collarbone hand onto anatomical left arm (~16°),
        // while keeping right arm relaxed (~65°). Preserve full skeleton+expression gating.
        jointTargets: [
          {
            id: 'leftElbow',
            label: 'Left Arm',
            targetDeg: 20,
            toleranceDeg: 28,
            weight: 0.3,
            cueTooLow: 'Open your left elbow slightly',
            cueTooHigh: 'Bring your left hand lightly near your collarbone',
          },
          {
            id: 'rightElbow',
            label: 'Right Arm',
            targetDeg: 65,
            toleranceDeg: 35,
            weight: 0.2,
            cueTooLow: 'Relax your right arm slightly',
            cueTooHigh: 'Soften your right elbow slightly',
          },
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 14,
            weight: 0.25,
            cueTooLow: 'Drop your left shoulder slightly',
            cueTooHigh: 'Drop your right shoulder slightly',
          },
          {
            id: 'headTilt',
            label: 'Head Tilt',
            targetDeg: 0,
            toleranceDeg: 16,
            weight: 0.25,
            cueTooLow: 'Tilt your head slightly to your left',
            cueTooHigh: 'Tilt your head slightly to your right',
          },
        ],
      },
      {
        ...fsp1,
        id: 'vc-02-warm-smile',
        poseGroupKey: 'vc-02-warm-smile',
        requireSkeletonLock: true,
        requireExpressionLock: true,
      },
      {
        ...fsp2,
        id: 'vc-03-confident-smize',
        poseGroupKey: 'vc-03-confident-smize',
        requireSkeletonLock: true,
        requireExpressionLock: true,
      },
      {
        ...wle2,
        id: 'vc-04-over-shoulder-allure',
        poseGroupKey: 'vc-04-over-shoulder-allure',
        gaze: 'over_shoulder_camera',
        requireSkeletonLock: true,
        requireExpressionLock: true,
        // 04-over-shoulder-allure.mp4 crops the far elbow in shadow; gate shoulders + head + expression
        jointTargets: wle2.jointTargets.filter((jt) => jt.id !== 'rightElbow'),
      },
      {
        ...wle3,
        id: 'vc-05-serene-chin-tilt',
        poseGroupKey: 'vc-05-serene-chin-tilt',
        requireSkeletonLock: true,
        requireExpressionLock: true,
      },
      {
        ...nls1,
        id: 'vc-06-candid-laugh',
        poseGroupKey: 'vc-06-candid-laugh',
        requireSkeletonLock: true,
        requireExpressionLock: true,
      },
    ],
  };
}

/**
 * Manifest for 07-abort-mid-countdown.mp4 (centered standing neutral pose, 2.8s hold -> 1.8s exit -> 6.8s recovery).
 */
export function buildAbortMidCountdownManifest(): QRShootManifest {
  const wle1 = getShotById('wle-1');
  return {
    schemaVersion: '1.0',
    id: 'e2e-video-abort-recovery',
    shootTitle: 'E2E Abort & Recovery',
    sourceLabel: 'Cadre Video Corpus',
    photographerCredit: 'Automated E2E · 1 Shot',
    shots: [
      {
        ...wle1,
        id: 'vc-07-abort-recovery',
        title: 'Standing Neutral Abort Recovery',
        poseGroupKey: 'vc-07-abort-recovery',
        requireSkeletonLock: true,
        requireExpressionLock: true,
        expressionId: 'soft-editorial',
        camera: {
          ...wle1.camera,
          aspectRatio: '3:4',
        },
        jointTargets: [
          {
            id: 'leftElbow',
            label: 'Left Arm',
            targetDeg: 168,
            toleranceDeg: 24,
            weight: 0.25,
            cueTooLow: 'Relax your left arm down at your side',
            cueTooHigh: 'Keep a slight natural bend in your left elbow',
          },
          {
            id: 'rightElbow',
            label: 'Right Arm',
            targetDeg: 168,
            toleranceDeg: 24,
            weight: 0.25,
            cueTooLow: 'Relax your right arm down at your side',
            cueTooHigh: 'Keep a slight natural bend in your right elbow',
          },
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 12,
            weight: 0.25,
            cueTooLow: 'Drop your left shoulder slightly',
            cueTooHigh: 'Drop your right shoulder slightly',
          },
          {
            id: 'headTilt',
            label: 'Head Tilt',
            targetDeg: 0,
            toleranceDeg: 12,
            weight: 0.25,
            cueTooLow: 'Tilt your head slightly to your left',
            cueTooHigh: 'Tilt your head slightly to your right',
          },
        ],
      },
    ],
  };
}

/**
 * Manifest for 08-bes2-reclining.mp4 and 09-bes1-back-view.mp4 using unmodified bes-2 and bes-1.
 */
export function buildBackViewCorpusManifest(): QRShootManifest {
  const bes2 = getShotById('bes-2');
  const bes1 = getShotById('bes-1');
  return {
    schemaVersion: '1.0',
    id: 'e2e-video-backview',
    shootTitle: 'E2E Reclining & Back-View',
    sourceLabel: 'Cadre Video Corpus',
    photographerCredit: 'Automated E2E · 2 Shots',
    shots: [
      { ...bes2 },
      { ...bes1 },
    ],
  };
}

/**
 * Manifest for 10-occluded-and-lighting.mp4 using unmodified wle-3 (serene-chin-tilt + arm/hip gating).
 */
export function buildOccludedAndLightingManifest(): QRShootManifest {
  const wle3 = getShotById('wle-3');
  return {
    schemaVersion: '1.0',
    id: 'e2e-video-occluded-lighting',
    shootTitle: 'E2E Occluded Limbs & Lighting',
    sourceLabel: 'Cadre Video Corpus',
    photographerCredit: 'Automated E2E · 2 Shots',
    shots: [
      {
        ...wle3,
        id: 'vc-10-occluded',
        poseGroupKey: 'vc-10-occluded',
      },
      {
        ...wle3,
        id: 'vc-10-lighting',
        poseGroupKey: 'vc-10-lighting',
      },
    ],
  };
}
