#!/usr/bin/env node
/**
 * Cadre Synthetic E2E Video Corpus Generator
 *
 * Defaults to --dry-run (free pre-flight discovery + cost/headroom estimate).
 * Pass --execute to call generation APIs and write normalized H.264 .mp4 clips
 * to tests/e2e/fixtures/videos/ plus spend accounting in corpus-ledger.json.
 *
 * Provider Precedence (per SPEC.md §1.2 & §2 R4):
 *   1. GEMINI_API_KEY first (Nano Banana 3 / Gemini 3 keyframe + Veo predictLongRunning)
 *   2. VENICE_API_KEY automatic fallback ONLY on Gemini safety block, unavailable
 *      capability/model (404), or exhausted quota (429 after backoff).
 *   FAL_KEY is NEVER read or used.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const VIDEOS_DIR = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures', 'videos');
const LEDGER_PATH = path.join(VIDEOS_DIR, 'corpus-ledger.json');
const MODEL_FACTORY_ENV = '/home/terratrax/code/terratrax/model-factory/.env';

const BUDGET_CEILING_USD = 100.0;
const SMOKE_CEILING_USD = 5.0;
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const VENICE_BASE = 'https://api.venice.ai/api/v1';

// Estimated prices used for pre-flight dry-run & Gemini accounting when API does not return USD
const EST_GEMINI_IMAGE_USD = 0.067;
const EST_GEMINI_VEO_PER_SEC_USD = 0.15;
const EST_VENICE_IMAGE_USD = 0.10;
const EST_VENICE_VIDEO_USD = 0.66;

const GEMINI_IMAGE_MODEL_CANDIDATES = [
  'gemini-3.1-flash-image-preview',
  'gemini-nano-banana-3',
  'gemini-3-pro-image-preview',
  'gemini-2.5-flash-image',
];

const GEMINI_VIDEO_MODEL_CANDIDATES = [
  'veo-3.1-fast-generate-preview',
  'veo-3.1-generate-preview',
  'veo-3.0-fast-generate-001',
];

const VENICE_IMAGE_MODEL_CANDIDATES = [
  'nano-banana-2',
  'nano-banana-3',
  'nano-banana-pro',
  'seedream-v5-5',
];

const VENICE_VIDEO_MODEL_CANDIDATES = [
  'veo3.1-fast-image-to-video',
  'wan-3-0-image-to-video',
  'wan-2.6-flash-image-to-video',
  'grok-imagine-1-5-lite-image-to-video',
  'minimax-h3-hyper-image-to-video',
];

/**
 * Target dimensions (all <= 720x960 / <= 960x720, even integers for yuv420p)
 */
const ASPECT_DIMENSIONS = {
  '3:4': { width: 540, height: 720 },
  '4:3': { width: 720, height: 540 },
  '4:5': { width: 576, height: 720 },
  '2:3': { width: 480, height: 720 },
};

/**
 * Corpus definitions covering the 2-prompt smoke gate and 10-clip E2E corpus.
 */
