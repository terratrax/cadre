import { describe, expect, it, vi } from 'vitest';
import type { CapturedFrame } from '@/src/types/shoot';
import {
  allocateAvailableTakeIndices,
  BC2_LOOK_ID_REGEX,
  buildBc2CaptureMeta,
  createFrameStore,
  FRAME_DB_NAME,
  FRAME_STORE_NAME,
  generateIdempotencyKey,
  hasPoseQuotaForKey,
  IDEMPOTENCY_KEY_REGEX,
  LEGACY_STORAGE_FRAMES_KEY,
  POSE_GROUP_KEY_REGEX,
  sanitizeBc2CaptureMeta,
  sanitizeBc2LookId,
  sanitizePoseGroupKey,
  type FrameRecordInput,
  type StorageLike,
} from './frameStore';
import { createObjectUrlRegistry } from './objectUrlRegistry';

interface IndexSchema {
  name: string;
  keyPath: string;
}

interface StoreSchema {
  name: string;
  keyPath: string;
  indexes: Map<string, IndexSchema>;
  records: Map<string, unknown>;
}

interface DbSchema {
  version: number;
  stores: Map<string, StoreSchema>;
}

interface InMemoryIdbOptions {
  failPutOnId?: string;
  rejectBlobPut?: boolean;
}

function createFakeIdbRequest<T>(): IDBRequest<T> & {
  _setResult: (value: T) => void;
  _resolve: (value: T) => void;
  _reject: (err: DOMException | Error) => void;
} {
  const req = {
    result: undefined as unknown as T,
    error: null as DOMException | null,
    readyState: 'pending' as IDBRequestReadyState,
    onsuccess: null as ((this: IDBRequest<T>, ev: Event) => unknown) | null,
    onerror: null as ((this: IDBRequest<T>, ev: Event) => unknown) | null,
    source: null,
    transaction: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    _setResult(value: T) {
      req.result = value;
    },
    _resolve(value: T) {
      req.result = value;
      req.readyState = 'done';
      req.onsuccess?.call(req as unknown as IDBRequest<T>, new Event('success'));
    },
    _reject(err: DOMException | Error) {
      req.error = err as DOMException;
      req.readyState = 'done';
      req.onerror?.call(req as unknown as IDBRequest<T>, new Event('error'));
    },
  };
  return req as unknown as IDBRequest<T> & {
    _setResult: (value: T) => void;
    _resolve: (value: T) => void;
    _reject: (err: DOMException | Error) => void;
  };
}

function makeStringList(names: Iterable<string>): DOMStringList {
  const arr = Array.from(names);
  return {
    length: arr.length,
    contains: (item: string) => arr.includes(item),
    item: (index: number) => arr[index] ?? null,
    [Symbol.iterator]: () => arr[Symbol.iterator](),
  } as unknown as DOMStringList;
}

