import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { ExpressionProfileId, QRShootManifest, ShotDirective } from '@/src/types/shoot';

export const BUILTIN_PACK_SCHEMA_REV = 2;
export const STORAGE_MANIFEST_KEY = 'cadre_active_manifest_v2';
export const LEGACY_STORAGE_MANIFEST_KEY = 'cadre_active_manifest_v1';

const CADRE_PREFIX = 'cadre://v1?pack=';

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url: string): string {
  const base64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (base64.length % 4)) % 4;
  const padded = base64 + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Encodes either a built-in pack shortcut (super compact QR for effortless phone scanning)
 * or a full custom Cadre Shoot Manifest JSON into a portable URL/URI payload.
 */
export function encodeManifestForQR(manifest: QRShootManifest, baseUrl?: string): string {
  const isBuiltIn = SAMPLE_SHOOT_PACKS.some((p) => p.id === manifest.id);
  if (isBuiltIn) {
    if (baseUrl) {
      return `${baseUrl.replace(/\/$/, '')}/?pack=${encodeURIComponent(manifest.id)}`;
    }
    return `${CADRE_PREFIX}${encodeURIComponent(manifest.id)}`;
  }

  const json = JSON.stringify(manifest);
  const b64 = toBase64Url(json);
  if (baseUrl) {
    return `${baseUrl.replace(/\/$/, '')}/?shoot=${b64}`;
  }
  return `cadre://v1?shoot=${b64}`;
}

export interface DecodeManifestResult {
  ok: true;
  manifest: QRShootManifest;
}

export interface DecodeManifestError {
  ok: false;
  error: string;
}

function validateManifestObject(obj: unknown): QRShootManifest | null {
  if (!obj || typeof obj !== 'object') return null;
  const candidate = obj as Partial<QRShootManifest>;
  if (
    typeof candidate.shootTitle !== 'string' ||
    !Array.isArray(candidate.shots) ||
    candidate.shots.length === 0
  ) {
    return null;
  }

  // Ensure every shot has required camera, lighting, and skeleton primitives
  for (const shot of candidate.shots) {
    if (!shot || typeof shot.title !== 'string' || !shot.skeleton || !shot.lighting || !shot.camera) {
      return null;
    }
  }

  return {
    schemaVersion: '1.0',
    id: candidate.id || `custom-${Date.now()}`,
    shootTitle: candidate.shootTitle,
    sourceLabel: candidate.sourceLabel || 'External QR Shoot',
    photographerCredit: candidate.photographerCredit || `${candidate.shots.length} Shots`,
    shots: candidate.shots,
  };
}

/**
 * Parses a scanned QR string, pasted URL, or raw JSON manifest into a validated QRShootManifest.
 */
export function decodeManifestPayload(rawInput: string): DecodeManifestResult | DecodeManifestError {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty payload. Scan a Cadre QR code or paste a manifest JSON.' };
  }

  // 1. Check URL or cadre:// URI query params (?pack=... or ?shoot=...)
  try {
    const normalized = trimmed.startsWith('cadre://')
      ? trimmed.replace('cadre://', 'https://cadre.local/')
      : trimmed;
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
      const url = new URL(normalized);
      const packId = url.searchParams.get('pack');
      if (packId) {
        const found = SAMPLE_SHOOT_PACKS.find((p) => p.id === packId);
        if (found) return { ok: true, manifest: found };
        return { ok: false, error: `Unknown shoot pack "${packId}".` };
      }

      const shootB64 = url.searchParams.get('shoot');
      if (shootB64) {
        const jsonStr = fromBase64Url(shootB64);
        const parsed = JSON.parse(jsonStr);
        const valid = validateManifestObject(parsed);
        if (valid) return { ok: true, manifest: valid };
        return { ok: false, error: 'QR shoot payload is missing required pose or lighting fields.' };
      }
    }
  } catch {
    // Fall through to raw JSON or pack ID parsing
  }

  // 2. Check direct built-in pack ID shortcut
  const byId = SAMPLE_SHOOT_PACKS.find((p) => p.id === trimmed);
  if (byId) {
    return { ok: true, manifest: byId };
  }

  // 3. Check raw JSON manifest
  try {
    const parsed = JSON.parse(trimmed);
    const valid = validateManifestObject(parsed);
    if (valid) {
      return { ok: true, manifest: valid };
    }
    return { ok: false, error: 'JSON is valid, but does not match the Cadre Shoot Manifest schema.' };
  } catch {
    return {
      ok: false,
      error: 'Unrecognized QR code. Scan a compatible Cadre photoshoot QR or paste a valid JSON manifest.',
    };
  }
}

function isValidExpressionId(value: unknown): value is ExpressionProfileId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(EXPRESSION_PROFILES, value)
  );
}

function rehydrateBuiltInShot(
  freshShot: ShotDirective,
  storedShot: ShotDirective | undefined
): ShotDirective {
  if (!storedShot) {
    return freshShot;
  }

  const expressionId = isValidExpressionId(storedShot.expressionId)
    ? storedShot.expressionId
    : freshShot.expressionId;

  const isDetailFreeShot =
    freshShot.requireSkeletonLock === false && freshShot.jointTargets.length === 0;
  const requireSkeletonLock =
    !isDetailFreeShot && typeof storedShot.requireSkeletonLock === 'boolean'
      ? storedShot.requireSkeletonLock
      : freshShot.requireSkeletonLock;

  const isInherentlyFaceless =
    freshShot.faceless === true || freshShot.facelessMode === 'native_faceless';
  const requireExpressionLock =
    !isInherentlyFaceless && typeof storedShot.requireExpressionLock === 'boolean'
      ? storedShot.requireExpressionLock
      : freshShot.requireExpressionLock;

  const customExpressionNote =
    typeof storedShot.customExpressionNote === 'string'
      ? storedShot.customExpressionNote
      : freshShot.customExpressionNote;

  return {
    ...freshShot,
    expressionId,
    ...(customExpressionNote !== undefined ? { customExpressionNote } : {}),
    ...(requireSkeletonLock !== undefined ? { requireSkeletonLock } : {}),
    ...(requireExpressionLock !== undefined ? { requireExpressionLock } : {}),
  };
}

/**
 * Rehydrates a persisted manifest string (typically from localStorage).
 * - If the stored manifest's `id` matches a built-in pack in SAMPLE_SHOOT_PACKS,
 *   fresh built-in fields (`startingPosition`, `steps`, `jointTargets`, `skeleton`,
 *   `poseBrief`, `lighting`, `camera`, `postureOrientation`, `gaze`, `faceless`, etc.)
 *   are rehydrated from code while preserving valid user per-shot overrides
 *   (`expressionId`, `customExpressionNote`, and allowed lock toggles).
 * - Custom manifests (QR / BC2) are returned as-is with optional `steps` preserved.
 */
export function rehydrateStoredManifest(raw: string): QRShootManifest | null {
  const decoded = decodeManifestPayload(raw);
  if (!decoded.ok) {
    return null;
  }

  const stored = decoded.manifest;
  const freshPack = SAMPLE_SHOOT_PACKS.find((pack) => pack.id === stored.id);
  if (!freshPack) {
    return stored;
  }

  const rehydratedShots = freshPack.shots.map((freshShot, idx) => {
    const byId = stored.shots.find((s) => s.id === freshShot.id);
    const byIndex =
      !byId && stored.shots.length === freshPack.shots.length ? stored.shots[idx] : undefined;
    return rehydrateBuiltInShot(freshShot, byId ?? byIndex);
  });

  return {
    ...freshPack,
    shots: rehydratedShots,
  };
}
