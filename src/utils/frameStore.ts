import type {
  Bc2CaptureMeta,
  CapturedFrame,
  CaptureOrientation,
  CaptureSource,
  LightingHint,
  StoredFrameRecord,
  UploadStatus,
} from '@/src/types/shoot';
import {
  createObjectUrlRegistry,
  type ObjectUrlRegistry,
} from '@/src/utils/objectUrlRegistry';

export const FRAME_DB_NAME = 'cadre_studio_db';
export const FRAME_DB_VERSION = 1;
export const FRAME_STORE_NAME = 'frames';
export const LEGACY_STORAGE_FRAMES_KEY = 'cadre_contact_sheet_v1';
export const DEFAULT_SHOOT_ID = 'default-shoot';
export const MAX_TAKE_INDEX = 12;
export const MAX_POSES_PER_SHOOT = 20;

export const POSE_GROUP_KEY_REGEX = /^[a-z0-9_-]{1,64}$/;
export const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
export const BC2_LOOK_ID_REGEX = /^(cat|tpl)-[a-z0-9_-]{1,48}$/;

const VALID_LIGHTING_HINTS = new Set<LightingHint>(['window', 'lamp', 'candle', 'mixed']);
const VALID_ORIENTATIONS = new Set<CaptureOrientation>(['portrait', 'landscape', 'square']);

export function sanitizeBc2LookId(lookId: unknown): string | undefined {
  if (typeof lookId !== 'string') return undefined;
  const trimmed = lookId.trim();
  return BC2_LOOK_ID_REGEX.test(trimmed) ? trimmed : undefined;
}