function createInMemoryIndexedDB(options?: InMemoryIdbOptions): {
  factory: IDBFactory;
  databases: Map<string, DbSchema>;
} {
  const databases = new Map<string, DbSchema>();

  function createDatabaseHandle(dbName: string, schema: DbSchema): IDBDatabase {
    const dbHandle = {
      name: dbName,
      version: schema.version,
      get objectStoreNames() {
        return makeStringList(schema.stores.keys());
      },
      onabort: null,
      onclose: null,
      onerror: null,
      onversionchange: null,
      close: () => {},
      createObjectStore(storeName: string, opts?: IDBObjectStoreParameters): IDBObjectStore {
        const keyPath = typeof opts?.keyPath === 'string' ? opts.keyPath : 'id';
        const storeSchema: StoreSchema = {
          name: storeName,
          keyPath,
          indexes: new Map(),
          records: new Map(),
        };
        schema.stores.set(storeName, storeSchema);
        return buildStoreHandle(storeSchema, null, false);
      },
      deleteObjectStore(storeName: string) {
        schema.stores.delete(storeName);
      },
      transaction(
        storeNames: string | Iterable<string>,
        mode: IDBTransactionMode = 'readonly'
      ): IDBTransaction {
        const names = typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
        const snapshots = new Map<string, Map<string, unknown>>();
        for (const n of names) {
          const store = schema.stores.get(n);
          if (!store) {
            throw new Error(`Object store "${n}" does not exist.`);
          }
          snapshots.set(n, new Map(store.records));
        }

        let finished = false;
        let aborted = false;
        let pendingOps = 0;

        const tx = {
          db: dbHandle as unknown as IDBDatabase,
          mode,
          durability: 'default' as IDBTransactionDurability,
          error: null as DOMException | null,
          get objectStoreNames() {
            return makeStringList(names);
          },
          onabort: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          onerror: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          abort() {
            if (finished || aborted) return;
            aborted = true;
            finished = true;
            for (const [storeName, snap] of snapshots.entries()) {
              const store = schema.stores.get(storeName);
              if (store) {
                store.records = snap;
              }
            }
            queueMicrotask(() => {
              tx.onabort?.call(tx as unknown as IDBTransaction, new Event('abort'));
            });
          },
          commit() {},
          objectStore(storeName: string): IDBObjectStore {
            const storeSchema = schema.stores.get(storeName);
            if (!storeSchema) {
              throw new Error(`Object store "${storeName}" not in transaction.`);
            }
            return buildStoreHandle(storeSchema, txController, mode === 'readwrite');
          },
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => true,
        };

        let scheduledCompletion = false;
        const scheduleCompleteCheck = () => {
          if (scheduledCompletion || finished || aborted) return;
          scheduledCompletion = true;
          queueMicrotask(() => {
            scheduledCompletion = false;
            if (!finished && !aborted && pendingOps === 0) {
              finished = true;
              tx.oncomplete?.call(tx as unknown as IDBTransaction, new Event('complete'));
            }
          });
        };

        const txController = {
          tx: tx as unknown as IDBTransaction,
          isWritable: () => mode === 'readwrite' && !aborted && !finished,
          beginOp: () => {
            pendingOps += 1;
          },
          endOp: () => {
            pendingOps = Math.max(0, pendingOps - 1);
            scheduleCompleteCheck();
          },
          failTx: (err: Error) => {
            tx.error = err as unknown as DOMException;
            if (!aborted) {
              tx.abort();
            }
          },
        };

        // Complete empty transactions automatically
        scheduleCompleteCheck();
        return tx as unknown as IDBTransaction;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };

    return dbHandle as unknown as IDBDatabase;
  }

  function buildStoreHandle(
    storeSchema: StoreSchema,
    txCtrl: {
      tx: IDBTransaction;
      isWritable: () => boolean;
      beginOp: () => void;
      endOp: () => void;
      failTx: (err: Error) => void;
    } | null,
    writable: boolean
  ): IDBObjectStore {
    const storeHandle = {
      name: storeSchema.name,
      keyPath: storeSchema.keyPath,
      autoIncrement: false,
      transaction: txCtrl?.tx ?? ({} as IDBTransaction),
      get indexNames() {
        return makeStringList(storeSchema.indexes.keys());
      },
      createIndex(name: string, keyPath: string | Iterable<string>): IDBIndex {
        const kp = typeof keyPath === 'string' ? keyPath : Array.from(keyPath)[0];
        const idxSchema: IndexSchema = { name, keyPath: kp };
        storeSchema.indexes.set(name, idxSchema);
        return buildIndexHandle(storeSchema, idxSchema, txCtrl);
      },
      deleteIndex(name: string) {
        storeSchema.indexes.delete(name);
      },
      index(name: string): IDBIndex {
        const idxSchema = storeSchema.indexes.get(name);
        if (!idxSchema) {
          throw new Error(`Index "${name}" does not exist on store "${storeSchema.name}".`);
        }
        return buildIndexHandle(storeSchema, idxSchema, txCtrl);
      },
      put(value: unknown): IDBRequest<IDBValidKey> {
        const req = createFakeIdbRequest<IDBValidKey>();
        txCtrl?.beginOp();
        queueMicrotask(() => {
          if (!writable || !txCtrl?.isWritable()) {
            const err = new Error('Transaction is not writable or already aborted.');
            req._reject(err);
            txCtrl?.endOp();
            return;
          }
          const rec = value as Record<string, unknown>;
          const key = String(rec[storeSchema.keyPath] ?? '');
          if (
            options?.rejectBlobPut &&
            ((rec.blob instanceof Blob) || (rec.thumbnailBlob instanceof Blob))
          ) {
            const err = new Error('Simulated WebKit ephemeral Blob IDB rejection.');
            req._reject(err);
            txCtrl.failTx(err);
            txCtrl.endOp();
            return;
          }
          if (!key || (options?.failPutOnId && key === options.failPutOnId)) {
            const err = new Error(`Simulated IDB put failure for key "${key}".`);
            req._reject(err);
            txCtrl.failTx(err);
            txCtrl.endOp();
            return;
          }
          storeSchema.records.set(key, value);
          req._resolve(key);
          txCtrl.endOp();
        });
        return req;
      },
      get(key: IDBValidKey): IDBRequest<unknown> {
        const req = createFakeIdbRequest<unknown>();
        txCtrl?.beginOp();
        queueMicrotask(() => {
          req._resolve(storeSchema.records.get(String(key)));
          txCtrl?.endOp();
        });
        return req;
      },
      getAll(query?: IDBValidKey | IDBKeyRange | null): IDBRequest<unknown[]> {
        const req = createFakeIdbRequest<unknown[]>();
        txCtrl?.beginOp();
        queueMicrotask(() => {
          if (query !== undefined && query !== null) {
            const found = storeSchema.records.get(String(query));
            req._resolve(found !== undefined ? [found] : []);
          } else {
            req._resolve(Array.from(storeSchema.records.values()));
          }
          txCtrl?.endOp();
        });
        return req;
      },
      delete(key: IDBValidKey): IDBRequest<undefined> {
        const req = createFakeIdbRequest<undefined>();
        txCtrl?.beginOp();
        queueMicrotask(() => {
          if (writable && txCtrl?.isWritable()) {
            storeSchema.records.delete(String(key));
          }
          req._resolve(undefined);
          txCtrl?.endOp();
        });
        return req;
      },
      clear(): IDBRequest<undefined> {
        const req = createFakeIdbRequest<undefined>();
        txCtrl?.beginOp();
        queueMicrotask(() => {
          if (writable && txCtrl?.isWritable()) {
            storeSchema.records.clear();
          }
          req._resolve(undefined);
          txCtrl?.endOp();
        });
        return req;
      },
    };
    return storeHandle as unknown as IDBObjectStore;
  }

  function buildIndexHandle(
    storeSchema: StoreSchema,
    idxSchema: IndexSchema,
    txCtrl: {
      tx: IDBTransaction;
      beginOp: () => void;
      endOp: () => void;
    } | null
  ): IDBIndex {
    return {
      name: idxSchema.name,
      keyPath: idxSchema.keyPath,
      multiEntry: false,
      unique: false,
      objectStore: {} as IDBObjectStore,
      getAll(query?: IDBValidKey | IDBKeyRange | null): IDBRequest<unknown[]> {
        const req = createFakeIdbRequest<unknown[]>();
        txCtrl?.beginOp();
        queueMicrotask(() => {
          const all = Array.from(storeSchema.records.values());
          if (query !== undefined && query !== null) {
            const filtered = all.filter(
              (item) => (item as Record<string, unknown>)[idxSchema.keyPath] === query
            );
            req._resolve(filtered);
          } else {
            req._resolve(all);
          }
          txCtrl?.endOp();
        });
        return req;
      },
    } as unknown as IDBIndex;
  }

  const factory = {
    open(name: string, version = 1): IDBOpenDBRequest {
      const openReq = createFakeIdbRequest<IDBDatabase>() as unknown as IDBOpenDBRequest & {
        onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null;
        onblocked: ((this: IDBOpenDBRequest, ev: Event) => unknown) | null;
        _setResult: (value: IDBDatabase) => void;
        _resolve: (value: IDBDatabase) => void;
      };
      openReq.onupgradeneeded = null;
      openReq.onblocked = null;

      queueMicrotask(() => {
        let schema = databases.get(name);
        const oldVersion = schema?.version ?? 0;
        if (!schema) {
          schema = { version, stores: new Map() };
          databases.set(name, schema);
        }
        const dbHandle = createDatabaseHandle(name, schema);

        if (version > oldVersion) {
          schema.version = version;
          openReq._setResult(dbHandle);
          openReq.onupgradeneeded?.call(openReq, {
            oldVersion,
            newVersion: version,
          } as unknown as IDBVersionChangeEvent);
        }

        openReq._resolve(dbHandle);
      });

      return openReq;
    },
    deleteDatabase(name: string): IDBOpenDBRequest {
      const req = createFakeIdbRequest<undefined>() as unknown as IDBOpenDBRequest & {
        _resolve: (v: undefined) => void;
      };
      queueMicrotask(() => {
        databases.delete(name);
        req._resolve(undefined);
      });
      return req;
    },
    cmp: (first: unknown, second: unknown) => (first === second ? 0 : first! < second! ? -1 : 1),
    databases: async () =>
      Array.from(databases.entries()).map(([name, schema]) => ({
        name,
        version: schema.version,
      })),
  } as unknown as IDBFactory;

  return { factory, databases };
}

function createFakeUrlApi() {
  let seq = 0;
  const activeUrls = new Set<string>();
  const revokedUrls: string[] = [];

  const createObjectURL = vi.fn((blob: Blob) => {
    seq += 1;
    const url = `blob:cadre-test/${seq}-${blob.size}`;
    activeUrls.add(url);
    return url;
  });

  const revokeObjectURL = vi.fn((url: string) => {
    activeUrls.delete(url);
    revokedUrls.push(url);
  });

  return { createObjectURL, revokeObjectURL, activeUrls, revokedUrls };
}

function createFakeLocalStorage(initial: Record<string, string> = {}): StorageLike & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

function makeFrameInput(
  id: string,
  overrides: Partial<FrameRecordInput> = {}
): FrameRecordInput {
  const blob = overrides.blob ?? new Blob([`full-${id}`], { type: 'image/jpeg' });
  const thumbnailBlob =
    overrides.thumbnailBlob ?? new Blob([`thumb-${id}`], { type: 'image/jpeg' });

  return {
    id,
    shootId: 'shoot-alpha',
    shotId: 'wle-1',
    shotTitle: 'Collarbone Three-Quarter',
    shotIndex: 0,
    aspectRatio: '3:4',
    width: 3024,
    height: 4032,
    megapixels: 12.1927,
    byteSize: blob.size,
    mimeType: 'image/jpeg',
    captureSource: 'image-capture',
    postureScore: 91,
    expressionScore: 88,
    expressionName: 'Soft Editorial',
    capturedAt: 1_700_000_000_000,
    blob,
    thumbnailBlob,
    ...overrides,
  };
}

describe('objectUrlRegistry', () => {
  it('creates, reuses unchanged Blob URLs, and revokes on Blob replacement, frame delete, and wipe', () => {
    const urlApi = createFakeUrlApi();
    const registry = createObjectUrlRegistry(urlApi);

    const fullBlob1 = new Blob(['full-1'], { type: 'image/jpeg' });
    const thumbBlob1 = new Blob(['thumb-1'], { type: 'image/jpeg' });

    const first = registry.getFrameUrls('f-1', fullBlob1, thumbBlob1);
    const second = registry.getFrameUrls('f-1', fullBlob1, thumbBlob1);

    expect(first.dataUrl).toBe(second.dataUrl);
    expect(first.thumbnailUrl).toBe(second.thumbnailUrl);
    expect(urlApi.createObjectURL).toHaveBeenCalledTimes(2);
    expect(registry.size()).toBe(2);

    // Replace full blob -> old full URL must be revoked
    const fullBlob2 = new Blob(['full-2-updated'], { type: 'image/jpeg' });
    const third = registry.getFrameUrls('f-1', fullBlob2, thumbBlob1);
    expect(third.dataUrl).not.toBe(first.dataUrl);
    expect(third.thumbnailUrl).toBe(first.thumbnailUrl);
    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith(first.dataUrl);

    // Add second frame, then revoke only f-1
    const fullOther = new Blob(['full-other'], { type: 'image/jpeg' });
    const otherUrls = registry.getFrameUrls('f-2', fullOther);
    registry.revokeForFrame('f-1');

    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith(third.dataUrl);
    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith(first.thumbnailUrl);
    expect(urlApi.activeUrls.has(otherUrls.dataUrl)).toBe(true);
    expect(registry.size()).toBe(1);

    // revokeAll cleans remaining URLs
    registry.revokeAll();
    expect(urlApi.activeUrls.size).toBe(0);
    expect(registry.size()).toBe(0);
  });
});

describe('frameStore', () => {
  it('creates cadre_studio_db schema with expected indexes and handles 60 (20 x 3) frames write/read/delete cycle', async () => {
    const { factory, databases } = createInMemoryIndexedDB();
    const urlApi = createFakeUrlApi();
    const registry = createObjectUrlRegistry(urlApi);
    const store = createFrameStore({ indexedDB: factory, urlRegistry: registry });

    const templateFullBlob = new Blob([new Uint8Array(4096)], { type: 'image/jpeg' });
    const templateThumbBlob = new Blob([new Uint8Array(512)], { type: 'image/jpeg' });

    // Write 20 bursts x 3 frames = 60 frames under __diag_stress__
    const baseTs = 1_750_000_000_000;
    for (let burst = 0; burst < 20; burst += 1) {
      const burstBatch: FrameRecordInput[] = [0, 1, 2].map((burstIdx) =>
        makeFrameInput(`stress-${burst}-${burstIdx}`, {
          shootId: '__diag_stress__',
          shotId: `shot-${burst % 5}`,
          shotIndex: burst % 5,
          burstGroupId: `burst-${burst}`,
          burstIndex: burstIdx,
          burstTotal: 3,
          takeIndex: (burstIdx % 12) + 1,
          capturedAt: baseTs + burst * 1000 + burstIdx,
          blob: templateFullBlob,
          thumbnailBlob: templateThumbBlob,
        })
      );
      await store.putFrames(burstBatch);
    }

    // Verify schema & indexes
    const dbSchema = databases.get(FRAME_DB_NAME);
    expect(dbSchema?.version).toBe(1);
    const framesSchema = dbSchema?.stores.get(FRAME_STORE_NAME);
    expect(framesSchema?.keyPath).toBe('id');
    expect(Array.from(framesSchema?.indexes.keys() ?? [])).toEqual([
      'capturedAt',
      'shootId',
      'poseGroupKey',
      'uploadStatus',
    ]);

    // Also add 1 unrelated frame to ensure shootId deletion stays isolated
    await store.putFrame(
      makeFrameInput('keep-me', {
        shootId: 'shoot-real',
        capturedAt: baseTs - 1000,
      })
    );

    const stressFrames = await store.listFrames({ shootId: '__diag_stress__' });
    expect(stressFrames).toHaveLength(60);
    expect(stressFrames.every((f) => f.byteSize === 4096)).toBe(true);

    // Wire object URLs via listCapturedFrames
    const capturedViews = await store.listCapturedFrames({ shootId: '__diag_stress__' });
    expect(capturedViews).toHaveLength(60);
    expect(capturedViews[0].dataUrl).toMatch(/^blob:cadre-test\//);
    expect(capturedViews[0].thumbnailUrl).toMatch(/^blob:cadre-test\//);
    expect(urlApi.activeUrls.size).toBe(120);

    // Delete all 60 stress frames by shootId and confirm 0 residue & revoked URLs
    const deletedCount = await store.deleteFramesByShootId('__diag_stress__');
    expect(deletedCount).toBe(60);
    expect(await store.listFrames({ shootId: '__diag_stress__' })).toHaveLength(0);
    expect(urlApi.activeUrls.size).toBe(0);

    // Unrelated frame remains intact
    const remaining = await store.listFrames();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('keep-me');
  });

  it('guarantees single-transaction burst atomicity and deterministic capturedAt/burstIndex ordering', async () => {
    // 1. Deterministic ordering when capturedAt ties
    const { factory } = createInMemoryIndexedDB();
    const store = createFrameStore({
      indexedDB: factory,
      urlRegistry: createObjectUrlRegistry(createFakeUrlApi()),
    });

    await store.putFrames([
      makeFrameInput('b-2', { capturedAt: 5000, burstIndex: 2 }),
      makeFrameInput('b-0', { capturedAt: 5000, burstIndex: 0 }),
      makeFrameInput('b-1', { capturedAt: 5000, burstIndex: 1 }),
      makeFrameInput('newer', { capturedAt: 6000, burstIndex: 0 }),
    ]);

    const ordered = await store.listFrames();
    expect(ordered.map((f) => f.id)).toEqual(['newer', 'b-0', 'b-1', 'b-2']);

    // 2. Rollback all burst records if any put inside the transaction fails
    const { factory: failingFactory } = createInMemoryIndexedDB({ failPutOnId: 'burst-fail-1' });
    const atomicStore = createFrameStore({
      indexedDB: failingFactory,
      urlRegistry: createObjectUrlRegistry(createFakeUrlApi()),
    });

    await expect(
      atomicStore.putFrames([
        makeFrameInput('burst-ok-0', { capturedAt: 7000, burstIndex: 0 }),
        makeFrameInput('burst-fail-1', { capturedAt: 7000, burstIndex: 1 }),
        makeFrameInput('burst-ok-2', { capturedAt: 7000, burstIndex: 2 }),
      ])
    ).rejects.toThrow(/Simulated IDB put failure/);

    // Neither burst-ok-0 nor burst-ok-2 should remain persisted after abort
    expect(await atomicStore.listFrames()).toHaveLength(0);
  });

  it('computes non-colliding takeIndex values after deletions and caps at 12', async () => {
    const { factory } = createInMemoryIndexedDB();
    const store = createFrameStore({
      indexedDB: factory,
      urlRegistry: createObjectUrlRegistry(createFakeUrlApi()),
    });

    const poseGroupKey = sanitizePoseGroupKey('Collarbone Three-Quarter!!', 0);
    expect(poseGroupKey).toMatch(POSE_GROUP_KEY_REGEX);
    expect(poseGroupKey).toBe('pose-01-collarbone-three-quarter');

    expect(await store.getNextTakeIndex(poseGroupKey, 'shoot-1')).toBe(1);

    await store.putFrames([
      makeFrameInput('t1', { shootId: 'shoot-1', poseGroupKey, takeIndex: 1 }),
      makeFrameInput('t2', { shootId: 'shoot-1', poseGroupKey, takeIndex: 2 }),
      makeFrameInput('t3', { shootId: 'shoot-1', poseGroupKey, takeIndex: 3 }),
      // Different shootId should not block takeIndex in shoot-1
      makeFrameInput('other-t4', { shootId: 'shoot-2', poseGroupKey, takeIndex: 4 }),
    ]);

    expect(await store.getNextTakeIndex(poseGroupKey, 'shoot-1')).toBe(4);

    // Delete take 2 -> next takeIndex should reuse lowest unused (2), never colliding with 1 or 3
    await store.deleteFrame('t2');
    expect(await store.getNextTakeIndex(poseGroupKey, 'shoot-1')).toBe(2);

    // Fill all 1..12 -> returns null (never overwrites or duplicates take 12)
    const fullTakes: FrameRecordInput[] = [];
    for (let i = 1; i <= 12; i += 1) {
      fullTakes.push(
        makeFrameInput(`cap-${i}`, { shootId: 'shoot-full', poseGroupKey, takeIndex: i })
      );
    }
    await store.putFrames(fullTakes);
    expect(await store.getNextTakeIndex(poseGroupKey, 'shoot-full')).toBeNull();

    // Burst allocation caps cleanly at remaining slots without duplicate 12s
    const storedFullTakes = await store.listFrames({ shootId: 'shoot-full' });
    expect(allocateAvailableTakeIndices(storedFullTakes, poseGroupKey, 3)).toEqual([]);
    const elevenTakes = storedFullTakes.filter((f) => f.takeIndex <= 11);
    expect(allocateAvailableTakeIndices(elevenTakes, poseGroupKey, 3)).toEqual([12]);
    const tenTakes = storedFullTakes.filter((f) => f.takeIndex <= 10);
    expect(allocateAvailableTakeIndices(tenTakes, poseGroupKey, 3)).toEqual([11, 12]);

    // 20-pose shoot quota guard
    const twentyPoses = Array.from({ length: 20 }, (_, idx) => ({ poseGroupKey: `pose-${idx + 1}` }));
    expect(hasPoseQuotaForKey(twentyPoses, 'pose-1')).toBe(true);
    expect(hasPoseQuotaForKey(twentyPoses, 'pose-21')).toBe(false);

    // BC2 captureMeta & lookId sanitization
    expect(sanitizeBc2LookId('cat-004')).toMatch(BC2_LOOK_ID_REGEX);
    expect(sanitizeBc2LookId('tpl-0006')).toMatch(BC2_LOOK_ID_REGEX);
    expect(sanitizeBc2LookId('wle-1')).toBeUndefined();
    expect(buildBc2CaptureMeta(4032, 3024, 'Tall Window · 45°', 'Burst 1/3')).toEqual({
      orientation: 'landscape',
      lightingHint: 'window',
      variationLabel: 'Burst 1/3',
    });
    expect(
      sanitizeBc2CaptureMeta({ orientation: 'portrait', lightingHint: 'candle', extraDevice: 'iphone' })
    ).toEqual({
      orientation: 'portrait',
      lightingHint: 'candle',
    });
  });

  it('enforces idempotencyKey/poseGroupKey invariants and updates upload state without rewriting Blob', async () => {
    const { factory } = createInMemoryIndexedDB();
    const store = createFrameStore({
      indexedDB: factory,
      urlRegistry: createObjectUrlRegistry(createFakeUrlApi()),
    });

    const poseGroupKey = sanitizePoseGroupKey('   ', 2);
    expect(poseGroupKey).toBe('pose-03');
    expect(poseGroupKey).toMatch(POSE_GROUP_KEY_REGEX);

    const idemKey = generateIdempotencyKey('shoot_2026', poseGroupKey, 2);
    expect(idemKey).toMatch(IDEMPOTENCY_KEY_REGEX);

    const originalBlob = new Blob(['immutable-jpeg-payload'], { type: 'image/jpeg' });
    await store.putFrame(
      makeFrameInput('upload-1', {
        poseGroupKey,
        takeIndex: 2,
        idempotencyKey: idemKey,
        uploadStatus: 'pending',
        blob: originalBlob,
      })
    );

    const failed = await store.updateFrameUploadState('upload-1', {
      uploadStatus: 'failed',
      uploadError: 'Network timeout',
    });
    expect(failed?.uploadStatus).toBe('failed');
    expect(failed?.uploadError).toBe('Network timeout');
    expect(failed?.blob).toBe(originalBlob);

    const uploaded = await store.updateFrameUploadState('upload-1', {
      uploadStatus: 'uploaded',
      remoteTakeId: 'bc2-take-99',
    });
    expect(uploaded?.uploadStatus).toBe('uploaded');
    expect(uploaded?.uploadError).toBeNull();
    expect(uploaded?.remoteTakeId).toBe('bc2-take-99');
    expect(uploaded?.blob).toBe(originalBlob);
  });

  it('migrates legacy localStorage base64 frames to IndexedDB Blobs and removes cadre_contact_sheet_v1', async () => {
    const { factory } = createInMemoryIndexedDB();
    const sampleBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const base64 = Buffer.from(sampleBytes).toString('base64');

    const legacyFrames: CapturedFrame[] = [
      {
        id: 'legacy-1',
        shotId: 'wle-1',
        shotTitle: 'Window Light',
        shotIndex: 0,
        dataUrl: `data:image/jpeg;base64,${base64}`,
        aspectRatio: '3:4',
        postureScore: 88,
        expressionScore: 84,
        expressionName: 'Soft Editorial',
        capturedAt: 1_700_000_123_000,
      },
    ];

    const fakeLocalStorage = createFakeLocalStorage({
      [LEGACY_STORAGE_FRAMES_KEY]: JSON.stringify(legacyFrames),
    });

    const store = createFrameStore({
      indexedDB: factory,
      localStorage: fakeLocalStorage,
      urlRegistry: createObjectUrlRegistry(createFakeUrlApi()),
    });

    const migration = await store.migrateLegacyLocalStorageFrames();
    expect(migration).toEqual({ migratedCount: 1, removedLegacyKey: true });
    expect(fakeLocalStorage.getItem(LEGACY_STORAGE_FRAMES_KEY)).toBeNull();

    const stored = await store.getFrame('legacy-1');
    expect(stored).not.toBeNull();
    expect(stored?.captureSource).toBe('legacy-migration');
    expect(stored?.mimeType).toBe('image/jpeg');
    expect(stored?.byteSize).toBe(sampleBytes.length);
    expect(stored?.blob.size).toBe(sampleBytes.length);
    expect(stored?.poseGroupKey).toMatch(POSE_GROUP_KEY_REGEX);
    expect(stored?.idempotencyKey).toMatch(IDEMPOTENCY_KEY_REGEX);
  });

  it('handles storage.persist(), storage.estimate(), clearAllFrames(), and absent IndexedDB cleanly', async () => {
    const { factory } = createInMemoryIndexedDB();
    const urlApi = createFakeUrlApi();
    const persistMock = vi.fn(async () => true);
    const estimateMock = vi.fn(async () => ({ usage: 1024, quota: 1024 * 1024 * 500 }));

    const store = createFrameStore({
      indexedDB: factory,
      storage: { persist: persistMock, estimate: estimateMock },
      urlRegistry: urlApi ? createObjectUrlRegistry(urlApi) : undefined,
    });

    expect(store.isSupported()).toBe(true);
    expect(await store.requestPersistentStorage()).toBe(true);
    expect(await store.getStorageEstimate()).toEqual({ usage: 1024, quota: 1024 * 1024 * 500 });

    await store.putFrame(makeFrameInput('wipe-1'));
    await store.listCapturedFrames();
    expect(urlApi.activeUrls.size).toBe(2);

    await store.clearAllFrames();
    expect(await store.listFrames()).toHaveLength(0);
    expect(urlApi.activeUrls.size).toBe(0);

    // Absent browser APIs fallback cleanly without throwing
    const offlineStore = createFrameStore({
      indexedDB: null,
      storage: null,
      localStorage: null,
      urlRegistry: createObjectUrlRegistry(createFakeUrlApi()),
    });

    expect(offlineStore.isSupported()).toBe(false);
    expect(await offlineStore.requestPersistentStorage()).toBe(false);
    expect(await offlineStore.getStorageEstimate()).toBeNull();
    expect(await offlineStore.getFrame('missing')).toBeNull();
    expect(await offlineStore.listFrames()).toEqual([]);
    expect(await offlineStore.getNextTakeIndex('pose-01')).toBe(1);
    expect(await offlineStore.deleteFramesByShootId('any')).toBe(0);
    expect(await offlineStore.migrateLegacyLocalStorageFrames()).toEqual({
      migratedCount: 0,
      removedLegacyKey: false,
    });
  });

  it('falls back to ArrayBuffer storage and rehydrates Blobs when IndexedDB rejects Blob writes (WebKit ephemeral)', async () => {
    const { factory } = createInMemoryIndexedDB({ rejectBlobPut: true });
    const urlApi = createFakeUrlApi();
    const store = createFrameStore({
      indexedDB: factory,
      urlRegistry: createObjectUrlRegistry(urlApi),
    });

    const input = makeFrameInput('webkit-blob-1');
    const stored = await store.putFrame(input);
    expect(stored.blob).toBeInstanceOf(Blob);

    const fetched = await store.getFrame('webkit-blob-1');
    expect(fetched).not.toBeNull();
    expect(fetched?.blob).toBeInstanceOf(Blob);
    expect(fetched?.blob.size).toBe(input.blob.size);
    expect(fetched?.blob.type).toBe('image/jpeg');
    expect(fetched?.thumbnailBlob).toBeInstanceOf(Blob);
    expect(fetched?.thumbnailBlob?.size).toBe(input.thumbnailBlob?.size);

    const listed = await store.listFrames();
    expect(listed).toHaveLength(1);
    expect(listed[0].blob).toBeInstanceOf(Blob);

    const updated = await store.updateFrameUploadState('webkit-blob-1', {
      uploadStatus: 'uploaded',
      remoteTakeId: 'take-wk-1',
    });
    expect(updated?.uploadStatus).toBe('uploaded');
    expect(updated?.blob).toBeInstanceOf(Blob);
  });
});
