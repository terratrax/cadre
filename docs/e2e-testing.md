# Cadre Automated End-to-End (E2E) Testing & USB Fallback Guide

Cadre's E2E harness (`tests/e2e/`) verifies the camera-first PWA without requiring a human model or physical device on Linux CI and developer machines, with an `adb` USB-debugging Android fallback and an iOS physical-device verification checklist.

## 1. Architecture Overview

| Layer / Project | Mechanism | What It Verifies |
|---|---|---|
| **Layer 1 (`chromium-fake-*`)** | Chromium CLI `--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-video-capture=<.y4m>`, and SwiftShader WebGL | Real C++ `MediaStream`, `getUserMedia` rear constraints, `ImageCapture.takePhoto()` (`>= 4.0 MP`), `jsQR` scanning, self-hosted MediaPipe WASM/models (CDN-blocked), `webglcontextlost` -> `CPU` recovery, auto-shutter countdown + capture, and diagnostics `T1` (`PASS`), `T2` (3-frame `>= 4.0 MP` + sharpness), `T3` (`PASS`), `T4` (`<= 480×640`, `0` unrecovered losses), `T7` (`PASS`). *(Real-hardware `T2 <= 3500ms` shutter speed and `T4 >= 12 FPS` thresholds are CPU-bound under software `.y4m` / SwiftShader emulation and require real hardware or Android USB fallback for SLA timing.)* |
| **Layer 2 (`chromium-dynamic`)** | Playwright `addInitScript` injecting `window.__cadreFeed` (`<canvas>.captureStream(15)`) | Instant mid-session scene swaps (`low-light` -> `bright` -> `balanced` -> `back-view faceless`), camera flip (`-scale-x-100`), `1x`/`2x` lens toggle, IndexedDB roll persistence across reloads, single delete, and `Wipe Roll`. |
| **WebKit Smoke (`webkit-smoke`)** | Playwright WebKit (`devices['iPhone 15']`) + `addInitScript` dynamic stream | Path 2 `<video>` canvas capture fallback (when `ImageCapture` is absent), mobile UI layout, and IndexedDB persistence on WebKit. Runs automatically when `CI=true` or `CADRE_E2E_WEBKIT=1` on Ubuntu CI/macOS (skipped locally on distros missing `libicu74`/`libxml2`, such as Arch Linux). |
| **Android KVM (`android-kvm`)** | Local KVM Android 15 AVD (`cadre_pixel_api35`) + QEMU Camera2 HAL (`videofile:` / `v4l2loopback`) + Playwright `_android` | Real Android Chrome (`124.0.6367.219`) Camera2 HAL streams, Rear <-> Front camera switching, expression-gated auto-capture (`postureScore` / `expressionScore`), emulator console `sensor set` injection for `T6` WakeLock + `>= 10 Hz` tilt, `T7` 132 MB IndexedDB stress, and PWA offline reload. Opt-in via `CADRE_E2E_ANDROID=1` (excluded in `CI=true`). |
| **BC2 Round-Trip (`bc2-roundtrip`)** | Dual-context Playwright (`http://localhost:5173` <-> `BC2_E2E_URL`) | End-to-end attestation, shoot creation, HTTPS-fragment QR minting, Bearer CORS `GET /manifest`, `POST /takes` with real Cadre JPEG blobs + `Idempotency-Key` replay, `POST /submit`, and post-submit token revocation (`401`). |

## 2. Commands

```bash
# Run default Chromium E2E projects (Layer 1 + Layer 2; skips bc2-roundtrip unless BC2_E2E_URL is set)
npm run test:e2e

# Individual layers
npm run test:e2e:layer1
npm run test:e2e:layer2

# WebKit iOS-viewport smoke (requires Ubuntu 24.04 deps or macOS)
npm run test:e2e:webkit

# Local KVM Android Emulator E2E suite (emulator + Android Chrome + Camera2 HAL)
./scripts/android-kvm/run-android-emulator.sh start
npm run test:e2e:android
./scripts/android-kvm/run-android-emulator.sh stop

# Full BC2 cross-origin pairing & upload round-trip (requires running BC2 feat/cadre-integration server)
BC2_E2E_URL=http://127.0.0.1:3000 npm run test:e2e:bc2
```

