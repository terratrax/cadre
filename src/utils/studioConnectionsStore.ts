import type {
  QRShootManifest,
  StudioCapability,
  StudioShootStatus,
  StudioThemeTokens,
} from '@/src/types/shoot';
import {
  type Bc2PairingSession,
  loadStoredPairingSession,
} from '@/src/utils/bc2Pairing';
import type { StorageLike } from '@/src/utils/frameStore';

export const CONNECTED_STUDIOS_STORAGE_KEY = 'cadre_connected_studios_v1';
export const STUDIO_DIRECTORY_CACHE_KEY = 'cadre_studio_directory_cache_v1';

export interface StudioShootSummary {
  shootId: string;
  title: string;
  status: StudioShootStatus;
  shotCount?: number;
  uploadedCount?: number;
  updatedAt?: string;
}

export interface ConnectedStudio {
  id: string;
  studioName: string;
  endpoint: string;
  token: string;
  protocolVersion: string;
  capabilities: StudioCapability[];
  syncMode: 'studio' | 'single-shoot';
  theme?: StudioThemeTokens;
  shoots: StudioShootSummary[];
  activeShootId?: string | null;
  connectedAt: number;
  lastSyncedAt?: number | null;
}

export interface StudioDirectoryEntry {
  id: string;
  name: string;
  tagline?: string;
  capabilities: StudioCapability[];
  connectUrl: string;
  region?: string;
  theme?: StudioThemeTokens;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function buildStudioId(endpoint: string, studioName: string): string {
  const normalizedEndpoint = endpoint.replace(/\/+$/, '').toLowerCase();
  const slug = studioName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  let hash = 0;
  for (let i = 0; i < normalizedEndpoint.length; i += 1) {
    hash = (hash * 31 + normalizedEndpoint.charCodeAt(i)) >>> 0;
  }
  return `${slug || 'studio'}-${hash.toString(16)}`;
}

export function connectedStudioToPairingSession(
  studio: ConnectedStudio,
  shootId?: string | null
): Bc2PairingSession {
  const effectiveShootId = shootId || studio.activeShootId || studio.shoots[0]?.shootId || 'studio-sync';
  const shootSummary = studio.shoots.find((s) => s.shootId === effectiveShootId);
  return {
    endpoint: studio.endpoint,
    shootId: effectiveShootId,
    token: studio.token,
    protocolVersion: studio.protocolVersion,
    pairedAt: studio.connectedAt,
    submittedAt: shootSummary?.status === 'complete' ? Date.now() : null,
    studioName: studio.studioName,
    capabilities: studio.capabilities,
    syncMode: studio.syncMode,
    ...(studio.theme ? { theme: studio.theme } : {}),
  };
}

export function pairingSessionToConnectedStudio(
  session: Bc2PairingSession,
  existing?: ConnectedStudio | null,
  manifest?: QRShootManifest | null
): ConnectedStudio {
  const studioName = session.studioName?.trim() || existing?.studioName || 'Connected Studio';
  const endpoint = session.endpoint.replace(/\/+$/, '');
  const id = existing?.id || buildStudioId(endpoint, studioName);
  const capabilities: StudioCapability[] =
    session.capabilities && session.capabilities.length > 0
      ? session.capabilities
      : existing?.capabilities && existing.capabilities.length > 0
        ? existing.capabilities
        : ['guided_shoot'];

  const shoots: StudioShootSummary[] = [...(existing?.shoots ?? [])];
  if (session.shootId && session.shootId !== 'studio-sync') {
    const status: StudioShootStatus = session.submittedAt ? 'complete' : 'ready';
    const existingIdx = shoots.findIndex((s) => s.shootId === session.shootId);
    const title = manifest?.shootTitle?.trim() || shoots[existingIdx]?.title || 'Assigned Shoot';
    if (existingIdx >= 0) {
      shoots[existingIdx] = {
        ...shoots[existingIdx],
        title,
        status: session.submittedAt ? 'complete' : shoots[existingIdx].status,
        shotCount: manifest?.shots.length ?? shoots[existingIdx].shotCount,
      };
    } else {
      shoots.unshift({
        shootId: session.shootId,
        title,
        status,
        shotCount: manifest?.shots.length,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  return {
    id,
    studioName,
    endpoint,
    token: session.token,
    protocolVersion: session.protocolVersion || '2',
    capabilities,
    syncMode: session.syncMode ?? existing?.syncMode ?? 'single-shoot',
    theme: session.theme ?? existing?.theme,
    shoots,
    activeShootId:
      session.shootId && session.shootId !== 'studio-sync'
        ? session.shootId
        : existing?.activeShootId ?? shoots[0]?.shootId ?? null,
    connectedAt: existing?.connectedAt ?? session.pairedAt ?? Date.now(),
    lastSyncedAt: existing?.lastSyncedAt ?? null,
  };
}

export function loadConnectedStudios(storage?: StorageLike | null): ConnectedStudio[] {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return [];

  try {
    const raw = target.getItem(CONNECTED_STUDIOS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (entry): entry is ConnectedStudio =>
            Boolean(
              entry &&
                typeof entry === 'object' &&
                typeof (entry as ConnectedStudio).id === 'string' &&
                typeof (entry as ConnectedStudio).endpoint === 'string' &&
                typeof (entry as ConnectedStudio).token === 'string'
            )
        );
      }
    }
  } catch {
    // Fall through to legacy migration
  }

  // Seamless one-time migration from v1 single-shoot pairing storage
  const legacy = loadStoredPairingSession(target as Storage);
  if (legacy) {
    const migrated = pairingSessionToConnectedStudio(legacy);
    saveConnectedStudios([migrated], target);
    return [migrated];
  }
  return [];
}

export function saveConnectedStudios(
  studios: ConnectedStudio[],
  storage?: StorageLike | null
): void {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target?.setItem) return;
  try {
    target.setItem(CONNECTED_STUDIOS_STORAGE_KEY, JSON.stringify(studios));
  } catch {
    // Ignore quota errors
  }
}

export function upsertConnectedStudio(
  studios: ConnectedStudio[],
  next: ConnectedStudio
): ConnectedStudio[] {
  const idx = studios.findIndex(
    (s) => s.id === next.id || s.endpoint.replace(/\/+$/, '') === next.endpoint.replace(/\/+$/, '')
  );
  if (idx < 0) return [next, ...studios];
  const copy = [...studios];
  copy[idx] = next;
  return copy;
}

export function removeConnectedStudio(
  studios: ConnectedStudio[],
  studioId: string
): ConnectedStudio[] {
  return studios.filter((s) => s.id !== studioId);
}

export function updateStudioShootStatus(
  studios: ConnectedStudio[],
  endpoint: string,
  shootId: string,
  status: StudioShootStatus,
  uploadedCountDelta = 0
): ConnectedStudio[] {
  const cleanEndpoint = endpoint.replace(/\/+$/, '');
  return studios.map((studio) => {
    if (studio.endpoint.replace(/\/+$/, '') !== cleanEndpoint) return studio;
    const shoots = studio.shoots.map((shoot) => {
      if (shoot.shootId !== shootId) return shoot;
      // Never downgrade complete back to in_progress automatically
      const nextStatus: StudioShootStatus =
        shoot.status === 'complete' && status === 'in_progress' ? 'complete' : status;
      return {
        ...shoot,
        status: nextStatus,
        uploadedCount:
          uploadedCountDelta > 0
            ? (shoot.uploadedCount ?? 0) + uploadedCountDelta
            : shoot.uploadedCount,
        updatedAt: new Date().toISOString(),
      };
    });
    return { ...studio, shoots };
  });
}

export function mergeSyncedShoots(
  existing: StudioShootSummary[],
  incoming: StudioShootSummary[]
): StudioShootSummary[] {
  const byId = new Map<string, StudioShootSummary>();
  for (const s of incoming) {
    byId.set(s.shootId, s);
  }
  for (const s of existing) {
    if (!byId.has(s.shootId)) {
      byId.set(s.shootId, s);
    }
  }
  const order: Record<StudioShootStatus, number> = {
    in_progress: 0,
    ready: 1,
    complete: 2,
  };
  return Array.from(byId.values()).sort((a, b) => order[a.status] - order[b.status]);
}

export function loadCachedStudioDirectory(storage?: StorageLike | null): StudioDirectoryEntry[] {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return [];
  try {
    const raw = target.getItem(STUDIO_DIRECTORY_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { studios?: StudioDirectoryEntry[] };
    return Array.isArray(parsed.studios) ? parsed.studios : [];
  } catch {
    return [];
  }
}

export function saveCachedStudioDirectory(
  studios: StudioDirectoryEntry[],
  storage?: StorageLike | null
): void {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target?.setItem) return;
  try {
    target.setItem(
      STUDIO_DIRECTORY_CACHE_KEY,
      JSON.stringify({ updatedAt: Date.now(), studios })
    );
  } catch {
    // Ignore quota errors
  }
}
