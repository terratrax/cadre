import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _android as android, type AndroidDevice, expect, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const DEFAULT_SDK = path.join(os.homedir(), 'Android/Sdk');
const RUN_EMULATOR_SCRIPT = path.join(REPO_ROOT, 'scripts/android-kvm/run-android-emulator.sh');
export const UAT_RESULTS_ROOT = path.join(REPO_ROOT, 'uat-artifacts/android-uat');
export const UAT_ROUND2_RESULTS_ROOT = path.join(REPO_ROOT, 'uat-artifacts/android-uat-round2');

export const ANDROID_UAT_PERMISSIONS = [
  'camera',
  'screen-wake-lock',
  'accelerometer',
  'gyroscope',
  'magnetometer',
];

export interface SpokenCueEntry {
  id: number;
  text: string;
  rate: number;
  pitch: number;
  atMs: number;
  endedAtMs: number | null;
  cancelledBeforeEnd: boolean;
}

export interface DetailedStoredFrame {
  id: string;
  shootId: string;
  manifestId: string;
  pairedRemoteShootId: string | null;
  shotId: string;
  shotTitle: string;
  shotIndex: number;
  poseGroupKey: string;
  takeIndex: number;
  uploadStatus: string;
  remoteTakeId: string | null;
  burstGroupId: string | null;
  burstIndex: number | null;
  burstTotal: number | null;
  lensMode: string | null;
  sharpnessScore: number | null;
  softFocusWarning: boolean;
  width: number;
  height: number;
  megapixels: number;
  byteSize: number;
  captureSource: string;
  postureScore: number;
  expressionScore: number;
  expressionName: string;
  capturedAt: number;
  blobSize: number;
}

export interface EmulatorSession {
  device: AndroidDevice;
  serial: string;
  bootStartEpochMs: number;
  rearClip: string;
  frontClip: string;
}

export function resolveAdbBin(): string {
  const sdk = process.env.ANDROID_HOME || DEFAULT_SDK;
  const candidate = path.join(sdk, 'platform-tools/adb');
  return fs.existsSync(candidate) ? candidate : 'adb';
}

export function adbExec(serial: string, args: string[]): string {
  return execFileSync(resolveAdbBin(), ['-s', serial, ...args], {
    encoding: 'utf8',
    timeout: 25_000,
  });
}

export function bootAndroidEmulator(rearClip: string, frontClip: string): EmulatorSession {
  if (process.env.CADRE_KVM_CAMERA_MODE === 'webcam') {
    throw new Error(
      'Forbidden CADRE_KVM_CAMERA_MODE=webcam: /dev/video10 must never be disturbed. Use videofile mode.'
    );
  }
  if (!fs.existsSync(rearClip) || !fs.existsSync(frontClip)) {
    throw new Error(`Missing UAT video clip(s): rear=${rearClip} front=${frontClip}`);
  }

  const bootStartEpochMs = Date.now();
  execFileSync('bash', [RUN_EMULATOR_SCRIPT, 'start', rearClip, frontClip], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CADRE_KVM_CAMERA_MODE: 'videofile',
    },
    stdio: 'inherit',
    timeout: 210_000,
  });

  return {
    device: null as unknown as AndroidDevice,
    serial: `emulator-${process.env.CADRE_KVM_PORT || '5554'}`,
    bootStartEpochMs,
    rearClip,
    frontClip,
  };
}

export async function connectBootedEmulator(
  rearClip: string,
  frontClip: string
): Promise<EmulatorSession> {
  const session = bootAndroidEmulator(rearClip, frontClip);
  const devices = await android.devices();
  if (devices.length === 0) {
    throw new Error('Emulator booted via script, but Playwright android.devices() returned empty.');
  }
  const device = devices[0];
  const serial = device.serial();
  adbExec(serial, ['reverse', 'tcp:5173', 'tcp:5173']);
  adbExec(serial, ['shell', 'pm', 'grant', 'com.android.chrome', 'android.permission.CAMERA']);
  return {
    ...session,
    device,
    serial,
  };
}

export function stopAndroidEmulator(): void {
  execFileSync('bash', [RUN_EMULATOR_SCRIPT, 'stop'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    timeout: 60_000,
  });
}

export function elapsedSinceBootSec(bootStartEpochMs: number): number {
  return Math.round(((Date.now() - bootStartEpochMs) / 1000) * 10) / 10;
}

