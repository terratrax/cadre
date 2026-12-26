import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const wasmSrcDir = path.join(rootDir, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmDestDir = path.join(rootDir, 'public', 'mediapipe', 'wasm');
const modelsDestDir = path.join(rootDir, 'public', 'mediapipe', 'models');

const MODELS = [
  {
    name: 'pose_landmarker_lite.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  },
  {
    name: 'face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  },
];

const ALLOWED_WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
];

function syncWasm() {
  if (!fs.existsSync(wasmSrcDir)) {
    throw new Error(`MediaPipe WASM source directory not found: ${wasmSrcDir}`);
  }
  fs.mkdirSync(wasmDestDir, { recursive: true });

  // Actively remove stale/unused WASM variants (e.g., vision_wasm_module_internal.* ~14.4 MiB)
  const existingEntries = fs.readdirSync(wasmDestDir, { withFileTypes: true });
  let removed = 0;
  for (const entry of existingEntries) {
    if (!ALLOWED_WASM_FILES.includes(entry.name) || entry.name.startsWith('vision_wasm_module_internal')) {
      const stalePath = path.join(wasmDestDir, entry.name);
      fs.rmSync(stalePath, { recursive: true, force: true });
      removed++;
    }
  }

  let copied = 0;
  for (const fileName of ALLOWED_WASM_FILES) {
    const src = path.join(wasmSrcDir, fileName);
    if (!fs.existsSync(src)) {
      throw new Error(`Required MediaPipe WASM asset not found: ${src}`);
    }
    const dest = path.join(wasmDestDir, fileName);
    fs.copyFileSync(src, dest);
    copied++;
  }
  console.log(
    `Synced ${copied} MediaPipe WASM files -> public/mediapipe/wasm${removed > 0 ? ` (removed ${removed} stale)` : ''}`
  );
}

async function syncModels() {
  fs.mkdirSync(modelsDestDir, { recursive: true });
  for (const model of MODELS) {
    const dest = path.join(modelsDestDir, model.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      console.log(`Model cached: public/mediapipe/models/${model.name}`);
      continue;
    }
    console.log(`Downloading ${model.name}...`);
    const res = await fetch(model.url);
    if (!res.ok) {
      throw new Error(`Failed to download ${model.url}: HTTP ${res.status} ${res.statusText}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      throw new Error(`Downloaded empty file from ${model.url}`);
    }
    fs.writeFileSync(dest, buf);
    console.log(`Saved ${model.name} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
  }
}

async function main() {
  syncWasm();
  await syncModels();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
