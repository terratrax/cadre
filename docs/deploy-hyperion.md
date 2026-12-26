# Deploying Cadre on `hyperion` k3s (`https://cadre.clarovi.io`)

Cadre runs on `hyperion` as a lightweight, non-root, read-only static PWA container (`nginx-unprivileged`, ~10 MB RAM) using standard `traefik-public` + `cert-manager` (`letsencrypt-prod`) conventions.

Customer photos never pass through Cadre's web container — paired shoots upload directly from the user's browser to the paired studio endpoint using the URL `#fragment` bearer token (which never leaves the browser in HTTP requests or `Referer` headers).

## 1. Image Build & Immutable SHA Pinning

Pushes to `main` (outside `*.md`, `docs/**`, `.agents/**`) trigger [build-push.yml](../.github/workflows/build-push.yml), which pushes immutable tags to GHCR:

- `ghcr.io/terratrax/cadre:<full-sha>`
- `ghcr.io/terratrax/cadre:<short-sha>`

Update `image:` in [deployment.yaml](../deploy/k8s/base/deployment.yaml) to the pushed `<short-sha>` (never `:latest`).

## 2. Offline Manifest Render

Always render and inspect manifests before any rollout:

```bash
kubectl kustomize deploy/k8s/overlays/prod
```

## 3. One-Time Cluster Prerequisites (`hyperion`)

1. Ensure namespace `cadre` exists (included in `deploy/k8s/base/namespace.yaml`) and create the `ghcr-pull` image pull secret (matching `bc2`):
   ```bash
   kubectl -n cadre create secret docker-registry ghcr-pull \
     --docker-server=ghcr.io \
     --docker-username=<github-username> \
     --docker-password=<github-pat-read-packages>
   ```
2. Add a DNS record on the **`clarovi.io`** Cloudflare zone pointing **`cadre.clarovi.io`** to `hyperion` (same target as `app.clarovi.io`).
   - **Tip:** Leave Cloudflare proxy (**orange cloud**) enabled so Cloudflare edge-caches `/assets/*`, `/mediapipe/*` (`~14.1 MiB` WASM), and `/samples/*` globally at zero extra cost.
3. Confirm `cert-manager` issues `cadre-public-tls` via `letsencrypt-prod` after applying `deploy/k8s/overlays/prod`.

## 4. Rollout

From your operator workstation with `hyperion` kubeconfig (never run heavy builds on `hyperion`):

```bash
kubectl apply -k deploy/k8s/overlays/prod
kubectl -n cadre rollout status deployment/cadre
```

## 5. Post-Deploy Verification

```bash
curl -sI https://cadre.clarovi.io/healthz
curl -sI https://cadre.clarovi.io/pair | grep -iE 'HTTP/|cache-control|referrer-policy|permissions-policy'
curl -sI https://cadre.clarovi.io/connect | grep -iE 'HTTP/|cache-control|referrer-policy|permissions-policy'
curl -sI https://cadre.clarovi.io/sw.js | grep -iE 'HTTP/|cache-control'
curl -sI https://cadre.clarovi.io/mediapipe/wasm/vision_wasm_internal.wasm | grep -iE 'HTTP/|content-length|cache-control'
```

Expected:
- `/healthz`, `/pair`, and `/connect` return `200` (zero `307 -> /` redirect, preserving `#fragment` tokens).
- `/sw.js` returns `200` with `Cache-Control: no-cache, no-store, must-revalidate`.
- `/mediapipe/wasm/vision_wasm_internal.wasm` returns `200` (`~14.75 MB`) with `Cache-Control: public, max-age=604800, stale-while-revalidate=86400`.
- All responses include `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.

## 6. Local Container Smoke Test

```bash
docker build -t cadre:local-verify .
docker run --rm -d --name cadre-verify \
  --read-only --tmpfs /tmp --tmpfs /var/cache/nginx \
  -p 127.0.0.1:18080:8080 cadre:local-verify
curl -sI http://127.0.0.1:18080/pair
docker stop cadre-verify
```

*(Cloudflare Workers Static Assets remains documented as an optional fallback in [deploy-cloudflare-pages.md](deploy-cloudflare-pages.md).)*