export async function launchAndroidChromePage(device: AndroidDevice) {
  const context = await device.launchBrowser({
    pkg: 'com.android.chrome',
    args: ['--use-fake-ui-for-media-stream'],
  });
  await context.grantPermissions(ANDROID_UAT_PERMISSIONS, { origin: 'http://localhost:5173' });
  const page = await context.newPage();
  await installSpeechSynthesisSpy(page);
  return { context, page };
}

export async function installSpeechSynthesisSpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const spoken: Array<{
      id: number;
      text: string;
      rate: number;
      pitch: number;
      atMs: number;
      endedAtMs: number | null;
      cancelledBeforeEnd: boolean;
    }> = [];
    let nextId = 1;
    let activeEntry: (typeof spoken)[number] | null = null;
    let activeTimer: number | null = null;

    class SpySpeechSynthesisUtterance {
      text: string;
      rate = 1;
      pitch = 1;
      volume = 1;
      lang = 'en-US';
      onend: ((ev?: unknown) => void) | null = null;
      onerror: ((ev?: unknown) => void) | null = null;
      constructor(text = '') {
        this.text = String(text);
      }
    }

    const spySynth = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ name: 'Cadre Android UAT Voice', lang: 'en-US' }],
      cancel: () => {
        if (activeTimer !== null) {
          window.clearTimeout(activeTimer);
          activeTimer = null;
        }
        if (activeEntry && activeEntry.endedAtMs === null) {
          activeEntry.cancelledBeforeEnd = true;
        }
        activeEntry = null;
        spySynth.speaking = false;
        spySynth.pending = false;
      },
      pause: () => {},
      resume: () => {},
      speak: (utterance: {
        text?: string;
        rate?: number;
        pitch?: number;
        onend?: ((ev?: unknown) => void) | null;
      }) => {
        const text = String(utterance?.text ?? '').trim();
        let entry: (typeof spoken)[number] | null = null;
        if (text) {
          entry = {
            id: nextId++,
            text,
            rate: Number(utterance?.rate ?? 1),
            pitch: Number(utterance?.pitch ?? 1),
            atMs: Date.now(),
            endedAtMs: null,
            cancelledBeforeEnd: false,
          };
          spoken.push(entry);
          activeEntry = entry;
          spySynth.speaking = true;
        }
        const capturedEntry = entry;
        activeTimer = window.setTimeout(() => {
          activeTimer = null;
          if (capturedEntry) {
            capturedEntry.endedAtMs = Date.now();
          }
          if (activeEntry === capturedEntry) {
            activeEntry = null;
            spySynth.speaking = false;
          }
          utterance?.onend?.();
        }, 15);
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };

    try {
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        writable: true,
        value: SpySpeechSynthesisUtterance,
      });
    } catch {
      // Ignore non-configurable window.SpeechSynthesisUtterance
    }

    try {
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: spySynth,
      });
    } catch {
      if (window.speechSynthesis) {
        window.speechSynthesis.speak = spySynth.speak as unknown as typeof window.speechSynthesis.speak;
        window.speechSynthesis.cancel = spySynth.cancel;
      }
    }

    (window as unknown as { __cadreSpokenCues?: typeof spoken }).__cadreSpokenCues = spoken;
    window.addEventListener('cadre:spoken-cue', (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string; rate?: number; source?: string }>).detail;
      if (detail?.source !== 'studio-audio') return;
      const text = String(detail?.text ?? '').trim();
      if (text) {
        const now = Date.now();
        spoken.push({
          id: nextId++,
          text,
          rate: Number(detail?.rate ?? 0.96),
          pitch: 1,
          atMs: now,
          endedAtMs: now,
          cancelledBeforeEnd: false,
        });
      }
    });
  });
}

export async function getSpokenCues(page: Page): Promise<SpokenCueEntry[]> {
  return page.evaluate(
    () =>
      ((window as unknown as { __cadreSpokenCues?: SpokenCueEntry[] }).__cadreSpokenCues ?? []).slice()
  );
}

export async function clearSpokenCues(page: Page): Promise<void> {
  await page.evaluate(() => {
    const arr = (window as unknown as { __cadreSpokenCues?: SpokenCueEntry[] }).__cadreSpokenCues;
    if (arr) arr.length = 0;
  });
}

