import type { StoredFrameRecord } from '@/src/types/shoot';
import type { Bc2ShootManifestV1 } from '@/src/utils/bc2ManifestAdapter';
import {
  BC2_UPLOAD_PROTOCOL_VERSION,
  type Bc2PairingSession,
} from '@/src/utils/bc2Pairing';
import {
  type FrameStore,
  sanitizeBc2CaptureMeta,
  sanitizeBc2LookId,
} from '@/src/utils/frameStore';

export class Bc2ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'Bc2ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface Bc2ManifestResponse {
  shootId: string;
  manifest: Bc2ShootManifestV1;
}

export interface Bc2UploadTakeResponse {
  takeId: string;
  poseId: string;
  poseGroupKey: string;
  takeIndex: number;
  width: number;
  height: number;
  strippedMetadataSummary: Record<string, boolean>;
  idempotentReplay: boolean;
}

export interface Bc2SubmitShootResponse {
  shootId: string;
  status: string;
}

export interface Bc2BatchUploadResult {
  uploadedCount: number;
  failedCount: number;
  uploadedTakeIds: string[];
  errors: Array<{ frameId: string; message: string }>;
}

export interface Bc2ClientDeps {
  fetchFn?: typeof fetch;
}

function buildAuthHeaders(session: Bc2PairingSession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.token}`,
    'X-BC2-Upload-Protocol': session.protocolVersion || BC2_UPLOAD_PROTOCOL_VERSION,
  };
}

function mimeToExtension(mimeType: StoredFrameRecord['mimeType']): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const code =
      (parsed && typeof parsed.code === 'string' && parsed.code) ||
      (parsed && typeof parsed.error === 'string' && parsed.error) ||
      `HTTP_${res.status}`;
    const message =
      (parsed && typeof parsed.message === 'string' && parsed.message) ||
      (parsed && typeof parsed.error === 'string' && parsed.error) ||
      `Request failed with HTTP ${res.status}.`;
    throw new Bc2ApiError(res.status, code, message);
  }

  return (parsed ?? {}) as T;
}

export async function fetchBc2Manifest(
  session: Bc2PairingSession,
  deps?: Bc2ClientDeps
): Promise<Bc2ManifestResponse> {
  const fetchFn = deps?.fetchFn ?? fetch;
  const endpoint = session.endpoint.replace(/\/+$/, '');
  const res = await fetchFn(
    `${endpoint}/api/v1/shoots/${encodeURIComponent(session.shootId)}/manifest`,
    {
      method: 'GET',
      credentials: 'omit',
      headers: buildAuthHeaders(session),
    }
  );
  return parseJsonOrThrow<Bc2ManifestResponse>(res);
}

export async function uploadBc2Take(
  session: Bc2PairingSession,
  record: StoredFrameRecord,
  deps?: Bc2ClientDeps
): Promise<Bc2UploadTakeResponse> {
  const fetchFn = deps?.fetchFn ?? fetch;
  const endpoint = session.endpoint.replace(/\/+$/, '');

  const form = new FormData();
  const ext = mimeToExtension(record.mimeType);
  const fileName = `${record.poseGroupKey}-take-${record.takeIndex}.${ext}`;
  form.append('file', record.blob, fileName);
  form.append('poseGroupKey', record.poseGroupKey);
  form.append('takeIndex', String(record.takeIndex));

  const lookId = sanitizeBc2LookId(record.lookId);
  if (lookId) {
    form.append('lookId', lookId);
  }

  const captureMeta = sanitizeBc2CaptureMeta(record.captureMeta);
  if (captureMeta) {
    form.append('captureMeta', JSON.stringify(captureMeta));
  }

  const res = await fetchFn(
    `${endpoint}/api/v1/shoots/${encodeURIComponent(session.shootId)}/takes`,
    {
      method: 'POST',
      credentials: 'omit',
      headers: {
        ...buildAuthHeaders(session),
        'Idempotency-Key': record.idempotencyKey,
      },
      body: form,
    }
  );
  return parseJsonOrThrow<Bc2UploadTakeResponse>(res);
}

/**
 * Shared single-take upload helper used by both RAM-only Studio-Only frames
 * and IndexedDB-persisted frames so headers and form fields stay identical.
 */
export async function uploadSingleTakeRecord(
  session: Bc2PairingSession,
  record: StoredFrameRecord,
  deps?: Bc2ClientDeps
): Promise<Bc2UploadTakeResponse> {
  return uploadBc2Take(session, record, deps);
}

export async function submitBc2Shoot(
  session: Bc2PairingSession,
  opts?: {
    curationMode?: 'ai_review' | 'manual';
    selectedTakeIds?: string[];
  },
  deps?: Bc2ClientDeps
): Promise<Bc2SubmitShootResponse> {
  const fetchFn = deps?.fetchFn ?? fetch;
  const endpoint = session.endpoint.replace(/\/+$/, '');

  const res = await fetchFn(
    `${endpoint}/api/v1/shoots/${encodeURIComponent(session.shootId)}/submit`,
    {
      method: 'POST',
      credentials: 'omit',
      headers: {
        ...buildAuthHeaders(session),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        curationMode: opts?.curationMode ?? 'ai_review',
        ...(opts?.selectedTakeIds && opts.selectedTakeIds.length > 0
          ? { selectedTakeIds: opts.selectedTakeIds }
          : {}),
      }),
    }
  );
  return parseJsonOrThrow<Bc2SubmitShootResponse>(res);
}

export async function uploadPendingFramesForShoot(
  session: Bc2PairingSession,
  store: FrameStore,
  opts?: {
    frameIds?: string[];
    fetchFn?: typeof fetch;
    onFrameUpdated?: (record: StoredFrameRecord) => void;
  }
): Promise<Bc2BatchUploadResult> {
  const all = await store.listFrames();
  const idFilter = opts?.frameIds ? new Set(opts.frameIds) : null;
  const targets = all.filter((rec) => {
    if (idFilter && !idFilter.has(rec.id)) return false;
    return rec.uploadStatus === 'pending' || rec.uploadStatus === 'failed';
  });

  // Upload oldest-first in pose/take order
  const ordered = [...targets].sort((a, b) => a.capturedAt - b.capturedAt);
  let uploadedCount = 0;
  let failedCount = 0;
  const uploadedTakeIds: string[] = [];
  const errors: Array<{ frameId: string; message: string }> = [];

  for (const record of ordered) {
    const uploadingState = await store.updateFrameUploadState(record.id, {
      uploadStatus: 'uploading',
      uploadError: null,
    });
    if (uploadingState) {
      opts?.onFrameUpdated?.(uploadingState);
    }

    try {
      const response = await uploadBc2Take(session, record, { fetchFn: opts?.fetchFn });
      const updated = await store.updateFrameUploadState(record.id, {
        uploadStatus: 'uploaded',
        remoteTakeId: response.takeId,
        uploadError: null,
      });
      if (updated) {
        opts?.onFrameUpdated?.(updated);
      }
      uploadedCount += 1;
      uploadedTakeIds.push(response.takeId);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Upload failed.';
      const updated = await store.updateFrameUploadState(record.id, {
        uploadStatus: 'failed',
        uploadError: message,
      });
      if (updated) {
        opts?.onFrameUpdated?.(updated);
      }
      failedCount += 1;
      errors.push({ frameId: record.id, message });
    }
  }

  return {
    uploadedCount,
    failedCount,
    uploadedTakeIds,
    errors,
  };
}

export interface StudioProfileResponse {
  studioId?: string;
  studioName?: string;
  capabilities?: Array<'guided_shoot' | 'retouching'>;
  theme?: {
    accentColor?: string;
    logoUrl?: string;
    surfaceTint?: 'obsidian' | 'warm-noir' | 'slate';
    tagline?: string;
  };
}

export interface StudioShootsSyncResult {
  supported: boolean;
  shoots: Array<{
    shootId: string;
    title: string;
    status: 'ready' | 'in_progress' | 'complete';
    shotCount?: number;
    uploadedCount?: number;
    updatedAt?: string;
  }>;
  profile?: StudioProfileResponse | null;
}

export interface RetouchSubmissionResponse {
  submissionId: string;
  uploadedCount: number;
  portalUrl?: string;
}

/**
 * Returns true for explicit Protocol v1 single-shoot sessions that must not be
 * probed with Protocol v2 directory endpoints (`/api/v1/studio`, `/api/v1/shoots`).
 */
export function isSingleShootV1Session(target: {
  protocolVersion?: string;
  syncMode?: 'studio' | 'single-shoot';
  shootId?: string;
}): boolean {
  if (target.shootId === 'studio-sync') return false;
  return target.protocolVersion === '1' && target.syncMode !== 'studio';
}

/**
 * Fetches assigned shoots (with ready / in_progress / complete status) and optional
 * bounded studio profile/theme from a Cadre Studio Protocol v2 endpoint.
 * Gracefully returns `{ supported: false, shoots: [] }` for v1 single-shoot servers.
 */
export async function fetchStudioShoots(
  studio: {
    endpoint: string;
    token: string;
    protocolVersion?: string;
    syncMode?: 'studio' | 'single-shoot';
    shootId?: string;
  },
  deps?: Bc2ClientDeps
): Promise<StudioShootsSyncResult> {
  if (isSingleShootV1Session(studio)) {
    return { supported: false, shoots: [], profile: null };
  }
  const fetchFn = deps?.fetchFn ?? fetch;
  const endpoint = studio.endpoint.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    Authorization: `Bearer ${studio.token}`,
    'X-BC2-Upload-Protocol': studio.protocolVersion || '2',
  };

  let profile: StudioProfileResponse | null = null;
  try {
    const profileRes = await fetchFn(`${endpoint}/api/v1/studio`, {
      method: 'GET',
      credentials: 'omit',
      headers,
    });
    if (profileRes.ok) {
      profile = (await profileRes.json()) as StudioProfileResponse;
    }
  } catch {
    // Optional endpoint; ignore errors
  }

  const res = await fetchFn(`${endpoint}/api/v1/shoots`, {
    method: 'GET',
    credentials: 'omit',
    headers,
  });

  if (res.status === 404 || res.status === 405) {
    return { supported: false, shoots: [], profile };
  }

  const parsed = await parseJsonOrThrow<{
    shoots?: Array<{
      shootId?: string;
      title?: string;
      status?: string;
      shotCount?: number;
      uploadedCount?: number;
      updatedAt?: string;
    }>;
  }>(res);

  const shoots = Array.isArray(parsed.shoots)
    ? parsed.shoots
        .filter((s) => typeof s?.shootId === 'string' && s.shootId.trim().length > 0)
        .map((s) => {
          const rawStatus = (s.status ?? 'ready').toLowerCase();
          const status: 'ready' | 'in_progress' | 'complete' =
            rawStatus === 'complete' || rawStatus === 'completed' || rawStatus === 'submitted'
              ? 'complete'
              : rawStatus === 'in_progress' || rawStatus === 'in-progress' || rawStatus === 'active'
                ? 'in_progress'
                : 'ready';
          return {
            shootId: s.shootId!.trim(),
            title: typeof s.title === 'string' && s.title.trim() ? s.title.trim() : 'Assigned Shoot',
            status,
            ...(typeof s.shotCount === 'number' ? { shotCount: s.shotCount } : {}),
            ...(typeof s.uploadedCount === 'number' ? { uploadedCount: s.uploadedCount } : {}),
            ...(typeof s.updatedAt === 'string' ? { updatedAt: s.updatedAt } : {}),
          };
        })
    : [];

  return { supported: true, shoots, profile };
}

/**
 * Submits one or more standalone Contact Sheet frames to a retouching studio via
 * Cadre Studio Protocol v2 (`POST /api/v1/retouch-submissions`).
 */
export async function submitRetouchPhotos(
  studio: { endpoint: string; token: string; protocolVersion?: string },
  records: ReadonlyArray<{
    blob: Blob;
    width: number;
    height: number;
    shotTitle: string;
    mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  }>,
  opts?: { retouchNote?: string; idempotencyKey?: string },
  deps?: Bc2ClientDeps
): Promise<RetouchSubmissionResponse> {
  if (records.length === 0) {
    throw new Error('Select at least one photo to send for retouching.');
  }
  const fetchFn = deps?.fetchFn ?? fetch;
  const endpoint = studio.endpoint.replace(/\/+$/, '');
  const form = new FormData();

  const meta = records.map((rec, idx) => {
    const ext = rec.mimeType === 'image/png' ? 'png' : rec.mimeType === 'image/webp' ? 'webp' : 'jpg';
    const filename = `retouch-${idx + 1}.${ext}`;
    form.append('files', rec.blob, filename);
    return {
      filename,
      width: rec.width,
      height: rec.height,
      shotTitle: rec.shotTitle,
    };
  });

  if (opts?.retouchNote && opts.retouchNote.trim()) {
    form.append('retouchNote', opts.retouchNote.trim().slice(0, 500));
  }
  form.append('captureMeta', JSON.stringify(meta));

  const idempotencyKey =
    opts?.idempotencyKey ||
    `retouch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  const res = await fetchFn(`${endpoint}/api/v1/retouch-submissions`, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${studio.token}`,
      'X-BC2-Upload-Protocol': studio.protocolVersion || '2',
      'Idempotency-Key': idempotencyKey,
    },
    body: form,
  });

  const parsed = await parseJsonOrThrow<{
    submissionId?: string;
    uploadedCount?: number;
    portalUrl?: string;
  }>(res);

  const safePortalUrl =
    typeof parsed.portalUrl === 'string' && parsed.portalUrl.startsWith('https://')
      ? parsed.portalUrl
      : undefined;

  return {
    submissionId:
      typeof parsed.submissionId === 'string' && parsed.submissionId
        ? parsed.submissionId
        : idempotencyKey,
    uploadedCount:
      typeof parsed.uploadedCount === 'number' ? parsed.uploadedCount : records.length,
    ...(safePortalUrl ? { portalUrl: safePortalUrl } : {}),
  };
}

export interface RemoteDirectoryPayload {
  schemaVersion?: string;
  updatedAt?: string;
  studios?: Array<{
    id?: string;
    name?: string;
    tagline?: string;
    capabilities?: string[];
    connectUrl?: string;
    region?: string;
    theme?: {
      accentColor?: string;
      logoUrl?: string;
      surfaceTint?: 'obsidian' | 'warm-noir' | 'slate';
      tagline?: string;
    };
  }>;
}

/**
 * Lazy-fetches the external Partner Studio Directory JSON catalog.
 * Returns an empty array when `directoryUrl` is unconfigured so zero network calls occur.
 */
export async function fetchRemoteStudioDirectory(
  directoryUrl: string | null | undefined,
  deps?: Bc2ClientDeps
): Promise<
  Array<{
    id: string;
    name: string;
    tagline?: string;
    capabilities: Array<'guided_shoot' | 'retouching'>;
    connectUrl: string;
    region?: string;
    theme?: {
      accentColor?: string;
      logoUrl?: string;
      surfaceTint?: 'obsidian' | 'warm-noir' | 'slate';
      tagline?: string;
    };
  }>
> {
  const cleanUrl = (directoryUrl ?? '').trim();
  if (!cleanUrl) return [];
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(cleanUrl);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return [];
    }
  } catch {
    return [];
  }

  const fetchFn = deps?.fetchFn ?? fetch;
  const res = await fetchFn(parsedUrl.toString(), {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Directory request failed (${res.status}).`);
  }
  const payload = (await res.json()) as RemoteDirectoryPayload;
  if (!Array.isArray(payload.studios)) return [];

  return payload.studios
    .filter(
      (s) =>
        typeof s?.id === 'string' &&
        typeof s?.name === 'string' &&
        typeof s?.connectUrl === 'string' &&
        (s.connectUrl.startsWith('https://') || s.connectUrl.startsWith('cadre://'))
    )
    .map((s) => {
      const caps: Array<'guided_shoot' | 'retouching'> = [];
      for (const rawCap of s.capabilities ?? []) {
        if (rawCap === 'guided_shoot' || rawCap === 'retouching') {
          caps.push(rawCap);
        }
      }
      return {
        id: s.id!.trim(),
        name: s.name!.trim(),
        ...(typeof s.tagline === 'string' && s.tagline.trim() ? { tagline: s.tagline.trim() } : {}),
        capabilities: caps.length > 0 ? caps : ['guided_shoot'],
        connectUrl: s.connectUrl!.trim(),
        ...(typeof s.region === 'string' && s.region.trim() ? { region: s.region.trim() } : {}),
        ...(s.theme ? { theme: s.theme } : {}),
      };
    });
}
