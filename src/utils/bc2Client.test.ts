import { describe, expect, it, vi } from 'vitest';
import type { StoredFrameRecord, UploadStatus } from '@/src/types/shoot';
import {
  Bc2ApiError,
  fetchBc2Manifest,
  fetchStudioShoots,
  isSingleShootV1Session,
  submitBc2Shoot,
  uploadBc2Take,
  uploadPendingFramesForShoot,
} from '@/src/utils/bc2Client';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import type { FrameStore, UploadStatePatch } from '@/src/utils/frameStore';
import { filterFramesForActiveShoot } from '@/src/utils/shootRollState';

const SESSION: Bc2PairingSession = {
  endpoint: 'https://bc2.example.com',
  shootId: 'shoot-uuid-1234',
  token: 'bc2_up_testtoken123456',
  protocolVersion: '1',
  pairedAt: 1700000000000,
  submittedAt: null,
};

function makeStoredRecord(overrides: Partial<StoredFrameRecord> = {}): StoredFrameRecord {
  const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
  return {
    id: 'frame-1',
    shootId: 'shoot-uuid-1234',
    shotId: 'cat-013',
    shotTitle: 'Window Leaning',
    shotIndex: 0,
    poseGroupKey: 'pose-01-cat-013',
    takeIndex: 1,
    idempotencyKey: 'take-shoot-uuid-1234-pose-01-cat-013-01-abc12345',
    uploadStatus: 'pending',
    lookId: 'cat-013',
    captureMeta: { lightingHint: 'window', orientation: 'portrait' },
    aspectRatio: '3:4',
    width: 1920,
    height: 2560,
    megapixels: 4.92,
    byteSize: blob.size,
    mimeType: 'image/jpeg',
    captureSource: 'image-capture',
    postureScore: 90,
    expressionScore: 88,
    expressionName: 'Soft Editorial',
    capturedAt: 1700000001000,
    blob,
    ...overrides,
  };
}

