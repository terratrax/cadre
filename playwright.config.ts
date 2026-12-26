import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const MEDIA_DIR = process.env.CADRE_E2E_MEDIA_DIR || '/tmp/cadre-e2e-media';
const ENABLE_WEBKIT = process.env.CI === 'true' || process.env.CADRE_E2E_WEBKIT === '1';
const ENABLE_GPU =
  process.env.CADRE_E2E_GPU === '1' ||
  (process.env.CI !== 'true' && fs.existsSync('/dev/dri/renderD128'));
const ENABLE_ANDROID_KVM = process.env.CADRE_E2E_ANDROID === '1';
const ENABLE_ANDROID_UAT = process.env.CADRE_E2E_ANDROID_UAT === '1';

const SWIFTSHADER_ARGS = [
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-webgl',
  '--enable-unsafe-swiftshader',
  '--autoplay-policy=no-user-gesture-required',
];

const GPU_ARGS = [
  '--headless=new',
  '--use-gl=angle',
  '--use-angle=vulkan',
  '--enable-features=Vulkan',
  '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required',
];

function fakeMediaArgs(y4mFilename: string): string[] {
  return [
    ...SWIFTSHADER_ARGS,
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${path.join(MEDIA_DIR, y4mFilename)}`,
  ];
}

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:5173',
    permissions: ['camera'],
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run build && npx vite preview --host 127.0.0.1 --port 5173 --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium-fake-qr',
      testMatch: /layer1-qr-scan\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: fakeMediaArgs('qr-scan.y4m'),
        },
      },
    },
    {
      name: 'chromium-fake-pose',
      testMatch: /layer1-capture-diagnostics\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: fakeMediaArgs('pose-highres.y4m'),
        },
      },
    },
    {
      name: 'chromium-fake-fps',
      testMatch: /layer1-fps-autoshutter\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: fakeMediaArgs('pose-fps.y4m'),
        },
      },
    },
    {
      name: 'chromium-dynamic',
      testMatch: /layer2-.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: SWIFTSHADER_ARGS,
        },
      },
    },
    ...(ENABLE_WEBKIT
      ? [
          {
            name: 'webkit-smoke',
            testMatch: /webkit-smoke\.spec\.ts/,
            use: {
              ...devices['iPhone 15'],
            },
          },
        ]
      : []),
    ...(ENABLE_GPU
      ? [
          {
            name: 'chromium-gpu',
            testMatch: /gpu-delegate\.spec\.ts/,
            use: {
              ...devices['Desktop Chrome'],
              launchOptions: {
                args: [
                  ...GPU_ARGS,
                  '--use-fake-device-for-media-stream',
                  '--use-fake-ui-for-media-stream',
                  `--use-file-for-fake-video-capture=${path.join(MEDIA_DIR, 'pose-fps.y4m')}`,
                ],
              },
            },
          },
        ]
      : []),
    ...(ENABLE_ANDROID_KVM
      ? [
          {
            name: 'android-kvm',
            testMatch: /android-kvm\.spec\.ts/,
            timeout: 120_000,
          },
        ]
      : []),
    ...(ENABLE_ANDROID_UAT
      ? [
          {
            name: 'android-uat',
            testMatch: /android-uat\.spec\.ts/,
            timeout: 300_000,
          },
          {
            name: 'android-uat-round2',
            testMatch: /android-uat-round2\.spec\.ts/,
            timeout: 360_000,
          },
        ]
      : []),
    {
      name: 'bc2-roundtrip',
      testMatch: /bc2-roundtrip\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: SWIFTSHADER_ARGS,
        },
      },
    },
  ],
});