### Synthetic `.y4m` Stream Synthesis & BC2 As-Shot Fixtures
`tests/e2e/fixtures/images/` contains 4 self-contained high-resolution synthetic model images extracted read-only from synthetic studio fixture portraits. At suite startup, `tests/e2e/global-setup.ts` uses `qrcode` and `ffmpeg` to synthesize ephemeral `.y4m` video loops (`-pix_fmt yuv420p`) inside `/tmp/cadre-e2e-media/`:
- `qr-scan.y4m` (`1280×720`, `5 fps`, `6s`) — high-contrast centered QR encoding `cadre://v1?pack=legacy-back-view-session`.
- `pose-highres.y4m` (`1920×2560`, `5 fps`, `6s`) — `4.92 MP` portrait stream for `ImageCapture.takePhoto()` and `T1`–`T3`.
- `pose-fps.y4m` (`640×854`, `15 fps`, `8s`) — advances `video.currentTime` at `15 Hz` (`>= T4_MIN_FPS = 12`) for `T4` stability and auto-shutter hold/countdown verification.

`tests/e2e/global-teardown.ts` deletes `/tmp/cadre-e2e-media/` cleanly after the run.

### Companion BC2 Server Environment (`BC2_E2E_URL`)
When running `npm run test:e2e:bc2` against a local partner studio backend instance:

```bash
export BC2_CUSTOMER_STORE_KEY="$(openssl rand -hex 32)"
export BC2_CUSTOMER_STORE_DIRS="primary=/tmp/bc2-e2e-c1,mirror=/tmp/bc2-e2e-c2"
export NEXT_PUBLIC_CADRE_ORIGIN="http://localhost:5173"
export BC2_CADRE_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
export BC2_APP_ORIGIN="http://127.0.0.1:3000"
```

Start PostgreSQL (`npm run db:dev`), apply migrations (`npm run db:migrate`), and start BC2 on `http://127.0.0.1:3000`. Note that `npm run worker` is not required for `POST /takes` / `POST /submit` contract verification.

---

## 3. Phase 2: Local KVM Android Emulator (`android-kvm`)

Cadre can run real Android Chrome E2E tests against a hardware-accelerated KVM Android 15 emulator without a physical phone or human model.

### Prerequisites
- Host packages: `v4l2loopback-utils`, `android-tools`, `jdk17-openjdk` (plus `ffmpeg`).
- Android SDK in `$HOME/Android/Sdk`: `cmdline-tools/latest`, `platform-tools`, `emulator`, and `system-images;android-35;google_apis;x86_64`.
- **Why `google_apis` (`userdebug`) instead of `google_apis_playstore` (`user`):** Playwright's `_android.launchBrowser()` writes flags to `/data/local/tmp/chrome-command-line` (`--disable-fre --remote-debugging-socket-name=...`). Production `user` builds (`ro.debuggable=0`, Play Store image) ignore that command-line file and stall on Chrome's Welcome/FRE dialog, whereas `google_apis;x86_64` (`userdebug`, `ro.debuggable=1`) attaches immediately.

### Harness Scripts (`scripts/android-kvm/`)
- `./scripts/android-kvm/run-android-emulator.sh [start|stop]`: Boots AVD `cadre_pixel_api35` (`pixel_7`, headless `-gpu swiftshader_indirect` when `DISPLAY` is unset), restarts `adb` so `~/.android/adbkey` authorizes cleanly, disables stay-awake lockscreen friction (`svc power stayon true`, `wm dismiss-keyguard`), sets up `adb reverse tcp:5173 tcp:5173`, grants `CAMERA` to Chrome, and cleanly tears down the emulator and feeds on `stop`.
- `./scripts/android-kvm/setup-v4l2-cams.sh`: Idempotently provisions `/dev/video20` (`Cadre Rear Cam`) and `/dev/video21` (`Cadre Front Cam`) via `v4l2loopback` (`exclusive_caps=1`, `660`, group `video`) while leaving existing host cameras (such as `/dev/video10`) untouched.
- `./scripts/android-kvm/feed-v4l2.sh [start|swap|stop]`: Streams compressed `.mp4` fixtures via `ffmpeg` (`YU12`) into `/dev/video20` and `/dev/video21`.
- **Camera Bindings (`videofile:` default vs. `CADRE_KVM_CAMERA_MODE=webcam`):** By default, `run-android-emulator.sh` passes QEMU `-camera-back videofile:<mp4> -camera-front videofile:<mp4>` using a `960×720` left-anchored container (`pad=960:720:0:0:black`) so QEMU's Camera2 HAL exposes portrait `540×720` corpus clips uncropped (`960×1280` in Android Chrome). On hosts with many existing `/dev/video*` nodes ahead of `/dev/video20..21`, `videofile:` avoids QEMU's `webcamN` index cap; set `CADRE_KVM_CAMERA_MODE=webcam` to bind `v4l2loopback` streams dynamically via `-webcam-list`.