export function sanitizeBc2CaptureMeta(raw: unknown): Bc2CaptureMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  const out: Bc2CaptureMeta = {};
  if (typeof candidate.variationLabel === 'string') {
    const clean = candidate.variationLabel.replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
    if (clean.length > 0) {
      out.variationLabel = clean;
    }
  }
  if (
    typeof candidate.lightingHint === 'string' &&
    VALID_LIGHTING_HINTS.has(candidate.lightingHint as LightingHint)
  ) {
    out.lightingHint = candidate.lightingHint as LightingHint;
  }
  if (
    typeof candidate.orientation === 'string' &&
    VALID_ORIENTATIONS.has(candidate.orientation as CaptureOrientation)
  ) {
    out.orientation = candidate.orientation as CaptureOrientation;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function inferLightingHintFromLabel(label?: string | null): LightingHint {
  if (!label) return 'mixed';
  const lower = label.toLowerCase();
  if (lower.includes('window') || lower.includes('daylight') || lower.includes('sun')) {
    return 'window';
  }
  if (lower.includes('candle')) {
    return 'candle';
  }
  if (lower.includes('lamp') || lower.includes('tungsten') || lower.includes('led') || lower.includes('softbox')) {
    return 'lamp';
  }
  return 'mixed';
}

export function buildBc2CaptureMeta(
  width: number,
  height: number,
  keyLightLabel?: string | null,
  variationLabel?: string | null
): Bc2CaptureMeta {
  const orientation: CaptureOrientation =
    width > height ? 'landscape' : width < height ? 'portrait' : 'square';
  const lightingHint = inferLightingHintFromLabel(keyLightLabel);
  const raw: Bc2CaptureMeta = {
    orientation,
    lightingHint,
    ...(variationLabel ? { variationLabel } : {}),
  };
  return sanitizeBc2CaptureMeta(raw) ?? { orientation, lightingHint };
}

export function allocateAvailableTakeIndices(
  existing: ReadonlyArray<{ poseGroupKey: string; takeIndex: number }>,
  poseGroupKey: string,
  requestedCount: number
): number[] {
  const count = Math.max(0, Math.floor(requestedCount));
  if (count === 0) return [];

  const used = new Set<number>();
  for (const row of existing) {
    if (
      row.poseGroupKey === poseGroupKey &&
      Number.isInteger(row.takeIndex) &&
      row.takeIndex >= 1 &&
      row.takeIndex <= MAX_TAKE_INDEX
    ) {
      used.add(row.takeIndex);
    }
  }

  const allocated: number[] = [];
  for (let candidate = 1; candidate <= MAX_TAKE_INDEX && allocated.length < count; candidate += 1) {
    if (!used.has(candidate)) {
      used.add(candidate);
      allocated.push(candidate);
    }
  }
  return allocated;
}

export function hasPoseQuotaForKey(
  existing: ReadonlyArray<{ poseGroupKey: string }>,
  poseGroupKey: string,
  maxPoses = MAX_POSES_PER_SHOOT
): boolean {
  const distinctPoses = new Set<string>();
  for (const row of existing) {
    if (row.poseGroupKey) {
      if (row.poseGroupKey === poseGroupKey) return true;
      distinctPoses.add(row.poseGroupKey);
    }
  }
  return distinctPoses.size < maxPoses;
}

export interface StorageManagerLike {
  persist?: () => Promise<boolean>;
  persisted?: () => Promise<boolean>;
  estimate?: () => Promise<StorageEstimate>;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface FrameStoreDeps {
  indexedDB?: IDBFactory | null;
  storage?: StorageManagerLike | null;
  localStorage?: StorageLike | null;
  urlRegistry?: ObjectUrlRegistry;
}

export interface ListFramesOptions {
  shootId?: string;
}

export interface UploadStatePatch {
  uploadStatus: UploadStatus;
  uploadError?: string | null;
  remoteTakeId?: string | null;
}

export interface LegacyMigrationResult {
  migratedCount: number;
  removedLegacyKey: boolean;
}

export type FrameMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface FrameRecordInput
  extends Omit<
    StoredFrameRecord,
    | 'shootId'
    | 'poseGroupKey'
    | 'takeIndex'
    | 'idempotencyKey'
    | 'uploadStatus'
    | 'width'
    | 'height'
    | 'megapixels'
    | 'byteSize'
    | 'mimeType'
    | 'captureSource'
  > {
  shootId?: string;
  poseGroupKey?: string;
  takeIndex?: number;
  idempotencyKey?: string;
  uploadStatus?: UploadStatus;
  width?: number;
  height?: number;
  megapixels?: number;
  byteSize?: number;
  mimeType?: FrameMimeType;
  captureSource?: CaptureSource;
}

export interface FrameStore {
  isSupported: () => boolean;
  putFrame: (record: FrameRecordInput) => Promise<StoredFrameRecord>;
  putFrames: (records: FrameRecordInput[]) => Promise<StoredFrameRecord[]>;
  getFrame: (id: string) => Promise<StoredFrameRecord | null>;
  listFrames: (opts?: ListFramesOptions) => Promise<StoredFrameRecord[]>;
  toCapturedFrame: (record: StoredFrameRecord) => CapturedFrame;
  listCapturedFrames: (opts?: ListFramesOptions) => Promise<CapturedFrame[]>;
  deleteFrame: (id: string) => Promise<void>;
  deleteFramesByShootId: (shootId: string) => Promise<number>;
  clearAllFrames: () => Promise<void>;
  migrateLegacyLocalStorageFrames: () => Promise<LegacyMigrationResult>;
  sanitizePoseGroupKey: (shotId: string, shotIndex: number) => string;
  generateIdempotencyKey: (shootId: string, poseGroupKey: string, takeIndex: number) => string;
  getNextTakeIndex: (poseGroupKey: string, shootId?: string) => Promise<number | null>;
  updateFrameUploadState: (
    id: string,
    patch: UploadStatePatch
  ) => Promise<StoredFrameRecord | null>;
  requestPersistentStorage: () => Promise<boolean>;
  getStorageEstimate: () => Promise<StorageEstimate | null>;
  urlRegistry: ObjectUrlRegistry;
  close: () => void;
}

const VALID_UPLOAD_STATUSES: ReadonlySet<UploadStatus> = new Set([
  'pending',
  'uploading',
  'uploaded',
  'failed',
]);

const VALID_CAPTURE_SOURCES: ReadonlySet<CaptureSource> = new Set([
  'image-capture',
  'video-canvas',
  'simulator',
  'legacy-migration',
]);

/**
 * Normalizes a shot identifier + index into a BC2-compatible pose group key
 * matching `^[a-z0-9_-]{1,64}$` (e.g. `pose-01-wle-1`).
 */
export function sanitizePoseGroupKey(shotId: string, shotIndex: number): string {
  const safeIndex =
    Number.isFinite(shotIndex) && shotIndex >= 0 ? Math.floor(shotIndex) + 1 : 1;
  const prefix = `pose-${String(safeIndex).padStart(2, '0')}`;

  const rawSlug = String(shotId ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  const combined = rawSlug ? `${prefix}-${rawSlug}` : prefix;
  const trimmed = combined.slice(0, 64).replace(/[-_]+$/g, '');
  if (POSE_GROUP_KEY_REGEX.test(trimmed)) {
    return trimmed;
  }
  return prefix;
}

function createEntropyToken(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID().replace(/-/g, '').slice(0, 10);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 10);
}

/**
 * Generates an idempotency key matching `^[A-Za-z0-9._:-]{8,128}$` for BC2 take uploads.
 */
export function generateIdempotencyKey(
  shootId: string,
  poseGroupKey: string,
  takeIndex: number
): string {
  const safeShoot =
    String(shootId ?? '')
      .replace(/[^A-Za-z0-9._:-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'shoot';
  const safePose =
    String(poseGroupKey ?? '')
      .replace(/[^A-Za-z0-9._:-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'pose-01';
  const clampedTake = Math.max(
    1,
    Math.min(MAX_TAKE_INDEX, Number.isFinite(takeIndex) ? Math.floor(takeIndex) : 1)
  );
  const token = createEntropyToken();
  const raw = `take-${safeShoot}-${safePose}-${String(clampedTake).padStart(2, '0')}-${token}`;
  const candidate = raw.slice(0, 128);
  if (IDEMPOTENCY_KEY_REGEX.test(candidate)) {
    return candidate;
  }
  return `take-${clampedTake}-${token}`.slice(0, 128);
}

function normalizeMimeType(mimeType: unknown, blobType?: string): FrameMimeType {
  if (mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp') {
    return mimeType;
  }
  if (blobType === 'image/png' || blobType === 'image/webp' || blobType === 'image/jpeg') {
    return blobType;
  }
  return 'image/jpeg';
}

function normalizeShootId(shootId: unknown): string {
  if (typeof shootId === 'string') {
    const trimmed = shootId.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return DEFAULT_SHOOT_ID;
}

function normalizeStoredRecord(input: FrameRecordInput): StoredFrameRecord {
  const shootId = normalizeShootId(input.shootId);
  const shotIndex = Number.isFinite(input.shotIndex) ? Math.max(0, Math.floor(input.shotIndex)) : 0;

  const poseGroupKey =
    typeof input.poseGroupKey === 'string' && POSE_GROUP_KEY_REGEX.test(input.poseGroupKey)
      ? input.poseGroupKey
      : sanitizePoseGroupKey(input.shotId, shotIndex);

  const takeIndex =
    typeof input.takeIndex === 'number' && Number.isFinite(input.takeIndex)
      ? Math.max(1, Math.min(MAX_TAKE_INDEX, Math.floor(input.takeIndex)))
      : 1;

  const idempotencyKey =
    typeof input.idempotencyKey === 'string' && IDEMPOTENCY_KEY_REGEX.test(input.idempotencyKey)
      ? input.idempotencyKey
      : generateIdempotencyKey(shootId, poseGroupKey, takeIndex);

  const uploadStatus: UploadStatus =
    input.uploadStatus && VALID_UPLOAD_STATUSES.has(input.uploadStatus)
      ? input.uploadStatus
      : 'pending';

  const width =
    typeof input.width === 'number' && Number.isFinite(input.width) && input.width >= 0
      ? Math.round(input.width)
      : 0;
  const height =
    typeof input.height === 'number' && Number.isFinite(input.height) && input.height >= 0
      ? Math.round(input.height)
      : 0;

  const megapixels =
    typeof input.megapixels === 'number' &&
    Number.isFinite(input.megapixels) &&
    input.megapixels >= 0
      ? input.megapixels
      : Number(((width * height) / 1_000_000).toFixed(4));

  const byteSize =
    typeof input.byteSize === 'number' && Number.isFinite(input.byteSize) && input.byteSize >= 0
      ? input.byteSize
      : input.blob.size;

  const mimeType = normalizeMimeType(input.mimeType, input.blob.type);
  const captureSource: CaptureSource =
    input.captureSource && VALID_CAPTURE_SOURCES.has(input.captureSource)
      ? input.captureSource
      : 'image-capture';
  const lookId = sanitizeBc2LookId(input.lookId);
  const captureMeta = sanitizeBc2CaptureMeta(input.captureMeta);

  return {
    ...input,
    shootId,
    shotIndex,
    poseGroupKey,
    takeIndex,
    idempotencyKey,
    uploadStatus,
    lookId,
    captureMeta,
    width,
    height,
    megapixels,
    byteSize,
    mimeType,
    captureSource,
  };
}

function sortFramesNewestFirst(frames: StoredFrameRecord[]): StoredFrameRecord[] {
  return [...frames].sort((a, b) => {
    const timeDiff = b.capturedAt - a.capturedAt;
    if (timeDiff !== 0) return timeDiff;
    const burstDiff = (a.burstIndex ?? 0) - (b.burstIndex ?? 0);
    if (burstDiff !== 0) return burstDiff;
    return a.id.localeCompare(b.id);
  });
}

function decodeBase64ToBytes(base64Payload: string): Uint8Array {
  const cleaned = base64Payload.replace(/\s+/g, '');
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  // Node fallback if atob is unavailable
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(cleaned, 'base64'));
  }
  throw new Error('Base64 decoder is unavailable in this environment.');
}

function dataUrlToBlob(dataUrl: string): { blob: Blob; mimeType: FrameMimeType } | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return null;
  }
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;

  const header = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const headerParts = header.split(';');
  const rawMime = headerParts[0]?.trim().toLowerCase() || 'image/jpeg';
  const mimeType = normalizeMimeType(rawMime);
  const isBase64 = headerParts.some((p) => p.trim().toLowerCase() === 'base64');

  try {
    if (isBase64) {
      const bytes = decodeBase64ToBytes(payload);
      return { blob: new Blob([bytes.slice()], { type: mimeType }), mimeType };
    }
    const decodedText = decodeURIComponent(payload);
    return { blob: new Blob([decodedText], { type: mimeType }), mimeType };
  } catch {
    return null;
  }
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDonePromise(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

interface SerializedBinaryBlob {
  __cadreBinaryBlob: true;
  buffer: ArrayBuffer;
  type: string;
}

function isSerializedBinaryBlob(value: unknown): value is SerializedBinaryBlob {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __cadreBinaryBlob?: unknown }).__cadreBinaryBlob === true &&
    (value as { buffer?: unknown }).buffer instanceof ArrayBuffer
  );
}

async function blobToSerializedBinary(blob: Blob): Promise<SerializedBinaryBlob> {
  const buffer = await blob.arrayBuffer();
  return {
    __cadreBinaryBlob: true,
    buffer,
    type: blob.type || 'image/jpeg',
  };
}

function rehydrateBlobField(value: unknown, fallbackMimeType: string): Blob {
  if (isSerializedBinaryBlob(value)) {
    return new Blob([value.buffer], { type: value.type || fallbackMimeType });
  }
  return value as Blob;
}

function rehydrateStoredRecord(raw: StoredFrameRecord): StoredFrameRecord {
  const mime = typeof raw.mimeType === 'string' && raw.mimeType ? raw.mimeType : 'image/jpeg';
  const blob = rehydrateBlobField(raw.blob, mime);
  const thumbnailBlob = raw.thumbnailBlob
    ? rehydrateBlobField(raw.thumbnailBlob, mime)
    : undefined;
  if (blob === raw.blob && thumbnailBlob === raw.thumbnailBlob) {
    return raw;
  }
  return {
    ...raw,
    blob,
    ...(thumbnailBlob ? { thumbnailBlob } : {}),
  };
}

async function serializeRecordBlobsForFallback(
  record: StoredFrameRecord
): Promise<Record<string, unknown>> {
  const serializedBlob =
    record.blob instanceof Blob ? await blobToSerializedBinary(record.blob) : record.blob;
  const serializedThumb =
    record.thumbnailBlob instanceof Blob
      ? await blobToSerializedBinary(record.thumbnailBlob)
      : record.thumbnailBlob;
  return {
    ...record,
    blob: serializedBlob,
    ...(serializedThumb !== undefined ? { thumbnailBlob: serializedThumb } : {}),
  };
}

function ensureFramesSchema(db: IDBDatabase, tx: IDBTransaction | null): void {
  const store = db.objectStoreNames.contains(FRAME_STORE_NAME)
    ? tx?.objectStore(FRAME_STORE_NAME)
    : db.createObjectStore(FRAME_STORE_NAME, { keyPath: 'id' });

  if (!store) return;

  if (!store.indexNames.contains('capturedAt')) {
    store.createIndex('capturedAt', 'capturedAt', { unique: false });
  }
  if (!store.indexNames.contains('shootId')) {
    store.createIndex('shootId', 'shootId', { unique: false });
  }
  if (!store.indexNames.contains('poseGroupKey')) {
    store.createIndex('poseGroupKey', 'poseGroupKey', { unique: false });
  }
  if (!store.indexNames.contains('uploadStatus')) {
    store.createIndex('uploadStatus', 'uploadStatus', { unique: false });
  }
}

function resolveDefaultIndexedDB(): IDBFactory | null {
  if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

function resolveDefaultStorage(): StorageManagerLike | null {
  if (
    typeof globalThis !== 'undefined' &&
    'navigator' in globalThis &&
    globalThis.navigator?.storage
  ) {
    return globalThis.navigator.storage;
  }
  return null;
}

function resolveDefaultLocalStorage(): StorageLike | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function createFrameStore(deps?: FrameStoreDeps): FrameStore {
  const idbFactory =
    deps?.indexedDB !== undefined ? deps.indexedDB : resolveDefaultIndexedDB();
  const storageManager =
    deps?.storage !== undefined ? deps.storage : resolveDefaultStorage();
  const localStorageRef =
    deps?.localStorage !== undefined ? deps.localStorage : resolveDefaultLocalStorage();
  const urlRegistry = deps?.urlRegistry ?? createObjectUrlRegistry();

  let dbPromise: Promise<IDBDatabase> | null = null;
  let openDbInstance: IDBDatabase | null = null;

  function isSupported(): boolean {
    return Boolean(idbFactory && typeof idbFactory.open === 'function');
  }

  function resetConnection(): void {
    openDbInstance = null;
    dbPromise = null;
  }

  async function openDb(): Promise<IDBDatabase | null> {
    if (!idbFactory || typeof idbFactory.open !== 'function') {
      return null;
    }
    if (openDbInstance) {
      return openDbInstance;
    }
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        let request: IDBOpenDBRequest;
        try {
          request = idbFactory.open(FRAME_DB_NAME, FRAME_DB_VERSION);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Failed to open IndexedDB.'));
          return;
        }

        request.onupgradeneeded = () => {
          ensureFramesSchema(request.result, request.transaction);
        };

        request.onsuccess = () => {
          const db = request.result;
          openDbInstance = db;
          db.onversionchange = () => {
            db.close();
            resetConnection();
          };
          db.onclose = () => {
            resetConnection();
          };
          resolve(db);
        };

        request.onerror = () => {
          resetConnection();
          reject(request.error ?? new Error('Failed to open IndexedDB database.'));
        };

        request.onblocked = () => {
          resetConnection();
          reject(new Error('IndexedDB open request was blocked by another connection.'));
        };
      });
    }

    try {
      return await dbPromise;
    } catch (err) {
      resetConnection();
      throw err;
    }
  }

  async function writeRecordsBatch(
    db: IDBDatabase,
    recordsToWrite: ReadonlyArray<Record<string, unknown>>
  ): Promise<void> {
    const tx = db.transaction(FRAME_STORE_NAME, 'readwrite');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const done = transactionDonePromise(tx);
    let requestError: Error | null = null;

    try {
      for (const record of recordsToWrite) {
        const req = store.put(record);
        req.onerror = () => {
          if (!requestError && req.error) {
            requestError = req.error;
          }
          try {
            tx.abort();
          } catch {
            // Transaction may already be aborting
          }
        };
      }
      await done;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Ignore abort error after failure
      }
      throw requestError ?? err;
    }
  }

  async function putFrames(records: FrameRecordInput[]): Promise<StoredFrameRecord[]> {
    const normalized = records.map(normalizeStoredRecord);
    if (normalized.length === 0) {
      return [];
    }

    const db = await openDb();
    if (!db) {
      return normalized;
    }

    try {
      await writeRecordsBatch(db, normalized as unknown as Array<Record<string, unknown>>);
      return normalized;
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'QuotaExceededError') {
        throw err;
      }
      // Ephemeral/private WebKit IndexedDB contexts can reject Blob backing-file writes
      // while natively storing structured-cloned ArrayBuffer payloads.
      const serialized = await Promise.all(normalized.map(serializeRecordBlobsForFallback));
      await writeRecordsBatch(db, serialized);
      return normalized;
    }
  }

  async function putFrame(record: FrameRecordInput): Promise<StoredFrameRecord> {
    const [stored] = await putFrames([record]);
    return stored;
  }

  async function getFrame(id: string): Promise<StoredFrameRecord | null> {
    const db = await openDb();
    if (!db) return null;

    const tx = db.transaction(FRAME_STORE_NAME, 'readonly');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const result = await requestToPromise<StoredFrameRecord | undefined>(store.get(id));
    return result ? rehydrateStoredRecord(result) : null;
  }

  async function listFrames(opts?: ListFramesOptions): Promise<StoredFrameRecord[]> {
    const db = await openDb();
    if (!db) return [];

    const tx = db.transaction(FRAME_STORE_NAME, 'readonly');
    const store = tx.objectStore(FRAME_STORE_NAME);

    let rows: StoredFrameRecord[];
    if (opts?.shootId) {
      const shootIndex = store.index('shootId');
      rows = await requestToPromise<StoredFrameRecord[]>(shootIndex.getAll(opts.shootId));
    } else {
      rows = await requestToPromise<StoredFrameRecord[]>(store.getAll());
    }

    return sortFramesNewestFirst(rows.map(rehydrateStoredRecord));
  }

  function toCapturedFrame(record: StoredFrameRecord): CapturedFrame {
    const { dataUrl, thumbnailUrl } = urlRegistry.getFrameUrls(
      record.id,
      record.blob,
      record.thumbnailBlob
    );

    const { blob: _fullBlob, thumbnailBlob: _thumbBlob, ...rest } = record;
    void _fullBlob;
    void _thumbBlob;

    return {
      ...rest,
      dataUrl,
      thumbnailUrl,
    };
  }

  async function listCapturedFrames(opts?: ListFramesOptions): Promise<CapturedFrame[]> {
    const records = await listFrames(opts);
    return records.map(toCapturedFrame);
  }

  async function deleteFrame(id: string): Promise<void> {
    urlRegistry.revokeForFrame(id);
    const db = await openDb();
    if (!db) return;

    const tx = db.transaction(FRAME_STORE_NAME, 'readwrite');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const done = transactionDonePromise(tx);
    store.delete(id);
    await done;
  }

  async function deleteFramesByShootId(shootId: string): Promise<number> {
    const db = await openDb();
    if (!db) return 0;

    const matching = await listFrames({ shootId });
    if (matching.length === 0) return 0;

    const tx = db.transaction(FRAME_STORE_NAME, 'readwrite');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const done = transactionDonePromise(tx);

    for (const record of matching) {
      store.delete(record.id);
    }

    await done;

    for (const record of matching) {
      urlRegistry.revokeForFrame(record.id);
    }

    return matching.length;
  }

  async function clearAllFrames(): Promise<void> {
    urlRegistry.revokeAll();
    const db = await openDb();
    if (!db) return;

    const tx = db.transaction(FRAME_STORE_NAME, 'readwrite');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const done = transactionDonePromise(tx);
    store.clear();
    await done;
  }

  async function getNextTakeIndex(poseGroupKey: string, shootId?: string): Promise<number | null> {
    const db = await openDb();
    if (!db) return 1;

    const tx = db.transaction(FRAME_STORE_NAME, 'readonly');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const index = store.index('poseGroupKey');
    const rows = await requestToPromise<StoredFrameRecord[]>(index.getAll(poseGroupKey));

    const scoped = shootId ? rows.filter((row) => row.shootId === shootId) : rows;
    const used = new Set<number>();
    for (const row of scoped) {
      if (Number.isInteger(row.takeIndex) && row.takeIndex >= 1 && row.takeIndex <= MAX_TAKE_INDEX) {
        used.add(row.takeIndex);
      }
    }

    for (let candidate = 1; candidate <= MAX_TAKE_INDEX; candidate += 1) {
      if (!used.has(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  async function updateFrameUploadState(
    id: string,
    patch: UploadStatePatch
  ): Promise<StoredFrameRecord | null> {
    const db = await openDb();
    if (!db) return null;

    const tx = db.transaction(FRAME_STORE_NAME, 'readwrite');
    const store = tx.objectStore(FRAME_STORE_NAME);
    const done = transactionDonePromise(tx);

    const existing = await requestToPromise<StoredFrameRecord | undefined>(store.get(id));
    if (!existing) {
      await done;
      return null;
    }

    const updated: StoredFrameRecord = {
      ...existing,
      uploadStatus: VALID_UPLOAD_STATUSES.has(patch.uploadStatus)
        ? patch.uploadStatus
        : existing.uploadStatus,
      uploadError:
        patch.uploadError !== undefined
          ? patch.uploadError
          : patch.uploadStatus === 'uploaded'
            ? null
            : existing.uploadError,
      remoteTakeId:
        patch.remoteTakeId !== undefined ? patch.remoteTakeId : existing.remoteTakeId,
    };

    store.put(updated);
    await done;
    return rehydrateStoredRecord(updated);
  }

  async function migrateLegacyLocalStorageFrames(): Promise<LegacyMigrationResult> {
    if (!localStorageRef) {
      return { migratedCount: 0, removedLegacyKey: false };
    }

    let raw: string | null;
    try {
      raw = localStorageRef.getItem(LEGACY_STORAGE_FRAMES_KEY);
    } catch {
      return { migratedCount: 0, removedLegacyKey: false };
    }

    if (!raw) {
      return { migratedCount: 0, removedLegacyKey: false };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try {
        localStorageRef.removeItem(LEGACY_STORAGE_FRAMES_KEY);
        return { migratedCount: 0, removedLegacyKey: true };
      } catch {
        return { migratedCount: 0, removedLegacyKey: false };
      }
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
      try {
        localStorageRef.removeItem(LEGACY_STORAGE_FRAMES_KEY);
        return { migratedCount: 0, removedLegacyKey: true };
      } catch {
        return { migratedCount: 0, removedLegacyKey: false };
      }
    }

    const db = await openDb();
    if (!db) {
      return { migratedCount: 0, removedLegacyKey: false };
    }

    const recordsToPersist: StoredFrameRecord[] = [];
    const nextTakeByPose = new Map<string, number>();

    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i];
      if (!item || typeof item !== 'object') continue;
      const legacy = item as Partial<CapturedFrame>;
      if (typeof legacy.id !== 'string' || typeof legacy.dataUrl !== 'string') continue;

      const decoded = dataUrlToBlob(legacy.dataUrl);
      if (!decoded) continue;

      const shootId = normalizeShootId(legacy.shootId ?? 'legacy-shoot');
      const shotId = typeof legacy.shotId === 'string' && legacy.shotId ? legacy.shotId : 'legacy-shot';
      const shotIndex =
        typeof legacy.shotIndex === 'number' && Number.isFinite(legacy.shotIndex)
          ? Math.max(0, Math.floor(legacy.shotIndex))
          : 0;
      const poseGroupKey =
        typeof legacy.poseGroupKey === 'string' && POSE_GROUP_KEY_REGEX.test(legacy.poseGroupKey)
          ? legacy.poseGroupKey
          : sanitizePoseGroupKey(shotId, shotIndex);

      const usedTake = nextTakeByPose.get(poseGroupKey) ?? 0;
      const takeIndex =
        typeof legacy.takeIndex === 'number' &&
        Number.isFinite(legacy.takeIndex) &&
        legacy.takeIndex >= 1 &&
        legacy.takeIndex <= MAX_TAKE_INDEX
          ? Math.floor(legacy.takeIndex)
          : Math.min(MAX_TAKE_INDEX, usedTake + 1);
      nextTakeByPose.set(poseGroupKey, Math.max(usedTake, takeIndex));

      const width =
        typeof legacy.width === 'number' && Number.isFinite(legacy.width) ? legacy.width : 0;
      const height =
        typeof legacy.height === 'number' && Number.isFinite(legacy.height) ? legacy.height : 0;

      recordsToPersist.push(
        normalizeStoredRecord({
          id: legacy.id,
          shootId,
          shotId,
          shotTitle: typeof legacy.shotTitle === 'string' ? legacy.shotTitle : 'Captured Frame',
          shotIndex,
          poseGroupKey,
          takeIndex,
          idempotencyKey:
            typeof legacy.idempotencyKey === 'string' &&
            IDEMPOTENCY_KEY_REGEX.test(legacy.idempotencyKey)
              ? legacy.idempotencyKey
              : generateIdempotencyKey(shootId, poseGroupKey, takeIndex),
          uploadStatus:
            legacy.uploadStatus && VALID_UPLOAD_STATUSES.has(legacy.uploadStatus)
              ? legacy.uploadStatus
              : 'pending',
          uploadError: legacy.uploadError,
          remoteTakeId: legacy.remoteTakeId,
          lookId: legacy.lookId,
          captureMeta: legacy.captureMeta,
          burstGroupId: legacy.burstGroupId,
          burstIndex: legacy.burstIndex,
          burstTotal: legacy.burstTotal,
          aspectRatio: legacy.aspectRatio ?? '3:4',
          width,
          height,
          megapixels: legacy.megapixels,
          byteSize: decoded.blob.size,
          mimeType: decoded.mimeType,
          captureSource: 'legacy-migration',
          lensMode: legacy.lensMode,
          postureScore:
            typeof legacy.postureScore === 'number' && Number.isFinite(legacy.postureScore)
              ? legacy.postureScore
              : 0,
          expressionScore:
            typeof legacy.expressionScore === 'number' && Number.isFinite(legacy.expressionScore)
              ? legacy.expressionScore
              : 0,
          expressionName:
            typeof legacy.expressionName === 'string' ? legacy.expressionName : 'Soft Editorial',
          capturedAt:
            typeof legacy.capturedAt === 'number' && Number.isFinite(legacy.capturedAt)
              ? legacy.capturedAt
              : Date.now() - i,
          referenceImage: legacy.referenceImage,
          blob: decoded.blob,
        })
      );
    }

    if (recordsToPersist.length > 0) {
      await putFrames(recordsToPersist);
    }

    let removedLegacyKey: boolean;
    try {
      localStorageRef.removeItem(LEGACY_STORAGE_FRAMES_KEY);
      removedLegacyKey = true;
    } catch {
      removedLegacyKey = false;
    }

    return {
      migratedCount: recordsToPersist.length,
      removedLegacyKey,
    };
  }

  async function requestPersistentStorage(): Promise<boolean> {
    if (!storageManager || typeof storageManager.persist !== 'function') {
      return false;
    }
    try {
      return Boolean(await storageManager.persist());
    } catch {
      return false;
    }
  }

  async function getStorageEstimate(): Promise<StorageEstimate | null> {
    if (!storageManager || typeof storageManager.estimate !== 'function') {
      return null;
    }
    try {
      return await storageManager.estimate();
    } catch {
      return null;
    }
  }

  function close(): void {
    if (openDbInstance) {
      try {
        openDbInstance.close();
      } catch {
        // Ignore close errors
      }
    }
    resetConnection();
  }

  return {
    isSupported,
    putFrame,
    putFrames,
    getFrame,
    listFrames,
    toCapturedFrame,
    listCapturedFrames,
    deleteFrame,
    deleteFramesByShootId,
    clearAllFrames,
    migrateLegacyLocalStorageFrames,
    sanitizePoseGroupKey,
    generateIdempotencyKey,
    getNextTakeIndex,
    updateFrameUploadState,
    requestPersistentStorage,
    getStorageEstimate,
    urlRegistry,
    close,
  };
}

export const frameStore = createFrameStore();
