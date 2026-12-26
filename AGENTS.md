# Cadre — Agent Instructions

## Overview
**Cadre** is a privacy-first, 100% on-device guided photoshoot camera companion built as a single-repo **React/TypeScript Web PWA** wrapped in a thin **Capacitor 7** native shell (Android **Kotlin + CameraX** and iOS **Swift + AVFoundation**).

## Essential Commands
- `npm run dev` — Sync MediaPipe WASM/models and start Vite on `http://localhost:5173`
- `npm run build` — Production Web PWA build + service worker into `dist/` (**always run before `npm test`**)
- `npm test` — Vitest suite (`precacheAudit.test.ts` inspects `dist/`)
- `npm run typecheck` — `tsc --noEmit`
- `npm run lint` — ESLint on `src/`
- `npm run cap:android:apk` — Native build (`CADRE_NATIVE=1`, omits SW) + `cap sync` + Gradle debug APK at `android/app/build/outputs/apk/debug/app-debug.apk` (**requires OpenJDK 17**, default on host; Gradle 8.11 does not support Java 25)

## Non-Negotiable Invariants
1. **App Store Neutrality:** Zero non-neutral or third-party partner brand strings in runtime `src/` (excluding `*.test.*` and `src/test-fixtures/`). Keep silent `bc2://` and `/pair#` protocol compatibility.
2. **Spoken-Cue Contract:** Every spoken cue must exist verbatim in `src/data/directorVoiceManifest.ts` (`src/utils/directorVoiceCoverage.test.ts`).
3. **Zero Runtime CDN Beacons:** No `https?://` literals in non-test `src/` except `https://cadre.local/` (`src/utils/precacheAudit.test.ts`).
4. **Sample Cache Cap:** `public/samples/` must stay `<= 16` files; every `SAMPLE_SHOOT_PACKS` shot must reference an existing file under `public/`.
5. **Privacy Boundary:** Paired studio sessions default to RAM-only (`src/utils/studioStorageMode.ts`, zero Disk/Gallery/iCloud/Google Photos writes unless user explicitly opts in behind `CloudSyncWarningDialog.tsx`). Native frames use one-time random tokens wiped on read/purge.
6. **Safety & Git Rules:** Never touch `/dev/video10`. Never merge to `main` or push to `origin` without explicit founder approval. Keep `dist/` in clean Web PWA state after native builds (`npm run build && npm test`).

## Dual-Loop Workflows & Driver Notes
- **Product & UX Loop:** `~/.gemini/config/skills/dual-loop-product-ux/SKILL.md` (config: `.agents/ux-loop.json`, backlog: `docs/ux-loop/INBOX.md`, ledger: `docs/ux-loop/STATE.md`).
- **Eng & Arch Loop:** `~/.gemini/config/skills/dual-loop-eng-arch/SKILL.md` (config: `.agents/arch-loop.json`).
- **Android Chrome Emulator (`cadre_pixel_api35`):**
  - Boot with `--gpu host` (avoid SwiftShader hangs).
  - **Never pass a 4th positional `initialPersona` argument** to `browser-driver.mjs start` (Cadre has no persona-switcher trigger).
  - Run `android-chrome` panelists **sequentially** (single emulator Chrome instance).
  - Restart any mock Protocol v2 studio server fresh before running studio-connect scenarios.
  - Pre-generated actor PNGs live in `.agents/actor-cache/nano-banana/`.

## Key Paths
- `src/App.tsx` — Root views, overlays, studio pairing lifecycle, viewfinder chrome
- `src/data/samplePacks.ts` — Built-in SFW pose packs (`SAMPLE_SHOOT_PACKS`)
- `src/hooks/useVisionDirector.ts`, `src/utils/poseEngine.ts`, `src/utils/stepDirector.ts` — On-device MediaPipe pose/face coaching state machine
- `src/utils/audioCoach.ts`, `src/data/directorVoiceManifest.ts` — Offline-safe studio audio + `speechSynthesis` fallback
- `src/native/cadreCameraBridge.ts`, `android/`, `ios/` — Native CameraX / AVFoundation bridge & RAM-only frame stores
- `docs/cadre-studio-protocol.md` — Cadre Studio Protocol v2 specification