### Running & Coverage
```bash
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$PATH:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator"
./scripts/android-kvm/run-android-emulator.sh start
npm run test:e2e:android
./scripts/android-kvm/run-android-emulator.sh stop
```
`npm run test:e2e:android` runs `CADRE_E2E_ANDROID=1 playwright test --project=android-kvm` (`tests/e2e/android-kvm.spec.ts`, excluded when `CI=true`):
1. Dual Camera2 HAL streams, live MediaPipe pose detection, real capture to IndexedDB, and Rear <-> Front camera switching.
2. Expression-gated auto-capture (`requireSkeletonLock: true`, `requireExpressionLock: true`) fed by `05-serene-chin-tilt.mp4`, verifying saved frame `postureScore >= 78` and `expressionScore >= 75`.
3. Live emulator console sensor injection (`127.0.0.1:5554` with `~/.emulator_console_auth_token`) driving `T6` WakeLock + `>= 10 Hz` `DeviceOrientation` tilt, `T7` 132 MB IndexedDB storage stress, and PWA Service Worker offline reload.

### Microsoft Edge Note
`google_apis;x86_64` preinstalls `com.android.chrome` (`124.0.6367.219`) and does not include Microsoft Edge (`com.microsoft.emmx`). Automated Edge testing on KVM requires sideloading an ARM64/universal Edge APK onto a `libndk_translation`-enabled Play Store AVD with manual FRE/DevTools setup, or testing Edge directly in Phase 3 on a physical Android tablet over USB `adb`.

---

## 3A. Multi-Round UAT Workflow (`android-uat` on `cadre_pixel_api35`)

Cadre's automated UAT harness extends Phase 2 KVM Android testing with persona-driven exploratory rounds on `cadre_pixel_api35` (`com.android.chrome`, `CADRE_KVM_CAMERA_MODE=videofile`):

- **Command**: `npm run test:e2e:uat` (`CADRE_E2E_ANDROID_UAT=1 playwright test --project=android-uat`). Unlike `android-kvm`, `android-uat` self-boots and swaps `cadre_pixel_api35` per boot specification so each persona batch receives isolated Camera2 HAL `videofile:` feeds. Stop any running AVD cleanly afterward with `./scripts/android-kvm/run-android-emulator.sh stop`.
- **Zero-Spend Timeline Pipeline (`$0.00`)**: `scripts/android-kvm/build-uat-videos.mjs` uses `ffmpeg` to compose existing `tests/e2e/fixtures/videos/*.mp4` clips into `960×720` left-anchored (`pad=960:720:0:(720-ih)/2:black`, `16 fps`, `yuv420p`) scenario timelines under `/tmp/cadre-uat-media/`. Reusing `build-uat-videos.mjs` keeps cumulative media generation spend in `tests/e2e/fixtures/videos/corpus-ledger.json` unchanged (`$0.00` additional spend).

### Batched 5-Step Per-Round Roles & Workflow

1. **Simulated User / UAT Testers (Read-Only on `src/`)**
   - Execute fresh personas and exploratory scenarios on `cadre_pixel_api35` (`com.android.chrome`, `CADRE_KVM_CAMERA_MODE=videofile`).
   - Capture screenshots (`uat-artifacts/android-uat*/`, gitignored and preserved across Playwright `test-results/` sweeps) and full spoken-cue transcripts (`window.__cadreSpokenCues` with `+X.Xs` timestamps).
   - File a structured Bug Report using the schema below. Testers remain strictly **read-only on `src/`**.
2. **Developer A (Triage & Fix Proposal, Read-Only on `src/`)**
   - Independently reproduce each reported bug on `cadre_pixel_api35` or unit/E2E harnesses.
   - Filter out non-bugs or fixture/harness artifacts with concrete evidence.
   - Identify exact `file:line` root causes and write a Fix Proposal (exact files, design, edge-case & blind rear-camera UX impact, `src/utils/precacheAudit.test.ts` impact, and planned unit/E2E regression tests) without editing `src/` yet.
3. **Developer B (Independent Approver)**
   - Review Developer A's Fix Proposal **before** implementation for:
     - Over-strict gates that reject valid real-world poses, lighting, or devices
     - Blind rear-camera UX regressions (spoken briefs, audio sonar, cooldowns, hands-free capture)
     - Architectural cleanliness, lifecycle/concurrency safety, and missing edge cases
     - `src/utils/precacheAudit.test.ts` compliance (zero runtime `http(s)://` URLs in `src/`, `dist/sw.js` `<= 25 MiB`)
   - Issue an explicit `APPROVED` (or `APPROVED WITH CONDITIONS`) or `REVISE` verdict per item.
4. **Developer A (Implementation)**
   - Implement **only approved fixes** in `src/`, add unit and E2E regression tests, and run `npm run typecheck && npm run lint && npm run build && npm test` (building before `npm test` so `precacheAudit.test.ts` audits the newly generated `dist/sw.js`).
5. **UAT Testers (Independent Re-Verification & Next Round)**
   - Re-run on `cadre_pixel_api35` to independently verify each fixed bug is closed (or reopen it with evidence).
   - Record before/after verification results, commit verified changes locally on the feature branch (never pushing to `origin` without explicit approval), and run the next round's scenarios or exit per the stopping rule.

