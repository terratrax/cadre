import type { QRShootManifest, ShotDirective } from '@/src/types/shoot';
import type { StorageLike } from '@/src/utils/frameStore';

export const CUSTOM_POSES_STORAGE_KEY = 'cadre_custom_poses_v1';
export const MY_POSES_PACK_ID = 'my-custom-poses';
export const MAX_CUSTOM_POSES = 12;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadCustomPoses(storage?: StorageLike | null): ShotDirective[] {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return [];
  try {
    const raw = target.getItem(CUSTOM_POSES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ShotDirective =>
        Boolean(item && typeof item === 'object' && typeof (item as ShotDirective).id === 'string')
    );
  } catch {
    return [];
  }
}

export function saveCustomPoses(
  shots: ShotDirective[],
  storage?: StorageLike | null
): void {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target?.setItem) return;
  try {
    target.setItem(
      CUSTOM_POSES_STORAGE_KEY,
      JSON.stringify(shots.slice(0, MAX_CUSTOM_POSES))
    );
  } catch {
    // Ignore quota errors
  }
}

export function addCustomPose(
  shot: ShotDirective,
  storage?: StorageLike | null
): ShotDirective[] {
  const existing = loadCustomPoses(storage).filter((s) => s.id !== shot.id);
  const next = [shot, ...existing].slice(0, MAX_CUSTOM_POSES);
  saveCustomPoses(next, storage);
  return next;
}

export function deleteCustomPose(
  shotId: string,
  storage?: StorageLike | null
): ShotDirective[] {
  const next = loadCustomPoses(storage).filter((s) => s.id !== shotId);
  saveCustomPoses(next, storage);
  return next;
}

export function buildMyPosesManifest(shots: ShotDirective[]): QRShootManifest | null {
  if (shots.length === 0) return null;
  return {
    schemaVersion: '1.0',
    id: MY_POSES_PACK_ID,
    shootTitle: 'My Poses',
    sourceLabel: 'Saved on Device',
    photographerCredit: `${shots.length} Custom ${shots.length === 1 ? 'Pose' : 'Poses'}`,
    packTag: 'Custom',
    coverImage: shots[0].referenceImage,
    shots,
  };
}