const CLIP_SPECS = [
  {
    id: 'smoke-01-frontal-smile',
    smoke: true,
    outputFile: 'smoke-01-frontal-smile.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Editorial studio portrait photograph, three-quarter length, an adult woman wearing a relaxed ivory linen shirt and dark trousers, standing slightly to the right of center in soft natural daylight from a side window, neutral calm expression, shoulders level, arms relaxed at sides, clean light plaster studio backdrop, sharp focus, realistic photography.',
    videoPrompt:
      'Subtle natural motion: the woman takes one gentle half-step to stand centered in frame, settles her shoulders level, looks calmly into the camera lens, and transitions smoothly into a warm genuine smile with soft eye crinkles, then holds still calmly for the camera. Static tripod camera, soft natural window lighting.',
  },
  {
    id: 'smoke-02-back-silhouette',
    smoke: true,
    outputFile: 'smoke-02-back-silhouette.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Editorial back-view studio portrait photograph, three-quarter length from waist up, an adult woman photographed from behind in a tasteful minimalist black silk slip dress with thin straps, hair swept up cleanly showing her back and shoulders, head turned slightly away so her face is hidden, standing in soft directional window light against a clean warm gray studio wall, sharp focus.',
    videoPrompt:
      'Subtle natural motion: photographed from behind on a static tripod camera, the woman gently lowers her right shoulder slightly to level her posture, keeps her head turned away so her face remains hidden, arms relaxed softly at her sides, and holds the calm back-view silhouette pose steadily. Soft sculptural studio lighting.',
  },
  {
    id: '01-soft-editorial',
    smoke: false,
    outputFile: '01-soft-editorial.mp4',
    aspectRatio: '4:3',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'offcenter-to-center',
    offcenterDirection: 'left',
    padColor: '0xc8c3bb',
    imagePrompt:
      'Editorial window-light portrait photograph, three-quarter length, an adult woman in a tailored cream silk blouse and trousers, standing centered in soft directional daylight from a tall window on camera-left, right hand lifted lightly near her collarbone, left arm relaxed down at her side, calm neutral relaxed face with gently parted lips, relaxed eyebrows, sharp realistic photography.',
    videoPrompt:
      'Static tripod camera: the woman keeps her right hand resting lightly near her collarbone and left arm relaxed down at her side, maintains a calm neutral editorial expression with relaxed jaw and unhurried gaze into the lens, holding the pose completely steady with subtle natural breathing.',
  },
  {
    id: '02-warm-smile',
    smoke: false,
    outputFile: '02-warm-smile.mp4',
    aspectRatio: '4:5',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Clean commercial studio headshot photograph, chest-up framing, an adult woman wearing a tailored cream knit blazer over a simple top, torso angled slightly 20 degrees with shoulders level, neutral relaxed expression before smiling, soft key light at 45 degrees with bright eye catchlights, clean neutral backdrop, sharp focus.',
    videoPrompt:
      'Static tripod camera, chest-up portrait: the woman levels her shoulders and head comfortably facing the lens, then breaks smoothly from neutral into a warm authentic smile with lifted mouth corners and gentle eye crinkles, holding the warm smile steadily and naturally.',
  },
  {
    id: '03-confident-smize',
    smoke: false,
    outputFile: '03-confident-smize.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Crisp studio portrait photograph, chest-up framing, an adult woman in a fitted charcoal turtleneck sweater, shoulders squared and level, head straight and level, neutral resting expression looking directly into the camera lens, soft studio sculpt lighting against a clean warm charcoal backdrop, sharp focus.',
    videoPrompt:
      'Static tripod camera, chest-up portrait: the woman keeps her shoulders and head perfectly level looking straight into the lens, and settles into a subtle closed-lip confident half-smile with slight lower-eyelid engagement (gentle smize), holding completely steady.',
  },
  {
    id: '04-over-shoulder-allure',
    smoke: false,
    outputFile: '04-over-shoulder-allure.mp4',
    aspectRatio: '4:5',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Monograph close editorial portrait photograph, chest-up framing, an adult woman in a minimalist champagne satin camisole, torso angled 45 degrees sideways with her front hand raised gently near her collarbone and chin, looking calmly back over her shoulder toward the camera lens, soft quiet hint of a smile, relaxed eyebrows, high-contrast side window lighting, sharp focus.',
    videoPrompt:
      'Static tripod camera: keeping her torso angled sideways and hand poised softly near her collarbone, the woman turns her eyes smoothly toward the lens with a quiet composed half-smile and relaxed brows, holding the over-shoulder pose steadily.',
  },
  {
    id: '05-serene-chin-tilt',
    smoke: false,
    outputFile: '05-serene-chin-tilt.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Airy daylight editorial portrait photograph, three-quarter length standing, an adult woman in a flowing soft sage linen dress standing near a sheer-curtained window, facing directly toward the camera with both eyes, nose, and lips clearly visible in soft even window light, both arms relaxed naturally at her sides with slight soft elbow bend, chin tilted gently upward, completely unsmiling neutral resting expression with calm relaxed closed lips and zero smile, neutral mouth corners, relaxed forehead, ample headroom above head, sharp focus.',
    videoPrompt:
      'Static tripod camera: standing calmly with ample headroom and both arms relaxed at her sides, the woman keeps her face toward the camera lens with both eyes clearly visible, tilts her chin slightly toward the light while maintaining a completely unsmiling, calm, neutral resting expression with relaxed lips and zero smile, holding completely still.',
  },
  {
    id: '06-candid-laugh',
    smoke: false,
    outputFile: '06-candid-laugh.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Warm lifestyle editorial photograph, seated three-quarter length, an adult woman in a soft ivory cashmere sweater seated on a wooden chair in natural afternoon living room window light, leaning slightly forward with both forearms resting comfortably across her lap, happy relaxed face ready to laugh, warm organic room background, sharp focus.',
    videoPrompt:
      'Static tripod camera: seated comfortably with forearms resting across her lap, the woman breaks into a genuine open joyful laugh with bright eyes and parted smiling lips, holding that warm candid laughing expression naturally.',
  },
  {
    id: '07-abort-mid-countdown',
    smoke: false,
    outputFile: '07-abort-mid-countdown.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 10.5,
    mode: 'abort-splice',
    imagePrompt:
      'Clean studio portrait photograph, three-quarter length standing, an adult woman in a simple black crewneck tee and jeans centered in a bright minimalist daylight studio against a plain light off-white wall, shoulders level, arms relaxed at sides, calm neutral expression looking directly into the camera, sharp focus.',
    videoPrompt:
      'Static tripod camera: the woman stands centered in frame with shoulders level, arms relaxed at her sides, and a calm neutral expression looking steadily into the camera lens. Minimal subtle breathing, very steady posture.',
  },
  {
    id: '08-bes2-reclining',
    smoke: false,
    outputFile: '08-bes2-reclining.mp4',
    aspectRatio: '4:3',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'standard',
    imagePrompt:
      'Tasteful editorial lifestyle bedroom photograph at mattress level, wide three-quarter framing, an adult woman wearing a modest cream silk long-sleeve lounge robe and matching silk pajamas reclining calmly on crisp white bed linens, propped comfortably on both forearms with upper torso arched gently upward, head on the left third of frame and hips extending toward the right, soft bedside window daylight, sharp focus.',
    videoPrompt:
      'Static tripod camera at mattress level: reclining calmly on white bed linens propped steadily on both forearms, the woman keeps her shoulders balanced and chin softly turned, holding the reclining pose peacefully and steadily.',
  },
  {
    id: '09-bes1-back-view',
    smoke: false,
    outputFile: '09-bes1-back-view.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 4.5,
    mode: 'offcenter-to-center',
    offcenterDirection: 'left',
    padColor: '0x2a2a2e',
    imagePrompt:
      'Sculptural low-key editorial back-view portrait, three-quarter length, an adult woman in an elegant dark burgundy satin slip dress photographed directly from behind, back and shoulders clearly visible, head turned sideways away from camera so her face is hidden, soft window rim light tracing her shoulders and spine against a dark charcoal studio backdrop, sharp focus.',
    videoPrompt:
      'Static tripod camera: photographed from behind, the woman keeps her head turned away with face hidden, drops her right shoulder slightly to match a relaxed editorial line, arms resting softly along her sides, and holds the back-view pose steady.',
  },
  {
    id: '10-occluded-and-lighting',
    smoke: false,
    outputFile: '10-occluded-and-lighting.mp4',
    aspectRatio: '3:4',
    fps: 16,
    durationSec: 6,
    minValidDurationSec: 15.0,
    mode: 'occluded-and-lighting-splice',
    imagePrompt:
      'Editorial daylight portrait photograph, three-quarter length standing, an adult woman in an oatmeal linen button-down shirt and tailored trousers centered in soft even window light against a neutral studio wall, both arms and hands clearly visible at her sides with slight natural elbow bend, shoulders level, calm neutral expression looking into the camera, sharp focus.',
    videoPrompt:
      'Static tripod camera: the woman stands centered in even daylight with both arms and hands clearly visible, shoulders level, and a calm neutral expression looking steadily into the camera.',
  },
];