### Structured Bug Report Schema

Every bug filed by UAT Testers must include these fields:

- **`Bug ID`**: Unique identifier (e.g., `R2-BUG-01`)
- **`Severity`**:
  - `P0` — Blocker, data loss, broken core flow, or crash
  - `P1` — Major UX degradation, broken secondary feature, blocking layout overlap, or misleading cue
  - `P2` — Minor polish, copy clarity, or ergonomic friction
- **`Persona / Journey`**: Persona name and scenario/boot journey
- **`Preconditions & Feed`**: Shoot pack/shot ID, camera facing (`user` / `environment`), active settings, and `videofile:` / sensor feed
- **`Exact Repro Steps`**: Deterministic step-by-step actions to trigger the behavior
- **`Expected vs. Actual`**: Expected coaching/capture/UI behavior vs. observed behavior
- **`Screenshot Path(s)`**: Relative path(s) under `uat-artifacts/android-uat*/`
- **`Spoken-Cue Transcript Excerpt (+X.Xs timestamps)`**: Relevant `window.__cadreSpokenCues` lines with `+X.Xs` timestamps

### Stopping Rule

Run up to **2–3 targeted rounds** on `cadre_pixel_api35`. **Stop early** as soon as an exploratory round finds **`0 P0` and `0 P1` bugs**, then transition to **Phase 3 physical Android tablet testing** (Section 4) and **physical iPhone Safari verification** (Section 5).

---

## 4. Secondary Fallback: Android Phone / Tablet via USB Debugging (`adb`)

Use a physical Android phone or tablet when you want to verify real mobile hardware constraints (`4032×3024` rear sensor `ImageCapture`, hardware `2x` lens switch, Screen WakeLock, `DeviceOrientation` spirit level, or real mobile GPU MediaPipe delegates).

### One-Time Device Setup
1. Enable **Developer Options** -> **USB Debugging** and **Stay awake** on the Android device.
2. Pre-grant camera permission to Chrome so E2E tests do not block on OS permission prompts:
   ```bash
   adb devices
   adb shell pm grant com.android.chrome android.permission.CAMERA
   ```

### Reverse-Tunnel Local Servers Over USB (No TLS Certs Needed)
Android Chrome treats `http://localhost:*` as a **Secure Context**, enabling `getUserMedia`, Service Workers (`/sw.js`), IndexedDB persistence, and matching BC2's dev CORS allow-list (`http://localhost:5173`):

```bash
adb reverse tcp:5173 tcp:5173   # Cadre PWA on host port 5173
adb reverse tcp:3000 tcp:3000   # Optional local BC2 backend on host port 3000
```

Then start Cadre locally (`npm run build && npx vite preview --host 127.0.0.1 --port 5173 --strictPort`).

### Running Playwright Against Android Chrome
- **CDP Attach Mode:**
  ```bash
  adb forward tcp:9222 localabstract:chrome_devtools_remote
  ```
  Attach using `chromium.connectOverCDP('http://localhost:9222')` in Playwright.
- **Playwright `_android` Mode:** Launch Chrome directly via `android.devices()` -> `device.launchBrowser()`.
- **Synthetic vs. Real Camera Input on Android:**
  - *Headless/model-free on-device:* Enable **"Enable command line on non-rooted devices"** in `chrome://flags` and push `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` to `/data/local/tmp/chrome-command-line` (`chrome` binary line) to test real Android WASM/WebGL/IndexedDB/WakeLock without pointing the camera at a model.
  - *Tripod optical verification:* Mount the phone facing a monitor displaying QR codes or BC2 simulated as-shots to test true `4032×3024` rear sensor autofocus (`T1`/`T2`) and hardware `2x` zoom (`T3`).

---

## 5. Physical iPhone / iOS Safari Verification Boundaries

Linux WebKit lacks Apple `AVFoundation`, `AudioSession`, `DeviceOrientationEvent.requestPermission()`, and iOS Metal memory limits, and standard Linux CI cannot run Xcode iOS Simulator. Use Chromium + Linux WebKit smoke in CI for functional coverage, and run Cadre's built-in `/?diagnostics=1` (**T1–T7**) checklist on a physical iPhone before release:
- **T4:** 15-minute WebGL soak & `webglcontextlost` recovery under iOS thermal/memory limits
- **T5:** `navigator.audioSession.type = 'playback'` audibility with the hardware Mute switch **ON**
- **T6:** iOS `DeviceOrientationEvent.requestPermission()` & WakeLock reacquisition
- **T7:** Safari `60 × 2.2 MB` (~132 MB) IndexedDB burst stress + zero-residue cleanup
