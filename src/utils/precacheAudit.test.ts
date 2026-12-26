import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function collectRuntimeSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRuntimeSourceFiles(fullPath));
    } else if (
      entry.isFile() &&
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.test.tsx')
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('PWA precache audit & zero-beacon hygiene', () => {
  it('sync-vision-assets.mjs allow-lists vision_wasm_internal and excludes/removes vision_wasm_module_internal', () => {
    const syncScript = readProjectFile('scripts/sync-vision-assets.mjs');

    expect(syncScript).toContain("'vision_wasm_internal.js'");
    expect(syncScript).toContain("'vision_wasm_internal.wasm'");

    // Must not allow-list the ~14.4 MiB module variant
    expect(syncScript).not.toContain("'vision_wasm_module_internal.js'");
    expect(syncScript).not.toContain("'vision_wasm_module_internal.wasm'");

    // Must actively clean up stale vision_wasm_module_internal files
    expect(syncScript).toContain('vision_wasm_module_internal');
    expect(syncScript).toMatch(/rmSync|unlinkSync/);

    // Must preserve offline model downloads
    expect(syncScript).toContain('pose_landmarker_lite.task');
    expect(syncScript).toContain('face_landmarker.task');

    // Verify synced public/mediapipe/wasm directory (if present) contains no module variant
    const wasmDir = path.join(rootDir, 'public', 'mediapipe', 'wasm');
    if (fs.existsSync(wasmDir)) {
      const files = fs.readdirSync(wasmDir);
      expect(files.some((f) => f.includes('vision_wasm_module_internal'))).toBe(false);
    }
  });

  it('vite.config.ts prunes jpg/woff from precache and uses same-origin CacheFirst for /samples/', () => {
    const viteConfig = readProjectFile('vite.config.ts');

    // globPatterns excludes .jpg and legacy .woff while retaining .woff2, .wasm, .task
    const globPatternsMatch = viteConfig.match(/globPatterns:\s*\[([^\]]+)\]/);
    expect(globPatternsMatch).not.toBeNull();
    const globPatternsText = globPatternsMatch?.[1] ?? '';
    expect(globPatternsText).toContain('woff2');
    expect(globPatternsText).toContain('wasm');
    expect(globPatternsText).toContain('task');
    expect(globPatternsText).not.toMatch(/\bjpg\b/);
    expect(globPatternsText).not.toMatch(/\bwoff\b(?!2)/);

    // globIgnores excludes samples/**, audio/**, marketing/**, and vision_wasm_module_internal.*
    expect(viteConfig).toContain("'samples/**'");
    expect(viteConfig).toContain("'marketing/**'");
    expect(viteConfig).toContain("'**/vision_wasm_module_internal.*'");

    // Retains 15 MiB ceiling for vision_wasm_internal.wasm + .task models
    expect(viteConfig).toContain('maximumFileSizeToCacheInBytes: 15 * 1024 * 1024');

    // Runtime caching uses same-origin CacheFirst for /samples/
    expect(viteConfig).toContain('runtimeCaching');
    expect(viteConfig).toContain('sameOrigin');
    expect(viteConfig).toContain("url.pathname.startsWith('/samples/')");
    expect(viteConfig).toContain("handler: 'CacheFirst'");
    expect(viteConfig).toContain("cacheName: 'cadre-samples-v1'");
    expect(viteConfig).toContain('maxEntries: 16');
    expect(viteConfig).toContain('maxAgeSeconds: 2592000');

    // Zero external URLs in vite.config.ts
    expect(viteConfig).not.toMatch(/https?:\/\//);
  });

  it('index.html and src/ runtime code contain zero third-party network beacons or CDN URLs', () => {
    const indexHtml = readProjectFile('index.html');
    expect(indexHtml).not.toMatch(/https?:\/\//i);
    expect(indexHtml).not.toMatch(/sendBeacon|gtag|analytics|fonts\.googleapis|jsdelivr|unpkg|esm\.sh/i);

    const runtimeFiles = collectRuntimeSourceFiles(path.join(rootDir, 'src'));
    expect(runtimeFiles.length).toBeGreaterThan(0);

    const externalUrls: Array<{ file: string; match: string }> = [];
    const forbiddenBeaconPatterns =
      /sendBeacon|gtag\(|google-analytics|googletagmanager|fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|esm\.sh|storage\.googleapis\.com/i;

    for (const filePath of runtimeFiles) {
      const relPath = path.relative(rootDir, filePath);
      const content = fs.readFileSync(filePath, 'utf8');

      expect(content, `${relPath} must not contain analytics/CDN beacon patterns`).not.toMatch(
        forbiddenBeaconPatterns
      );

      // Check for any http(s):// URLs with a host; only synthetic local URI normalization is permitted
      // in camera runtime code, plus explicit static docs/repo links strictly inside src/site/.
      const isSiteFile = relPath.startsWith(`src${path.sep}site${path.sep}`);
      const urlMatches = content.match(/https?:\/\/[^\s'"`)`]+/gi) ?? [];
      for (const rawUrl of urlMatches) {
        if (rawUrl === 'https://cadre.local/') {
          continue;
        }
        if (
          isSiteFile &&
          (rawUrl === 'https://github.com/terratrax/cadre' ||
            rawUrl.startsWith('https://cadre.clarovi.io') ||
            rawUrl === 'https://your-studio.example' ||
            rawUrl === 'https://studio.example.com' ||
            rawUrl === 'https://studio.example' ||
            rawUrl === 'http://www.w3.org/2000/svg')
        ) {
          continue;
        }
        externalUrls.push({ file: relPath, match: rawUrl });
      }
    }

    expect(externalUrls).toEqual([]);
  });

  it('when dist/sw.js is built, precache stays <= 25 MiB with zero samples/*.jpg or module wasm entries', () => {
    const distDir = path.join(rootDir, 'dist');
    const distSwPath = path.join(distDir, 'sw.js');
    if (!fs.existsSync(distSwPath)) {
      return;
    }

    const swContent = fs.readFileSync(distSwPath, 'utf8');
    expect(swContent).not.toContain('vision_wasm_module_internal');
    expect(swContent).not.toMatch(/samples\/[^"']+\.jpg/i);
    expect(swContent).not.toMatch(/marketing\//i);
    expect(swContent).not.toMatch(/\.woff"/i);
    expect(swContent).toContain('cadre-samples-v1');
    expect(swContent).not.toMatch(/https?:\/\//i);

    const precacheMatch = swContent.match(/precacheAndRoute\(\s*\[([\s\S]*?)\]\s*(?:,|\))/);
    expect(precacheMatch).not.toBeNull();

    const precacheListRaw = precacheMatch?.[1] ?? '';
    const entryUrls: string[] = [];
    for (const match of precacheListRaw.matchAll(/url\s*:\s*["']([^"']+)["']/g)) {
      entryUrls.push(match[1]);
    }
    expect(entryUrls.length).toBeGreaterThan(0);

    let totalPrecacheBytes = 0;
    for (const rawUrl of entryUrls) {
      const cleanRel = rawUrl.split('?')[0].replace(/^\/+/, '') || 'index.html';
      const filePath = path.join(distDir, cleanRel);
      expect(fs.existsSync(filePath), `Precache entry missing from dist/: ${cleanRel}`).toBe(true);
      totalPrecacheBytes += fs.statSync(filePath).size;
    }

    expect(totalPrecacheBytes).toBeGreaterThan(0);
    expect(totalPrecacheBytes).toBeLessThanOrEqual(25 * 1024 * 1024);
  });

  it('every SAMPLE_SHOOT_PACKS referenceImage exists under public/ and stays within runtime cache maxEntries (16)', () => {
    const samplesDir = path.join(rootDir, 'public', 'samples');
    const sampleFiles = fs.existsSync(samplesDir) ? fs.readdirSync(samplesDir) : [];
    expect(sampleFiles.length).toBeGreaterThan(0);
    expect(sampleFiles.length).toBeLessThanOrEqual(16);

    for (const pack of SAMPLE_SHOOT_PACKS) {
      for (const shot of pack.shots) {
        expect(shot.referenceImage).toBeTruthy();
        const rel = String(shot.referenceImage).replace(/^\/+/, '');
        const full = path.join(rootDir, 'public', rel);
        expect(fs.existsSync(full), `Missing sample asset for ${shot.id}: ${rel}`).toBe(true);
      }
    }
  });
});
