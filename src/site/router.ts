export type CadreRoute = 'app' | 'landing' | 'privacy' | 'support' | 'studios';

export interface RouteInput {
  pathname: string;
  search: string;
  hash: string;
  isNative: boolean;
  isStandalonePwa: boolean;
}

const APP_QUERY_KEYS = [
  'pack',
  'shoot',
  'diagnostics',
  'debug',
  'token',
  'endpoint',
  'readyGate',
] as const;

export function resolveCadreRoute(input: RouteInput): CadreRoute {
  const path = (input.pathname || '/').replace(/\/+$/, '') || '/';
  const search = input.search || '';
  const hash = input.hash || '';

  if (input.isNative) {
    return 'app';
  }

  if (
    path === '/app' ||
    path.startsWith('/app/') ||
    path === '/pair' ||
    path.startsWith('/pair/') ||
    path === '/connect' ||
    path.startsWith('/connect/')
  ) {
    return 'app';
  }

  if (/(?:^|[#&?])(token|endpoint)=/i.test(hash)) {
    return 'app';
  }

  if (search) {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    for (const key of APP_QUERY_KEYS) {
      if (params.has(key)) {
        return 'app';
      }
    }
  }

  if (input.isStandalonePwa && path === '/') {
    return 'app';
  }

  if (path === '/privacy') return 'privacy';
  if (path === '/support') return 'support';
  if (path === '/studios') return 'studios';

  return 'landing';
}

export const ROUTE_TITLES: Record<CadreRoute, string> = {
  landing: 'Cadre — Private On-Device Portrait Director',
  app: 'Cadre Studio Camera',
  privacy: 'Cadre Privacy — Data Not Collected',
  support: 'Cadre Support — FAQ & Help',
  studios: 'Cadre for Studios — Protocol v2',
};

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) {
      return true;
    }
    const nav = window.navigator as Navigator & { standalone?: boolean };
    return Boolean(nav.standalone);
  } catch {
    return false;
  }
}
