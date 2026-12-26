import type {
  CameraPrefs,
  CapturedFrame,
  CaptureStorageMode,
  QRShootManifest,
  StoredFrameRecord,
  UploadStatus,
} from '@/src/types/shoot';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import {
  DEFAULT_SHOOT_ID,
  generateIdempotencyKey,
  POSE_GROUP_KEY_REGEX,
  sanitizeBc2CaptureMeta,
  sanitizeBc2LookId,
  sanitizePoseGroupKey,
  type FrameRecordInput,
  type StorageLike,
} from '@/src/utils/frameStore';
import {
  createObjectUrlRegistry,
  type ObjectUrlRegistry,
} from '@/src/utils/objectUrlRegistry';

export const CLOUD_SYNC_WARNING_ACK_KEY = 'cadre_cloud_sync_warning_ack_v1';

const GENERIC_SOURCE_LABELS = new Set([
  'built-in pack',
  'cadre built-in',
  'cadre studio',
  'default',
]);

export function resolveStudioName(
  session: Bc2PairingSession | null | undefined,
  manifest?: QRShootManifest | null
): string {
  const fromSession = session?.studioName?.trim();
  if (fromSession) return fromSession;

  if (session && manifest?.sourceLabel) {
    const label = manifest.sourceLabel.trim();
    if (label && !GENERIC_SOURCE_LABELS.has(label.toLowerCase())) {
      return label;
    }
  }

  return 'Connected Studio';
}

