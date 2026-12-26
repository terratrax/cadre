import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { QRShootManifest } from '@/src/types/shoot';
import {
  type Bc2PairingSession,
  extractPairingFromWindowLocation,
  loadStoredPairingSession,
  savePairingSession,
} from '@/src/utils/bc2Pairing';
import {
  decodeManifestPayload,
  LEGACY_STORAGE_MANIFEST_KEY,
  rehydrateStoredManifest,
  STORAGE_MANIFEST_KEY,
} from '@/src/utils/qrManifest';

export const STORAGE_READY_GATE_KEY = 'cadre_ready_gate_v1';

export function loadInitialReadyGesturePref(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const params = new URLSearchParams(window.location.search);
    const param = params.get('readyGate');
    if (param === '0' || param === 'false') return false;
    if (param === '1' || param === 'true') return true;
    const saved = localStorage.getItem(STORAGE_READY_GATE_KEY);
    if (saved === '0') return false;
    if (saved === '1') return true;
  } catch {
    // Ignore storage errors
  }
  return true;
}

export function loadInitialManifest(): { manifest: QRShootManifest; fromUrl: boolean } {
  if (typeof window !== 'undefined') {
    const search = window.location.search;
    if (search.includes('pack=') || search.includes('shoot=')) {
      const decoded = decodeManifestPayload(window.location.href);
      if (decoded.ok) {
        try {
          localStorage.removeItem(LEGACY_STORAGE_MANIFEST_KEY);
        } catch {
          // Ignore storage errors
        }
        return { manifest: decoded.manifest, fromUrl: true };
      }
    }
    try {
      const savedV2 = localStorage.getItem(STORAGE_MANIFEST_KEY);
      const legacySaved = localStorage.getItem(LEGACY_STORAGE_MANIFEST_KEY);
      if (legacySaved !== null) {
        localStorage.removeItem(LEGACY_STORAGE_MANIFEST_KEY);
      }
      if (savedV2) {
        const rehydrated = rehydrateStoredManifest(savedV2);
        if (rehydrated) return { manifest: rehydrated, fromUrl: false };
      }
      if (legacySaved) {
        const rehydrated = rehydrateStoredManifest(legacySaved);
        if (rehydrated) {
          localStorage.setItem(STORAGE_MANIFEST_KEY, JSON.stringify(rehydrated));
          return { manifest: rehydrated, fromUrl: false };
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
  return { manifest: SAMPLE_SHOOT_PACKS[0], fromUrl: false };
}

export function shouldOpenDiagnosticsOnLoad(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname.replace(/\/+$/, '');
  if (path === '/diagnostics' || path.endsWith('/diagnostics')) {
    return true;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('diagnostics') === '1';
  } catch {
    return false;
  }
}

export function shouldEnableDebugHudOnLoad(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('debug') === '1';
  } catch {
    return false;
  }
}

export function loadInitialPairing(): { session: Bc2PairingSession | null; fromUrl: boolean } {
  if (typeof window === 'undefined') {
    return { session: null, fromUrl: false };
  }
  const incoming = extractPairingFromWindowLocation(window.location);
  if (incoming) {
    savePairingSession(incoming);
    return { session: incoming, fromUrl: true };
  }
  return { session: loadStoredPairingSession(), fromUrl: false };
}
