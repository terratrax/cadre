export const BC2_PAIRING_STORAGE_KEY = 'cadre_bc2_pairing_v1';
export const BC2_UPLOAD_PROTOCOL_VERSION = '1';

const SHOOT_ID_REGEX = /^[0-9A-Za-z_-]{4,128}$/;

export interface Bc2PairingSession {
  endpoint: string;
  shootId: string;
  token: string;
  protocolVersion: string;
  pairedAt: number;
  submittedAt?: number | null;
  studioName?: string;
  capabilities?: Array<'guided_shoot' | 'retouching'>;
  syncMode?: 'studio' | 'single-shoot';
  theme?: {
    accentColor?: string;
    logoUrl?: string;
    surfaceTint?: 'obsidian' | 'warm-noir' | 'slate';
    tagline?: string;
  };
}

function sanitizeStudioName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  const cleaned = out.replace(/\s+/g, ' ').trim().slice(0, 48);
  return cleaned.length > 0 ? cleaned : undefined;
}

export interface ParseBc2PairSuccess {
  ok: true;
  session: Bc2PairingSession;
}

export interface ParseBc2PairError {
  ok: false;
  error: string;
}

export type ParseBc2PairResult = ParseBc2PairSuccess | ParseBc2PairError;

function extractParamContainer(trimmed: string): URLSearchParams | null {
  if (!trimmed) return null;

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const url = new URL(trimmed);
      if (url.hash && url.hash.includes('token=')) {
        return new URLSearchParams(url.hash.replace(/^#/, ''));
      }
      if (url.search && url.search.includes('token=')) {
        return url.searchParams;
      }
      return null;
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith('cadre://')) {
    try {
      const normalized = trimmed.replace(/^cadre:\/\//, 'https://cadre.local/');
      const url = new URL(normalized);
      if (url.hash && url.hash.includes('token=')) {
        return new URLSearchParams(url.hash.replace(/^#/, ''));
      }
      return url.searchParams;
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith('bc2://')) {
    try {
      const normalized = trimmed.replace(/^bc2:\/\//, 'https://cadre.local/');
      const url = new URL(normalized);
      if (url.hash && url.hash.includes('token=')) {
        return new URLSearchParams(url.hash.replace(/^#/, ''));
      }
      return url.searchParams;
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith('/pair#') || trimmed.startsWith('/pair?')) {
    const idx = trimmed.search(/[?#]/);
    return new URLSearchParams(trimmed.slice(idx + 1));
  }

  if (trimmed.includes('endpoint=') && trimmed.includes('token=')) {
    return new URLSearchParams(trimmed.replace(/^[?#]/, ''));
  }

  return null;
}

function parseCapabilitiesParam(
  raw: string | null
): Array<'guided_shoot' | 'retouching'> | undefined {
  if (!raw) return undefined;
  const out = new Set<'guided_shoot' | 'retouching'>();
  for (const part of raw.split(',')) {
    const clean = part.trim().toLowerCase();
    if (clean === 'guided_shoot' || clean === 'guided-shoot' || clean === 'guided') {
      out.add('guided_shoot');
    } else if (clean === 'retouching' || clean === 'retouch') {
      out.add('retouching');
    }
  }
  return out.size > 0 ? Array.from(out) : undefined;
}

/**
 * Parses a studio pairing URI (`cadre://connect#...`, `<origin>/pair#...`,
 * or legacy `bc2://pair?...`) into a validated pairing session.
 */
export function parseBc2PairUri(rawInput: string): ParseBc2PairResult {
  const trimmed = rawInput.trim();
  const params = extractParamContainer(trimmed);
  if (!params) {
    return {
      ok: false,
      error: 'Not a valid studio pairing URI.',
    };
  }

  const rawEndpoint = params.get('endpoint')?.trim() ?? '';
  const rawShootId = params.get('shootId')?.trim() ?? '';
  const rawToken = params.get('token')?.trim() ?? '';
  const rawMode = params.get('mode')?.trim().toLowerCase();
  const isConnectPath = (() => {
    try {
      const u = new URL(trimmed);
      const p = u.pathname.replace(/\/+$/, '');
      return p === '/connect' || p.endsWith('/connect');
    } catch {
      return false;
    }
  })();
  const isStudioMode =
    rawMode === 'studio' ||
    trimmed.startsWith('cadre://connect') ||
    isConnectPath ||
    params.get('v')?.trim() === '2';
  const rawVersion = (
    params.get('v') ?? (isStudioMode ? '2' : BC2_UPLOAD_PROTOCOL_VERSION)
  ).trim();
  const studioName = sanitizeStudioName(params.get('studio') ?? params.get('provider'));
  const capabilities = parseCapabilitiesParam(params.get('capabilities'));
  const accentColor = params.get('accent')?.trim() || undefined;
  const logoUrl = params.get('logo')?.trim() || undefined;
  const tagline = params.get('tagline')?.trim() || undefined;
  const rawTint = params.get('tint')?.trim();
  const surfaceTint: 'obsidian' | 'warm-noir' | 'slate' | undefined =
    rawTint === 'obsidian' || rawTint === 'warm-noir' || rawTint === 'slate'
      ? rawTint
      : undefined;
  const theme =
    accentColor || logoUrl || tagline || surfaceTint
      ? { accentColor, logoUrl, tagline, surfaceTint }
      : undefined;

  if (!rawEndpoint) {
    return { ok: false, error: 'Pairing URI is missing endpoint.' };
  }

  let normalizedEndpoint: string;
  try {
    const parsedEndpoint = new URL(rawEndpoint);
    if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
      return { ok: false, error: 'Pairing endpoint must use http or https.' };
    }
    normalizedEndpoint = rawEndpoint.replace(/\/+$/, '');
  } catch {
    return { ok: false, error: 'Pairing endpoint is not a valid URL.' };
  }

  const effectiveShootId = rawShootId || (isStudioMode ? 'studio-sync' : '');
  if (!SHOOT_ID_REGEX.test(effectiveShootId)) {
    return { ok: false, error: 'Pairing shootId is missing or invalid.' };
  }

  const isLegacyV1 = !isStudioMode && rawVersion === BC2_UPLOAD_PROTOCOL_VERSION;
  if (isLegacyV1) {
    if (!rawToken.startsWith('bc2_up_') || rawToken.length < 12) {
      return { ok: false, error: 'Pairing token is missing or invalid.' };
    }
  } else if (rawToken.length < 12) {
    return { ok: false, error: 'Pairing token is missing or invalid.' };
  }

  if (rawVersion !== '1' && rawVersion !== '2') {
    return {
      ok: false,
      error: `Unsupported studio upload protocol version "${rawVersion}".`,
    };
  }

  return {
    ok: true,
    session: {
      endpoint: normalizedEndpoint,
      shootId: effectiveShootId,
      token: rawToken,
      protocolVersion: rawVersion,
      pairedAt: Date.now(),
      submittedAt: null,
      ...(studioName ? { studioName } : {}),
      ...(capabilities ? { capabilities } : {}),
      syncMode: isStudioMode ? 'studio' : 'single-shoot',
      ...(theme ? { theme } : {}),
    },
  };
}

export const parseStudioConnectUri = parseBc2PairUri;

/**
 * Synchronously checks `window.location` for an incoming `/pair#...` or `?token=...` deep link.
 */
export function extractPairingFromWindowLocation(
  loc: Pick<Location, 'href' | 'pathname' | 'hash' | 'search'>
): Bc2PairingSession | null {
  const path = loc.pathname.replace(/\/+$/, '');
  const looksLikePairRoute =
    path === '/pair' ||
    path.endsWith('/pair') ||
    path === '/connect' ||
    path.endsWith('/connect');
  const hasCadreConnect = loc.href.startsWith('cadre://connect');
  const hasEndpointAndToken =
    (loc.hash.includes('endpoint=') && loc.hash.includes('token=')) ||
    (loc.search.includes('endpoint=') && loc.search.includes('token='));
  const hasTokenParam =
    loc.hash.includes('token=bc2_up_') ||
    loc.search.includes('token=bc2_up_') ||
    hasCadreConnect ||
    hasEndpointAndToken ||
    (looksLikePairRoute && (loc.hash.includes('token=') || loc.search.includes('token=')));
  if (!looksLikePairRoute && !hasTokenParam) {
    return null;
  }
  const parsed = parseBc2PairUri(loc.href);
  return parsed.ok ? parsed.session : null;
}

export function loadStoredPairingSession(storage?: Storage): Bc2PairingSession | null {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!target) return null;
    const raw = target.getItem(BC2_PAIRING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Bc2PairingSession>;
    if (
      typeof parsed.endpoint !== 'string' ||
      typeof parsed.shootId !== 'string' ||
      typeof parsed.token !== 'string'
    ) {
      return null;
    }
    const protocolVersion =
      typeof parsed.protocolVersion === 'string' && parsed.protocolVersion
        ? parsed.protocolVersion
        : BC2_UPLOAD_PROTOCOL_VERSION;
    const isV2 = protocolVersion === '2' || parsed.syncMode === 'studio';
    if (isV2 ? parsed.token.length < 12 : !parsed.token.startsWith('bc2_up_')) {
      return null;
    }
    const studioName = sanitizeStudioName(parsed.studioName);
    const capabilities = Array.isArray(parsed.capabilities)
      ? parsed.capabilities.filter(
          (c): c is 'guided_shoot' | 'retouching' => c === 'guided_shoot' || c === 'retouching'
        )
      : undefined;
    return {
      endpoint: parsed.endpoint.replace(/\/+$/, ''),
      shootId: parsed.shootId,
      token: parsed.token,
      protocolVersion,
      pairedAt: typeof parsed.pairedAt === 'number' ? parsed.pairedAt : Date.now(),
      submittedAt: typeof parsed.submittedAt === 'number' ? parsed.submittedAt : null,
      ...(studioName ? { studioName } : {}),
      ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
      ...(parsed.syncMode === 'studio' || parsed.syncMode === 'single-shoot'
        ? { syncMode: parsed.syncMode }
        : {}),
      ...(parsed.theme && typeof parsed.theme === 'object' ? { theme: parsed.theme } : {}),
    };
  } catch {
    return null;
  }
}

export function savePairingSession(session: Bc2PairingSession, storage?: Storage): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!target) return;
    target.setItem(BC2_PAIRING_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPairingSession(storage?: Storage): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!target) return;
    target.removeItem(BC2_PAIRING_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