export function resolveStorageMode(
  session: Bc2PairingSession | null | undefined,
  prefs: Pick<CameraPrefs, 'keepLocalCopyWhenPaired'>
): CaptureStorageMode {
  if (!session) return 'device-only';
  return prefs.keepLocalCopyWhenPaired ? 'studio-with-local-copy' : 'studio-only';
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function hasAcknowledgedCloudSyncWarning(storage?: StorageLike | null): boolean {
  try {
    const target = storage === undefined ? getDefaultStorage() : storage;
    return target?.getItem(CLOUD_SYNC_WARNING_ACK_KEY) === '1';
  } catch {
    return false;
  }
}

export function acknowledgeCloudSyncWarning(storage?: StorageLike | null): void {
  try {
    const target = storage === undefined ? getDefaultStorage() : storage;
    target?.setItem?.(CLOUD_SYNC_WARNING_ACK_KEY, '1');
  } catch {
    // Ignore storage quota/privacy-mode errors
  }
}

export interface MemoryFrameStore {
  putFrames: (inputs: FrameRecordInput[]) => StoredFrameRecord[];
  getRecord: (id: string) => StoredFrameRecord | null;
  hasFrame: (id: string) => boolean;
  listRecords: (opts?: { shootId?: string }) => StoredFrameRecord[];
  listTakeAllocations: (shootId: string) => Array<{ poseGroupKey: string; takeIndex: number }>;
  toCapturedFrame: (record: StoredFrameRecord) => CapturedFrame;
  listCapturedFrames: () => CapturedFrame[];
  updateUploadState: (
    id: string,
    patch: { uploadStatus: UploadStatus; uploadError?: string | null; remoteTakeId?: string | null }
  ) => CapturedFrame | null;
  purgeImageAfterSend: (id: string, remoteTakeId: string, sentAt?: number) => CapturedFrame | null;
  deleteFrame: (id: string) => void;
  clearShoot: (shootId: string, pairedRemoteShootId?: string | null) => void;
  clearAll: () => void;
  countUnsent: (shootId?: string, pairedRemoteShootId?: string | null) => number;
}

function normalizeMemoryRecord(input: FrameRecordInput): StoredFrameRecord {
  const shootId =
    typeof input.shootId === 'string' && input.shootId.trim()
      ? input.shootId.trim()
      : DEFAULT_SHOOT_ID;
  const shotIndex = Number.isFinite(input.shotIndex) ? Math.max(0, Math.floor(input.shotIndex)) : 0;
  const poseGroupKey =
    typeof input.poseGroupKey === 'string' && POSE_GROUP_KEY_REGEX.test(input.poseGroupKey)
      ? input.poseGroupKey
      : sanitizePoseGroupKey(input.shotId, shotIndex);
  const takeIndex =
    typeof input.takeIndex === 'number' && Number.isInteger(input.takeIndex) && input.takeIndex >= 1
      ? input.takeIndex
      : 1;
  const idempotencyKey =
    typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim().length >= 8
      ? input.idempotencyKey.trim()
      : generateIdempotencyKey(shootId, poseGroupKey, takeIndex);
  const width = Math.max(0, Math.round(input.width ?? 0));
  const height = Math.max(0, Math.round(input.height ?? 0));
  const megapixels =
    typeof input.megapixels === 'number'
      ? input.megapixels
      : width > 0 && height > 0
        ? (width * height) / 1_000_000
        : 0;
  const byteSize = typeof input.byteSize === 'number' ? input.byteSize : input.blob.size;
  const mimeType = input.mimeType ?? 'image/jpeg';
  const captureSource = input.captureSource ?? 'video-canvas';
  const lookId = sanitizeBc2LookId(input.lookId);
  const captureMeta = sanitizeBc2CaptureMeta(input.captureMeta);

  return {
    ...input,
    shootId,
    poseGroupKey,
    takeIndex,
    idempotencyKey,
    uploadStatus: input.uploadStatus ?? 'pending',
    storageMode: 'studio-only',
    imagePurged: false,
    width,
    height,
    megapixels,
    byteSize,
    mimeType,
    captureSource,
    ...(lookId ? { lookId } : { lookId: undefined }),
    ...(captureMeta ? { captureMeta } : { captureMeta: undefined }),
  };
}

function matchesShootScope(
  entry: { shootId?: string; manifestId?: string; pairedRemoteShootId?: string | null },
  shootId: string,
  pairedRemoteShootId?: string | null
): boolean {
  if (pairedRemoteShootId) {
    if (entry.pairedRemoteShootId === pairedRemoteShootId) return true;
    if (entry.shootId === pairedRemoteShootId) return true;
  }
  return entry.manifestId === shootId || entry.shootId === shootId;
}

export function createMemoryFrameStore(deps?: { urlRegistry?: ObjectUrlRegistry }): MemoryFrameStore {
  const urlRegistry = deps?.urlRegistry ?? createObjectUrlRegistry();
  const records = new Map<string, StoredFrameRecord>();
  const purgedReceipts = new Map<string, CapturedFrame>();

  const toCapturedFrame = (record: StoredFrameRecord): CapturedFrame => {
    const { blob, thumbnailBlob, ...meta } = record;
    const { dataUrl, thumbnailUrl } = urlRegistry.getFrameUrls(record.id, blob, thumbnailBlob);
    return {
      ...meta,
      dataUrl,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      storageMode: 'studio-only',
      imagePurged: false,
    };
  };

  const putFrames = (inputs: FrameRecordInput[]): StoredFrameRecord[] => {
    const saved: StoredFrameRecord[] = [];
    for (const input of inputs) {
      const normalized = normalizeMemoryRecord(input);
      purgedReceipts.delete(normalized.id);
      records.set(normalized.id, normalized);
      // Warm object URLs immediately for fast preview
      urlRegistry.getFrameUrls(normalized.id, normalized.blob, normalized.thumbnailBlob);
      saved.push(normalized);
    }
    return saved;
  };

  const getRecord = (id: string): StoredFrameRecord | null => records.get(id) ?? null;

  const hasFrame = (id: string): boolean => records.has(id) || purgedReceipts.has(id);

  const listRecords = (opts?: { shootId?: string }): StoredFrameRecord[] => {
    const all = Array.from(records.values());
    const filtered = opts?.shootId ? all.filter((r) => r.shootId === opts.shootId) : all;
    return filtered.sort((a, b) => b.capturedAt - a.capturedAt);
  };

  const listTakeAllocations = (
    shootId: string
  ): Array<{ poseGroupKey: string; takeIndex: number }> => {
    const out: Array<{ poseGroupKey: string; takeIndex: number }> = [];
    for (const rec of records.values()) {
      if (rec.shootId === shootId) {
        out.push({ poseGroupKey: rec.poseGroupKey, takeIndex: rec.takeIndex });
      }
    }
    for (const receipt of purgedReceipts.values()) {
      if (
        receipt.shootId === shootId &&
        receipt.poseGroupKey &&
        typeof receipt.takeIndex === 'number'
      ) {
        out.push({ poseGroupKey: receipt.poseGroupKey, takeIndex: receipt.takeIndex });
      }
    }
    return out;
  };

  const listCapturedFrames = (): CapturedFrame[] => {
    const active = Array.from(records.values()).map(toCapturedFrame);
    const receipts = Array.from(purgedReceipts.values());
    return [...active, ...receipts].sort((a, b) => b.capturedAt - a.capturedAt);
  };

  const updateUploadState = (
    id: string,
    patch: { uploadStatus: UploadStatus; uploadError?: string | null; remoteTakeId?: string | null }
  ): CapturedFrame | null => {
    const rec = records.get(id);
    if (rec) {
      const updated: StoredFrameRecord = {
        ...rec,
        uploadStatus: patch.uploadStatus,
        uploadError: patch.uploadError === undefined ? rec.uploadError : patch.uploadError,
        remoteTakeId: patch.remoteTakeId === undefined ? rec.remoteTakeId : patch.remoteTakeId,
      };
      records.set(id, updated);
      return toCapturedFrame(updated);
    }
    const receipt = purgedReceipts.get(id);
    if (receipt) {
      const updatedReceipt: CapturedFrame = {
        ...receipt,
        uploadStatus: patch.uploadStatus,
        uploadError: patch.uploadError === undefined ? receipt.uploadError : patch.uploadError,
        remoteTakeId:
          patch.remoteTakeId === undefined ? receipt.remoteTakeId : patch.remoteTakeId,
      };
      purgedReceipts.set(id, updatedReceipt);
      return updatedReceipt;
    }
    return null;
  };

  const purgeImageAfterSend = (
    id: string,
    remoteTakeId: string,
    sentAt?: number
  ): CapturedFrame | null => {
    const rec = records.get(id);
    if (!rec) {
      return purgedReceipts.get(id) ?? null;
    }
    // Immediately revoke object URLs and drop Blob references from RAM
    urlRegistry.revokeForFrame(id);
    records.delete(id);

    const receipt: CapturedFrame = {
      id: rec.id,
      shootId: rec.shootId,
      manifestId: rec.manifestId,
      pairedRemoteShootId: rec.pairedRemoteShootId ?? null,
      shotId: rec.shotId,
      shotTitle: rec.shotTitle,
      shotIndex: rec.shotIndex,
      poseGroupKey: rec.poseGroupKey,
      takeIndex: rec.takeIndex,
      aspectRatio: rec.aspectRatio,
      width: rec.width,
      height: rec.height,
      megapixels: rec.megapixels,
      postureScore: rec.postureScore,
      expressionScore: rec.expressionScore,
      expressionName: rec.expressionName,
      capturedAt: rec.capturedAt,
      ...(rec.burstGroupId ? { burstGroupId: rec.burstGroupId } : {}),
      ...(typeof rec.burstIndex === 'number' ? { burstIndex: rec.burstIndex } : {}),
      ...(typeof rec.burstTotal === 'number' ? { burstTotal: rec.burstTotal } : {}),
      dataUrl: '',
      thumbnailUrl: undefined,
      imagePurged: true,
      storageMode: 'studio-only',
      uploadStatus: 'uploaded',
      uploadError: null,
      remoteTakeId,
      sentAt: sentAt ?? Date.now(),
    };
    purgedReceipts.set(id, receipt);
    return receipt;
  };

  const deleteFrame = (id: string): void => {
    urlRegistry.revokeForFrame(id);
    records.delete(id);
    purgedReceipts.delete(id);
  };

  const clearShoot = (shootId: string, pairedRemoteShootId?: string | null): void => {
    for (const [id, rec] of Array.from(records.entries())) {
      if (matchesShootScope(rec, shootId, pairedRemoteShootId)) {
        urlRegistry.revokeForFrame(id);
        records.delete(id);
      }
    }
    for (const [id, receipt] of Array.from(purgedReceipts.entries())) {
      if (matchesShootScope(receipt, shootId, pairedRemoteShootId)) {
        purgedReceipts.delete(id);
      }
    }
  };

  const clearAll = (): void => {
    urlRegistry.revokeAll();
    records.clear();
    purgedReceipts.clear();
  };

  const countUnsent = (shootId?: string, pairedRemoteShootId?: string | null): number => {
    let count = 0;
    for (const rec of records.values()) {
      if (rec.uploadStatus === 'uploaded') continue;
      if (shootId && !matchesShootScope(rec, shootId, pairedRemoteShootId)) continue;
      count += 1;
    }
    return count;
  };

  return {
    putFrames,
    getRecord,
    hasFrame,
    listRecords,
    listTakeAllocations,
    toCapturedFrame,
    listCapturedFrames,
    updateUploadState,
    purgeImageAfterSend,
    deleteFrame,
    clearShoot,
    clearAll,
    countUnsent,
  };
}

export function mergeFramesByNewest(
  ramFrames: ReadonlyArray<CapturedFrame>,
  persistedFrames: ReadonlyArray<CapturedFrame>
): CapturedFrame[] {
  if (ramFrames.length === 0) return [...persistedFrames];
  if (persistedFrames.length === 0) return [...ramFrames];
  const seen = new Set<string>();
  const combined: CapturedFrame[] = [];
  for (const frame of ramFrames) {
    if (!seen.has(frame.id)) {
      seen.add(frame.id);
      combined.push(frame);
    }
  }
  for (const frame of persistedFrames) {
    if (!seen.has(frame.id)) {
      seen.add(frame.id);
      combined.push(frame);
    }
  }
  return combined.sort((a, b) => b.capturedAt - a.capturedAt);
}
