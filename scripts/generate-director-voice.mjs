#!/usr/bin/env node
/**
 * Cadre Studio-Director Voice Bank Generator
 *
 * Synthesizes warm, natural female coaching cues using Venice TTS (`tts-elevenlabs-turbo-v2-5`,
 * voice `Rachel`) by default (with `--provider=gemini` fallback/override), converts audio to compact
 * 48 kbps mono MP3s in `public/audio/director/`, generates `src/data/directorVoiceManifest.ts`, and
 * records spend cleanly in `tests/e2e/fixtures/videos/corpus-ledger.json`.
 *
 * Defaults to --dry-run. Pass --execute to generate missing audio clips.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(REPO_ROOT, 'public', 'audio', 'director');
const MANIFEST_PATH = path.join(REPO_ROOT, 'src', 'data', 'directorVoiceManifest.ts');
const LEDGER_PATH = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures', 'videos', 'corpus-ledger.json');
const MODEL_FACTORY_ENV = '/home/terratrax/code/terratrax/model-factory/.env';

export const BUDGET_CEILING_USD = 100.0;
export const DEFAULT_PROVIDER = 'venice';
export const MODEL_NAME = 'gemini-2.5-flash-preview-tts';
export const VOICE_NAME = 'Sulafat';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const VENICE_BASE = 'https://api.venice.ai/api/v1';
export const VENICE_TTS_MODEL = 'tts-elevenlabs-turbo-v2-5';
export const VENICE_VOICE = 'Rachel';
const EST_GEMINI_USD_PER_1K_CHARS = 0.015;
const CONCURRENCY = 3;

export function getVeniceUsdPer1MChars(veniceModel = VENICE_TTS_MODEL) {
  switch (veniceModel) {
    case 'tts-elevenlabs-turbo-v2-5':
      return 62.5;
    case 'tts-minimax-speech-02-hd':
      return 125.0;
    case 'tts-inworld-1-5-max':
      return 12.5;
    case 'tts-kokoro':
    default:
      return 3.5;
  }
}

let stickyVeniceFallback = false;

export const STAGE1_SHOT_PREFIXES = Array.from({ length: 12 }, (_, yIdx) => yIdx + 1).flatMap(
  (y) => Array.from({ length: y }, (_, xIdx) => `Shot ${xIdx + 1} of ${y}.`)
);

export const RUNTIME_CUES = [
  '3',
  '2',
  '1',
  'Got it.',
  'Burst saved.',
  'Softly turn your chin slightly',
  'Right there.',
  'Faceless pose. No need to look at the camera.',
  "Great, let's dial in your pose.",
  "Raise one hand above your head when you're ready",
  "Raise your hand when you're ready.",
  'Framing guide active — tap 3s Timer or Shutter when ready',
  'Moved — hold still and try again',
  'All shots complete. Come back to your phone to review your Contact Sheet.',
  'Hold right there — perfect alignment',
  'Step into the frame until your shoulders and head are visible',
  'Turn your back toward the camera',
  'Turn to face the camera',
  'Tilt phone slightly up to level',
  'Tilt phone slightly down to level',
  'Step back slightly so your torso fits comfortably in frame',
  'Step a little closer toward the camera',
  'Take one small step to your left',
  'Take one small step to your right',
  'Take half a step back so the top of your head stays in frame',
  'Step back slightly so your left arm is in view',
  'Step back slightly so your right arm is in view',
  'Step back slightly so your hips are in view',
  'Too dark — move closer to a window or turn on a light',
  'Low light — hold steady or step closer to a window',
  'Backlit — turn 45° toward your window light',
  'Bright glare — step out of direct light or pull a sheer curtain',
  'Bring your face clearly into the light',
  'Turn slightly toward your window light',
  'Audio diagnostics sweep ready.',
  ...STAGE1_SHOT_PREFIXES,
];

export function parseCliArgs(argv = process.argv.slice(2)) {
  let execute = false;
  let manifestOnly = false;
  let provider = null;
  let model = null;
  let voice = null;

  for (const arg of argv) {
    if (arg === '--execute') {
      execute = true;
    } else if (arg === '--manifest-only') {
      manifestOnly = true;
    } else if (arg.startsWith('--provider=')) {
      provider = arg.slice('--provider='.length).trim().toLowerCase();
    } else if (arg.startsWith('--model=')) {
      model = arg.slice('--model='.length).trim();
    } else if (arg.startsWith('--voice=')) {
      voice = arg.slice('--voice='.length).trim();
    }
  }

  if (provider && provider !== 'venice' && provider !== 'gemini') {
    throw new Error(`Unsupported --provider=${provider} (expected venice or gemini)`);
  }

  const activeProvider = provider ?? DEFAULT_PROVIDER;
  const activeModel = model || (activeProvider === 'venice' ? VENICE_TTS_MODEL : MODEL_NAME);
  const activeVoice = voice || (activeProvider === 'venice' ? VENICE_VOICE : VOICE_NAME);
  return {
    execute,
    manifestOnly,
    activeProvider,
    activeModel,
    activeVoice,
  };
}

export function normalizeCueKey(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

function loadEnvKey(varName) {
  if (process.env[varName]?.trim()) {
    return process.env[varName].trim();
  }
  if (fs.existsSync(MODEL_FACTORY_ENV)) {
    const raw = fs.readFileSync(MODEL_FACTORY_ENV, 'utf8');
    const match = raw.match(new RegExp(`^${varName}=(.+)$`, 'm'));
    if (match?.[1]) {
      return match[1].trim().replace(/^['"]|['"]$/g, '');
    }
  }
  return null;
}

async function importTsGraph(entryRelPaths) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadre-tts-graph-'));
  const compiled = new Set();
  const queue = [...entryRelPaths];

  const resolveRepoTs = (fromRel, spec) => {
    let targetAbs = null;
    if (spec.startsWith('@/')) {
      targetAbs = path.join(REPO_ROOT, spec.slice(2));
    } else if (spec.startsWith('.')) {
      targetAbs = path.resolve(path.dirname(path.join(REPO_ROOT, fromRel)), spec);
    } else {
      return null;
    }
    const candidates = [
      targetAbs,
      `${targetAbs}.ts`,
      `${targetAbs}.tsx`,
      path.join(targetAbs, 'index.ts'),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return path.relative(REPO_ROOT, cand).replace(/\\/g, '/');
      }
    }
    return null;
  };

  try {
    while (queue.length > 0) {
      const relPath = queue.shift();
      if (!relPath || compiled.has(relPath)) continue;
      compiled.add(relPath);

      const fullPath = path.join(REPO_ROOT, relPath);
      const src = fs.readFileSync(fullPath, 'utf8');
      const transpiled = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          isolatedModules: true,
        },
      });

      const outRel = relPath.replace(/\.tsx?$/, '.mjs');
      const outPath = path.join(tmpDir, outRel);
      const outDir = path.dirname(outPath);

      const rewritten = transpiled.outputText.replace(
        /(from\s+|import\s*\(\s*)(['"])([^'"]+)\2/g,
        (full, prefix, quote, spec) => {
          const depRel = resolveRepoTs(relPath, spec);
          if (!depRel) return full;
          queue.push(depRel);
          const depOutPath = path.join(tmpDir, depRel.replace(/\.tsx?$/, '.mjs'));
          let relSpec = path.relative(outDir, depOutPath).replace(/\\/g, '/');
          if (!relSpec.startsWith('.')) relSpec = `./${relSpec}`;
          return `${prefix}${quote}${relSpec}${quote}`;
        }
      );

      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(outPath, rewritten, 'utf8');
    }

    const cacheBust = `?t=${Date.now()}`;
    const modules = {};
    for (const relPath of entryRelPaths) {
      const outPath = path.join(tmpDir, relPath.replace(/\.tsx?$/, '.mjs'));
      modules[relPath] = await import(`${pathToFileURL(outPath).href}${cacheBust}`);
    }
    return modules;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function makeSlugFilename(phrase, model = VENICE_TTS_MODEL, voice = VENICE_VOICE) {
  const clean = phrase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const hash = crypto
    .createHash('sha256')
    .update(`${model}:${voice}:${phrase}`)
    .digest('hex')
    .slice(0, 8);
  return `${clean || 'cue'}-${hash}.mp3`;
}

function transcodeToUniformMp3(inputFormatArgs, inputBuf, outPath) {
  const tmpOutPath = `${outPath}.${process.pid}.${Date.now()}.tmp.mp3`;
  try {
    const conv = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        ...inputFormatArgs,
        '-i',
        'pipe:0',
        '-af',
        'silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.12:stop_threshold=-45dB',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '48k',
        '-ac',
        '1',
        tmpOutPath,
      ],
      { input: inputBuf, encoding: 'utf8' }
    );
    if (conv.status !== 0) {
      throw new Error(`ffmpeg failed: ${conv.stderr}`);
    }
    const bytes = fs.statSync(tmpOutPath).size;
    fs.renameSync(tmpOutPath, outPath);
    return { bytes };
  } catch (err) {
    fs.rmSync(tmpOutPath, { force: true });
    throw err;
  }
}

async function synthesizeViaVenice(
  phrase,
  outPath,
  veniceKey,
  veniceModel = VENICE_TTS_MODEL,
  veniceVoice = VENICE_VOICE
) {
  const url = `${VENICE_BASE}/audio/speech`;
  const lowerFirst = phrase ? `${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}` : phrase;
  const inputVariants = Array.from(
    new Set([
      phrase,
      phrase.endsWith('.') ? phrase : `${phrase}.`,
      `Gently ${lowerFirst.replace(/\.$/, '')}.`,
    ])
  );
  let variantIdx = 0;
  let activeModel = veniceModel;
  let activeVoice = veniceVoice;
  let includeSpeed = true;
  let lastErr = null;

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      const inputText = inputVariants[variantIdx] ?? phrase;
      const body = {
        model: activeModel,
        input: inputText,
        voice: activeVoice,
        response_format: 'mp3',
      };
      if (includeSpeed) {
        body.speed = 0.94;
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${veniceKey}`,
          'User-Agent': 'cadre-voice-gen/1.0',
        },
        body: JSON.stringify(body),
      });
      if (res.status === 400 && includeSpeed) {
        await res.text().catch(() => '');
        includeSpeed = false;
        continue;
      }
      if (res.status === 400) {
        const errText = await res.text().catch(() => '');
        if (/content policy/i.test(errText)) {
          if (variantIdx + 1 < inputVariants.length) {
            variantIdx += 1;
            continue;
          }
          if (activeModel !== 'tts-kokoro') {
            console.warn(`[400 content policy] ${activeModel}/${activeVoice} rejected ${JSON.stringify(phrase)}; falling back to tts-kokoro/af_bella.`);
            activeModel = 'tts-kokoro';
            activeVoice = 'af_bella';
            variantIdx = 0;
            continue;
          }
        }
        throw new Error(`Venice HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      if (res.status === 429 || res.status >= 500) {
        const errText = await res.text().catch(() => '');
        lastErr = new Error(`Venice HTTP ${res.status}: ${errText.slice(0, 200)}`);
        const retryAfterSec = Number(res.headers.get('retry-after') || '0');
        const waitMs =
          res.status === 429
            ? Math.max((Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : 0), 8000 * attempt)
            : 1500 * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Venice HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      const mp3Buf = Buffer.from(await res.arrayBuffer());
      if (mp3Buf.length < 200) {
        throw new Error(`Venice returned tiny audio payload (${mp3Buf.length} bytes)`);
      }
      const resMeta = transcodeToUniformMp3(['-f', 'mp3'], mp3Buf, outPath);
      await new Promise((r) => setTimeout(r, 250));
      return { ...resMeta, provider: 'venice', chars: inputText.length };
    } catch (err) {
      lastErr = err;
      if (attempt < 8) {
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }
  throw lastErr;
}

async function synthesizePhraseToMp3(phrase, outPath, keys, opts = {}) {
  const activeProvider = opts.activeProvider ?? 'gemini';
  const geminiModel = opts.geminiModel ?? MODEL_NAME;
  const geminiVoice = opts.geminiVoice ?? VOICE_NAME;
  const veniceModel = opts.veniceModel ?? VENICE_TTS_MODEL;
  const veniceVoice = opts.veniceVoice ?? VENICE_VOICE;

  if (activeProvider === 'venice') {
    if (!keys.veniceKey) throw new Error('VENICE_API_KEY not configured');
    return synthesizeViaVenice(phrase, outPath, keys.veniceKey, veniceModel, veniceVoice);
  }
  if (stickyVeniceFallback && keys.veniceKey) {
    return synthesizeViaVenice(phrase, outPath, keys.veniceKey, veniceModel, veniceVoice);
  }
  if (!keys.geminiKey) {
    if (!keys.veniceKey) throw new Error('Neither GEMINI_API_KEY nor VENICE_API_KEY configured');
    stickyVeniceFallback = true;
    return synthesizeViaVenice(phrase, outPath, keys.veniceKey, veniceModel, veniceVoice);
  }

  const url = `${GEMINI_BASE}/models/${geminiModel}:generateContent?key=${keys.geminiKey}`;
  const isDigitCountdown = phrase === '3' || phrase === '2' || phrase === '1';
  const promptText = isDigitCountdown
    ? `Say just the single spoken countdown number "${phrase}" calmly and clearly in a soft, warm female studio director voice. Say nothing else.`
    : `Read the following photography direction cue aloud in a warm, soft, calm, encouraging female voice like a boutique portrait studio director guiding a client gently across the room. Speak ONLY the exact cue text naturally with zero extra commentary:\n\n${phrase}`;

  const body = {
    contents: [{ parts: [{ text: promptText }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: geminiVoice,
          },
        },
      },
    },
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if ((res.status === 402 || res.status === 404 || res.status === 429) && keys.veniceKey) {
        if (res.status === 402 || res.status === 404) {
          if (!stickyVeniceFallback) {
            console.log(`Gemini unavailable (HTTP ${res.status}); switching to Venice ${veniceModel} (${veniceVoice}) fallback.`);
          }
          stickyVeniceFallback = true;
        }
        return synthesizeViaVenice(phrase, outPath, keys.veniceKey, veniceModel, veniceVoice);
      }
      if (res.status >= 500) {
        const errText = await res.text().catch(() => '');
        lastErr = new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
        continue;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      const data = await res.json();
      const b64 = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!b64) {
        throw new Error(`Missing inline audio payload in response: ${JSON.stringify(data).slice(0, 250)}`);
      }
      const pcm = Buffer.from(b64, 'base64');
      const resMeta = transcodeToUniformMp3(['-f', 's16le', '-ar', '24000', '-ac', '1'], pcm, outPath);
      return { ...resMeta, provider: 'gemini', chars: phrase.length };
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
  if (keys.veniceKey) {
    return synthesizeViaVenice(phrase, outPath, keys.veniceKey, veniceModel, veniceVoice);
  }
  throw lastErr;
}

async function runPool(items, concurrency, fn) {
  let nextIdx = 0;
  const results = [];
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export function collectDirectorPhrases({
  EXPRESSION_PROFILES,
  SAMPLE_SHOOT_PACKS,
  buildSpokenShotBrief,
  buildStage1OpeningClips,
  DERIVED_STEP_STATIC_CUES,
  BC2_STATIC_CUES,
}) {
  const phraseSet = new Set();
  const add = (text) => {
    const norm = normalizeCueKey(text);
    if (norm) phraseSet.add(norm);
  };

  for (const cue of RUNTIME_CUES) add(cue);
  for (const cue of DERIVED_STEP_STATIC_CUES ?? []) add(cue);
  for (const cue of BC2_STATIC_CUES ?? []) add(cue);

  for (const profile of Object.values(EXPRESSION_PROFILES)) {
    add(profile.moodNote);
    add(`Expression: ${profile.moodNote}`);
    for (const rule of profile.rules) {
      add(rule.cueLow);
      add(rule.cueHigh);
      for (const alt of rule.altCuesLow ?? []) add(alt);
      for (const alt of rule.altCuesHigh ?? []) add(alt);
    }
  }

  for (const pack of SAMPLE_SHOOT_PACKS) {
    const total = pack.shots.length;
    pack.shots.forEach((shot, idx) => {
      if (shot.startingPosition) add(shot.startingPosition);
      add(buildSpokenShotBrief(shot, idx, total, { requireReadyGesture: true }));
      add(buildSpokenShotBrief(shot, idx, total, { requireReadyGesture: false }));
      for (const clip of buildStage1OpeningClips(shot, idx, total, { requireReadyGesture: true })) {
        add(clip);
      }
      for (const clip of buildStage1OpeningClips(shot, idx, total, { requireReadyGesture: false })) {
        add(clip);
      }
      for (const jt of shot.jointTargets) {
        add(jt.cueTooLow);
        add(jt.cueTooHigh);
        for (const alt of jt.altCuesTooLow ?? []) add(alt);
        for (const alt of jt.altCuesTooHigh ?? []) add(alt);
      }
      for (const step of shot.steps ?? []) {
        for (const prompt of step.prompts ?? []) add(prompt);
        if (step.microAffirmation) add(step.microAffirmation);
      }
    });
  }

  return Array.from(phraseSet);
}

function writeManifestFile(existingMap) {
  const manifestEntries = Array.from(existingMap.entries()).sort(([a], [b]) => a.localeCompare(b));
  const lines = [
    '// Auto-generated by scripts/generate-director-voice.mjs — do not edit manually.',
    'export const DIRECTOR_VOICE_MANIFEST: Record<string, string> = {',
    ...manifestEntries.map(
      ([phrase, meta]) => `  ${JSON.stringify(phrase)}: ${JSON.stringify(`/audio/director/${meta.file}`)},`
    ),
    '};',
    '',
  ];
  fs.writeFileSync(MANIFEST_PATH, lines.join('\n'), 'utf8');
  return manifestEntries;
}

async function main() {
  const { execute, manifestOnly, activeProvider, activeModel, activeVoice } = parseCliArgs();
  const modules = await importTsGraph([
    'src/data/expressions.ts',
    'src/data/samplePacks.ts',
    'src/utils/poseEngine.ts',
    'src/utils/bc2ManifestAdapter.ts',
  ]);
  const { EXPRESSION_PROFILES } = modules['src/data/expressions.ts'];
  const { SAMPLE_SHOOT_PACKS } = modules['src/data/samplePacks.ts'];
  const {
    buildSpokenShotBrief,
    buildStage1OpeningClips,
    DERIVED_STEP_STATIC_CUES,
  } = modules['src/utils/poseEngine.ts'];
  const { BC2_STATIC_CUES } = modules['src/utils/bc2ManifestAdapter.ts'];

  const phrases = collectDirectorPhrases({
    EXPRESSION_PROFILES,
    SAMPLE_SHOOT_PACKS,
    buildSpokenShotBrief,
    buildStage1OpeningClips,
    DERIVED_STEP_STATIC_CUES,
    BC2_STATIC_CUES,
  });

  const totalChars = phrases.reduce((sum, p) => sum + p.length, 0);
  const existingMap = new Map();
  const pending = [];

  for (const phrase of phrases) {
    const file = makeSlugFilename(phrase, activeModel, activeVoice);
    const fullPath = path.join(AUDIO_DIR, file);
    const exists = fs.existsSync(fullPath) && fs.statSync(fullPath).size >= 200;
    existingMap.set(phrase, { file, fullPath, exists });
    if (!exists) {
      pending.push({ phrase, file, fullPath });
    }
  }

  const veniceModelForCost = activeProvider === 'venice' ? activeModel : VENICE_TTS_MODEL;
  const veniceUsdPer1MChars = getVeniceUsdPer1MChars(veniceModelForCost);
  const missingChars = pending.reduce((sum, item) => sum + item.phrase.length, 0);
  const estGeminiUsd = Math.round(((missingChars / 1000) * EST_GEMINI_USD_PER_1K_CHARS) * 10000) / 10000;
  const estVeniceUsd = Math.round(((missingChars / 1_000_000) * veniceUsdPer1MChars) * 10000) / 10000;
  console.log(`Director voice corpus (${activeProvider}:${activeModel}/${activeVoice}): ${phrases.length} unique phrases (${totalChars} chars).`);
  console.log(`Cached on disk: ${phrases.length - pending.length} · Pending synthesis: ${pending.length} (${missingChars} chars, est Gemini $${estGeminiUsd.toFixed(4)} / Venice $${estVeniceUsd.toFixed(4)}).`);

  if (manifestOnly) {
    const manifestEntries = writeManifestFile(existingMap);
    console.log(`Manifest-only mode: wrote ${manifestEntries.length} entries to ${path.relative(REPO_ROOT, MANIFEST_PATH)} without modifying audio files.`);
    return;
  }

  if (!execute) {
    console.log('Dry-run complete. Re-run with --execute to synthesize audio clips (or --manifest-only to write manifest).');
    return;
  }

  const keys = {
    geminiKey: loadEnvKey('GEMINI_API_KEY'),
    veniceKey: loadEnvKey('VENICE_API_KEY'),
  };
  if (activeProvider === 'venice' && !keys.veniceKey) {
    console.error('VENICE_API_KEY not found in env or model-factory/.env');
    process.exit(1);
  }
  if (!keys.geminiKey && !keys.veniceKey) {
    console.error('Neither GEMINI_API_KEY nor VENICE_API_KEY found in env or model-factory/.env');
    process.exit(1);
  }

  const ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
  const maxEstUsd = activeProvider === 'venice' ? estVeniceUsd : Math.max(estGeminiUsd, estVeniceUsd);
  if (ledger.totalSpentUsd + maxEstUsd > BUDGET_CEILING_USD) {
    console.error(`Budget ceiling exceeded (${ledger.totalSpentUsd} + ${maxEstUsd} > ${BUDGET_CEILING_USD})`);
    process.exit(1);
  }

  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  const synthOpts = {
    activeProvider,
    geminiModel: activeProvider === 'gemini' ? activeModel : MODEL_NAME,
    geminiVoice: activeProvider === 'gemini' ? activeVoice : VOICE_NAME,
    veniceModel: activeProvider === 'venice' ? activeModel : VENICE_TTS_MODEL,
    veniceVoice: activeProvider === 'venice' ? activeVoice : VENICE_VOICE,
  };

  // Probe the first pending item sequentially so stickyVeniceFallback flips cleanly before fanning out
  let generatedCount = 0;
  let geminiChars = 0;
  let veniceChars = 0;
  let geminiReqs = 0;
  let veniceReqs = 0;

  const skipped = [];
  if (pending.length > 0) {
    const recordRes = (r) => {
      if (r?.skipped) {
        skipped.push(r);
        return;
      }
      if (r.provider === 'venice') {
        veniceChars += r.chars;
        veniceReqs += 1;
      } else {
        geminiChars += r.chars;
        geminiReqs += 1;
      }
    };

    const first = pending[0];
    const firstRes = await synthesizePhraseToMp3(first.phrase, first.fullPath, keys, synthOpts);
    generatedCount = 1;
    recordRes(firstRes);
    if (pending.length > 1) {
      const restResults = await runPool(pending.slice(1), CONCURRENCY, async (item) => {
        const res = await synthesizePhraseToMp3(item.phrase, item.fullPath, keys, synthOpts);
        generatedCount += 1;
        if (generatedCount % 25 === 0 || generatedCount === pending.length) {
          console.log(`Processed ${generatedCount}/${pending.length} (${item.file}, ${res.bytes} bytes${res.skipped ? ' SKIPPED' : ''})`);
        }
        return res;
      });
      for (const r of restResults) {
        recordRes(r);
      }
    }
  }
  if (skipped.length > 0) {
    console.warn(`Skipped ${skipped.length} phrases due to content policy:`, skipped.map((s) => s.phrase));
  }

  // Remove orphaned files not part of current phrase set
  const expectedFiles = new Set(Array.from(existingMap.values()).map((v) => v.file));
  for (const entry of fs.readdirSync(AUDIO_DIR)) {
    if (!expectedFiles.has(entry)) {
      fs.rmSync(path.join(AUDIO_DIR, entry), { force: true });
    }
  }

  // Write TypeScript manifest (strictly same-origin relative /audio/director/... paths)
  const manifestEntries = writeManifestFile(existingMap);

  const totalBytes = manifestEntries.reduce(
    (sum, [, meta]) => sum + (fs.existsSync(meta.fullPath) ? fs.statSync(meta.fullPath).size : 0),
    0
  );
  console.log(`Manifest written (${manifestEntries.length} clips, ${(totalBytes / (1024 * 1024)).toFixed(2)} MiB total in public/audio/director).`);

  if (pending.length > 0) {
    const veniceSpent =
      veniceReqs > 0
        ? Math.max(0.01, Math.round((veniceChars / 1_000_000) * veniceUsdPer1MChars * 100) / 100)
        : 0;
    const geminiSpent =
      geminiReqs > 0
        ? Math.max(0.01, Math.round((geminiChars / 1000) * EST_GEMINI_USD_PER_1K_CHARS * 100) / 100)
        : 0;
    const totalAdded = Math.round((veniceSpent + geminiSpent) * 100) / 100;
    ledger.totalSpentUsd = Math.round((ledger.totalSpentUsd + totalAdded) * 100) / 100;
    ledger.providerBreakdown = ledger.providerBreakdown || {};
    if (veniceReqs > 0) {
      ledger.providerBreakdown.venice = ledger.providerBreakdown.venice || { requests: 0, spentUsd: 0 };
      ledger.providerBreakdown.venice.requests += veniceReqs;
      ledger.providerBreakdown.venice.spentUsd =
        Math.round((ledger.providerBreakdown.venice.spentUsd + veniceSpent) * 100) / 100;
    }
    if (geminiReqs > 0) {
      ledger.providerBreakdown.gemini = ledger.providerBreakdown.gemini || { requests: 0, spentUsd: 0 };
      ledger.providerBreakdown.gemini.requests += geminiReqs;
      ledger.providerBreakdown.gemini.spentUsd =
        Math.round((ledger.providerBreakdown.gemini.spentUsd + geminiSpent) * 100) / 100;
    }
    ledger.entries = ledger.entries || [];
    ledger.entries.push({
      timestamp: new Date().toISOString(),
      id: `director-voice-bank-${pending.length}`,
      provider: veniceReqs >= geminiReqs ? 'venice' : 'gemini',
      model: veniceReqs >= geminiReqs ? synthOpts.veniceModel : synthOpts.geminiModel,
      kind: 'audio',
      durationSec: 0,
      resolution:
        veniceReqs >= geminiReqs
          ? `voice:${synthOpts.veniceVoice}/mp3-48k`
          : `voice:${synthOpts.geminiVoice}/mp3-48k`,
      estimatedUsd: totalAdded,
      status: 'succeeded',
      outputFile: `public/audio/director (${pending.length} clips, ${(totalBytes / 1024).toFixed(0)} KiB)`,
    });
    fs.writeFileSync(LEDGER_PATH, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    console.log(`Updated corpus-ledger.json totalSpentUsd = $${ledger.totalSpentUsd.toFixed(2)} / $${BUDGET_CEILING_USD.toFixed(2)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('Voice generation failed:', err);
    process.exit(1);
  });
}
