import type { Page } from '@playwright/test';

export interface StoredFrameSnapshot {
  id: string;
  shootId: string;
  pairedRemoteShootId?: string | null;
  shotId: string;
  poseGroupKey: string;
  takeIndex: number;
  idempotencyKey: string;
  uploadStatus: string;
  width: number;
  height: number;
  megapixels: number;
  byteSize: number;
  mimeType: string;
  captureSource: string;
  blobSize: number;
  blobType: string;
  hasThumbnailBlob: boolean;
  thumbnailSize: number;
  lookId?: string;
  postureScore?: number;
  expressionScore?: number;
}

export async function readIndexedDbFrames(page: Page): Promise<StoredFrameSnapshot[]> {
  return page.evaluate(
    () =>
      new Promise<StoredFrameSnapshot[]>((resolve, reject) => {
        const req = indexedDB.open('cadre_studio_db', 1);
        req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('frames')) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction('frames', 'readonly');
          const store = tx.objectStore('frames');
          const getAll = store.getAll();
          getAll.onerror = () => {
            db.close();
            reject(getAll.error ?? new Error('Failed to read frames store'));
          };
          getAll.onsuccess = () => {
            const rows = (getAll.result || []) as Array<Record<string, unknown>>;
            const mapped: StoredFrameSnapshot[] = rows.map((row) => {
              const rawBlob = row.blob as
                | Blob
                | { __cadreBinaryBlob?: boolean; buffer?: ArrayBuffer; type?: string }
                | undefined;
              const rawThumb = row.thumbnailBlob as
                | Blob
                | { __cadreBinaryBlob?: boolean; buffer?: ArrayBuffer; type?: string }
                | undefined;

              const blobSize =
                rawBlob && typeof (rawBlob as Blob).size === 'number'
                  ? (rawBlob as Blob).size
                  : rawBlob && (rawBlob as { __cadreBinaryBlob?: boolean }).__cadreBinaryBlob
                    ? ((rawBlob as { buffer?: ArrayBuffer }).buffer?.byteLength ?? 0)
                    : 0;
              const blobType =
                rawBlob && typeof (rawBlob as Blob).type === 'string'
                  ? (rawBlob as Blob).type
                  : rawBlob && (rawBlob as { __cadreBinaryBlob?: boolean }).__cadreBinaryBlob
                    ? String((rawBlob as { type?: string }).type ?? '')
                    : '';
              const thumbnailSize =
                rawThumb && typeof (rawThumb as Blob).size === 'number'
                  ? (rawThumb as Blob).size
                  : rawThumb && (rawThumb as { __cadreBinaryBlob?: boolean }).__cadreBinaryBlob
                    ? ((rawThumb as { buffer?: ArrayBuffer }).buffer?.byteLength ?? 0)
                    : 0;

              return {
                id: String(row.id ?? ''),
                shootId: String(row.shootId ?? ''),
                pairedRemoteShootId:
                  typeof row.pairedRemoteShootId === 'string' ? row.pairedRemoteShootId : null,
                shotId: String(row.shotId ?? ''),
                poseGroupKey: String(row.poseGroupKey ?? ''),
                takeIndex: Number(row.takeIndex ?? 0),
                idempotencyKey: String(row.idempotencyKey ?? ''),
                uploadStatus: String(row.uploadStatus ?? ''),
                width: Number(row.width ?? 0),
                height: Number(row.height ?? 0),
                megapixels: Number(row.megapixels ?? 0),
                byteSize: Number(row.byteSize ?? 0),
                mimeType: String(row.mimeType ?? ''),
                captureSource: String(row.captureSource ?? ''),
                blobSize,
                blobType,
                hasThumbnailBlob: thumbnailSize > 0,
                thumbnailSize,
                lookId: typeof row.lookId === 'string' ? row.lookId : undefined,
                postureScore: typeof row.postureScore === 'number' ? row.postureScore : undefined,
                expressionScore:
                  typeof row.expressionScore === 'number' ? row.expressionScore : undefined,
              };
            });
            db.close();
            resolve(mapped);
          };
        };
      })
  );
}

export async function seedIndexedDbFrames(
  page: Page,
  opts: {
    shootId: string;
    shotId: string;
    poseGroupKey: string;
    shotTitle?: string;
    count: number;
  }
): Promise<void> {
  await page.evaluate(
    async ({ shootId, shotId, poseGroupKey, shotTitle, count }) => {
      const tinyBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('cadre_studio_db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('frames')) {
            const store = db.createObjectStore('frames', { keyPath: 'id' });
            store.createIndex('capturedAt', 'capturedAt', { unique: false });
            store.createIndex('shootId', 'shootId', { unique: false });
            store.createIndex('poseGroupKey', 'poseGroupKey', { unique: false });
            store.createIndex('idempotencyKey', 'idempotencyKey', { unique: true });
          }
        };
        req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB for seeding'));
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('frames', 'readwrite');
          const store = tx.objectStore('frames');
          const baseTs = Date.now() - count * 1000;
          for (let i = 1; i <= count; i += 1) {
            store.put({
              id: `seed-frame-${shootId}-${poseGroupKey}-${i}`,
              shootId,
              manifestId: shootId,
              pairedRemoteShootId: null,
              shotId,
              shotTitle: shotTitle ?? shotId,
              shotIndex: 0,
              poseGroupKey,
              takeIndex: i,
              idempotencyKey: `${shootId}:${poseGroupKey}:take-${String(i).padStart(2, '0')}`,
              uploadStatus: 'pending',
              aspectRatio: '3:4',
              width: 480,
              height: 640,
              megapixels: 0.31,
              byteSize: tinyBlob.size,
              mimeType: 'image/jpeg',
              captureSource: 'image-capture',
              lensMode: '1x',
              postureScore: 90,
              expressionScore: 90,
              expressionName: 'Editorial Gaze',
              capturedAt: baseTs + i * 1000,
              blob: tinyBlob,
              thumbnailBlob: tinyBlob,
            });
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('Failed to seed IndexedDB frames'));
          };
        };
      });
    },
    opts
  );
}