export async function resetAndroidOriginState(
  page: Page,
  opts?: { clearServiceWorkers?: boolean }
): Promise<void> {
  await page.goto('http://localhost:5173/manifest.webmanifest');
  const clearSw = Boolean(opts?.clearServiceWorkers);
  await page.evaluate(
    async ({ clearServiceWorkers }) => {
      if (clearServiceWorkers) {
        try {
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
          }
        } catch {
          // Ignore SW unregister errors
        }
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(
              keys.filter((k) => k.startsWith('cadre-')).map((k) => caches.delete(k))
            );
          }
        } catch {
          // Ignore CacheStorage errors
        }
      }

      await new Promise<void>((resolve) => {
        const cleanup = () => {
          try {
            localStorage.clear();
          } catch {
            // Ignore storage errors
          }
          const req = indexedDB.open('cadre_studio_db', 1);
          req.onerror = () => resolve();
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('frames')) {
              db.close();
              resolve();
              return;
            }
            const tx = db.transaction('frames', 'readwrite');
            tx.objectStore('frames').clear();
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => {
              db.close();
              resolve();
            };
          };
        };
        cleanup();
      });
    },
    { clearServiceWorkers: clearSw }
  );
}

export function appendUniqueSpokenCues(
  target: SpokenCueEntry[],
  incoming: readonly SpokenCueEntry[]
): void {
  const seen = new Set(target.map((c) => `${c.atMs}:${c.id}:${c.text}`));
  for (const cue of incoming) {
    const key = `${cue.atMs}:${cue.id}:${cue.text}`;
    if (!seen.has(key)) {
      seen.add(key);
      target.push(cue);
    }
  }
}

export function appendUniqueFrames(
  target: DetailedStoredFrame[],
  incoming: readonly DetailedStoredFrame[]
): void {
  const seen = new Set(target.map((f) => `${f.id}:${f.capturedAt}:${f.takeIndex}`));
  for (const frame of incoming) {
    const key = `${frame.id}:${frame.capturedAt}:${frame.takeIndex}`;
    if (!seen.has(key)) {
      seen.add(key);
      target.push(frame);
    }
  }
}

export async function seedIndexedDbFrames(
  page: Page,
  opts: {
    shootId: string;
    shotId: string;
    poseGroupKey: string;
    shotTitle?: string;
    shotIndex?: number;
    count: number;
  }
): Promise<void> {
  await page.evaluate(
    async ({ shootId, shotId, poseGroupKey, shotTitle, shotIndex, count }) => {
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
              id: `uat-seed-${shootId}-${poseGroupKey}-${i}`,
              shootId,
              manifestId: shootId,
              pairedRemoteShootId: null,
              shotId,
              shotTitle: shotTitle ?? shotId,
              shotIndex: shotIndex ?? 0,
              poseGroupKey,
              takeIndex: i,
              idempotencyKey: `${shootId}:${poseGroupKey}:take-${String(i).padStart(2, '0')}`,
              uploadStatus: 'pending',
              aspectRatio: '2:3',
              width: 480,
              height: 640,
              megapixels: 0.31,
              byteSize: tinyBlob.size,
              mimeType: 'image/jpeg',
              captureSource: 'image-capture',
              lensMode: '1x',
              postureScore: 90,
              expressionScore: 90,
              expressionName: 'Serene Tilt',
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

export async function readDetailedIndexedDbFrames(page: Page): Promise<DetailedStoredFrame[]> {
  return page.evaluate(
    () =>
      new Promise<DetailedStoredFrame[]>((resolve, reject) => {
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
          const getAll = tx.objectStore('frames').getAll();
          getAll.onerror = () => {
            db.close();
            reject(getAll.error ?? new Error('Failed to read frames'));
          };
          getAll.onsuccess = () => {
            const rows = (getAll.result || []) as Array<Record<string, unknown>>;
            db.close();
            resolve(
              rows.map((row) => {
                const rawBlob = row.blob as
                  | Blob
                  | { __cadreBinaryBlob?: boolean; buffer?: ArrayBuffer }
                  | undefined;
                const blobSize =
                  rawBlob && typeof (rawBlob as Blob).size === 'number'
                    ? (rawBlob as Blob).size
                    : rawBlob && (rawBlob as { __cadreBinaryBlob?: boolean }).__cadreBinaryBlob
                      ? ((rawBlob as { buffer?: ArrayBuffer }).buffer?.byteLength ?? 0)
                      : 0;
                return {
                  id: String(row.id ?? ''),
                  shootId: String(row.shootId ?? ''),
                  manifestId: String(row.manifestId ?? ''),
                  pairedRemoteShootId:
                    typeof row.pairedRemoteShootId === 'string' ? row.pairedRemoteShootId : null,
                  shotId: String(row.shotId ?? ''),
                  shotTitle: String(row.shotTitle ?? ''),
                  shotIndex: Number(row.shotIndex ?? 0),
                  poseGroupKey: String(row.poseGroupKey ?? ''),
                  takeIndex: Number(row.takeIndex ?? 0),
                  uploadStatus: String(row.uploadStatus ?? 'pending'),
                  remoteTakeId:
                    typeof row.remoteTakeId === 'string' ? row.remoteTakeId : null,
                  burstGroupId:
                    typeof row.burstGroupId === 'string' ? row.burstGroupId : null,
                  burstIndex:
                    typeof row.burstIndex === 'number' ? row.burstIndex : null,
                  burstTotal:
                    typeof row.burstTotal === 'number' ? row.burstTotal : null,
                  lensMode: typeof row.lensMode === 'string' ? row.lensMode : null,
                  sharpnessScore:
                    typeof row.sharpnessScore === 'number' ? row.sharpnessScore : null,
                  softFocusWarning: Boolean(row.softFocusWarning),
                  width: Number(row.width ?? 0),
                  height: Number(row.height ?? 0),
                  megapixels: Number(row.megapixels ?? 0),
                  byteSize: Number(row.byteSize ?? 0),
                  captureSource: String(row.captureSource ?? ''),
                  postureScore: Number(row.postureScore ?? 0),
                  expressionScore: Number(row.expressionScore ?? 0),
                  expressionName: String(row.expressionName ?? ''),
                  capturedAt: Number(row.capturedAt ?? 0),
                  blobSize,
                };
              })
            );
          };
        };
      })
  );
}

export async function waitForAndroidCameraAndTracker(page: Page): Promise<{
  videoWidth: number;
  videoHeight: number;
  readyState: number;
}> {
  let latest = { videoWidth: 0, videoHeight: 0, readyState: 0 };
  await expect
    .poll(
      async () => {
        latest = await page.evaluate(() => {
          const video = document.querySelector('video');
          return video
            ? {
                readyState: video.readyState,
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
              }
            : { readyState: 0, videoWidth: 0, videoHeight: 0 };
        });
        return latest.readyState >= 2 && latest.videoWidth > 0 && latest.videoHeight > 0;
      },
      { timeout: 35_000 }
    )
    .toBe(true);

  await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 45_000 });
  return latest;
}

