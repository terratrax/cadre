import { describe, expect, it } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { MAX_TAKE_INDEX } from '@/src/utils/frameStore';
import {
  computeQuotaBlockedAfterDelete,
  countTakesForShot,
  filterFramesForActiveShoot,
  getCapturedCountsByShot,
  getCapturedShotIdsForManifest,
  resolveRetakeShotTarget,
} from '@/src/utils/shootRollState';

const wleManifest = SAMPLE_SHOOT_PACKS[0]; // window-light-editorial (wle-1, wle-2, wle-3)
const fspManifest = SAMPLE_SHOOT_PACKS[1]; // founder-studio-portraits (fsp-1, fsp-2)

function makeFrame(
  id: string,
  shootId: string,
  shotId: string,
  poseGroupKey: string,
  pairedRemoteShootId: string | null = null
) {
  return {
    id,
    shootId,
    shotId,
    poseGroupKey,
    pairedRemoteShootId,
    shotIndex: 0,
  };
}

describe('shootRollState', () => {
  it('hydrates autoCapturedShotIds from IndexedDB frames scoped to active manifest.id', () => {
    const frames = [
      ...Array.from({ length: 11 }, (_, i) =>
        makeFrame(`wle3-${i}`, wleManifest.id, 'wle-3', 'pose-03-wle-3')
      ),
      makeFrame('fsp1-0', fspManifest.id, 'eh-1', 'pose-01-eh-1'),
    ];

    expect(getCapturedShotIdsForManifest(frames, wleManifest)).toEqual(['wle-3']);
    expect(getCapturedShotIdsForManifest(frames, fspManifest)).toEqual(['eh-1']);
    expect(countTakesForShot(frames, wleManifest.id, wleManifest.shots[2], 2)).toBe(11);
  });

  it('scopes Contact Sheet roll & capturedCountsByShot by active manifest.id (and pairedRemoteShootId)', () => {
    const frames = [
      makeFrame('wle1-0', wleManifest.id, 'wle-1', 'pose-01-wle-1'),
      makeFrame('wle1-1', wleManifest.id, 'wle-1', 'pose-01-wle-1'),
      makeFrame('fsp1-0', fspManifest.id, 'eh-1', 'pose-01-eh-1'),
      makeFrame('bc2-0', wleManifest.id, 'wle-2', 'pose-02-wle-2', 'remote-bc2-123'),
    ];

    expect(filterFramesForActiveShoot(frames, fspManifest.id)).toHaveLength(1);
    expect(getCapturedCountsByShot(frames, fspManifest)).toEqual({ 'eh-1': 1 });

    expect(filterFramesForActiveShoot(frames, wleManifest.id)).toHaveLength(3);
    expect(getCapturedCountsByShot(frames, wleManifest)).toEqual({ 'wle-1': 2, 'wle-2': 1 });

    // Even if manifest.id changed, pairedRemoteShootId keeps BC2 session frames visible
    expect(filterFramesForActiveShoot(frames, 'other-local-id', 'remote-bc2-123')).toHaveLength(1);
  });

  it('clears only the deleted shot from quotaBlockedShotIds when its count drops below 12', () => {
    const wle1Frames = Array.from({ length: MAX_TAKE_INDEX }, (_, i) =>
      makeFrame(`wle1-${i}`, wleManifest.id, 'wle-1', 'pose-01-wle-1')
    );
    const wle3Frames = Array.from({ length: MAX_TAKE_INDEX }, (_, i) =>
      makeFrame(`wle3-${i}`, wleManifest.id, 'wle-3', 'pose-03-wle-3')
    );
    const allFrames = [...wle1Frames, ...wle3Frames];

    // Deleting one wle-3 frame drops wle-3 to 11 (< 12) while wle-1 stays at 12
    const deleted = wle3Frames[0];
    const remaining = allFrames.filter((f) => f.id !== deleted.id);
    const nextBlocked = computeQuotaBlockedAfterDelete(
      ['wle-1', 'wle-3'],
      remaining,
      deleted,
      wleManifest
    );

    expect(nextBlocked).toEqual(['wle-1']);
  });

  it('guards resolveRetakeShotTarget when a frame belongs to a different shoot (even with colliding shotId)', () => {
    expect(
      resolveRetakeShotTarget(wleManifest, 2, { shootId: wleManifest.id, shotId: 'wle-3' })
    ).toEqual({ shotId: 'wle-3', shotIndex: 2 });

    expect(
      resolveRetakeShotTarget(wleManifest, 0, { shootId: fspManifest.id, shotId: 'fsp-1' })
    ).toBeNull();

    // Colliding shotId from another shoot must still return null unless pairedRemoteShootId matches
    expect(
      resolveRetakeShotTarget(wleManifest, 0, { shootId: 'other-shoot', shotId: 'wle-1' })
    ).toBeNull();

    expect(
      resolveRetakeShotTarget(
        wleManifest,
        0,
        { shootId: 'other-shoot', pairedRemoteShootId: 'remote-bc2-123', shotId: 'wle-1' },
        'remote-bc2-123'
      )
    ).toEqual({ shotId: 'wle-1', shotIndex: 0 });
  });
});
