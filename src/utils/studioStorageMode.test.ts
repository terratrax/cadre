import { describe, expect, it, vi } from 'vitest';
import type { QRShootManifest } from '@/src/types/shoot';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import { createObjectUrlRegistry } from '@/src/utils/objectUrlRegistry';
import {
  acknowledgeCloudSyncWarning,
  CLOUD_SYNC_WARNING_ACK_KEY,
  createMemoryFrameStore,
  hasAcknowledgedCloudSyncWarning,
  mergeFramesByNewest,
  resolveStorageMode,
  resolveStudioName,
} from './studioStorageMode';

function makeSession(overrides: Partial<Bc2PairingSession> = {}): Bc2PairingSession {
  return {
    endpoint: 'https://studio.example.com',
    shootId: 'shoot-1234',
    token: 'bc2_up_testtoken1234',
    protocolVersion: '1',
    pairedAt: 1000,
    ...overrides,
  };
}

function makeBlob(text = 'jpeg-bytes'): Blob {
  return new Blob([text], { type: 'image/jpeg' });
}

describe('studioStorageMode helpers', () => {
  it('resolves studio name from session, then non-generic manifest label, then Connected Studio', () => {
    const manifest = {
      schemaVersion: '1.0',
      id: 'm-1',
      shootTitle: 'Test Shoot',
      sourceLabel: 'Velvet House Studio',
      photographerCredit: 'Credit',
      shots: [],
    } satisfies QRShootManifest;

    expect(resolveStudioName(makeSession({ studioName: 'Lumiere Atelier' }), manifest)).toBe(
      'Lumiere Atelier'
    );
    expect(resolveStudioName(makeSession(), manifest)).toBe('Velvet House Studio');
    expect(
      resolveStudioName(makeSession(), { ...manifest, sourceLabel: 'Built-in Pack' })
    ).toBe('Connected Studio');
    expect(resolveStudioName(null, manifest)).toBe('Connected Studio');
  });

  it('resolves capture storage mode cleanly', () => {
    expect(resolveStorageMode(null, {})).toBe('device-only');
    expect(resolveStorageMode(null, { keepLocalCopyWhenPaired: true })).toBe('device-only');
    expect(resolveStorageMode(makeSession(), {})).toBe('studio-only');
    expect(resolveStorageMode(makeSession(), { keepLocalCopyWhenPaired: false })).toBe(
      'studio-only'
    );
    expect(resolveStorageMode(makeSession(), { keepLocalCopyWhenPaired: true })).toBe(
      'studio-with-local-copy'
    );
  });

  it('reads and persists the one-time cloud sync warning acknowledgement safely', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };

    expect(hasAcknowledgedCloudSyncWarning(storage)).toBe(false);
    acknowledgeCloudSyncWarning(storage);
    expect(map.get(CLOUD_SYNC_WARNING_ACK_KEY)).toBe('1');
    expect(hasAcknowledgedCloudSyncWarning(storage)).toBe(true);
  });
});

