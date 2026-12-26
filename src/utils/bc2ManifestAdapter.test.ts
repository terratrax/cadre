import { describe, expect, it } from 'vitest';
import {
  adaptBc2ManifestToCadre,
  BC2_STATIC_CUES,
  type Bc2ShootManifestV1,
} from '@/src/utils/bc2ManifestAdapter';
import { isExpressionGatedShot } from '@/src/utils/poseEngine';

describe('bc2ManifestAdapter', () => {
  it('adapts ShootManifestV1 shots into Cadre directives with faceless protection and aspect normalization', () => {
    const remoteManifest: Bc2ShootManifestV1 = {
      schemaVersion: 1,
      shootId: 'shoot-bc2-001',
      globalFacePreference: 'mix',
      scenes: [
        {
          sceneId: 'scene-bedroom',
          name: 'Morning Window',
          lightFamily: 'window',
        },
        {
          sceneId: 'scene-lamp',
          name: 'Linen Glow',
          lightFamily: 'lamp',
        },
      ],
      shots: [
        {
          shotIndex: 0,
          lookId: 'cat-013',
          title: 'Window Leaning',
          sceneId: 'scene-bedroom',
          aspect: '16:9',
          gaze: 'direct_camera',
          faceless: false,
          facelessMode: 'auto_crop_faceless',
          allowLipsCrop: true,
          framingGuide: {
            asShotCue: 'Step lightly toward the tall window.',
            cameraCue: 'Chest height (1.35m)',
            heroTargetRef: 'https://studio.example/refs/cat-013.jpg',
          },
        },
        {
          shotIndex: 1,
          lookId: 'cat-210',
          title: 'Over Shoulder Back',
          sceneId: 'scene-lamp',
          aspect: '9:16',
          gaze: 'face_hidden',
          faceless: true,
          facelessMode: 'native_faceless',
          allowLipsCrop: false,
          facelessCoaching: 'Keep face turned away from lens.',
        },
      ],
    };

    const adapted = adaptBc2ManifestToCadre(remoteManifest);
    expect(adapted).not.toBeNull();
    expect(adapted?.id).toBe('shoot-bc2-001');
    expect(adapted?.shots).toHaveLength(2);

    const shot0 = adapted!.shots[0];
    expect(shot0.lookId).toBe('cat-013');
    expect(shot0.poseGroupKey).toBe('pose-01-cat-013');
    expect(shot0.camera.aspectRatio).toBe('3:2'); // 16:9 normalized to 3:2
    expect(shot0.lighting.keyLightLabel).toContain('Window');
    expect(isExpressionGatedShot(shot0)).toBe(true);

    const shot1 = adapted!.shots[1];
    expect(shot1.lookId).toBe('cat-210');
    expect(shot1.poseGroupKey).toBe('pose-02-cat-210');
    expect(shot1.camera.aspectRatio).toBe('2:3'); // 9:16 normalized to 2:3
    expect(shot1.faceless).toBe(true);
    expect(shot1.requireExpressionLock).toBe(false);
    expect(shot1.lighting.keyLightLabel).toContain('Lamp');
    expect(isExpressionGatedShot(shot1)).toBe(false);
  });

  it('returns null when remote manifest has zero shots', () => {
    const emptyManifest: Bc2ShootManifestV1 = {
      schemaVersion: 1,
      shootId: 'shoot-empty',
      shots: [],
    };
    expect(adaptBc2ManifestToCadre(emptyManifest)).toBeNull();
  });

  it('populates auto-derived PoseStep[] on every adapted shot and covers all static phrases in BC2_STATIC_CUES', () => {
    const manifest: Bc2ShootManifestV1 = {
      schemaVersion: 1,
      shootId: 'shoot-bc2-steps',
      shots: [
        {
          shotIndex: 0,
          lookId: 'cat-001',
          title: 'Direct Window',
          sceneId: 's1',
          gaze: 'direct_camera',
          faceless: false,
        },
        {
          shotIndex: 1,
          lookId: 'cat-002',
          title: 'Over Shoulder Glance',
          sceneId: 's1',
          gaze: 'over_shoulder_camera',
          faceless: false,
        },
        {
          shotIndex: 2,
          lookId: 'cat-003',
          title: 'Back Silhouette',
          sceneId: 's1',
          gaze: 'face_hidden',
          faceless: true,
        },
      ],
    };

    const adapted = adaptBc2ManifestToCadre(manifest);
    expect(adapted).not.toBeNull();
    const staticSet = new Set(BC2_STATIC_CUES.map((c) => c.trim().replace(/\s+/g, ' ')));

    const [directShot, overShoulderShot, backShot] = adapted!.shots;
    expect(directShot.steps?.map((s) => s.category)).toEqual([
      'mark_frame',
      'base_turn',
      'shoulders',
      'head_gaze',
      'breath_expression',
    ]);
    expect(overShoulderShot.steps?.map((s) => s.category)).toEqual([
      'mark_frame',
      'base_turn',
      'shoulders',
      'head_gaze',
      'breath_expression',
    ]);
    expect(overShoulderShot.steps?.find((s) => s.category === 'head_gaze')?.condition).toMatchObject({
      minYawDeg: 15,
      maxYawDeg: 60,
    });
    expect(backShot.steps?.map((s) => s.category)).toEqual([
      'mark_frame',
      'base_turn',
      'shoulders',
      'head_gaze',
    ]);
    expect(backShot.steps?.find((s) => s.category === 'base_turn')?.condition.expectedFacing).toBe(
      'back'
    );

    for (const shot of adapted!.shots) {
      expect(staticSet.has(shot.startingPosition!)).toBe(true);
      expect(staticSet.has(shot.poseBrief)).toBe(true);
      for (const jt of shot.jointTargets) {
        expect(staticSet.has(jt.cueTooLow)).toBe(true);
        expect(staticSet.has(jt.cueTooHigh)).toBe(true);
      }
      for (const step of shot.steps ?? []) {
        expect(staticSet.has(step.microAffirmation)).toBe(true);
        for (const prompt of step.prompts) {
          expect(staticSet.has(prompt)).toBe(true);
        }
      }
    }
  });
});
