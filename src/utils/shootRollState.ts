import type { CapturedFrame, QRShootManifest, ShotDirective } from '@/src/types/shoot';
import {
  DEFAULT_SHOOT_ID,
  MAX_POSES_PER_SHOOT,
  MAX_TAKE_INDEX,
  POSE_GROUP_KEY_REGEX,
  sanitizePoseGroupKey,
} from '@/src/utils/frameStore';

export function resolveShotPoseGroupKey(shot: ShotDirective, shotIndex: number): string {
  return shot.poseGroupKey && POSE_GROUP_KEY_REGEX.test(shot.poseGroupKey)
    ? shot.poseGroupKey
    : sanitizePoseGroupKey(shot.id, shotIndex);
}

export function frameBelongsToActiveShoot(
  frame: Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId'>,
  manifestId: string,
  pairedRemoteShootId?: string | null
): boolean {
  const frameShootId = frame.shootId ?? DEFAULT_SHOOT_ID;
  if (frameShootId === manifestId) return true;
  if (pairedRemoteShootId && frame.pairedRemoteShootId === pairedRemoteShootId) {
    return true;
  }
  return false;
}

export function filterFramesForActiveShoot<
  T extends Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId'>,
>(frames: readonly T[], manifestId: string, pairedRemoteShootId?: string | null): T[] {
  return frames.filter((f) => frameBelongsToActiveShoot(f, manifestId, pairedRemoteShootId));
}

export function countTakesForShot(
  frames: readonly Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId' | 'poseGroupKey' | 'shotId'>[],
  manifestId: string,
  shot: ShotDirective,
  shotIndex: number,
  pairedRemoteShootId?: string | null
): number {
  const poseGroupKey = resolveShotPoseGroupKey(shot, shotIndex);
  let count = 0;
  for (const f of frames) {
    if (!frameBelongsToActiveShoot(f, manifestId, pairedRemoteShootId)) continue;
    const matchesPose = f.poseGroupKey ? f.poseGroupKey === poseGroupKey : f.shotId === shot.id;
    if (matchesPose) count++;
  }
  return count;
}

export function getCapturedShotIdsForManifest(
  frames: readonly Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId' | 'poseGroupKey' | 'shotId'>[],
  manifest: QRShootManifest,
  pairedRemoteShootId?: string | null
): string[] {
  const captured: string[] = [];
  for (let i = 0; i < manifest.shots.length; i++) {
    const shot = manifest.shots[i]!;
    if (countTakesForShot(frames, manifest.id, shot, i, pairedRemoteShootId) > 0) {
      captured.push(shot.id);
    }
  }
  return captured;
}

export function getCapturedCountsByShot(
  frames: readonly Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId' | 'poseGroupKey' | 'shotId'>[],
  manifest: QRShootManifest,
  pairedRemoteShootId?: string | null
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < manifest.shots.length; i++) {
    const shot = manifest.shots[i]!;
    const count = countTakesForShot(frames, manifest.id, shot, i, pairedRemoteShootId);
    if (count > 0) {
      counts[shot.id] = count;
    }
  }
  return counts;
}

export function computeQuotaBlockedAfterDelete(
  prevBlockedShotIds: readonly string[],
  remainingFrames: readonly Pick<
    CapturedFrame,
    'shootId' | 'pairedRemoteShootId' | 'poseGroupKey' | 'shotId'
  >[],
  deletedFrame: Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId' | 'poseGroupKey' | 'shotId'> | undefined,
  manifest: QRShootManifest,
  pairedRemoteShootId?: string | null
): string[] {
  if (!deletedFrame) return [...prevBlockedShotIds];

  const activeFrames = filterFramesForActiveShoot(
    remainingFrames,
    manifest.id,
    pairedRemoteShootId
  );
  const distinctPoseKeys = new Set<string>();
  for (const f of activeFrames) {
    if (f.poseGroupKey) {
      distinctPoseKeys.add(f.poseGroupKey);
    }
  }
  const hasPoseQuotaRoom = distinctPoseKeys.size < MAX_POSES_PER_SHOOT;

  return prevBlockedShotIds.filter((shotId) => {
    const idx = manifest.shots.findIndex((s) => s.id === shotId);
    if (idx === -1) return false;
    const shot = manifest.shots[idx]!;
    const takeCount = countTakesForShot(
      remainingFrames,
      manifest.id,
      shot,
      idx,
      pairedRemoteShootId
    );
    if (takeCount >= MAX_TAKE_INDEX) {
      return true;
    }
    if (shotId === deletedFrame.shotId) {
      return false;
    }
    return !hasPoseQuotaRoom;
  });
}

export function resolveRetakeShotTarget(
  manifest: QRShootManifest,
  shotIndex: number,
  frame?: Pick<CapturedFrame, 'shootId' | 'pairedRemoteShootId' | 'shotId'> | null,
  pairedRemoteShootId?: string | null
): { shotId: string; shotIndex: number } | null {
  if (frame) {
    if (
      frame.shootId &&
      frame.shootId !== manifest.id &&
      !(pairedRemoteShootId && frame.pairedRemoteShootId === pairedRemoteShootId)
    ) {
      return null;
    }
    const byId = manifest.shots.findIndex((s) => s.id === frame.shotId);
    if (byId >= 0) {
      return { shotId: manifest.shots[byId]!.id, shotIndex: byId };
    }
  }
  const byIndex = manifest.shots[shotIndex];
  if (!byIndex) return null;
  if (frame && frame.shotId !== byIndex.id) {
    return null;
  }
  return { shotId: byIndex.id, shotIndex };
}
