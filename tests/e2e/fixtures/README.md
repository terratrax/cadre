# Cadre E2E Image Fixtures

Lightweight, self-contained synthetic model stills extracted (read-only) for local automated testing. Used by Playwright global setup to synthesize ephemeral `.y4m` streams (Layer 1) and live `<canvas>.captureStream()` feeds (Layer 2) without requiring live human models or external S3 credentials.

## Provenance & Specs

| Fixture | Fixture Type | Dimensions | Usage |
|---|---|---|---|
| `pose-standing-frontal.jpg` | `public/explore/as-shots-interim/img/full/colleen_cat-013_876db1e2.png` | `2304×3072` (7.08 MP, 3:4) | Frontal standing posture, MediaPipe `PoseLandmarker`/`FaceLandmarker`, `ImageCapture >= 4.0 MP` (`T1`–`T4`), calibrated auto-shutter lock |
| `pose-editorial-frontal.jpg` | `public/explore/as-shots-interim/img/full/colleen_cat-018_09f5e6ab.png` | `2304×3072` (7.08 MP, 3:4) | Alternate frontal editorial pose for multi-shot transition checks |
| `pose-back-faceless.jpg` | `public/explore/arm2b-20-sample/s01_cat-210_denise.png` | `3072×2304` (7.08 MP, 4:3) | Back-view / non-frontal faceless shot gating verification |
| `pose-seated-profile.jpg` | `public/explore/arm2b-20-sample/s02_cat-321_julie.png` | `2304×3072` (7.08 MP, 3:4) | Seated / angled posture & lighting-exposure variation |

## Regeneration

Run from `/home/terratrax/code/terratrax/cadre`:

```bash
FIXTURES_DIR=./fixtures/images
OUT=tests/e2e/fixtures/images
mkdir -p "$OUT"
ffmpeg -y -v error -i "$BC2/as-shots-interim/img/full/colleen_cat-013_876db1e2.png" -vf "scale=2304:3072" -q:v 2 "$OUT/pose-standing-frontal.jpg"
ffmpeg -y -v error -i "$BC2/as-shots-interim/img/full/colleen_cat-018_09f5e6ab.png" -vf "scale=2304:3072" -q:v 2 "$OUT/pose-editorial-frontal.jpg"
ffmpeg -y -v error -i "$BC2/arm2b-20-sample/s01_cat-210_denise.png" -vf "scale=3072:2304" -q:v 2 "$OUT/pose-back-faceless.jpg"
ffmpeg -y -v error -i "$BC2/arm2b-20-sample/s02_cat-321_julie.png" -vf "scale=2304:3072" -q:v 2 "$OUT/pose-seated-profile.jpg"
```
