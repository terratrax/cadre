# Cadre

**Cadre** is a privacy-first, on-device guided photoshoot camera companion — shipped from a single repo as both a **Web PWA** and a thin **Capacitor 7** native shell (**Android CameraX** / **iOS AVFoundation**).

## Key Features & Privacy Architecture

- **100% client-side vision:** Pose tracking (`PoseLandmarker`) and 52-blendshape facial expression evaluation (`FaceLandmarker`) run locally via `@mediapipe/tasks-vision` with zero cloud inference.
- **Self-hosted assets:** MediaPipe WASM binaries, `.task` models, fonts (`@fontsource/*`), and studio voice clips are served locally so active shoots make zero third-party CDN requests.
- **Built-in standalone studio tools:** Visual **Pose Packs** Lookbook (editorial, executive headshots, modeling digitals, lifestyle), **Free-Shoot · Pro Self-Timer** (`3s / 5s / 10s`), and on-device **Pose Like This** pose cloning saved to `My Poses`.
- **Studio-Only RAM privacy:** Paired studio shoots hold captures strictly in memory (`studioStorageMode.ts` / native `NativeFrameMemoryStore`) and wipe frames immediately after upload, leaving a lightweight `Sent to <Studio> ✓` receipt. Local saves require explicit opt-in with an iCloud/Google Photos warning.
- **Cadre Studio Protocol v2:** Connect any compatible photography or retouching studio via `cadre://connect#...` (with silent `bc2://` and `/pair#` compatibility). See [docs/cadre-studio-protocol.md](./docs/cadre-studio-protocol.md).

## Development

Requires **Node 22+** (see `.nvmrc`). Native Android builds use **OpenJDK 17** and Android SDK 35.

```bash
npm install
npm run dev              # Syncs MediaPipe assets and starts Vite on http://localhost:5173
npm run build            # Production Web PWA build + service worker into dist/
npm test                 # Vitest unit tests (always run npm run build first)
npm run typecheck        # tsc --noEmit
npm run lint             # ESLint on src/
npm run cap:android:apk  # Build native Android debug APK (no service worker bundled)
```

## Documentation

- [AGENTS.md](./AGENTS.md) — Engineering invariants, dual-loop workflows, and test driver notes
- [docs/cadre-studio-protocol.md](./docs/cadre-studio-protocol.md) — Studio Protocol v2 API & pairing spec
- [docs/e2e-testing.md](./docs/e2e-testing.md) — End-to-end testing guide
- [docs/deploy-cloudflare-pages.md](./docs/deploy-cloudflare-pages.md) — Web PWA deployment notes
- [docs/ux-loop/INBOX.md](./docs/ux-loop/INBOX.md) & [docs/ux-loop/STATE.md](./docs/ux-loop/STATE.md) — Product UX backlog and decision ledger

## License

Licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [LICENSE](./LICENSE) and [CONTRIBUTING.md](./CONTRIBUTING.md). Live app: `https://cadre.clarovi.io`.
