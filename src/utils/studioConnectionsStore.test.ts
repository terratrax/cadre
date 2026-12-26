import { describe, expect, it, vi } from 'vitest';
import {
  fetchRemoteStudioDirectory,
  fetchStudioShoots,
  submitRetouchPhotos,
} from '@/src/utils/bc2Client';
import { parseStudioConnectUri } from '@/src/utils/bc2Pairing';
import {
  loadConnectedStudios,
  mergeSyncedShoots,
  pairingSessionToConnectedStudio,
  removeConnectedStudio,
  saveConnectedStudios,
  updateStudioShootStatus,
  upsertConnectedStudio,
} from '@/src/utils/studioConnectionsStore';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('studioConnectionsStore & Cadre Studio Protocol v2', () => {
  it('parses cadre://connect URI with dual capabilities and bounded theme tokens', () => {
    const parsed = parseStudioConnectUri(
      'cadre://connect#endpoint=https://studio.example.com&token=cadre_tok_1234567890&studio=Northlight&capabilities=guided_shoot,retouching&accent=%23D4AF7A&tint=warm-noir&v=2'
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.session.studioName).toBe('Northlight');
    expect(parsed.session.syncMode).toBe('studio');
    expect(parsed.session.capabilities).toEqual(['guided_shoot', 'retouching']);
    expect(parsed.session.theme?.accentColor).toBe('#D4AF7A');
    expect(parsed.session.theme?.surfaceTint).toBe('warm-noir');
  });

  it('persists studios, merges synced shoots, and updates shoot status without downgrading complete', () => {
    const storage = createMemoryStorage();
    const parsed = parseStudioConnectUri(
      'cadre://connect#endpoint=https://studio.example.com&token=cadre_tok_1234567890&studio=Northlight&shootId=shoot_1'
    );
    if (!parsed.ok) throw new Error(parsed.error);

    let studios = upsertConnectedStudio([], pairingSessionToConnectedStudio(parsed.session));
    saveConnectedStudios(studios, storage);
    studios = loadConnectedStudios(storage);
    expect(studios).toHaveLength(1);
    expect(studios[0].shoots[0].status).toBe('ready');

    studios = updateStudioShootStatus(studios, 'https://studio.example.com', 'shoot_1', 'in_progress', 2);
    expect(studios[0].shoots[0].status).toBe('in_progress');
    expect(studios[0].shoots[0].uploadedCount).toBe(2);

    studios = updateStudioShootStatus(studios, 'https://studio.example.com', 'shoot_1', 'complete');
    expect(studios[0].shoots[0].status).toBe('complete');

    studios = updateStudioShootStatus(studios, 'https://studio.example.com', 'shoot_1', 'in_progress');
    expect(studios[0].shoots[0].status).toBe('complete');

    const merged = mergeSyncedShoots(studios[0].shoots, [
      { shootId: 'shoot_2', title: 'New Session', status: 'ready', shotCount: 4 },
      { shootId: 'shoot_1', title: 'Shoot One', status: 'complete', shotCount: 3 },
    ]);
    expect(merged.map((s) => s.shootId)).toEqual(['shoot_2', 'shoot_1']);

    expect(removeConnectedStudio(studios, studios[0].id)).toHaveLength(0);
  });

  it('fetchStudioShoots degrades gracefully on v1 404 responses', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    const res = await fetchStudioShoots(
      { endpoint: 'https://v1.example.com', token: 'bc2_up_1234567890' },
      { fetchFn }
    );
    expect(res.supported).toBe(false);
    expect(res.shoots).toEqual([]);
  });

  it('submitRetouchPhotos posts multipart files with retouchNote and Idempotency-Key', async () => {
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          submissionId: 'ret_abc',
          uploadedCount: 2,
          portalUrl: 'https://retouch.example.com/orders/ret_abc',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    const res = await submitRetouchPhotos(
      { endpoint: 'https://retouch.example.com', token: 'cadre_retouch_12345' },
      [
        { blob, width: 4032, height: 3024, shotTitle: 'Headshot 1' },
        { blob, width: 4032, height: 3024, shotTitle: 'Headshot 2' },
      ],
      { retouchNote: 'Natural skin, warm tone', idempotencyKey: 'idem-123' },
      { fetchFn }
    );

    expect(res.submissionId).toBe('ret_abc');
    expect(res.uploadedCount).toBe(2);
    expect(res.portalUrl).toBe('https://retouch.example.com/orders/ret_abc');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('fetchRemoteStudioDirectory makes zero network calls when URL is empty', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    expect(await fetchRemoteStudioDirectory('', { fetchFn })).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