describe('bc2Client', () => {
  it('fetches ShootManifestV1 with Bearer auth, protocol header, and credentials omit', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://bc2.example.com/api/v1/shoots/shoot-uuid-1234/manifest');
      expect(init?.method).toBe('GET');
      expect(init?.credentials).toBe('omit');
      expect(init?.headers).toEqual({
        Authorization: 'Bearer bc2_up_testtoken123456',
        'X-BC2-Upload-Protocol': '1',
      });
      return new Response(
        JSON.stringify({
          shootId: 'shoot-uuid-1234',
          manifest: { schemaVersion: 1, shootId: 'shoot-uuid-1234', shots: [] },
        }),
        { status: 200 }
      );
    });

    const res = await fetchBc2Manifest(SESSION, { fetchFn: fetchMock as unknown as typeof fetch });
    expect(res.shootId).toBe('shoot-uuid-1234');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uploads take multipart form data with Idempotency-Key and valid allow-listed metadata', async () => {
    const record = makeStoredRecord();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('POST');
      expect(init?.credentials).toBe('omit');
      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer bc2_up_testtoken123456',
        'X-BC2-Upload-Protocol': '1',
        'Idempotency-Key': record.idempotencyKey,
      });
      const fd = init?.body as FormData;
      expect(fd.get('poseGroupKey')).toBe('pose-01-cat-013');
      expect(fd.get('takeIndex')).toBe('1');
      expect(fd.get('lookId')).toBe('cat-013');
      expect(fd.get('captureMeta')).toBe(
        JSON.stringify({ lightingHint: 'window', orientation: 'portrait' })
      );
      expect(fd.get('file')).toBeTruthy();

      return new Response(
        JSON.stringify({
          takeId: 'take-remote-01',
          poseId: 'pose-remote-01',
          poseGroupKey: 'pose-01-cat-013',
          takeIndex: 1,
          width: 1920,
          height: 2560,
          strippedMetadataSummary: { exif: true, gps: true },
          idempotentReplay: false,
        }),
        { status: 201 }
      );
    });

    const res = await uploadBc2Take(SESSION, record, { fetchFn: fetchMock as unknown as typeof fetch });
    expect(res.takeId).toBe('take-remote-01');
  });

  it('submits shoot with selectedTakeIds and throws Bc2ApiError on HTTP failure', async () => {
    const okFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('POST');
      expect(init?.credentials).toBe('omit');
      expect(init?.body).toBe(
        JSON.stringify({ curationMode: 'ai_review', selectedTakeIds: ['take-remote-01'] })
      );
      return new Response(JSON.stringify({ shootId: 'shoot-uuid-1234', status: 'curating' }), {
        status: 200,
      });
    });

    const submitted = await submitBc2Shoot(
      SESSION,
      { curationMode: 'ai_review', selectedTakeIds: ['take-remote-01'] },
      { fetchFn: okFetch as unknown as typeof fetch }
    );
    expect(submitted.status).toBe('curating');

    const failFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'INVALID_UPLOAD_TOKEN', message: 'Token revoked' }), {
          status: 401,
        })
    );
    await expect(
      submitBc2Shoot(SESSION, { selectedTakeIds: ['take-remote-01'] }, { fetchFn: failFetch as unknown as typeof fetch })
    ).rejects.toThrowError(Bc2ApiError);
  });

  it('batch-uploads pending & failed frames and transitions uploadStatus cleanly', async () => {
    const records: StoredFrameRecord[] = [
      makeStoredRecord({ id: 'f-uploaded', takeIndex: 1, uploadStatus: 'uploaded', remoteTakeId: 't-1', capturedAt: 100 }),
      makeStoredRecord({ id: 'f-pending', takeIndex: 2, uploadStatus: 'pending', capturedAt: 200 }),
      makeStoredRecord({ id: 'f-failed', takeIndex: 3, uploadStatus: 'failed', capturedAt: 300 }),
    ];

    const stateTransitions: Array<{ id: string; status: UploadStatus }> = [];
    const mockStore = {
      listFrames: async () => records.map((r) => ({ ...r })),
      updateFrameUploadState: async (id: string, patch: UploadStatePatch) => {
        const idx = records.findIndex((r) => r.id === id);
        if (idx === -1) return null;
        records[idx] = { ...records[idx], ...patch };
        stateTransitions.push({ id, status: patch.uploadStatus });
        return records[idx];
      },
    } as unknown as FrameStore;

    let callNum = 0;
    const fetchMock = vi.fn(async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response(JSON.stringify({ takeId: 'take-2', idempotentReplay: false }), { status: 201 });
      }
      return new Response(JSON.stringify({ code: 'SERVER_BUSY', message: 'Temporary error' }), { status: 503 });
    });

    const res = await uploadPendingFramesForShoot(SESSION, mockStore, {
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(res.uploadedCount).toBe(1);
    expect(res.failedCount).toBe(1);
    expect(res.uploadedTakeIds).toEqual(['take-2']);
    expect(res.errors[0]?.frameId).toBe('f-failed');
    expect(stateTransitions).toEqual([
      { id: 'f-pending', status: 'uploading' },
      { id: 'f-pending', status: 'uploaded' },
      { id: 'f-failed', status: 'uploading' },
      { id: 'f-failed', status: 'failed' },
    ]);
  });

  it('uploads only active-shoot frameIds when scoped via filterFramesForActiveShoot', async () => {
    const records: StoredFrameRecord[] = [
      makeStoredRecord({
        id: 'f-active',
        shootId: 'active-manifest',
        pairedRemoteShootId: SESSION.shootId,
        uploadStatus: 'pending',
        capturedAt: 100,
      }),
      makeStoredRecord({
        id: 'f-other-shoot',
        shootId: 'unrelated-shoot',
        pairedRemoteShootId: null,
        uploadStatus: 'pending',
        capturedAt: 200,
      }),
    ];

    const mockStore = {
      listFrames: async () => records.map((r) => ({ ...r })),
      updateFrameUploadState: async (id: string, patch: UploadStatePatch) => {
        const idx = records.findIndex((r) => r.id === id);
        if (idx === -1) return null;
        records[idx] = { ...records[idx], ...patch };
        return records[idx];
      },
    } as unknown as FrameStore;

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ takeId: 'take-active', idempotentReplay: false }), { status: 201 })
    );

    const activeIds = filterFramesForActiveShoot(
      await mockStore.listFrames(),
      'active-manifest',
      SESSION.shootId
    ).map((f) => f.id);

    const res = await uploadPendingFramesForShoot(SESSION, mockStore, {
      frameIds: activeIds,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(res.uploadedCount).toBe(1);
    expect(res.uploadedTakeIds).toEqual(['take-active']);
    expect(records.find((r) => r.id === 'f-active')?.uploadStatus).toBe('uploaded');
    expect(records.find((r) => r.id === 'f-other-shoot')?.uploadStatus).toBe('pending');
  });

  it('skips Protocol v2 directory probes for v1 single-shoot sessions while keeping v2 probing intact', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/studio')) {
        return new Response(JSON.stringify({ studioName: 'Studio Two' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ shoots: [{ shootId: 'shoot_v2_01', title: 'Lookbook', status: 'ready' }] }),
        { status: 200 }
      );
    });

    expect(
      isSingleShootV1Session({ protocolVersion: '1', syncMode: 'single-shoot' })
    ).toBe(true);
    expect(isSingleShootV1Session({ protocolVersion: '1' })).toBe(true);
    expect(isSingleShootV1Session({ protocolVersion: '2', syncMode: 'studio' })).toBe(false);
    expect(isSingleShootV1Session({ protocolVersion: '1', syncMode: 'studio' })).toBe(false);
    expect(isSingleShootV1Session({ protocolVersion: '1', shootId: 'studio-sync' })).toBe(false);

    const v1Res = await fetchStudioShoots(
      {
        endpoint: 'https://v1.example.com',
        token: 'bc2_up_testtoken123456',
        protocolVersion: '1',
        syncMode: 'single-shoot',
      },
      { fetchFn: fetchMock as unknown as typeof fetch }
    );
    expect(v1Res).toEqual({ supported: false, shoots: [], profile: null });
    expect(fetchMock).not.toHaveBeenCalled();

    const v2Res = await fetchStudioShoots(
      {
        endpoint: 'https://v2.example.com',
        token: 'cadre_v2_testtoken1234',
        protocolVersion: '2',
        syncMode: 'studio',
      },
      { fetchFn: fetchMock as unknown as typeof fetch }
    );
    expect(v2Res.supported).toBe(true);
    expect(v2Res.profile?.studioName).toBe('Studio Two');
    expect(v2Res.shoots).toEqual([
      { shootId: 'shoot_v2_01', title: 'Lookbook', status: 'ready' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://v2.example.com/api/v1/studio');
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('https://v2.example.com/api/v1/shoots');
  });
});
