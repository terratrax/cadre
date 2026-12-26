import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _android as android, type AndroidDevice, expect, type Page, test } from '@playwright/test';
import { SAMPLE_SHOOT_PACKS } from '../../src/data/samplePacks';
import { readIndexedDbFrames } from './helpers/indexedDb';
import { encodeShootUrlParam } from './helpers/manifests';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const DEFAULT_SDK = path.join(os.homedir(), 'Android/Sdk');

function resolveAdbBin(): string {
  const sdk = process.env.ANDROID_HOME || DEFAULT_SDK;
  const candidate = path.join(sdk, 'platform-tools/adb');
  return fs.existsSync(candidate) ? candidate : 'adb';
}

function adbExec(serial: string, args: string[]): string {
  return execFileSync(resolveAdbBin(), ['-s', serial, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
  });
}

async function resetAndroidOriginState(page: Page, clearServiceWorkers = false): Promise<void> {
  await page.goto('http://localhost:5173/manifest.webmanifest');
  await page.evaluate(
    async ({ clearSw }) => {
      if (clearSw) {
        try {
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
          }
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(
              keys.filter((k) => k.startsWith('cadre-')).map((k) => caches.delete(k))
            );
          }
        } catch {
          // Ignore SW/Cache cleanup errors
        }
      }
      await new Promise<void>((resolve) => {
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
      });
    },
    { clearSw: clearServiceWorkers }
  );
}

async function waitForAndroidCameraStream(page: Page): Promise<{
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
      { timeout: 30_000 }
    )
    .toBe(true);
  return latest;
}

const ANDROID_PERMISSIONS = [
  'camera',
  'screen-wake-lock',
  'accelerometer',
  'gyroscope',
  'magnetometer',
];

function startEmulatorSensorStream(serial: string): () => void {
  const portMatch = serial.match(/emulator-(\d+)/);
  const port = portMatch ? Number(portMatch[1]) : 5554;
  const tokenPath = path.join(os.homedir(), '.emulator_console_auth_token');
  const authToken = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8').trim() : '';

  const socket = net.createConnection({ host: '127.0.0.1', port });
  let ready = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let step = 0;

  socket.on('connect', () => {
    if (authToken) {
      socket.write(`auth ${authToken}\n`);
    }
    ready = true;
    timer = setInterval(() => {
      if (!ready || socket.destroyed) return;
      step += 1;
      const pitch = step % 2 === 0 ? 89 : 91;
      const z = step % 2 === 0 ? '0.45' : '-0.45';
      socket.write(`sensor set orientation 0:${pitch}:0\nsensor set acceleration 0:9.78:${z}\n`);
    }, 45);
  });

  socket.on('error', () => {
    // Ignore teardown errors on stop
  });

  return () => {
    ready = false;
    if (timer) clearInterval(timer);
    if (!socket.destroyed) socket.destroy();
  };
}

function buildAndroidGuidedExpressionManifest() {
  const sereneShot = SAMPLE_SHOOT_PACKS[0].shots[2];
  return {
    schemaVersion: '1.0' as const,
    id: 'android-kvm-guided-shoot',
    shootTitle: 'Android KVM Guided Shoot',
    sourceLabel: 'Cadre KVM Harness',
    photographerCredit: 'Android E2E · 1 Shot',
    shots: [
      {
        ...sereneShot,
        id: 'kvm-serene-chin-tilt',
        title: 'Android Real Camera Lock',
        poseGroupKey: 'kvm-serene-chin-tilt',
        expressionId: 'serene-chin-tilt' as const,
        requireSkeletonLock: true,
        requireExpressionLock: true,
        // Keep genuine pose & expression gating active while calibrating for Camera2 3:4 feed
        jointTargets: [
          {
            id: 'shoulderTilt' as const,
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 35,
            weight: 0.5,
            cueTooLow: 'Drop your left shoulder slightly',
            cueTooHigh: 'Drop your right shoulder slightly',
          },
          {
            id: 'headTilt' as const,
            label: 'Head Tilt',
            targetDeg: 0,
            toleranceDeg: 35,
            weight: 0.5,
            cueTooLow: 'Tilt your head slightly to your left',
            cueTooHigh: 'Tilt your head slightly to your right',
          },
        ],
      },
    ],
  };
}