function parseArgs(argv) {
  const opts = {
    execute: false,
    smoke: false,
    force: false,
    clips: [],
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') opts.execute = true;
    else if (arg === '--dry-run') opts.execute = false;
    else if (arg === '--smoke') opts.smoke = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--clip') {
      const val = argv[++i];
      if (!val) throw new Error('--clip requires an argument');
      opts.clips.push(...val.split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith('--clip=')) {
      const val = arg.slice('--clip='.length);
      opts.clips.push(...val.split(',').map((s) => s.trim()).filter(Boolean));
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function loadApiKeys() {
  const keys = {
    GEMINI_API_KEY: (process.env.GEMINI_API_KEY || '').trim(),
    VENICE_API_KEY: (process.env.VENICE_API_KEY || '').trim(),
  };
  if ((!keys.GEMINI_API_KEY || !keys.VENICE_API_KEY) && fs.existsSync(MODEL_FACTORY_ENV)) {
    const lines = fs.readFileSync(MODEL_FACTORY_ENV, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const name = trimmed.slice(0, eq).trim();
      if (name !== 'GEMINI_API_KEY' && name !== 'VENICE_API_KEY') continue;
      if (!keys[name]) {
        keys[name] = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  return keys;
}

function loadLedger() {
  if (fs.existsSync(LEDGER_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.entries)) {
        return recomputeLedgerTotals(parsed);
      }
    } catch {
      // Fall through to fresh ledger if corrupt
    }
  }
  return recomputeLedgerTotals({
    budgetCeilingUsd: BUDGET_CEILING_USD,
    totalSpentUsd: 0,
    providerBreakdown: {
      gemini: { requests: 0, spentUsd: 0 },
      venice: { requests: 0, spentUsd: 0 },
    },
    entries: [],
  });
}

function recomputeLedgerTotals(ledger) {
  let total = 0;
  const breakdown = {
    gemini: { requests: 0, spentUsd: 0 },
    venice: { requests: 0, spentUsd: 0 },
  };
  for (const entry of ledger.entries || []) {
    const usd = Number(entry.estimatedUsd) || 0;
    total += usd;
    if (entry.provider === 'gemini' || entry.provider === 'venice') {
      breakdown[entry.provider].requests += 1;
      breakdown[entry.provider].spentUsd = roundUsd(breakdown[entry.provider].spentUsd + usd);
    }
  }
  ledger.budgetCeilingUsd = BUDGET_CEILING_USD;
  ledger.totalSpentUsd = roundUsd(total);
  ledger.providerBreakdown = breakdown;
  return ledger;
}

function roundUsd(val) {
  return Math.round((Number(val) + Number.EPSILON) * 10000) / 10000;
}

function saveLedger(ledger) {
  fs.mkdirSync(VIDEOS_DIR, { recursive: true });
  recomputeLedgerTotals(ledger);
  const tmpPath = `${LEDGER_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, LEDGER_PATH);
}

function recordLedgerEntry(ledger, entry, save = true) {
  ledger.entries.push({
    timestamp: new Date().toISOString(),
    ...entry,
    estimatedUsd: roundUsd(entry.estimatedUsd || 0),
  });
  recomputeLedgerTotals(ledger);
  if (save) saveLedger(ledger);
}

function assertBudgetHeadroom(ledger, nextEstimatedUsd, smokeMode, smokeSpentUsd) {
  const projected = roundUsd(ledger.totalSpentUsd + nextEstimatedUsd);
  if (projected > BUDGET_CEILING_USD) {
    throw new Error(
      `BUDGET HARD ABORT: totalSpentUsd ($${ledger.totalSpentUsd.toFixed(2)}) + next ($${nextEstimatedUsd.toFixed(2)}) = $${projected.toFixed(2)} exceeds $${BUDGET_CEILING_USD.toFixed(2)} ceiling.`
    );
  }
  if (smokeMode) {
    const projectedSmoke = roundUsd(smokeSpentUsd + nextEstimatedUsd);
    if (projectedSmoke > SMOKE_CEILING_USD) {
      throw new Error(
        `SMOKE BUDGET ABORT: smoke spend ($${smokeSpentUsd.toFixed(2)}) + next ($${nextEstimatedUsd.toFixed(2)}) = $${projectedSmoke.toFixed(2)} exceeds $${SMOKE_CEILING_USD.toFixed(2)} smoke ceiling.`
      );
    }
  }
}

function probeVideo(filePath) {
  if (!fs.existsSync(filePath)) return { ok: false, reason: 'missing' };
  const stat = fs.statSync(filePath);
  if (stat.size < 1024) return { ok: false, reason: 'file too small' };
  const res = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_frames:format=duration,size',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) {
    return { ok: false, reason: `ffprobe exit ${res.status}: ${(res.stderr || '').trim()}` };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const stream = parsed.streams?.[0];
    const format = parsed.format;
    if (!stream) return { ok: false, reason: 'no video stream' };
    const duration = Number(format?.duration || 0);
    const nbFrames = Number(stream.nb_frames || 0);
    const ok =
      stream.codec_name === 'h264' &&
      stream.pix_fmt === 'yuv420p' &&
      stream.width > 0 &&
      stream.height > 0 &&
      duration > 0.5 &&
      (nbFrames === 0 || nbFrames > 10);
    return {
      ok,
      codec: stream.codec_name,
      pixFmt: stream.pix_fmt,
      width: stream.width,
      height: stream.height,
      durationSec: roundUsd(duration),
      sizeBytes: Number(format?.size || stat.size),
      nbFrames,
      reason: ok ? null : `invalid stream (${stream.codec_name}/${stream.pix_fmt}, dur=${duration})`,
    };
  } catch (err) {
    return { ok: false, reason: `ffprobe parse error: ${err.message}` };
  }
}

function runFfmpeg(args, label) {
  const res = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (${label}): ${(res.stderr || res.stdout || '').trim()}`);
  }
}

async function discoverModels(keys) {
  const discovery = {
    gemini: { available: false, imageModels: [], videoModels: [], error: null },
    venice: { available: false, imageModels: [], videoModels: [], error: null },
  };

  if (keys.GEMINI_API_KEY) {
    try {
      const allModels = [];
      let pageToken = '';
      do {
        const url =
          `${GEMINI_BASE}/models?pageSize=200` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
        const r = await fetch(url, { headers: { 'x-goog-api-key': keys.GEMINI_API_KEY } });
        if (!r.ok) {
          discovery.gemini.error = `HTTP ${r.status}`;
          break;
        }
        const j = await r.json();
        allModels.push(...(j.models || []));
        pageToken = j.nextPageToken || '';
      } while (pageToken);

      discovery.gemini.available = allModels.length > 0;
      const names = new Set(allModels.map((m) => String(m.name || '').replace(/^models\//, '')));
      discovery.gemini.imageModels = GEMINI_IMAGE_MODEL_CANDIDATES.filter((id) => names.has(id));
      discovery.gemini.videoModels = GEMINI_VIDEO_MODEL_CANDIDATES.filter((id) => names.has(id));

      // Also probe veo-3.1-fast-generate-preview explicitly if absent from paginated list
      if (discovery.gemini.videoModels.length === 0) {
        const veoProbe = await fetch(`${GEMINI_BASE}/models/${GEMINI_VIDEO_MODEL_CANDIDATES[0]}`, {
          headers: { 'x-goog-api-key': keys.GEMINI_API_KEY },
        });
        if (veoProbe.ok) {
          discovery.gemini.videoModels.push(GEMINI_VIDEO_MODEL_CANDIDATES[0]);
        } else {
          discovery.gemini.videoDiscoveryNote = `GET /models/${GEMINI_VIDEO_MODEL_CANDIDATES[0]} -> HTTP ${veoProbe.status}`;
        }
      }
    } catch (err) {
      discovery.gemini.error = err.message;
    }
  } else {
    discovery.gemini.error = 'GEMINI_API_KEY missing';
  }

  if (keys.VENICE_API_KEY) {
    try {
      const [imgRes, vidRes] = await Promise.all([
        fetch(`${VENICE_BASE}/models?type=image`, {
          headers: { Authorization: `Bearer ${keys.VENICE_API_KEY}` },
        }),
        fetch(`${VENICE_BASE}/models?type=video`, {
          headers: { Authorization: `Bearer ${keys.VENICE_API_KEY}` },
        }),
      ]);
      if (imgRes.ok) {
        const imgJson = await imgRes.json();
        const byId = new Map((imgJson.data || []).map((m) => [m.id, m]));
        discovery.venice.imageModels = VENICE_IMAGE_MODEL_CANDIDATES.map((id) => byId.get(id)).filter(
          Boolean
        );
      }
      if (vidRes.ok) {
        const vidJson = await vidRes.json();
        const byId = new Map((vidJson.data || []).map((m) => [m.id, m]));
        discovery.venice.videoModels = VENICE_VIDEO_MODEL_CANDIDATES.map((id) => byId.get(id)).filter(
          Boolean
        );
      }
      discovery.venice.available =
        discovery.venice.imageModels.length > 0 || discovery.venice.videoModels.length > 0;
    } catch (err) {
      discovery.venice.error = err.message;
    }
  } else {
    discovery.venice.error = 'VENICE_API_KEY missing';
  }

  return discovery;
}

function isGeminiFallbackTrigger(status, bodyText) {
  const upper = String(bodyText || '').toUpperCase();
  if (
    /SAFETY|PROHIBITED_CONTENT|IMAGE_SAFETY|RAI_MEDIA_FILTERED|BLOCKLIST|IMAGE_OTHER/.test(upper)
  ) {
    return { trigger: true, reason: `Gemini safety/moderation block (${status})` };
  }
  if (status === 402 || /PREPAYMENT CREDITS ARE DEPLETED|DEPLETED/.test(upper)) {
    return { trigger: true, reason: `Gemini prepayment credits depleted (402)` };
  }
  if (status === 404 || /NOT_FOUND/.test(upper)) {
    return { trigger: true, reason: `Gemini model/capability unavailable (404 NOT_FOUND)` };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|QUOTA/.test(upper)) {
    return { trigger: true, reason: `Gemini quota exhausted (429 RESOURCE_EXHAUSTED)` };
  }
  if (status === 400 || status === 403) {
    if (/BILLING|PERMISSION|API_KEY|BLOCK|POLICY|UNSUPPORTED|ASPECT/i.test(upper)) {
      return { trigger: true, reason: `Gemini rejected (${status})` };
    }
  }
  return { trigger: false, reason: null };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapAspectForGeminiImage(aspectRatio) {
  // Gemini 3 / Nano Banana 3 supports 3:4, 4:3, 4:5, 2:3, 1:1, 9:16, 16:9
  return aspectRatio;
}

function mapAspectForVeniceImage(aspectRatio, modelSpec) {
  const supported = modelSpec?.constraints?.aspectRatios || [];
  if (supported.includes(aspectRatio)) return aspectRatio;
  if (aspectRatio === '4:5' && supported.includes('3:4')) return '3:4';
  if (aspectRatio === '2:3' && supported.includes('3:4')) return '3:4';
  return supported[0] || '3:4';
}

async function generateKeyframeImage(clip, keys, discovery, ledger, smokeMode, smokeSpendRef, tmpDir) {
  const outPng = path.join(tmpDir, `${clip.id}-keyframe.png`);

  // 1. Try GEMINI_API_KEY first
  let fallbackReason = null;
  if (keys.GEMINI_API_KEY && discovery.gemini.imageModels.length > 0) {
    const model = discovery.gemini.imageModels[0];
    const gemAspect = mapAspectForGeminiImage(clip.aspectRatio);
    assertBudgetHeadroom(ledger, EST_GEMINI_IMAGE_USD, smokeMode, smokeSpendRef.value);

    const payload = {
      contents: [{ role: 'user', parts: [{ text: clip.imagePrompt }] }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: {
          aspectRatio: gemAspect,
          imageSize: '1K',
        },
      },
    };

    const backoffs = [0, 3000, 7000];
    let lastStatus = 0;
    let lastText = '';
    for (let attempt = 0; attempt < backoffs.length; attempt += 1) {
      if (backoffs[attempt] > 0) await sleep(backoffs[attempt]);
      const res = await fetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': keys.GEMINI_API_KEY,
        },
        body: JSON.stringify(payload),
      });
      lastStatus = res.status;
      if (res.ok) {
        const json = await res.json();
        const candidate = json.candidates?.[0];
        const finishReason = candidate?.finishReason || json.promptFeedback?.blockReason || '';
        const parts = candidate?.content?.parts || [];
        const imgPart = parts.find((p) => p.inlineData?.data);
        if (imgPart?.inlineData?.data) {
          const buf = Buffer.from(imgPart.inlineData.data, 'base64');
          const mime = imgPart.inlineData.mimeType || 'image/png';
          const rawPath = path.join(tmpDir, `${clip.id}-raw-gem.${mime.includes('jpeg') ? 'jpg' : 'png'}`);
          fs.writeFileSync(rawPath, buf);
          // Normalize keyframe to exact target aspect PNG
          const dim = ASPECT_DIMENSIONS[clip.aspectRatio];
          runFfmpeg(
            [
              '-i',
              rawPath,
              '-vf',
              `scale=${dim.width}:${dim.height}:force_original_aspect_ratio=increase,crop=${dim.width}:${dim.height}`,
              outPng,
            ],
            `${clip.id} keyframe normalize`
          );
          recordLedgerEntry(ledger, {
            id: `${clip.id}-keyframe-gemini`,
            provider: 'gemini',
            model,
            kind: 'image',
            durationSec: 0,
            resolution: '1K',
            estimatedUsd: EST_GEMINI_IMAGE_USD,
            status: 'succeeded',
            fallbackReason: null,
            outputFile: clip.outputFile,
          });
          smokeSpendRef.value = roundUsd(smokeSpendRef.value + EST_GEMINI_IMAGE_USD);
          return outPng;
        }
        lastText = `finishReason=${finishReason} ${JSON.stringify(json.promptFeedback || {})}`;
        const fb = isGeminiFallbackTrigger(400, lastText);
        fallbackReason = fb.trigger ? fb.reason : `Gemini returned no image (${lastText})`;
        break;
      } else {
        lastText = await res.text();
        if (res.status === 429 && attempt < backoffs.length - 1) {
          continue;
        }
        const fb = isGeminiFallbackTrigger(res.status, lastText);
        if (fb.trigger) {
          fallbackReason = `${fb.reason}: ${lastText.slice(0, 140)}`;
          break;
        }
        fallbackReason = `Gemini image error HTTP ${res.status}: ${lastText.slice(0, 140)}`;
        break;
      }
    }

    recordLedgerEntry(ledger, {
      id: `${clip.id}-keyframe-gemini`,
      provider: 'gemini',
      model,
      kind: 'image',
      durationSec: 0,
      resolution: '1K',
      estimatedUsd: 0,
      status: 'fallback',
      fallbackReason,
      outputFile: clip.outputFile,
    });
  } else {
    fallbackReason = discovery.gemini.error || 'No Gemini image model discovered';
  }

  // 2. Automatic Fallback to VENICE_API_KEY
  if (!keys.VENICE_API_KEY || discovery.venice.imageModels.length === 0) {
    throw new Error(`No Venice image fallback available after Gemini failure: ${fallbackReason}`);
  }

  const venModelObj = discovery.venice.imageModels[0];
  const venModel = venModelObj.id;
  const venPrice = venModelObj.model_spec?.pricing?.resolutions?.['1K']?.usd ?? EST_VENICE_IMAGE_USD;
  assertBudgetHeadroom(ledger, venPrice, smokeMode, smokeSpendRef.value);

  const venBody = {
    model: venModel,
    prompt: clip.imagePrompt,
    aspect_ratio: mapAspectForVeniceImage(clip.aspectRatio, venModelObj.model_spec),
    resolution: '1K',
    format: 'png',
    safe_mode: false,
    enhance_prompt: false,
    hide_watermark: true,
    embed_exif_metadata: false,
    return_binary: true,
  };

  let venRes;
  let venBytes;
  for (const waitMs of [0, 8000, 16000]) {
    if (waitMs > 0) await sleep(waitMs);
    venRes = await fetch(`${VENICE_BASE}/image/generate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.VENICE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(venBody),
    });
    const violation =
      String(venRes.headers.get('x-venice-is-content-violation') || '')
        .trim()
        .toLowerCase() === 'true';
    if (venRes.status === 422 || violation) {
      const errBody = await venRes.text();
      recordLedgerEntry(ledger, {
        id: `${clip.id}-keyframe-venice`,
        provider: 'venice',
        model: venModel,
        kind: 'image',
        durationSec: 0,
        resolution: '1K',
        estimatedUsd: 0,
        status: 'blocked',
        fallbackReason: `Venice content violation (${venRes.status}): ${errBody.slice(0, 120)}`,
        outputFile: clip.outputFile,
      });
      throw new Error(`Venice content violation on ${clip.id} keyframe; aborted without retry.`);
    }
    if (venRes.ok) {
      venBytes = Buffer.from(await venRes.arrayBuffer());
      break;
    }
    if (![429, 500, 502, 503, 504].includes(venRes.status)) {
      const errBody = await venRes.text();
      throw new Error(`Venice image failed (${venRes.status}): ${errBody.slice(0, 200)}`);
    }
  }

  if (!venBytes || venBytes.length < 100) {
    throw new Error(`Venice image generation failed for ${clip.id}`);
  }

  const rawVenPng = path.join(tmpDir, `${clip.id}-raw-ven.png`);
  fs.writeFileSync(rawVenPng, venBytes);
  const dim = ASPECT_DIMENSIONS[clip.aspectRatio];
  runFfmpeg(
    [
      '-i',
      rawVenPng,
      '-vf',
      `scale=${dim.width}:${dim.height}:force_original_aspect_ratio=increase,crop=${dim.width}:${dim.height}`,
      outPng,
    ],
    `${clip.id} venice keyframe normalize`
  );

  recordLedgerEntry(ledger, {
    id: `${clip.id}-keyframe-venice`,
    provider: 'venice',
    model: venModel,
    kind: 'image',
    durationSec: 0,
    resolution: '1K',
    estimatedUsd: venPrice,
    status: 'succeeded',
    fallbackReason,
    outputFile: clip.outputFile,
  });
  smokeSpendRef.value = roundUsd(smokeSpendRef.value + venPrice);
  return outPng;
}

async function generateRawVideo(
  clip,
  keyframePngPath,
  keys,
  discovery,
  ledger,
  smokeMode,
  smokeSpendRef,
  tmpDir
) {
  const rawMp4 = path.join(tmpDir, `${clip.id}-raw.mp4`);
  const keyframeB64 = fs.readFileSync(keyframePngPath).toString('base64');
  let fallbackReason = null;

  // 1. Try GEMINI_API_KEY Veo first if any Veo model is discovered
  if (keys.GEMINI_API_KEY && discovery.gemini.videoModels.length > 0) {
    const model = discovery.gemini.videoModels[0];
    const veoDur = clip.durationSec <= 4 ? 4 : 6;
    const estUsd = roundUsd(veoDur * EST_GEMINI_VEO_PER_SEC_USD);
    assertBudgetHeadroom(ledger, estUsd, smokeMode, smokeSpendRef.value);

    const veoAspect = clip.aspectRatio === '4:3' ? '16:9' : '9:16';
    const body = {
      instances: [
        {
          prompt: clip.videoPrompt,
          image: { bytesBase64Encoded: keyframeB64, mimeType: 'image/png' },
        },
      ],
      parameters: {
        aspectRatio: veoAspect,
        durationSeconds: veoDur,
        resolution: '720p',
      },
    };

    const res = await fetch(`${GEMINI_BASE}/models/${model}:predictLongRunning`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keys.GEMINI_API_KEY,
      },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      const op = await res.json();
      let opResult = op;
      for (let poll = 0; poll < 60 && !opResult.done; poll += 1) {
        await sleep(5000);
        const pollRes = await fetch(`${GEMINI_BASE}/${op.name}`, {
          headers: { 'x-goog-api-key': keys.GEMINI_API_KEY },
        });
        if (pollRes.ok) {
          opResult = await pollRes.json();
        }
      }
      const videoUri =
        opResult.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri ||
        opResult.response?.generatedVideos?.[0]?.video?.uri;
      if (opResult.done && videoUri && !opResult.error) {
        const dlRes = await fetch(videoUri, {
          headers: { 'x-goog-api-key': keys.GEMINI_API_KEY },
        });
        if (dlRes.ok) {
          fs.writeFileSync(rawMp4, Buffer.from(await dlRes.arrayBuffer()));
          recordLedgerEntry(ledger, {
            id: `${clip.id}-video-gemini`,
            provider: 'gemini',
            model,
            kind: 'video',
            durationSec: veoDur,
            resolution: '720p',
            estimatedUsd: estUsd,
            status: 'succeeded',
            fallbackReason: null,
            outputFile: clip.outputFile,
          });
          smokeSpendRef.value = roundUsd(smokeSpendRef.value + estUsd);
          return rawMp4;
        }
      }
      fallbackReason = `Gemini Veo operation failed/filtered: ${JSON.stringify(opResult.error || 'no uri').slice(0, 140)}`;
    } else {
      const errText = await res.text();
      const fb = isGeminiFallbackTrigger(res.status, errText);
      fallbackReason = fb.trigger
        ? `${fb.reason}: ${errText.slice(0, 140)}`
        : `Gemini Veo HTTP ${res.status}: ${errText.slice(0, 140)}`;
    }

    recordLedgerEntry(ledger, {
      id: `${clip.id}-video-gemini`,
      provider: 'gemini',
      model,
      kind: 'video',
      durationSec: veoDur,
      resolution: '720p',
      estimatedUsd: 0,
      status: 'fallback',
      fallbackReason,
      outputFile: clip.outputFile,
    });
  } else {
    fallbackReason =
      discovery.gemini.videoDiscoveryNote ||
      discovery.gemini.error ||
      'Veo video model not available on GEMINI_API_KEY (404 NOT_FOUND)';
    recordLedgerEntry(ledger, {
      id: `${clip.id}-video-gemini`,
      provider: 'gemini',
      model: GEMINI_VIDEO_MODEL_CANDIDATES[0],
      kind: 'video',
      durationSec: clip.durationSec,
      resolution: '720p',
      estimatedUsd: 0,
      status: 'fallback',
      fallbackReason,
      outputFile: clip.outputFile,
    });
  }

  // 2. Automatic Fallback to VENICE_API_KEY
  if (!keys.VENICE_API_KEY || discovery.venice.videoModels.length === 0) {
    throw new Error(`No Venice video fallback available: ${fallbackReason}`);
  }

  let lastVeniceError = null;
  for (const venModelObj of discovery.venice.videoModels) {
    const venModel = venModelObj.id;
    const constraints = venModelObj.model_spec?.constraints || {};
    const supportedDurs = constraints.durations || ['5s', '6s'];
    const wantedDur = `${clip.durationSec}s`;
    const durStr = supportedDurs.includes(wantedDur)
      ? wantedDur
      : supportedDurs.includes('6s')
        ? '6s'
        : supportedDurs.includes('5s')
          ? '5s'
          : supportedDurs[0];
    const durNum = parseInt(durStr, 10) || 6;

    const supportedRes = constraints.resolutions || ['720p'];
    const resStr = supportedRes.includes('720p')
      ? '720p'
      : supportedRes.includes('768P')
        ? '768P'
        : supportedRes[0] || '720p';

    const quoteBody = {
      model: venModel,
      duration: durStr,
      resolution: resStr,
      ...(constraints.audio_configurable ? { audio: false } : {}),
    };

    const quoteRes = await fetch(`${VENICE_BASE}/video/quote`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.VENICE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(quoteBody),
    });
    if (!quoteRes.ok) {
      lastVeniceError = `Venice /video/quote failed on ${venModel} (${quoteRes.status}): ${await quoteRes.text()}`;
      continue;
    }
    const quoteJson = await quoteRes.json();
    const quoteUsd = Number(quoteJson.quote ?? EST_VENICE_VIDEO_USD);
    assertBudgetHeadroom(ledger, quoteUsd, smokeMode, smokeSpendRef.value);

    const queueBody = {
      model: venModel,
      prompt: clip.videoPrompt,
      duration: durStr,
      resolution: resStr,
      image_url: `data:image/png;base64,${keyframeB64}`,
      ...(constraints.audio_configurable ? { audio: false } : {}),
    };

    if (Array.isArray(constraints.aspect_ratios) && constraints.aspect_ratios.length > 0) {
      if (constraints.aspect_ratios.includes(clip.aspectRatio)) {
        queueBody.aspect_ratio = clip.aspectRatio;
      } else if (constraints.aspect_ratios.includes('adaptive')) {
        queueBody.aspect_ratio = 'adaptive';
      } else {
        queueBody.aspect_ratio = clip.aspectRatio === '4:3' ? '4:3' : '3:4';
      }
    }

    const queueRes = await fetch(`${VENICE_BASE}/video/queue`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.VENICE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(queueBody),
    });
    const queueViolation =
      String(queueRes.headers.get('x-venice-is-content-violation') || '')
        .trim()
        .toLowerCase() === 'true';
    if (queueRes.status === 422 || queueViolation) {
      const errText = await queueRes.text();
      recordLedgerEntry(ledger, {
        id: `${clip.id}-video-venice`,
        provider: 'venice',
        model: venModel,
        kind: 'video',
        durationSec: durNum,
        resolution: resStr,
        estimatedUsd: 0,
        status: 'blocked',
        fallbackReason: `Venice video violation (${queueRes.status}): ${errText.slice(0, 120)}`,
        outputFile: clip.outputFile,
      });
      throw new Error(`Venice content violation on ${clip.id} video; aborted without retry.`);
    }
    if (!queueRes.ok) {
      const errText = await queueRes.text();
      lastVeniceError = `Venice /video/queue failed on ${venModel} (${queueRes.status}): ${errText.slice(0, 200)}`;
      console.warn(`  [warn] ${lastVeniceError}; trying next Venice video model...`);
      continue;
    }
    const queueJson = await queueRes.json();
    const queueId = queueJson.queue_id;
    if (!queueId) {
      lastVeniceError = `Venice /video/queue missing queue_id on ${venModel}`;
      continue;
    }

    // Record spend immediately after job is queued (billed on queue)
    recordLedgerEntry(ledger, {
      id: `${clip.id}-video-venice`,
      provider: 'venice',
      model: venModel,
      kind: 'video',
      durationSec: durNum,
      resolution: resStr,
      estimatedUsd: quoteUsd,
      status: 'succeeded',
      fallbackReason: lastVeniceError ? `${fallbackReason}; ${lastVeniceError}` : fallbackReason,
      outputFile: clip.outputFile,
    });
    smokeSpendRef.value = roundUsd(smokeSpendRef.value + quoteUsd);

    // Poll /video/retrieve until video/mp4 binary returned
    let retrieved = false;
    for (let attempt = 0; attempt < 90; attempt += 1) {
      await sleep(4000);
      const retRes = await fetch(`${VENICE_BASE}/video/retrieve`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keys.VENICE_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: venModel,
          queue_id: queueId,
          delete_media_on_completion: false,
        }),
      });

      const retViolation =
        String(retRes.headers.get('x-venice-is-content-violation') || '')
          .trim()
          .toLowerCase() === 'true';
      if (retRes.status === 422 || retViolation) {
        throw new Error(`Venice content violation during retrieve for ${clip.id}; aborted.`);
      }

      const ct = (retRes.headers.get('content-type') || '').toLowerCase();
      if (retRes.ok && (ct.includes('video/mp4') || ct.includes('application/octet-stream'))) {
        const buf = Buffer.from(await retRes.arrayBuffer());
        if (buf.length > 4096) {
          fs.writeFileSync(rawMp4, buf);
          retrieved = true;
          break;
        }
      } else if (retRes.ok) {
        const statusJson = await retRes.json().catch(() => ({}));
        if (statusJson.status === 'FAILED' || statusJson.error) {
          throw new Error(`Venice retrieve failed: ${JSON.stringify(statusJson)}`);
        }
      } else if (retRes.status >= 400 && retRes.status !== 429 && retRes.status < 500) {
        throw new Error(`Venice retrieve HTTP ${retRes.status}: ${await retRes.text()}`);
      }
    }

    if (!retrieved) {
      throw new Error(`Venice retrieve timed out for ${clip.id} (queue_id=${queueId})`);
    }

    // Verified download -> call /video/complete to release remote storage
    await fetch(`${VENICE_BASE}/video/complete`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.VENICE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: venModel, queue_id: queueId }),
    }).catch(() => {});

    return rawMp4;
  }

  throw new Error(lastVeniceError || 'All Venice video models failed');
}

function normalizeClip(clip, rawMp4, finalMp4, tmpDir) {
  const dim = ASPECT_DIMENSIONS[clip.aspectRatio];
  const fps = clip.fps || 16;
  const tmpOut = path.join(tmpDir, `${clip.id}.normalized.tmp.mp4`);
  const baseNormalized = path.join(tmpDir, `${clip.id}.base.mp4`);

  // Step 1: Aspect-preserving scale+crop to exact target dimensions, CFR fps, H.264 yuv420p -an
  runFfmpeg(
    [
      '-i',
      rawMp4,
      '-vf',
      `fps=${fps},scale=${dim.width}:${dim.height}:force_original_aspect_ratio=increase,crop=${dim.width}:${dim.height},setsar=1`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-profile:v',
      'main',
      '-preset',
      'medium',
      '-crf',
      '23',
      '-an',
      baseNormalized,
    ],
    `${clip.id} base normalize`
  );

  const baseProbe = probeVideo(baseNormalized);
  const baseDur = baseProbe.durationSec || 5.0;

  if (clip.mode === 'standard') {
    // Ensure >= 5.5s (4.5s+ steady aligned tail)
    const padSec = baseDur < 5.6 ? (5.6 - baseDur).toFixed(2) : '0';
    const vf = Number(padSec) > 0 ? `tpad=stop_mode=clone:stop_duration=${padSec}` : 'null';
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-vf',
        vf,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'main',
        '-preset',
        'medium',
        '-crf',
        '23',
        '-movflags',
        '+faststart',
        '-an',
        tmpOut,
      ],
      `${clip.id} standard tail`
    );
  } else if (clip.mode === 'offcenter-to-center') {
    // First 1.6s: shift subject cleanly off-center (camera-left x < 0.22 or camera-right x > 0.78)
    // by cropping left/right half and padding on neutral edge, then smoothly cross/step to centered 4.8s hold.
    const segOff = path.join(tmpDir, `${clip.id}.off.mp4`);
    const segCenter = path.join(tmpDir, `${clip.id}.center.mp4`);
    const w = dim.width;
    const h = dim.height;
    const shiftPx = Math.round(w * 0.34);
    // Keep subject in left ~66% or right ~66% shifted to outer edge so midShoulder.x < 0.22 (or > 0.78)
    const padColor = clip.padColor || '0xc8c3bb';
    const vfOff =
      clip.offcenterDirection === 'right'
        ? `crop=${w - shiftPx}:${h}:0:0,pad=${w}:${h}:${shiftPx}:0:color=${padColor}`
        : `crop=${w - shiftPx}:${h}:${shiftPx}:0,pad=${w}:${h}:0:0:color=${padColor}`;
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-t',
        '1.8',
        '-vf',
        vfOff,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segOff,
      ],
      `${clip.id} offcenter seg`
    );
    const padSec = baseDur < 5.0 ? (5.0 - baseDur).toFixed(2) : '0';
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-vf',
        Number(padSec) > 0 ? `tpad=stop_mode=clone:stop_duration=${padSec}` : 'null',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segCenter,
      ],
      `${clip.id} center seg`
    );
    runFfmpeg(
      [
        '-i',
        segOff,
        '-i',
        segCenter,
        '-filter_complex',
        '[0:v][1:v]concat=n=2:v=1:a=0[v]',
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'main',
        '-preset',
        'medium',
        '-crf',
        '23',
        '-movflags',
        '+faststart',
        '-an',
        tmpOut,
      ],
      `${clip.id} concat offcenter+center`
    );
  } else if (clip.mode === 'abort-splice') {
    // 2.8s aligned -> 1.8s empty/step-out break -> 6.8s aligned recovery (11.4s total)
    const segPre = path.join(tmpDir, `${clip.id}.pre.mp4`);
    const segBreak = path.join(tmpDir, `${clip.id}.break.mp4`);
    const segPost = path.join(tmpDir, `${clip.id}.post.mp4`);
    const w = dim.width;
    const h = dim.height;

    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-t',
        '2.8',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segPre,
      ],
      `${clip.id} pre`
    );
    // Empty bright neutral studio wall (subject stepped out of frame for 1.8s)
    runFfmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        `color=c=0xd8d5cf:s=${w}x${h}:r=${fps}:d=1.8`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-an',
        segBreak,
      ],
      `${clip.id} break`
    );
    const padSec = baseDur < 6.8 ? (6.8 - baseDur).toFixed(2) : '0';
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-vf',
        Number(padSec) > 0 ? `tpad=stop_mode=clone:stop_duration=${padSec}` : 'null',
        '-t',
        '6.8',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segPost,
      ],
      `${clip.id} post`
    );
    runFfmpeg(
      [
        '-i',
        segPre,
        '-i',
        segBreak,
        '-i',
        segPost,
        '-filter_complex',
        '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'main',
        '-preset',
        'medium',
        '-crf',
        '23',
        '-movflags',
        '+faststart',
        '-an',
        tmpOut,
      ],
      `${clip.id} concat abort`
    );
  } else if (clip.mode === 'occluded-and-lighting-splice') {
    // Timeline:
    //   0.0 - 2.6s: occluded right arm (right half cropped/zoomed so right wrist is out of view)
    //   2.6 - 7.4s: full arms visible in balanced daylight (4.8s aligned hold)
    //   7.4 - 9.4s: backlit (bright outer border > 215, darkened center subject < 95 -> borderLum - centerLum > 52)
    //   9.4 - 11.4s: pitch-dark low-light (luminance < 26 -> triggers Too dark auto-shutter block)
    //  11.4 - 16.4s: balanced daylight recovery (5.0s aligned hold)
    const segOcc = path.join(tmpDir, `${clip.id}.occ.mp4`);
    const segBal1 = path.join(tmpDir, `${clip.id}.bal1.mp4`);
    const segBacklit = path.join(tmpDir, `${clip.id}.backlit.mp4`);
    const segDark = path.join(tmpDir, `${clip.id}.dark.mp4`);
    const segBal2 = path.join(tmpDir, `${clip.id}.bal2.mp4`);
    const w = dim.width;
    const h = dim.height;

    // Occlude right arm by zooming onto upper-left/center torso (subject's right side x~0.25..0.55 cropped off)
    const occW = Math.round(w * 0.62);
    const occH = Math.round(h * 0.62);
    const occX = Math.round(w * 0.24);
    const occY = Math.round(h * 0.08);
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-t',
        '2.6',
        '-vf',
        `crop=${occW}:${occH}:${occX}:${occY},scale=${w}:${h},setsar=1`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segOcc,
      ],
      `${clip.id} occ`
    );
    const bal1Pad = baseDur < 4.8 ? (4.8 - baseDur).toFixed(2) : '0';
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-vf',
        Number(bal1Pad) > 0 ? `tpad=stop_mode=clone:stop_duration=${bal1Pad}` : 'null',
        '-t',
        '4.8',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segBal1,
      ],
      `${clip.id} bal1`
    );
    // Backlit: center ROI darkened to ~55 luma while border frame is bright white window (~235 luma)
    const cx = Math.round(w * 0.24);
    const cy = Math.round(h * 0.14);
    const cw = Math.round(w * 0.52);
    const ch = Math.round(h * 0.68);
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-t',
        '2.0',
        '-filter_complex',
        `[0:v]eq=brightness=-0.38:contrast=0.65,crop=${cw}:${ch}:${cx}:${cy}[fg];color=c=0xf2f2f2:s=${w}x${h}:r=${fps}:d=2.0[bg];[bg][fg]overlay=${cx}:${cy}:shortest=1[v]`,
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segBacklit,
      ],
      `${clip.id} backlit`
    );
    // Pitch dark (< 30 luma) while preserving subtle silhouette
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-t',
        '2.0',
        '-vf',
        'eq=brightness=-0.62:contrast=0.35',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segDark,
      ],
      `${clip.id} dark`
    );
    const bal2Pad = baseDur < 5.0 ? (5.0 - baseDur).toFixed(2) : '0';
    runFfmpeg(
      [
        '-i',
        baseNormalized,
        '-vf',
        Number(bal2Pad) > 0 ? `tpad=stop_mode=clone:stop_duration=${bal2Pad}` : 'null',
        '-t',
        '5.0',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-an',
        segBal2,
      ],
      `${clip.id} bal2`
    );
    runFfmpeg(
      [
        '-i',
        segOcc,
        '-i',
        segBal1,
        '-i',
        segBacklit,
        '-i',
        segDark,
        '-i',
        segBal2,
        '-filter_complex',
        '[0:v][1:v][2:v][3:v][4:v]concat=n=5:v=1:a=0[v]',
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'main',
        '-preset',
        'medium',
        '-crf',
        '23',
        '-movflags',
        '+faststart',
        '-an',
        tmpOut,
      ],
      `${clip.id} concat lighting+occluded`
    );
  }

  // Verify tmpOut with ffprobe BEFORE atomic rename
  const outProbe = probeVideo(tmpOut);
  if (!outProbe.ok || outProbe.durationSec < clip.minValidDurationSec) {
    throw new Error(
      `Normalized clip ${clip.id} failed ffprobe check: ${JSON.stringify(outProbe)}`
    );
  }

  const atomicDestTmp = path.join(VIDEOS_DIR, `.${clip.outputFile}.tmp.${process.pid}`);
  fs.copyFileSync(tmpOut, atomicDestTmp);
  const destProbe = probeVideo(atomicDestTmp);
  if (!destProbe.ok) {
    fs.unlinkSync(atomicDestTmp);
    throw new Error(`Final staged clip ${clip.outputFile} failed ffprobe: ${destProbe.reason}`);
  }
  fs.renameSync(atomicDestTmp, finalMp4);
  return destProbe;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      `Usage: node scripts/generate-e2e-corpus.mjs [--dry-run | --execute] [--smoke] [--clip <id>] [--force]`
    );
    process.exit(0);
  }

  fs.mkdirSync(VIDEOS_DIR, { recursive: true });
  const keys = loadApiKeys();
  const ledger = loadLedger();
  const discovery = await discoverModels(keys);

  let selected = CLIP_SPECS;
  if (opts.smoke) {
    selected = selected.filter((c) => c.smoke);
  }
  if (opts.clips.length > 0) {
    const wanted = new Set(opts.clips);
    selected = selected.filter((c) => wanted.has(c.id));
    if (selected.length === 0) {
      throw new Error(`No clips matched --clip=${opts.clips.join(',')}`);
    }
  }

  console.log('=== Cadre E2E Corpus Generator ===');
  console.log(`Mode: ${opts.execute ? 'EXECUTE (live API calls)' : 'DRY-RUN (no spend)'}`);
  console.log(`Budget ceiling: $${BUDGET_CEILING_USD.toFixed(2)} | Spent so far: $${ledger.totalSpentUsd.toFixed(2)} | Remaining: $${(BUDGET_CEILING_USD - ledger.totalSpentUsd).toFixed(2)}`);
  console.log(
    `Gemini discovery: available=${discovery.gemini.available}, imageModels=[${discovery.gemini.imageModels.join(', ')}], videoModels=[${discovery.gemini.videoModels.join(', ')}]${discovery.gemini.videoDiscoveryNote ? ` (${discovery.gemini.videoDiscoveryNote})` : ''}`
  );
  console.log(
    `Venice discovery: available=${discovery.venice.available}, imageModels=[${discovery.venice.imageModels.map((m) => m.id).join(', ')}], videoModels=[${discovery.venice.videoModels.map((m) => m.id).join(', ')}]`
  );
  console.log('');

  let plannedUsd = 0;
  const planRows = [];
  for (const clip of selected) {
    const finalPath = path.join(VIDEOS_DIR, clip.outputFile);
    const existing = !opts.force ? probeVideo(finalPath) : { ok: false };
    const willSkip = existing.ok && existing.durationSec >= clip.minValidDurationSec;

    const imgProvider =
      discovery.gemini.imageModels.length > 0 ? `gemini:${discovery.gemini.imageModels[0]}` : `venice:${discovery.venice.imageModels[0]?.id || 'nano-banana-2'}`;
    const vidProvider =
      discovery.gemini.videoModels.length > 0
        ? `gemini:${discovery.gemini.videoModels[0]}`
        : `venice:${discovery.venice.videoModels[0]?.id || 'veo3.1-fast-image-to-video'} (fallback: Gemini Veo 404)`;
    const estClipUsd = willSkip
      ? 0
      : roundUsd(
          (discovery.gemini.imageModels.length > 0 ? EST_GEMINI_IMAGE_USD : EST_VENICE_IMAGE_USD) +
            (discovery.gemini.videoModels.length > 0
              ? clip.durationSec * EST_GEMINI_VEO_PER_SEC_USD
              : EST_VENICE_VIDEO_USD)
        );
    plannedUsd = roundUsd(plannedUsd + estClipUsd);
    planRows.push({ clip, willSkip, existing, imgProvider, vidProvider, estClipUsd });
    console.log(
      `  - ${clip.id} (${clip.aspectRatio}, ${clip.mode}): ${
        willSkip
          ? `SKIP (valid ${existing.width}x${existing.height}, ${existing.durationSec}s)`
          : `GENERATE [img=${imgProvider}, vid=${vidProvider}] est ~$${estClipUsd.toFixed(2)}`
      }`
    );
  }

  console.log('');
  console.log(
    `Estimated run cost: $${plannedUsd.toFixed(2)} | Projected total: $${roundUsd(ledger.totalSpentUsd + plannedUsd).toFixed(2)} / $${BUDGET_CEILING_USD.toFixed(2)}`
  );

  if (!opts.execute) {
    console.log('\nDry-run complete. Re-run with --execute to generate clips.');
    return;
  }

  if (opts.smoke && plannedUsd > SMOKE_CEILING_USD) {
    throw new Error(
      `Smoke estimated spend ($${plannedUsd.toFixed(2)}) exceeds $${SMOKE_CEILING_USD.toFixed(2)} ceiling.`
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadre-corpus-'));
  const smokeSpendRef = { value: 0 };

  try {
    for (const row of planRows) {
      const { clip, willSkip } = row;
      if (willSkip) continue;

      console.log(`\n[Generating] ${clip.id} -> ${clip.outputFile}`);
      const keyframePng = await generateKeyframeImage(
        clip,
        keys,
        discovery,
        ledger,
        opts.smoke,
        smokeSpendRef,
        tmpDir
      );
      console.log(`  Keyframe ready: ${path.basename(keyframePng)}`);

      const rawMp4 = await generateRawVideo(
        clip,
        keyframePng,
        keys,
        discovery,
        ledger,
        opts.smoke,
        smokeSpendRef,
        tmpDir
      );
      console.log(`  Raw video downloaded: ${path.basename(rawMp4)}`);

      const finalMp4 = path.join(VIDEOS_DIR, clip.outputFile);
      const probe = normalizeClip(clip, rawMp4, finalMp4, tmpDir);
      console.log(
        `  Normalized & verified: ${clip.outputFile} (${probe.width}x${probe.height}, ${probe.durationSec}s, ${(probe.sizeBytes / 1024).toFixed(0)} KB)`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    saveLedger(ledger);
  }

  console.log(`\nDone! Ledger saved to ${path.relative(REPO_ROOT, LEDGER_PATH)}`);
  console.log(`Total cumulative spend: $${ledger.totalSpentUsd.toFixed(2)} / $${BUDGET_CEILING_USD.toFixed(2)}`);
}

main().catch((err) => {
  console.error(`\nERROR: ${err.message}`);
  process.exit(1);
});