describe('createMemoryFrameStore', () => {
  function setup() {
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:mem-${++seq}`);
    const revokeObjectURL = vi.fn();
    const urlRegistry = createObjectUrlRegistry({ createObjectURL, revokeObjectURL });
    const store = createMemoryFrameStore({ urlRegistry });
    return { store, createObjectURL, revokeObjectURL, urlRegistry };
  }

  it('stores frames strictly in memory and purges blob/URLs immediately after Send while keeping a receipt and take allocation', () => {
    const { store, createObjectURL, revokeObjectURL, urlRegistry } = setup();

    const saved = store.putFrames([
      {
        id: 'ram-1',
        shootId: 'shoot-1234',
        manifestId: 'bc2-shoot-1234',
        pairedRemoteShootId: 'shoot-1234',
        shotId: 'pose-a',
        shotTitle: 'Window Silhouette',
        shotIndex: 0,
        poseGroupKey: 'pose-a',
        takeIndex: 2,
        aspectRatio: '4:5',
        width: 1200,
        height: 1500,
        megapixels: 1.8,
        postureScore: 91,
        expressionScore: 87,
        expressionName: 'Editorial Gaze',
        capturedAt: 5000,
        blob: makeBlob('full'),
        thumbnailBlob: makeBlob('thumb'),
      },
    ]);

    expect(saved).toHaveLength(1);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(urlRegistry.size()).toBe(2);
    expect(store.countUnsent('bc2-shoot-1234', 'shoot-1234')).toBe(1);
    expect(store.getRecord('ram-1')).not.toBeNull();

    const receipt = store.purgeImageAfterSend('ram-1', 'take-remote-42', 6500);
    expect(receipt).not.toBeNull();
    expect(receipt?.imagePurged).toBe(true);
    expect(receipt?.dataUrl).toBe('');
    expect(receipt?.thumbnailUrl).toBeUndefined();
    expect(receipt?.uploadStatus).toBe('uploaded');
    expect(receipt?.remoteTakeId).toBe('take-remote-42');
    expect(receipt?.sentAt).toBe(6500);

    // Blob record removed and both object URLs revoked immediately
    expect(store.getRecord('ram-1')).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mem-1');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mem-2');
    expect(urlRegistry.size()).toBe(0);
    expect(store.countUnsent('bc2-shoot-1234', 'shoot-1234')).toBe(0);

    // Receipt stays visible and reserves its takeIndex so future takes never collide
    const listed = store.listCapturedFrames();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.imagePurged).toBe(true);
    expect(store.listTakeAllocations('shoot-1234')).toEqual([
      { poseGroupKey: 'pose-a', takeIndex: 2 },
    ]);
  });

  it('retains the blob in RAM on upload failure so the user can retry', () => {
    const { store, revokeObjectURL } = setup();
    store.putFrames([
      {
        id: 'ram-fail',
        shootId: 'shoot-1234',
        shotId: 'pose-b',
        shotTitle: 'Over Shoulder',
        shotIndex: 1,
        aspectRatio: '4:5',
        postureScore: 88,
        expressionScore: 0,
        expressionName: 'Faceless',
        capturedAt: 7000,
        blob: makeBlob('retry-me'),
      },
    ]);

    const failed = store.updateUploadState('ram-fail', {
      uploadStatus: 'failed',
      uploadError: 'Network offline',
    });
    expect(failed?.uploadStatus).toBe('failed');
    expect(failed?.uploadError).toBe('Network offline');
    expect(store.getRecord('ram-fail')).not.toBeNull();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(store.countUnsent('shoot-1234')).toBe(1);
  });

  it('supports deleteFrame, clearAll, and newest-first frame merging', () => {
    const { store, revokeObjectURL, urlRegistry } = setup();
    store.putFrames([
      {
        id: 'ram-a',
        shootId: 's1',
        shotId: 'a',
        shotTitle: 'A',
        shotIndex: 0,
        aspectRatio: '4:5',
        postureScore: 90,
        expressionScore: 90,
        expressionName: 'Soft',
        capturedAt: 1000,
        blob: makeBlob('a'),
      },
      {
        id: 'ram-b',
        shootId: 's1',
        shotId: 'b',
        shotTitle: 'B',
        shotIndex: 1,
        aspectRatio: '4:5',
        postureScore: 90,
        expressionScore: 90,
        expressionName: 'Soft',
        capturedAt: 3000,
        blob: makeBlob('b'),
      },
    ]);

    store.deleteFrame('ram-a');
    expect(store.hasFrame('ram-a')).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);

    const merged = mergeFramesByNewest(store.listCapturedFrames(), [
      {
        id: 'disk-1',
        shotId: 'c',
        shotTitle: 'C',
        shotIndex: 2,
        dataUrl: 'blob:disk-1',
        aspectRatio: '4:5',
        postureScore: 80,
        expressionScore: 80,
        expressionName: 'Soft',
        capturedAt: 2000,
      },
    ]);
    expect(merged.map((f) => f.id)).toEqual(['ram-b', 'disk-1']);

    store.clearAll();
    expect(store.listCapturedFrames()).toHaveLength(0);
    expect(urlRegistry.size()).toBe(0);
  });
});
