import { describe, expect, it, vi } from 'vitest';
import { createNativeDeepLinkController } from './useNativeDeepLink';
import type { CadreDeepLinkBridge, NativeAppUrlOpenEvent } from '@/src/native/cadreDeepLinkBridge';

function makeMockBridge(opts?: { available?: boolean; launchUrl?: string | null }) {
  let listener: ((event: NativeAppUrlOpenEvent) => void) | null = null;
  const remove = vi.fn(async () => undefined);
  const consumeLaunchUrl = vi.fn(async () => ({ url: opts?.launchUrl ?? null }));
  const addAppUrlOpenListener = vi.fn(async (cb: (event: NativeAppUrlOpenEvent) => void) => {
    listener = cb;
    return { remove };
  });

  const bridge: CadreDeepLinkBridge = {
    isAvailable: () => opts?.available ?? true,
    consumeLaunchUrl,
    addAppUrlOpenListener,
  };

  return {
    bridge,
    remove,
    consumeLaunchUrl,
    addAppUrlOpenListener,
    emit: (url: string) => listener?.({ url }),
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('createNativeDeepLinkController', () => {
  it('pairs from cold-launch consumeLaunchUrl with cadre://connect#', async () => {
    const mock = makeMockBridge({
      launchUrl:
        'cadre://connect#endpoint=https://studio.example&token=studio_tok_123456&studio=Northlight&v=2',
    });
    const onPairSession = vi.fn();
    const controller = createNativeDeepLinkController({ bridge: mock.bridge, onPairSession });

    const stop = controller.start();
    await flushMicrotasks();

    expect(mock.consumeLaunchUrl).toHaveBeenCalledTimes(1);
    expect(onPairSession).toHaveBeenCalledTimes(1);
    expect(onPairSession.mock.calls[0]?.[0]).toMatchObject({
      endpoint: 'https://studio.example',
      token: 'studio_tok_123456',
      studioName: 'Northlight',
      protocolVersion: '2',
      syncMode: 'studio',
    });

    stop();
    await flushMicrotasks();
    expect(mock.remove).toHaveBeenCalledTimes(1);
  });

  it('pairs from warm-launch appUrlOpen event with https App Link /pair#', async () => {
    const mock = makeMockBridge({ launchUrl: null });
    const onPairSession = vi.fn();
    const controller = createNativeDeepLinkController({ bridge: mock.bridge, onPairSession });

    const stop = controller.start();
    await flushMicrotasks();
    expect(onPairSession).not.toHaveBeenCalled();

    mock.emit(
      'https://cadre.clarovi.io/pair#endpoint=https://studio.example&shootId=shoot_ready_01&token=bc2_up_1234567890'
    );
    expect(onPairSession).toHaveBeenCalledTimes(1);
    expect(onPairSession.mock.calls[0]?.[0]).toMatchObject({
      endpoint: 'https://studio.example',
      shootId: 'shoot_ready_01',
      token: 'bc2_up_1234567890',
      syncMode: 'single-shoot',
    });

    stop();
  });

  it('deduplicates identical URL emitted by both consumeLaunchUrl and appUrlOpen', async () => {
    const url =
      'cadre://connect#endpoint=https://studio.example&token=studio_tok_dedupe123&v=2';
    let clock = 1000;
    const mock = makeMockBridge({ launchUrl: url });
    const onPairSession = vi.fn();
    const controller = createNativeDeepLinkController({
      bridge: mock.bridge,
      onPairSession,
      now: () => clock,
      dedupeWindowMs: 3000,
    });

    const stop = controller.start();
    await flushMicrotasks();
    expect(onPairSession).toHaveBeenCalledTimes(1);

    clock += 500;
    mock.emit(url);
    expect(onPairSession).toHaveBeenCalledTimes(1);

    clock += 4000;
    mock.emit(url);
    expect(onPairSession).toHaveBeenCalledTimes(2);

    stop();
  });

  it('reports malformed supported links via onDeepLinkError and ignores unrelated URLs', async () => {
    const mock = makeMockBridge();
    const onPairSession = vi.fn();
    const onDeepLinkError = vi.fn();
    const controller = createNativeDeepLinkController({
      bridge: mock.bridge,
      onPairSession,
      onDeepLinkError,
    });

    const stop = controller.start();
    await flushMicrotasks();

    expect(controller.handleIncomingUrl('https://cadre.clarovi.io/')).toBe(false);
    expect(onDeepLinkError).not.toHaveBeenCalled();

    expect(controller.handleIncomingUrl('cadre://connect#endpoint=https://studio.example')).toBe(
      false
    );
    expect(onPairSession).not.toHaveBeenCalled();
    expect(onDeepLinkError).toHaveBeenCalledTimes(1);

    stop();
  });
});
