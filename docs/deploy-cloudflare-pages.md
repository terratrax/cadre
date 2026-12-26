# Deploying Cadre to Cloudflare (`cadre.clarovi.io`)

Cadre is a static React + Vite PWA with self-hosted MediaPipe WASM/models (`~14.1 MiB` largest file, strictly under Cloudflare's `25 MiB` per-asset ceiling). Customer photos never pass through Cadre's static host—paired shoots upload directly from the user's device to the paired studio endpoint using the URL `#fragment` bearer token (which never leaves the browser in HTTP requests or `Referer` headers).

`cadre.clarovi.io` is the canonical App-Store-neutral Web PWA origin on the `clarovi.io` Cloudflare zone (`DEC-010`, `BC2-110`).

## 1. Option A — Cloudflare Workers Static Assets (Default Git Import, $0/mo)

`wrangler.jsonc` configures `assets.directory = "./dist"` and `not_found_handling = "single-page-application"`.

1. Open **Cloudflare Dashboard** -> **Workers & Pages** -> **Create** -> **Import a repository** (`terratrax/cadre`).
2. Configure build settings:
   - **Production branch:** `main`
   - **Build command:** `npm run build` *(automatically runs `scripts/sync-vision-assets.mjs` via `prebuild`)*
   - **Deploy command:** `npx wrangler deploy`
   - **Root directory:** *(leave blank)*
3. Under **Settings -> Variables and Secrets**, add `NODE_VERSION` = `22` (note `.nvmrc` also pins `22`).
4. Bind custom domain `cadre.clarovi.io` under **Settings -> Domains & Routes**.

## 2. Option B — Classic Cloudflare Pages

1. Open **Cloudflare Dashboard** -> **Workers & Pages** -> **Create** -> **Looking to deploy Pages? Get started** -> **Import an existing Git repository** -> **`terratrax/cadre`**.
2. Configure build settings:
   - **Project name:** `cadre`
   - **Production branch:** `main`
   - **Framework preset:** `Vite` (or `None`)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Under **Variables and Secrets**, set `NODE_VERSION` = `22`, then bind `cadre.clarovi.io` under **Custom domains**.

### Optional CLI Direct Deploy (Wrangler)
```bash
npx wrangler login
npm run build
npx wrangler deploy   # for Workers Static Assets (uses wrangler.jsonc)
```

1. Open the **`cadre`** project -> **Custom domains** / **Domains & Routes** -> **Set up a custom domain**.
2. Enter `cadre.clarovi.io` and confirm—Cloudflare automatically provisions the DNS record on the `clarovi.io` zone and issues TLS.
3. Confirm BC2 production CORS (`BC2_CADRE_ORIGINS` / default `https://cadre.clarovi.io`) and `NEXT_PUBLIC_CADRE_ORIGIN=https://cadre.clarovi.io` match.

## 3. Post-Deploy Verification

Run these checks once `https://cadre.clarovi.io` is live:

```bash
curl -sI https://cadre.clarovi.io/pair | grep -iE 'HTTP/|cache-control|referrer-policy|permissions-policy'
curl -sI https://cadre.clarovi.io/connect | grep -iE 'HTTP/|cache-control|referrer-policy|permissions-policy'
curl -sI https://cadre.clarovi.io/sw.js | grep -iE 'HTTP/|cache-control'
curl -sI https://cadre.clarovi.io/mediapipe/wasm/vision_wasm_internal.wasm | grep -iE 'HTTP/|content-length|cache-control'
```

Expected:
- `/pair` and `/connect` return `200` (served by `wrangler.jsonc` `not_found_handling: "single-page-application"`, **no** `_redirects` file so Cloudflare never emits a `307 -> /`, preserving `#fragment` params).
- `/sw.js` returns `200` with `Cache-Control: no-cache, no-store, must-revalidate`.
- `/mediapipe/wasm/vision_wasm_internal.wasm` returns `200` (`~14.75 MB`) cleanly from Cloudflare edge.

## 4. Physical Device Hardware Sign-Off Checklist

Run on **iPhone (Safari)** and **Android (Chrome)**:

1. Open `https://cadre.clarovi.io/?diagnostics=1`.
2. Point the rear camera at a normally lit, textured scene and tap **`Run Automated Suite`** (~20s):
   - **T1:** `>= 4.0 MP`, Laplacian `>= 18`.
   - **T2:** 3-frame sequential burst completes in `<= 3,500 ms` at `>= 4.0 MP`.
   - **T3:** `1x` native (`>= 4.0 MP`) and `2x` framing floors pass.
   - **T6:** WakeLock active; tap **Allow** on iOS motion prompt (`>= 10 Hz` tilt).
   - **T7:** `60 × 2.2 MB` (`~132 MB`) IndexedDB stress passes with `0` residue.
3. **T5 (iPhone Mute Switch):** Turn physical Mute **ON**, tap **`Play Tone & Voice Sweep`**, verify sonar + voice remain audible (`audioSession = 'playback'`), then tap **`Audible w/ Mute ON`**.
4. **T4 (15-Min Thermal/WebGL Soak):** Prop phone and tap **`Start 15-Min Soak`** (`>= 12 FPS`, `<= 480×640`, `0` unrecovered WebGL context losses).
5. **Tap `Export` / `Copy JSON`** to archive results, then scan one BC2 pairing QR from the device's native Camera app to verify `/pair#` -> capture -> **Send & Purge** -> **Finish & Submit Shoot**.