export async function readDebugHudText(page: Page): Promise<string> {
  const raw = (await page.getByTestId('live-debug-hud').textContent().catch(() => '')) ?? '';
  return raw.replace(/\s+/g, ' ').trim();
}

export function startEmulatorTiltStream(
  serial: string,
  initialPitchDeg = 90,
  opts?: { exact?: boolean }
): {
  setPitchDeg: (pitchDeg: number) => void;
  setExactPitchDeg: (pitchDeg: number) => void;
  stop: () => void;
} {
  const portMatch = serial.match(/emulator-(\d+)/);
  const port = portMatch ? Number(portMatch[1]) : 5554;
  const tokenPath = path.join(os.homedir(), '.emulator_console_auth_token');
  const authToken = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8').trim() : '';

  const socket = net.createConnection({ host: '127.0.0.1', port });
  let ready = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let step = 0;
  let currentPitchDeg = initialPitchDeg;
  let exactMode = Boolean(opts?.exact);

  const sendSample = () => {
    if (!ready || socket.destroyed) return;
    step += 1;
    const jitter = exactMode ? 0 : step % 2 === 0 ? -0.5 : 0.5;
    const pitch = currentPitchDeg + jitter;
    const tiltRad = ((pitch - 90) * Math.PI) / 180;
    const ay = (9.81 * Math.cos(tiltRad)).toFixed(2);
    const az = (-9.81 * Math.sin(tiltRad)).toFixed(2);
    socket.write(`sensor set orientation 0:${pitch}:0\nsensor set acceleration 0:${ay}:${az}\n`);
  };

  socket.on('connect', () => {
    if (authToken) {
      socket.write(`auth ${authToken}\n`);
    }
    ready = true;
    sendSample();
    timer = setInterval(sendSample, 45);
  });

  socket.on('error', () => {
    // Ignore socket errors during teardown
  });

  return {
    setPitchDeg: (pitchDeg: number) => {
      exactMode = Boolean(opts?.exact);
      currentPitchDeg = pitchDeg;
      sendSample();
    },
    setExactPitchDeg: (pitchDeg: number) => {
      exactMode = true;
      currentPitchDeg = pitchDeg;
      sendSample();
    },
    stop: () => {
      ready = false;
      if (timer) clearInterval(timer);
      if (!socket.destroyed) {
        try {
          socket.write('sensor set orientation 0:90:0\nsensor set acceleration 0:9.81:0\n');
        } catch {
          // Ignore write errors during teardown
        }
        socket.end();
      }
    },
  };
}

