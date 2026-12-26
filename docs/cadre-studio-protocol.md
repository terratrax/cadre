# Cadre Studio Protocol v2

Cadre is a privacy-first, camera-only guided photoshoot companion. Studios and retouchers integrate with Cadre using a neutral, versioned HTTP/JSON + QR protocol while keeping all booking, billing, retouching, and client delivery strictly outside the app.

## 1. Studio Capabilities

A connected studio advertises one or both capabilities:

| Capability | Purpose |
| --- | --- |
| `guided_shoot` | Studio pushes pose/lighting manifests and receives captured takes. |
| `retouching` | Client selects standalone photos from Cadre's Contact Sheet and sends them for external retouching. |

## 2. Pairing & Persistent Connection URIs

### v2 Persistent Studio Connect (Recommended)

```text
cadre://connect#endpoint=<URL>&token=<SCOPED_TOKEN>&studio=<NAME>&capabilities=guided_shoot,retouching&mode=studio&v=2
```

Optional bounded theme query parameters (sanitized strictly by Cadre — arbitrary CSS/HTML is never accepted):

- `accent=%23C8A97E` — `#RRGGBB` hex accent color (must pass WCAG contrast against `#0A0A0A`, otherwise falls back to Cadre vermilion `#E03E2D`).
- `tint=warm-noir` — surface tint enum: `obsidian` | `warm-noir` | `slate`.
- `logo=<HTTPS_URL_OR_PATH>` — studio monogram/logo image (`https:` or relative `/` only).
- `tagline=<TEXT>` — short subtitle (`<= 80` chars).

### v1 Single-Shoot Compatibility

Cadre continues to accept single-shoot fragment URLs (`https://<host>/pair#endpoint=...&shootId=...&token=...&v=1`) and wraps them as persistent studio connections with `syncMode: "single-shoot"`. When a v1 server returns `404`/`405` on v2 endpoints (`GET /api/v1/shoots`, `GET /api/v1/studio`), Cadre degrades gracefully without interrupting the shoot.

## 3. Authentication & Privacy Headers

Every request uses:

```http
Authorization: Bearer <token>
X-BC2-Upload-Protocol: 2
```

- `credentials: "omit"` on all fetch calls (zero cookies / tracking beacons).
- In **Studio-Only Mode** (default when paired), captured stills live strictly in RAM (`MemoryFrameStore` / native one-time token store) and are immediately purged after `200 OK` upload.

## 4. Endpoints

### `GET /api/v1/studio` *(Optional — Studio Profile & Theme)*

```json
{
  "studioId": "atelier-north",
  "studioName": "Atelier North",
  "capabilities": ["guided_shoot", "retouching"],
  "theme": {
    "accentColor": "#C8A97E",
    "surfaceTint": "warm-noir",
    "logoUrl": "https://studio.example.com/logo.png",
    "tagline": "Editorial portraits & natural retouching"
  }
}
```

### `GET /api/v1/shoots` *(Multi-Shoot Auto-Sync)*

Returns all shoots assigned to the connected token so new shoots appear automatically and statuses stay synchronized across devices.

```json
{
  "shoots": [
    {
      "shootId": "shoot_abc123",
      "title": "Spring Editorial Lookbook",
      "status": "ready",
      "shotCount": 6,
      "uploadedCount": 0,
      "updatedAt": "2026-12-25T12:00:00Z"
    }
  ]
}
```

Valid `status` values: `ready` | `in_progress` | `complete`.

### `GET /api/v1/shoots/:shootId/manifest`

Returns a guided shoot manifest (`scenes`, `shots`, `framingGuide`, `gaze`, `facelessMode`, `retouchDirectives`, `aspect`).

### `POST /api/v1/shoots/:shootId/takes`

`multipart/form-data` with header `Idempotency-Key: <unique-key>`:
- `file`: full-sensor upright JPEG (`EXIF` GPS stripped)
- `poseGroupKey`: pose identifier
- `takeIndex`: `1..N`
- `lookId` *(optional)*
- `captureMeta` *(optional JSON string)*

Response: `{ "takeId": "...", "poseId": "...", "poseGroupKey": "...", "takeIndex": 1, "width": 4032, "height": 3024, "idempotentReplay": false }`

### `POST /api/v1/shoots/:shootId/submit`

JSON body: `{ "curationMode": "ai_review" | "manual", "selectedTakeIds": ["..."] }`

Marks the shoot as `complete`.

### `POST /api/v1/retouch-submissions`

Used when a client selects 1+ standalone photos from Cadre's Contact Sheet (built-in pose packs, *Pose Like This*, or *Free-Shoot*) and sends them to a studio with capability `retouching`.

`multipart/form-data` with header `Idempotency-Key: <unique-key>`:
- `files`: one or more JPEG blobs
- `retouchNote` *(optional plain text)*
- `captureMeta` *(optional JSON array of `{ filename, width, height, shotTitle }`)*

Response:

```json
{
  "submissionId": "ret_xyz789",
  "uploadedCount": 3,
  "portalUrl": "https://studio.example.com/orders/ret_xyz789"
}
```

`portalUrl` is optional; when present, Cadre displays a link so the user finishes review/checkout externally in their browser.

## 5. Remote Partner Directory Schema

When `VITE_CADRE_DIRECTORY_URL` is configured, Cadre **lazy-fetches** this JSON **only** when the user opens the *Studios & Retouchers* tab (zero launch-time beacons):

```json
{
  "schemaVersion": "1.0",
  "updatedAt": "2026-12-25T00:00:00Z",
  "studios": [
    {
      "id": "example-studio",
      "name": "Northlight Portraits",
      "tagline": "Natural light headshots & subtle editorial retouching",
      "capabilities": ["guided_shoot", "retouching"],
      "connectUrl": "https://studio.example.com/cadre",
      "region": "Remote / Worldwide",
      "theme": {
        "accentColor": "#C8A97E",
        "surfaceTint": "warm-noir"
      }
    }
  ]
}
```
