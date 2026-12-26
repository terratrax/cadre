import { describe, expect, it } from 'vitest';
import {
  clearPairingSession,
  extractPairingFromWindowLocation,
  loadStoredPairingSession,
  parseBc2PairUri,
  savePairingSession,
} from '@/src/utils/bc2Pairing';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('bc2Pairing', () => {
  it('parses HTTPS-fragment pairing links and normalizes trailing slashes', () => {
    const uri =
      'https://cadre.clarovi.io/pair#endpoint=https%3A%2F%2Fstudio.example%2F&shootId=shoot-abc-123&token=bc2_up_secret123456&v=1';
    const res = parseBc2PairUri(uri);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.session.endpoint).toBe('https://studio.example');
    expect(res.session.shootId).toBe('shoot-abc-123');
    expect(res.session.token).toBe('bc2_up_secret123456');
    expect(res.session.protocolVersion).toBe('1');
  });

  it('parses legacy bc2://pair? links cleanly', () => {
    const uri =
      'bc2://pair?endpoint=http%3A%2F%2F127.0.0.1%3A3000&shootId=550e8400-e29b-41d4-a716-446655440000&token=bc2_up_legacytoken999&v=1';
    const res = parseBc2PairUri(uri);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.session.endpoint).toBe('http://127.0.0.1:3000');
    expect(res.session.shootId).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('rejects missing tokens, non-http endpoints, and unsupported protocol versions', () => {
    expect(
      parseBc2PairUri('https://cadre.clarovi.io/pair#endpoint=ftp://bad&shootId=shoot1&token=bc2_up_secret123456&v=1').ok
    ).toBe(false);
    expect(
      parseBc2PairUri('https://cadre.clarovi.io/pair#endpoint=https://bc2.local&shootId=shoot1&token=badprefix&v=1').ok
    ).toBe(false);
    expect(
      parseBc2PairUri('https://cadre.clarovi.io/pair#endpoint=https://bc2.local&shootId=shoot1&token=bc2_up_secret123456&v=99').ok
    ).toBe(false);
  });

  it('extracts pairing sessions from window.location on /pair routes and ignores standard / URLs', () => {
    const pairLoc = {
      href: 'http://localhost:5173/pair#endpoint=http%3A%2F%2F127.0.0.1%3A3000&shootId=shoot-1234&token=bc2_up_windowtoken123&v=1',
      pathname: '/pair',
      hash: '#endpoint=http%3A%2F%2F127.0.0.1%3A3000&shootId=shoot-1234&token=bc2_up_windowtoken123&v=1',
      search: '',
    };
    const extracted = extractPairingFromWindowLocation(pairLoc);
    expect(extracted?.shootId).toBe('shoot-1234');

    const normalLoc = {
      href: 'http://localhost:5173/?pack=window-light-editorial',
      pathname: '/',
      hash: '',
      search: '?pack=window-light-editorial',
    };
    expect(extractPairingFromWindowLocation(normalLoc)).toBeNull();
  });

  it('round-trips and clears pairing sessions in storage', () => {
    const storage = createMemoryStorage();
    const res = parseBc2PairUri(
      'https://cadre.clarovi.io/pair#endpoint=https://bc2.local&shootId=shoot-9999&token=bc2_up_storetest1234&v=1&studio=Velvet%20Atelier'
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.session.studioName).toBe('Velvet Atelier');

    savePairingSession(res.session, storage);
    const loaded = loadStoredPairingSession(storage);
    expect(loaded?.token).toBe('bc2_up_storetest1234');
    expect(loaded?.studioName).toBe('Velvet Atelier');

    clearPairingSession(storage);
    expect(loadStoredPairingSession(storage)).toBeNull();
  });

  it('supports provider alias for studio name and sanitizes control characters', () => {
    const res = parseBc2PairUri(
      'https://cadre.example.com/pair#endpoint=https://studio.example.com&shootId=shoot-7777&token=bc2_up_provider1234&provider=Atelier%0A%09Nord'
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.session.studioName).toBe('Atelier Nord');
  });

  it('extracts /connect# and hash endpoint+token deep links and round-trips Protocol v2 storage', () => {
    const connectLoc = {
      href: 'http://localhost:5173/connect#endpoint=http%3A%2F%2F127.0.0.1%3A4199&token=cadre_uat_token_2026&studio=Northlight%20Atelier&capabilities=guided_shoot,retouching&accent=%23D4AF7A&tint=warm-noir&v=2',
      pathname: '/connect',
      hash: '#endpoint=http%3A%2F%2F127.0.0.1%3A4199&token=cadre_uat_token_2026&studio=Northlight%20Atelier&capabilities=guided_shoot,retouching&accent=%23D4AF7A&tint=warm-noir&v=2',
      search: '',
    };
    const extracted = extractPairingFromWindowLocation(connectLoc);
    expect(extracted?.protocolVersion).toBe('2');
    expect(extracted?.studioName).toBe('Northlight Atelier');
    expect(extracted?.capabilities).toEqual(['guided_shoot', 'retouching']);
    expect(extracted?.theme?.accentColor).toBe('#D4AF7A');

    const rootHashLoc = {
      href: 'http://localhost:5173/#endpoint=http%3A%2F%2F127.0.0.1%3A4199&token=cadre_uat_token_2026&studio=Northlight%20Atelier&v=2',
      pathname: '/',
      hash: '#endpoint=http%3A%2F%2F127.0.0.1%3A4199&token=cadre_uat_token_2026&studio=Northlight%20Atelier&v=2',
      search: '',
    };
    expect(extractPairingFromWindowLocation(rootHashLoc)?.token).toBe('cadre_uat_token_2026');

    const storage = createMemoryStorage();
    savePairingSession(extracted!, storage);
    const loaded = loadStoredPairingSession(storage);
    expect(loaded?.token).toBe('cadre_uat_token_2026');
    expect(loaded?.protocolVersion).toBe('2');
    expect(loaded?.syncMode).toBe('studio');
    expect(loaded?.capabilities).toEqual(['guided_shoot', 'retouching']);
    expect(loaded?.theme?.surfaceTint).toBe('warm-noir');
  });
});