export function setEmulatorRotation(serial: string, rotation: 0 | 1): void {
  adbExec(serial, ['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0']);
  adbExec(serial, ['shell', 'settings', 'put', 'system', 'user_rotation', String(rotation)]);
}

export async function backgroundAndResumeChrome(
  serial: string,
  pauseMs = 4000
): Promise<void> {
  adbExec(serial, ['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
  await new Promise((resolve) => setTimeout(resolve, pauseMs));
  adbExec(serial, [
    'shell',
    'am',
    'start',
    '-n',
    'com.android.chrome/com.google.android.apps.chrome.Main',
  ]);
}

export function setupAdbReverse(serial: string, port: number): void {
  adbExec(serial, ['reverse', `tcp:${port}`, `tcp:${port}`]);
}

export function removeAdbReverse(serial: string, port: number): void {
  try {
    adbExec(serial, ['reverse', '--remove', `tcp:${port}`]);
  } catch {
    // Ignore reverse cleanup failure on disconnected emulator
  }
}

export interface EphemeralBc2ServerHandle {
  port: number;
  url: string;
  shootId: string;
  token: string;
  getState: () => {
    revoked: boolean;
    manifestRequests: number;
    uploadedTakes: Array<{
      takeId: string;
      poseGroupKey: string;
      takeIndex: number;
      lookId: string | null;
      captureMeta: Record<string, unknown> | null;
      idempotencyKey: string;
      byteLength: number;
      isJpeg: boolean;
    }>;
    submittedPayload: { curationMode?: string; selectedTakeIds?: string[] } | null;
  };
  close: () => Promise<void>;
}

export async function startEphemeralBc2Server(opts?: {
  allowedOrigin?: string;
  shootId?: string;
  token?: string;
}): Promise<EphemeralBc2ServerHandle> {
  const allowedOrigin = opts?.allowedOrigin ?? 'http://localhost:5173';
  const shootId = opts?.shootId ?? 'bc2-r2-uat-shoot-01';
  const token = opts?.token ?? 'bc2_up_r2_uat_ephemeral_token_987654';

  let revoked = false;
  let manifestRequests = 0;
  let nextTakeSeq = 1;
  const uploadedTakes: Array<{
    takeId: string;
    poseGroupKey: string;
    takeIndex: number;
    lookId: string | null;
    captureMeta: Record<string, unknown> | null;
    idempotencyKey: string;
    byteLength: number;
    isJpeg: boolean;
  }> = [];
  const takesByIdemKey = new Map<string, (typeof uploadedTakes)[number]>();
  let submittedPayload: { curationMode?: string; selectedTakeIds?: string[] } | null = null;

  const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': allowedOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'Authorization, X-BC2-Upload-Protocol, Idempotency-Key, Content-Type',
      'Access-Control-Max-Age': '600',
    });
    res.end(payload);
  };

  const readBodyBuffer = (req: http.IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': allowedOrigin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers':
          'Authorization, X-BC2-Upload-Protocol, Idempotency-Key, Content-Type',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const authHeader = String(req.headers.authorization ?? '');
    const protoHeader = String(req.headers['x-bc2-upload-protocol'] ?? '');
    if (revoked || authHeader !== `Bearer ${token}`) {
      sendJson(res, 401, {
        code: 'UNAUTHORIZED',
        message: revoked ? 'Upload token has been revoked after submit.' : 'Invalid bearer token.',
      });
      return;
    }
    if (protoHeader !== '1') {
      sendJson(res, 400, {
        code: 'BAD_PROTOCOL',
        message: `Expected X-BC2-Upload-Protocol: 1, got "${protoHeader}"`,
      });
      return;
    }

    const manifestPath = `/api/v1/shoots/${encodeURIComponent(shootId)}/manifest`;
    const takesPath = `/api/v1/shoots/${encodeURIComponent(shootId)}/takes`;
    const submitPath = `/api/v1/shoots/${encodeURIComponent(shootId)}/submit`;

    if (req.method === 'GET' && reqUrl.pathname === manifestPath) {
      manifestRequests += 1;
      sendJson(res, 200, {
        shootId,
        manifest: {
          schemaVersion: 1,
          shootId,
          globalFacePreference: 'mix',
          estimatedMinutes: 10,
          scenes: [
            {
              sceneId: 'scene-window',
              sceneIndex: 0,
              name: 'Soft Window Light',
              lightFamily: 'window',
              lookIds: ['cat-bc2-window-hero', 'cat-bc2-back-silhouette'],
            },
          ],
          shots: [
            {
              shotIndex: 0,
              lookId: 'cat-bc2-window-hero',
              title: 'BC2 Window Hero',
              sceneId: 'scene-window',
              aspect: '3:4',
              gaze: 'direct_camera',
              faceless: false,
              framingGuide: {
                asShotCue: 'Meet the lens calmly with relaxed shoulders toward the window.',
                cameraCue: 'Waist height (1.15m)',
                heroTargetRef: '/samples/pose_window_editorial_1797079397767.jpg',
              },
            },
            {
              shotIndex: 1,
              lookId: 'cat-bc2-back-silhouette',
              title: 'BC2 Back Silhouette',
              sceneId: 'scene-window',
              aspect: '3:4',
              gaze: 'face_hidden',
              facelessMode: 'native_faceless',
              faceless: true,
              framingGuide: {
                asShotCue: 'Turn your back toward the lens and soften your right shoulder.',
                cameraCue: 'Shoulder height (1.42m)',
                heroTargetRef: '/samples/pose_over_shoulder_1797079398646.jpg',
              },
              retouchDirectives: {
                enforceFacelessCrop: true,
              },
            },
          ],
        },
      });
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === takesPath) {
      const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
      if (!idempotencyKey) {
        sendJson(res, 400, { code: 'MISSING_IDEMPOTENCY_KEY', message: 'Idempotency-Key required' });
        return;
      }
      const existing = takesByIdemKey.get(idempotencyKey);
      if (existing) {
        sendJson(res, 201, {
          takeId: existing.takeId,
          poseId: existing.poseGroupKey,
          poseGroupKey: existing.poseGroupKey,
          takeIndex: existing.takeIndex,
          width: 960,
          height: 1280,
          strippedMetadataSummary: { exifStripped: true },
          idempotentReplay: true,
        });
        return;
      }

      const bodyBuf = await readBodyBuffer(req);
      const headers = new Headers();
      if (req.headers['content-type']) {
        headers.set('content-type', String(req.headers['content-type']));
      }
      const parsedReq = new Request('http://127.0.0.1/takes', {
        method: 'POST',
        headers,
        body: new Uint8Array(bodyBuf),
      });
      const form = await parsedReq.formData();
      const file = form.get('file');
      const poseGroupKey = String(form.get('poseGroupKey') ?? '');
      const takeIndex = Number(form.get('takeIndex') ?? 0);
      const lookIdRaw = form.get('lookId');
      const captureMetaRaw = form.get('captureMeta');

      if (!(file instanceof Blob) || file.size === 0 || !poseGroupKey || !Number.isInteger(takeIndex)) {
        sendJson(res, 400, { code: 'INVALID_TAKE', message: 'Missing valid multipart take fields' });
        return;
      }

      const fileBytes = Buffer.from(await file.arrayBuffer());
      const isJpeg = fileBytes.length >= 2 && fileBytes[0] === 0xff && fileBytes[1] === 0xd8;
      if (!isJpeg) {
        sendJson(res, 400, { code: 'INVALID_JPEG', message: 'Uploaded file is not a JPEG' });
        return;
      }

      let captureMeta: Record<string, unknown> | null = null;
      if (typeof captureMetaRaw === 'string' && captureMetaRaw.trim()) {
        try {
          captureMeta = JSON.parse(captureMetaRaw) as Record<string, unknown>;
        } catch {
          captureMeta = null;
        }
      }

      const takeId = `bc2_take_${nextTakeSeq++}`;
      const record = {
        takeId,
        poseGroupKey,
        takeIndex,
        lookId: typeof lookIdRaw === 'string' ? lookIdRaw : null,
        captureMeta,
        idempotencyKey,
        byteLength: fileBytes.length,
        isJpeg,
      };
      uploadedTakes.push(record);
      takesByIdemKey.set(idempotencyKey, record);

      sendJson(res, 201, {
        takeId,
        poseId: poseGroupKey,
        poseGroupKey,
        takeIndex,
        width: 960,
        height: 1280,
        strippedMetadataSummary: { exifStripped: true },
        idempotentReplay: false,
      });
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === submitPath) {
      const bodyBuf = await readBodyBuffer(req);
      let parsed: { curationMode?: string; selectedTakeIds?: string[] } = {};
      try {
        parsed = JSON.parse(bodyBuf.toString('utf8')) as {
          curationMode?: string;
          selectedTakeIds?: string[];
        };
      } catch {
        sendJson(res, 400, { code: 'INVALID_JSON', message: 'Malformed submit JSON' });
        return;
      }
      const selected = Array.isArray(parsed.selectedTakeIds) ? parsed.selectedTakeIds : [];
      if (selected.length === 0) {
        sendJson(res, 400, { code: 'NO_TAKES', message: 'selectedTakeIds must be non-empty' });
        return;
      }
      submittedPayload = parsed;
      revoked = true;
      sendJson(res, 200, { shootId, status: 'curating' });
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', message: `Unhandled BC2 path ${reqUrl.pathname}` });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    url: `http://localhost:${port}`,
    shootId,
    token,
    getState: () => ({
      revoked,
      manifestRequests,
      uploadedTakes: uploadedTakes.slice(),
      submittedPayload,
    }),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

export interface DomLayoutAuditResult {
  viewport: { width: number; height: number };
  undersizedButtons: Array<{
    label: string;
    width: number;
    height: number;
    x: number;
    y: number;
  }>;
  overlaps: Array<{
    a: string;
    b: string;
    overlapAreaPx: number;
    aRect: { x: number; y: number; w: number; h: number };
    bRect: { x: number; y: number; w: number; h: number };
  }>;
  regions: Array<{ name: string; x: number; y: number; w: number; h: number }>;
}

export async function auditDomLayoutAndTouchTargets(page: Page): Promise<DomLayoutAuditResult> {
  return page.evaluate(() => {
    const isVisible = (el: Element): boolean => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };

    const undersizedButtons: Array<{
      label: string;
      width: number;
      height: number;
      x: number;
      y: number;
    }> = [];

    for (const btn of Array.from(document.querySelectorAll('button'))) {
      if (!isVisible(btn)) continue;
      const r = btn.getBoundingClientRect();
      // Ignore buttons scrolled completely out of viewport
      if (r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) {
        continue;
      }
      if (Math.round(r.width) < 44 || Math.round(r.height) < 44) {
        const label =
          btn.getAttribute('aria-label') ||
          btn.textContent?.replace(/\s+/g, ' ').trim().slice(0, 60) ||
          'unnamed-button';
        undersizedButtons.push({
          label,
          width: Math.round(r.width),
          height: Math.round(r.height),
          x: Math.round(r.left),
          y: Math.round(r.top),
        });
      }
    }

    const candidates: Array<{ name: string; el: Element | null }> = [
      { name: 'header', el: document.querySelector('header') },
      {
        name: 'reference-pip',
        el: document.querySelector('button[aria-label="Inspect target pose and lighting setup"]'),
      },
      { name: 'debug-hud', el: document.querySelector('[data-testid="live-debug-hud"]') },
      { name: 'cue-bar', el: document.querySelector('[data-testid="cue-bar"]') },
      { name: 'footer', el: document.querySelector('footer') },
    ];

    const burstEl = document.querySelector('[data-testid="burst-banner"]');
    if (burstEl) {
      const text = burstEl.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      candidates.push({ name: `burst-banner(${text.slice(0, 28)})`, el: burstEl });
    }
    const toastEl = document.querySelector('[data-testid="toast-banner"]');
    if (toastEl) {
      const text = toastEl.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      candidates.push({ name: `toast(${text.slice(0, 28)})`, el: toastEl });
    }
    for (const pillEl of Array.from(document.querySelectorAll('[data-testid="status-pill"]'))) {
      const text = pillEl.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      if (text) {
        candidates.push({ name: `status-pill(${text.slice(0, 28)})`, el: pillEl });
      }
    }

    // Fallback class-based detection for any legacy builds without data-testids
    for (const el of Array.from(document.querySelectorAll('main div'))) {
      const cls = el.className;
      if (typeof cls !== 'string') continue;
      const text = el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      if (cls.includes('bottom-0') && cls.includes('z-20') && text) {
        candidates.push({ name: 'cue-bar', el });
      } else if (cls.includes('top-16') && cls.includes('right-4') && text) {
        candidates.push({ name: `status-pill(${text.slice(0, 28)})`, el });
      } else if (cls.includes('top-20') && cls.includes('z-30') && text) {
        candidates.push({ name: `burst-banner(${text.slice(0, 28)})`, el });
      } else if (cls.includes('bottom-24') && cls.includes('z-30') && text) {
        candidates.push({ name: `toast(${text.slice(0, 28)})`, el });
      }
    }

    const regions: Array<{ name: string; x: number; y: number; w: number; h: number }> = [];
    const seenEls = new Set<Element>();
    for (const item of candidates) {
      if (!item.el || seenEls.has(item.el) || !isVisible(item.el)) continue;
      seenEls.add(item.el);
      const r = item.el.getBoundingClientRect();
      regions.push({
        name: item.name,
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
    }

    const overlaps: DomLayoutAuditResult['overlaps'] = [];
    for (let i = 0; i < regions.length; i += 1) {
      for (let j = i + 1; j < regions.length; j += 1) {
        const a = regions[i]!;
        const b = regions[j]!;
        // Header intentionally sits with a gradient scrim above the stage top, and cue-bar sits at bottom of main above footer.
        // Skip header<->cue-bar only if they don't collide; we report all geometric intersections > 4px^2!
        const xOverlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const yOverlap = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        const area = xOverlap * yOverlap;
        if (area > 4) {
          overlaps.push({
            a: a.name,
            b: b.name,
            overlapAreaPx: area,
            aRect: { x: a.x, y: a.y, w: a.w, h: a.h },
            bRect: { x: b.x, y: b.y, w: b.w, h: b.h },
          });
        }
      }
    }

    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      undersizedButtons,
      overlaps,
      regions,
    };
  });
}

export async function saveUatScreenshot(
  page: Page,
  personaSlug: string,
  stepName: string,
  resultsRoot = UAT_RESULTS_ROOT
): Promise<string> {
  const dir = path.join(resultsRoot, personaSlug);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${stepName}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  return path.relative(REPO_ROOT, filePath);
}

export interface UatSessionReport {
  persona: string;
  packId: string;
  bootStartEpochMs: number;
  elapsedSec: number;
  screenshots: string[];
  spokenCues: SpokenCueEntry[];
  hudTimeline: Array<{ atSec: number; hud: string; header?: string }>;
  frames: DetailedStoredFrame[];
  findings: Array<{ id: string; status: 'pass' | 'bug' | 'info'; summary: string; evidence?: string }>;
}

export function saveUatReport(
  personaSlug: string,
  reportName: string,
  report: UatSessionReport,
  resultsRoot = UAT_RESULTS_ROOT
): { jsonPath: string; mdPath: string } {
  const dir = path.join(resultsRoot, personaSlug);
  fs.mkdirSync(dir, { recursive: true });

  const jsonPath = path.join(dir, `${reportName}.json`);
  const mdPath = path.join(dir, `${reportName}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  const lines: string[] = [
    `# UAT Report · ${report.persona} (${report.packId})`,
    '',
    `- Elapsed: ${report.elapsedSec}s`,
    `- Captured frames: ${report.frames.length}`,
    `- Spoken cues recorded: ${report.spokenCues.length}`,
    '',
    '## Findings',
    ...report.findings.map(
      (f) => `- **[${f.status.toUpperCase()}] ${f.id}**: ${f.summary}${f.evidence ? ` (${f.evidence})` : ''}`
    ),
    '',
    '## Spoken Cues Transcript',
    ...report.spokenCues.map(
      (c) =>
        `- \`+${((c.atMs - report.bootStartEpochMs) / 1000).toFixed(1)}s\` (rate=${c.rate}, cancelled=${c.cancelledBeforeEnd}): "${c.text}"`
    ),
    '',
    '## Captured Frames',
    ...report.frames.map(
      (f) =>
        `- \`${f.shootId}\` / \`${f.shotId}\` (take #${f.takeIndex}): pose=${f.postureScore}%, expr=${f.expressionScore}% (${f.expressionName}), ${f.width}x${f.height}`
    ),
    '',
    '## Screenshots',
    ...report.screenshots.map((s) => `- \`${s}\``),
    '',
    '## HUD Timeline Sample',
    ...report.hudTimeline.map((h) => `- \`+${h.atSec}s\` [${h.header ?? ''}]: ${h.hud}`),
    '',
  ];

  fs.writeFileSync(mdPath, lines.join('\n'));
  return {
    jsonPath: path.relative(REPO_ROOT, jsonPath),
    mdPath: path.relative(REPO_ROOT, mdPath),
  };
}
