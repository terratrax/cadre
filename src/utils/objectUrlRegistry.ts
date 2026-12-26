export type ObjectUrlSlot = 'thumb' | 'full';

export interface ObjectUrlApi {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
}

export interface ObjectUrlRegistry {
  getOrCreateUrl: (frameId: string, slot: ObjectUrlSlot, blob: Blob) => string;
  getFrameUrls: (
    frameId: string,
    fullBlob: Blob,
    thumbnailBlob?: Blob
  ) => { dataUrl: string; thumbnailUrl?: string };
  revokeForFrame: (frameId: string) => void;
  revokeAll: () => void;
  size: () => number;
  getUrlIfPresent: (frameId: string, slot: ObjectUrlSlot) => string | undefined;
}

interface TrackedObjectUrlEntry {
  blob: Blob;
  url: string;
}

function resolveDefaultUrlApi(): ObjectUrlApi {
  const urlGlobal = typeof globalThis !== 'undefined' ? globalThis.URL : undefined;
  return {
    createObjectURL: (blob: Blob): string => {
      if (urlGlobal && typeof urlGlobal.createObjectURL === 'function') {
        return urlGlobal.createObjectURL(blob);
      }
      return '';
    },
    revokeObjectURL: (url: string): void => {
      if (url && urlGlobal && typeof urlGlobal.revokeObjectURL === 'function') {
        urlGlobal.revokeObjectURL(url);
      }
    },
  };
}

function makeRegistryKey(frameId: string, slot: ObjectUrlSlot): string {
  return `${frameId}:${slot}`;
}

export function createObjectUrlRegistry(urlApi?: Partial<ObjectUrlApi>): ObjectUrlRegistry {
  const defaults = resolveDefaultUrlApi();
  const api: ObjectUrlApi = {
    createObjectURL: urlApi?.createObjectURL ?? defaults.createObjectURL,
    revokeObjectURL: urlApi?.revokeObjectURL ?? defaults.revokeObjectURL,
  };

  const entries = new Map<string, TrackedObjectUrlEntry>();

  function safeRevoke(url: string): void {
    if (!url) return;
    try {
      api.revokeObjectURL(url);
    } catch {
      // Ignore revocation failures on stale/already-revoked URLs
    }
  }

  function getOrCreateUrl(frameId: string, slot: ObjectUrlSlot, blob: Blob): string {
    const key = makeRegistryKey(frameId, slot);
    const existing = entries.get(key);
    if (existing) {
      if (existing.blob === blob) {
        return existing.url;
      }
      safeRevoke(existing.url);
      entries.delete(key);
    }

    const nextUrl = api.createObjectURL(blob);
    if (nextUrl) {
      entries.set(key, { blob, url: nextUrl });
    }
    return nextUrl;
  }

  function getFrameUrls(
    frameId: string,
    fullBlob: Blob,
    thumbnailBlob?: Blob
  ): { dataUrl: string; thumbnailUrl?: string } {
    const dataUrl = getOrCreateUrl(frameId, 'full', fullBlob);
    if (thumbnailBlob) {
      const thumbnailUrl = getOrCreateUrl(frameId, 'thumb', thumbnailBlob);
      return { dataUrl, thumbnailUrl: thumbnailUrl || undefined };
    }
    // If a thumbnail blob is no longer supplied, clean up any stale thumb URL
    const staleThumbKey = makeRegistryKey(frameId, 'thumb');
    const staleThumb = entries.get(staleThumbKey);
    if (staleThumb) {
      safeRevoke(staleThumb.url);
      entries.delete(staleThumbKey);
    }
    return { dataUrl };
  }

  function revokeForFrame(frameId: string): void {
    const thumbKey = makeRegistryKey(frameId, 'thumb');
    const fullKey = makeRegistryKey(frameId, 'full');

    const thumb = entries.get(thumbKey);
    if (thumb) {
      safeRevoke(thumb.url);
      entries.delete(thumbKey);
    }

    const full = entries.get(fullKey);
    if (full) {
      safeRevoke(full.url);
      entries.delete(fullKey);
    }
  }

  function revokeAll(): void {
    for (const entry of entries.values()) {
      safeRevoke(entry.url);
    }
    entries.clear();
  }

  function size(): number {
    return entries.size;
  }

  function getUrlIfPresent(frameId: string, slot: ObjectUrlSlot): string | undefined {
    return entries.get(makeRegistryKey(frameId, slot))?.url;
  }

  return {
    getOrCreateUrl,
    getFrameUrls,
    revokeForFrame,
    revokeAll,
    size,
    getUrlIfPresent,
  };
}

export const defaultObjectUrlRegistry = createObjectUrlRegistry();