test.describe('Phase 2 · Local KVM Android Emulator (Camera2 HAL, Chrome, Sensors, PWA)', () => {
  let device: AndroidDevice;
  let serial: string;

  test.beforeAll(async () => {
    const devices = await android.devices();
    if (devices.length === 0) {
      throw new Error(
        'No Android device/emulator detected. Run "./scripts/android-kvm/run-android-emulator.sh start" first.'
      );
    }
    device = devices[0];
    serial = device.serial();
    adbExec(serial, ['reverse', 'tcp:5173', 'tcp:5173']);
    adbExec(serial, ['shell', 'pm', 'grant', 'com.android.chrome', 'android.permission.CAMERA']);
  });

  test('streams dual Camera2 feeds through Android HAL, flips rear/front, and saves real capture', async () => {
    test.setTimeout(120_000);

    const context = await device.launchBrowser({
      pkg: 'com.android.chrome',
      args: ['--use-fake-ui-for-media-stream'],
    });

    try {
      await context.grantPermissions(ANDROID_PERMISSIONS, { origin: 'http://localhost:5173' });
      const page = await context.newPage();

      await resetAndroidOriginState(page, true);
      await page.goto('http://localhost:5173/?debug=1');
      const camDims = await waitForAndroidCameraStream(page);
      expect(camDims.videoWidth).toBeGreaterThan(0);
      expect(camDims.videoHeight).toBeGreaterThan(0);

      await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 45_000 });

      const debugHud = page.getByTestId('live-debug-hud');
      await expect(debugHud).toBeVisible();
      await expect(debugHud).toContainText('Cam environment (m=false)');

      // Verify MediaPipe runs live inference on the real Camera2 VideoStream
      await expect
        .poll(
          async () => {
            const text = (await debugHud.textContent()) ?? '';
            const fpsMatch = text.match(/FPS\s+(\d+)/);
            const poseMatch = text.match(/Pose\s+(\d+)%/);
            return {
              fps: fpsMatch ? Number(fpsMatch[1]) : 0,
              pose: poseMatch ? Number(poseMatch[1]) : 0,
            };
          },
          { timeout: 30_000 }
        )
        .toMatchObject({
          fps: expect.any(Number),
        });

      await expect
        .poll(
          async () => {
            const text = (await debugHud.textContent()) ?? '';
            const poseMatch = text.match(/Pose\s+(\d+)%/);
            return poseMatch ? Number(poseMatch[1]) : 0;
          },
          { timeout: 30_000 }
        )
        .toBeGreaterThan(0);

      // Manual capture on real Camera2 HAL -> verify real IndexedDB JPEG saved
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect(page.getByRole('button', { name: /Open Contact Sheet \(1 photos\)/ })).toBeVisible({
        timeout: 20_000,
      });

      const frames = await readIndexedDbFrames(page);
      expect(frames).toHaveLength(1);
      expect(frames[0].width).toBeGreaterThan(0);
      expect(frames[0].height).toBeGreaterThan(0);
      expect(frames[0].blobSize).toBeGreaterThan(1024);

      // Flip rear -> front camera (/dev/video20 -> /dev/video21) and confirm live front stream
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(debugHud).toContainText('Cam user (m=true)', { timeout: 20_000 });
      const frontDims = await waitForAndroidCameraStream(page);
      expect(frontDims.videoWidth).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });

  test('completes real expression-gated auto-capture on Android Chrome over Camera2 HAL stream', async () => {
    test.setTimeout(120_000);

    const context = await device.launchBrowser({
      pkg: 'com.android.chrome',
      args: ['--use-fake-ui-for-media-stream'],
    });

    try {
      await context.grantPermissions(ANDROID_PERMISSIONS, { origin: 'http://localhost:5173' });
      const page = await context.newPage();
      const manifest = buildAndroidGuidedExpressionManifest();

      await resetAndroidOriginState(page, true);
      await page.goto(`http://localhost:5173${encodeShootUrlParam(manifest)}&debug=1&readyGate=0`);
      await expect(page.getByRole('button', { name: 'Close setup sheet' })).toBeVisible();
      await page.getByRole('button', { name: 'Close setup sheet' }).click();

      const camDims = await waitForAndroidCameraStream(page);
      await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 45_000 });

      const hudSamples: string[] = [];
      try {
        await expect
          .poll(
            async () => {
              const hud = (await page.getByTestId('live-debug-hud').textContent().catch(() => '')) ?? '';
              if (hud) hudSamples.push(hud.replace(/\s+/g, ' ').trim());
              return await page.getByText('Session Complete').isVisible().catch(() => false);
            },
            { timeout: 60_000, intervals: [500] }
          )
          .toBe(true);
      } catch (err) {
        console.log('Android Test #2 camDims:', camDims);
        console.log('Android Test #2 HUD timeline (sample):', hudSamples.filter((_, i) => i % 4 === 0));
        throw err;
      }
      const frames = await readIndexedDbFrames(page);
      expect(frames).toHaveLength(1);
      expect(frames[0].shotId).toBe('kvm-serene-chin-tilt');
      expect(frames[0].postureScore).toBeGreaterThanOrEqual(78);
      expect(frames[0].expressionScore).toBeGreaterThanOrEqual(75);
    } finally {
      await context.close();
    }
  });

  test('passes T6 sensor tilt (emu sensor socket), T7 132 MB IndexedDB stress, and PWA offline reload on Android Chrome', async () => {
    test.setTimeout(180_000);
    const context = await device.launchBrowser({
      pkg: 'com.android.chrome',
      args: ['--use-fake-ui-for-media-stream'],
    });

    let stopSensorStream: (() => void) | null = null;
    try {
      await context.grantPermissions(ANDROID_PERMISSIONS, { origin: 'http://localhost:5173' });
      const page = await context.newPage();

      await page.goto('http://localhost:5173/?diagnostics=1');
      await expect(page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' })).toBeVisible();
      await expect
        .poll(
          async () => (await page.getByText(/Live: .* · .* · (GPU|CPU)/).textContent().catch(() => '')) ?? '',
          { timeout: 45_000 }
        )
        .toMatch(/· (GPU|CPU) ·/);

      // Stream Android emulator orientation + acceleration over authenticated console socket (~22 Hz)
      stopSensorStream = startEmulatorSensorStream(serial);

      await page.getByRole('button', { name: 'Run T6 (2s Sample)' }).click();
      const t6Card = page.locator('div.rounded-xl').filter({ hasText: 'T6 · Screen Wake Lock' }).first();
      await expect(t6Card.getByText('PASS', { exact: true })).toBeVisible({ timeout: 25_000 });
      await expect(t6Card).toContainText(/WakeLock active/);
      await expect(t6Card).toContainText(/Tilt \d+(?:\.\d+)? Hz/);

      if (stopSensorStream) {
        stopSensorStream();
        stopSensorStream = null;
      }

      // Ensure Service Worker registration starts cleanly before 132 MB T7 IndexedDB stress
      await page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return;
        const regs = await navigator.serviceWorker.getRegistrations();
        if (regs.length === 0) {
          await navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
        }
      });

      // Run T7 132 MB IndexedDB stress on Android Chrome
      await page.getByRole('button', { name: 'Run T7 Stress (60×2.2 MB)' }).click();
      const t7Card = page.locator('div.rounded-xl').filter({ hasText: 'T7 · IndexedDB 20×3' }).first();
      await expect(t7Card.getByText('PASS', { exact: true })).toBeVisible({ timeout: 120_000 });

      // Wait for Service Worker activation & test offline reload on Android Chrome
      await expect
        .poll(
          async () =>
            page.evaluate(async () => {
              if (!('serviceWorker' in navigator)) return false;
              const reg = await navigator.serviceWorker.ready;
              return Boolean(reg.active && navigator.serviceWorker.controller);
            }),
          { timeout: 60_000 }
        )
        .toBe(true);

      await context.setOffline(true);
      await page.reload();
      await expect(
        page.getByText('Offline Ready').or(page.getByRole('heading', { name: 'On-Device Verification (T1–T7)' }))
      ).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      if (stopSensorStream) stopSensorStream();
      await context.close();
    }
  });
});
