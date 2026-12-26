import { describe, expect, it } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { DIRECTOR_VOICE_MANIFEST } from '@/src/data/directorVoiceManifest';
import { normalizeCueKey } from '@/src/utils/audioCoach';
import {
  addCustomPose,
  buildMyPosesManifest,
  deleteCustomPose,
  loadCustomPoses,
} from '@/src/utils/customPosesStore';
import {
  buildClonedShotDirective,
  classifyExpressionFromBlendshapes,
  extractPoseTemplateFromLandmarks,
} from '@/src/utils/poseCloneEngine';

function makeStandingLandmarks(): NormalizedLandmark[] {
  const arr: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.9,
  }));
  arr[0] = { x: 0.5, y: 0.24, z: -0.1, visibility: 0.98 }; // nose
  arr[2] = { x: 0.53, y: 0.22, z: -0.1, visibility: 0.98 }; // leftEye
  arr[5] = { x: 0.47, y: 0.22, z: -0.1, visibility: 0.98 }; // rightEye
  arr[11] = { x: 0.62, y: 0.37, z: 0, visibility: 0.96 }; // leftShoulder
  arr[12] = { x: 0.38, y: 0.37, z: 0, visibility: 0.96 }; // rightShoulder
  arr[13] = { x: 0.67, y: 0.54, z: 0, visibility: 0.92 }; // leftElbow
  arr[14] = { x: 0.33, y: 0.54, z: 0, visibility: 0.92 }; // rightElbow
  arr[15] = { x: 0.65, y: 0.7, z: -0.05, visibility: 0.88 }; // leftWrist
  arr[16] = { x: 0.45, y: 0.42, z: -0.05, visibility: 0.88 }; // rightWrist near collarbone
  arr[23] = { x: 0.58, y: 0.7, z: 0, visibility: 0.9 }; // leftHip
  arr[24] = { x: 0.42, y: 0.7, z: 0, visibility: 0.9 }; // rightHip
  return arr;
}

describe('poseCloneEngine ("Pose Like This") & customPosesStore', () => {
  it('extracts 11-point PoseSkeletonTemplate and rejects low-visibility landmarks', () => {
    const lm = makeStandingLandmarks();
    const skel = extractPoseTemplateFromLandmarks(lm);
    expect(skel).not.toBeNull();
    expect(skel?.nose.y).toBeCloseTo(0.24, 2);

    const hidden = makeStandingLandmarks();
    hidden[11].visibility = 0.05;
    expect(extractPoseTemplateFromLandmarks(hidden)).toBeNull();
  });

  it('classifies expression deterministically from blendshapes', () => {
    const smile = classifyExpressionFromBlendshapes([
      { index: 0, score: 0.78, categoryName: 'mouthSmileLeft', displayName: '' },
      { index: 1, score: 0.76, categoryName: 'mouthSmileRight', displayName: '' },
      { index: 2, score: 0.35, categoryName: 'cheekSquintLeft', displayName: '' },
      { index: 3, score: 0.35, categoryName: 'cheekSquintRight', displayName: '' },
    ]);
    expect(smile === 'warm-smile' || smile === 'candid-laugh').toBe(true);
    expect(classifyExpressionFromBlendshapes(null)).toBe('soft-editorial');
  });

  it('synthesizes a ShotDirective whose voice cues exist 100% in DIRECTOR_VOICE_MANIFEST', () => {
    const result = buildClonedShotDirective({
      id: 'clone-test-1',
      title: 'Studio Test Pose',
      referenceImageDataUrl: 'data:image/jpeg;base64,test',
      landmarks: makeStandingLandmarks(),
      faceBlendshapes: [
        { index: 0, score: 0.1, categoryName: 'mouthSmileLeft', displayName: '' },
      ],
    });
    expect(result).not.toBeNull();
    const shot = result!.shot;
    expect(result!.confidence).toBeGreaterThan(80);
    expect(shot.steps && shot.steps.length).toBeGreaterThan(0);

    // Every spoken phrase emitted by a cloned pose must exist in the pre-recorded manifest
    const check = (phrase: string | undefined) => {
      if (!phrase) return;
      const norm = normalizeCueKey(phrase);
      expect(
        Boolean(DIRECTOR_VOICE_MANIFEST[norm]),
        `Missing voice manifest clip for cloned pose cue: "${phrase}"`
      ).toBe(true);
    };

    check(shot.startingPosition);
    for (const jt of shot.jointTargets) {
      check(jt.cueTooLow);
      check(jt.cueTooHigh);
    }
    for (const step of shot.steps ?? []) {
      for (const p of step.prompts) check(p);
      check(step.microAffirmation);
    }
  });

  it('persists custom poses and builds the My Poses manifest', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
    const cloned = buildClonedShotDirective({
      id: 'custom-1',
      title: 'My Inspiration',
      referenceImageDataUrl: 'data:image/jpeg;base64,abc',
      landmarks: makeStandingLandmarks(),
    })!;

    addCustomPose(cloned.shot, storage);
    const loaded = loadCustomPoses(storage);
    expect(loaded).toHaveLength(1);
    const manifest = buildMyPosesManifest(loaded);
    expect(manifest?.id).toBe('my-custom-poses');
    expect(manifest?.packTag).toBe('Custom');

    deleteCustomPose('custom-1', storage);
    expect(loadCustomPoses(storage)).toHaveLength(0);
  });
});
