#!/usr/bin/env node
/**
 * Cadre 5-Voice Tailnet Audition Generator
 *
 * Synthesizes 5 candidate director voices x 3 representative studio lines (15 MP3 clips)
 * via Venice AI `/api/v1/audio/speech`, normalizes them with ffmpeg, writes `audition/manifest.json`
 * and `audition/index.html`, and records spend in `tests/e2e/fixtures/videos/corpus-ledger.json`.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AUDITION_DIR = path.join(REPO_ROOT, 'audition');
const CLIPS_DIR = path.join(AUDITION_DIR, 'clips');
const MANIFEST_PATH = path.join(AUDITION_DIR, 'manifest.json');
const HTML_PATH = path.join(AUDITION_DIR, 'index.html');
const LEDGER_PATH = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures/videos', 'corpus-ledger.json');
const MODEL_FACTORY_ENV = '/home/terratrax/code/terratrax/model-factory/.env';

const VENICE_BASE = 'https://api.venice.ai/api/v1';
const BUDGET_CEILING_USD = 100.0;

const CANDIDATE_VOICES = [
  {
    voice: 'Rachel',
    slug: 'rachel',
    model: 'tts-elevenlabs-turbo-v2-5',
    usdPer1MChars: 62.5,
    note: 'Warm Studio · Balanced & reassuring',
  },
  {
    voice: 'Sarah',
    slug: 'sarah',
    model: 'tts-elevenlabs-turbo-v2-5',
    usdPer1MChars: 62.5,
    note: 'Soft Editorial · Calm & gentle',
  },
  {
    voice: 'Matilda',
    slug: 'matilda',
    model: 'tts-elevenlabs-turbo-v2-5',
    usdPer1MChars: 62.5,
    note: 'Calm Assurance · Grounded & clear',
  },
  {
    voice: 'Aria',
    slug: 'aria',
    model: 'tts-elevenlabs-turbo-v2-5',
    usdPer1MChars: 62.5,
    note: 'Airy Intimate · Light & conversational',
  },
  {
    voice: 'Olivia',
    slug: 'olivia',
    model: 'tts-inworld-1-5-max',
    usdPer1MChars: 12.5,
    note: 'Wildcard Natural · Expressive Inworld',
    fallback: {
      voice: 'CalmWoman',
      slug: 'calmwoman',
      model: 'tts-minimax-speech-02-hd',
      usdPer1MChars: 125.0,
      note: 'Wildcard Fallback · Minimax HD',
    },
  },
];

const AUDITION_LINES = [
  {
    index: 1,
    label: 'Opening Mark Cue',
    text: "Shot 1 of 3. Stand near the window facing the camera, and raise your hand when you're ready.",
  },
  {
    index: 2,
    label: 'Gentle Tactile Hand Cue',
    text: 'Rest your fingertips lightly against your collarbone, and let your elbow float away from your ribs.',
  },
  {
    index: 3,
    label: 'Affirmation + Countdown',
    text: 'Lovely. Hold right there. 3, 2, 1.',
  },
];

function loadVeniceKey() {
  if (process.env.VENICE_API_KEY?.trim()) {
    return process.env.VENICE_API_KEY.trim();
  }
  if (fs.existsSync(MODEL_FACTORY_ENV)) {
    const raw = fs.readFileSync(MODEL_FACTORY_ENV, 'utf8');
    const match = raw.match(/^VENICE_API_KEY=(.+)$/m);
    if (match?.[1]) {
      return match[1].trim().replace(/^['"]|['"]$/g, '');
    }
  }
  return null;
}

function transcodeMp3(mp3Buf, outPath) {
  const conv = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'mp3',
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
      outPath,
    ],
    { input: mp3Buf, encoding: 'utf8' }
  );
  if (conv.status !== 0) {
    throw new Error(`ffmpeg failed: ${conv.stderr}`);
  }
  return fs.statSync(outPath).size;
}

async function callVeniceTts({ model, voice, input, includeSpeed, apiKey }) {
  const payload = {
    model,
    input,
    voice,
    response_format: 'mp3',
  };
  if (includeSpeed) {
    payload.speed = 0.94;
  }

  return fetch(`${VENICE_BASE}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'User-Agent': 'cadre-voice-audition/1.0',
    },
    body: JSON.stringify(payload),
  });
}

async function synthesizeClip({ candidate, line, outPath, apiKey }) {
  let includeSpeed = true;
  let lastErr = null;

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const res = await callVeniceTts({
        model: candidate.model,
        voice: candidate.voice,
        input: line.text,
        includeSpeed,
        apiKey,
      });

      if (res.status === 400 && includeSpeed) {
        await res.text().catch(() => '');
        includeSpeed = false;
        continue;
      }

      if (res.status === 429 || res.status >= 500) {
        const errText = await res.text().catch(() => '');
        lastErr = new Error(`Venice HTTP ${res.status}: ${errText.slice(0, 200)}`);
        const retryAfterSec = Number(res.headers.get('retry-after') || '0');
        const waitMs =
          res.status === 429
            ? Math.max(Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : 0, 5000 * attempt)
            : 1200 * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Venice HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }

      const rawBuf = Buffer.from(await res.arrayBuffer());
      if (rawBuf.length < 200) {
        throw new Error(`Venice returned tiny audio payload (${rawBuf.length} bytes)`);
      }

      const bytes = transcodeMp3(rawBuf, outPath);
      await new Promise((r) => setTimeout(r, 250));
      return {
        bytes,
        chars: line.text.length,
        usd: (line.text.length / 1_000_000) * candidate.usdPer1MChars,
        usedSpeed: includeSpeed,
      };
    } catch (err) {
      lastErr = err;
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, 1200 * attempt));
      }
    }
  }

  throw lastErr;
}

function buildAuditionHtml(manifest) {
  const safeDataJson = JSON.stringify(manifest).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>Cadre Studio Director — 5-Voice Audition</title>
    <style>
      :root {
        color-scheme: dark;
        --bg: #0c0b0e;
        --panel: #16141b;
        --panel-alt: #1f1c26;
        --border: rgba(255, 255, 255, 0.1);
        --text: #f5f2ec;
        --muted: #a69fb1;
        --accent: #e5b887;
        --accent-soft: rgba(229, 184, 135, 0.14);
        --ok: #8ad3a7;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
        background: radial-gradient(circle at top, #1b1724 0%, var(--bg) 55%);
        color: var(--text);
        line-height: 1.45;
        padding: 20px 16px 64px;
      }
      .shell {
        max-width: 960px;
        margin: 0 auto;
      }
      header {
        margin-bottom: 24px;
        padding: 20px;
        border: 1px solid var(--border);
        border-radius: 18px;
        background: rgba(22, 20, 27, 0.85);
        backdrop-filter: blur(10px);
      }
      .eyebrow {
        display: inline-block;
        font-size: 11px;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--accent);
        margin-bottom: 8px;
      }
      h1 {
        margin: 0 0 8px;
        font-size: clamp(22px, 4vw, 30px);
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .subtitle {
        margin: 0;
        color: var(--muted);
        font-size: 14px;
      }
      .selection-bar {
        position: sticky;
        top: 12px;
        z-index: 20;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 16px;
        margin-bottom: 20px;
        border-radius: 14px;
        border: 1px solid rgba(229, 184, 135, 0.35);
        background: rgba(20, 18, 25, 0.94);
        backdrop-filter: blur(12px);
      }
      .selection-text {
        font-size: 14px;
      }
      .selection-text strong {
        color: var(--accent);
      }
      .btn {
        appearance: none;
        border: 1px solid var(--border);
        background: var(--panel-alt);
        color: var(--text);
        border-radius: 999px;
        padding: 9px 15px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: transform 0.12s ease, border-color 0.12s ease, background 0.12s ease;
      }
      .btn:hover {
        border-color: rgba(229, 184, 135, 0.6);
      }
      .btn:active {
        transform: scale(0.98);
      }
      .btn-primary {
        background: var(--accent);
        color: #17120c;
        border-color: var(--accent);
      }
      .btn-select.is-selected {
        background: rgba(138, 211, 167, 0.18);
        border-color: var(--ok);
        color: var(--ok);
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
        gap: 16px;
      }
      .card {
        display: flex;
        flex-direction: column;
        gap: 14px;
        padding: 18px;
        border-radius: 18px;
        border: 1px solid var(--border);
        background: var(--panel);
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .card.is-selected {
        border-color: var(--ok);
        box-shadow: 0 0 0 1px rgba(138, 211, 167, 0.35);
      }
      .card-head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 10px;
      }
      .voice-name {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
      }
      .voice-note {
        margin: 3px 0 0;
        font-size: 12px;
        color: var(--muted);
      }
      .model-pill {
        font-size: 11px;
        padding: 4px 9px;
        border-radius: 999px;
        background: var(--accent-soft);
        color: var(--accent);
        border: 1px solid rgba(229, 184, 135, 0.25);
        white-space: nowrap;
      }
      .card-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .line-box {
        padding: 12px;
        border-radius: 12px;
        background: var(--panel-alt);
        border: 1px solid rgba(255, 255, 255, 0.06);
        transition: border-color 0.15s ease;
      }
      .line-box.is-playing {
        border-color: var(--accent);
      }
      .line-meta {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--accent);
        margin-bottom: 4px;
      }
      .line-bytes {
        color: var(--muted);
      }
      .line-text {
        margin: 0 0 8px;
        font-size: 13px;
        color: #eae4da;
      }
      audio {
        width: 100%;
        height: 36px;
        border-radius: 8px;
      }
      footer {
        margin-top: 24px;
        font-size: 12px;
        color: var(--muted);
        text-align: center;
      }
    </style>
  </head>
  <body>
    <main class="shell">
      <header>
        <span class="eyebrow">Cadre Studio Director · Tailnet Voice Audition</span>
        <h1>5-Voice Coaching Audition</h1>
        <p class="subtitle">
          Compare each candidate across an opening mark cue, a tactile collarbone/elbow cue, and a warm countdown.
          Listen on phone speakers or earbuds at arm's length, then choose your favorite voice before full bank synthesis.
        </p>
      </header>

      <div class="selection-bar">
        <div class="selection-text" id="selection-status">
          Selected voice: <strong>None yet</strong> — tap <em>Select Voice</em> on your favorite card.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn" id="stop-all-btn">Stop Audio</button>
          <button type="button" class="btn btn-primary" id="copy-choice-btn" disabled>Copy Voice Choice</button>
        </div>
      </div>

      <section class="grid" id="voice-grid"></section>

      <footer id="footer-meta"></footer>
    </main>

    <script>
      const MANIFEST = ${safeDataJson};
      const grid = document.getElementById('voice-grid');
      const statusEl = document.getElementById('selection-status');
      const copyBtn = document.getElementById('copy-choice-btn');
      const stopAllBtn = document.getElementById('stop-all-btn');
      const footerEl = document.getElementById('footer-meta');

      let selectedVoice = localStorage.getItem('cadre_audition_choice') || null;
      let activeSequenceToken = 0;

      function stopAllAudio() {
        activeSequenceToken += 1;
        document.querySelectorAll('audio').forEach((el) => {
          el.pause();
          el.currentTime = 0;
        });
        document.querySelectorAll('.line-box').forEach((el) => el.classList.remove('is-playing'));
        document.querySelectorAll('[data-play-all]').forEach((btn) => {
          btn.textContent = 'Play All 3 Lines';
        });
      }

      function renderSelection() {
        const picked = MANIFEST.voices.find((v) => v.voice === selectedVoice) || null;
        if (picked) {
          statusEl.innerHTML = 'Selected voice: <strong>' + picked.voice + '</strong> (<code>' + picked.model + '</code>)';
          copyBtn.disabled = false;
        } else {
          statusEl.innerHTML = 'Selected voice: <strong>None yet</strong> — tap <em>Select Voice</em> on your favorite card.';
          copyBtn.disabled = true;
        }
        document.querySelectorAll('.card').forEach((card) => {
          const isMatch = card.dataset.voice === selectedVoice;
          card.classList.toggle('is-selected', isMatch);
          const btn = card.querySelector('.btn-select');
          if (btn) {
            btn.classList.toggle('is-selected', isMatch);
            btn.textContent = isMatch ? 'Selected ✓' : 'Select Voice';
          }
        });
      }

      async function playAllForVoice(voiceSlug, buttonEl) {
        const token = ++activeSequenceToken;
        stopAllAudio();
        activeSequenceToken = token;
        buttonEl.textContent = 'Playing...';

        const card = buttonEl.closest('.card');
        const audios = Array.from(card.querySelectorAll('audio'));

        for (let i = 0; i < audios.length; i += 1) {
          if (activeSequenceToken !== token) return;
          const audio = audios[i];
          const box = audio.closest('.line-box');
          document.querySelectorAll('.line-box').forEach((el) => el.classList.remove('is-playing'));
          box.classList.add('is-playing');
          audio.currentTime = 0;

          await new Promise((resolve) => {
            const cleanup = () => {
              audio.removeEventListener('ended', onDone);
              audio.removeEventListener('pause', onPause);
              audio.removeEventListener('error', onDone);
            };
            const onDone = () => {
              cleanup();
              resolve();
            };
            const onPause = () => {
              if (!audio.ended && activeSequenceToken !== token) {
                cleanup();
                resolve();
              }
            };
            audio.addEventListener('ended', onDone);
            audio.addEventListener('pause', onPause);
            audio.addEventListener('error', onDone);
            audio.play().catch(() => {
              cleanup();
              resolve();
            });
          });

          if (activeSequenceToken !== token) return;
          if (i < audios.length - 1) {
            await new Promise((r) => setTimeout(r, 320));
          }
        }

        if (activeSequenceToken === token) {
          document.querySelectorAll('.line-box').forEach((el) => el.classList.remove('is-playing'));
          buttonEl.textContent = 'Play All 3 Lines';
        }
      }

      MANIFEST.voices.forEach((entry) => {
        const card = document.createElement('article');
        card.className = 'card';
        card.dataset.voice = entry.voice;

        const linesHtml = entry.lines
          .map(
            (line) => \`
              <div class="line-box" data-line="\${line.index}">
                <div class="line-meta">
                  <span>Line \${line.index} · \${line.label}</span>
                  <span class="line-bytes">\${(line.bytes / 1024).toFixed(1)} KiB</span>
                </div>
                <p class="line-text">“\${line.text}”</p>
                <audio controls preload="none" src="./\${line.path}"></audio>
              </div>
            \`
          )
          .join('');

        card.innerHTML = \`
          <div class="card-head">
            <div>
              <h2 class="voice-name">\${entry.voice}</h2>
              <p class="voice-note">\${entry.note}</p>
            </div>
            <span class="model-pill">\${entry.model}</span>
          </div>
          <div class="card-actions">
            <button type="button" class="btn btn-primary" data-play-all="\${entry.slug}">Play All 3 Lines</button>
            <button type="button" class="btn btn-select" data-select="\${entry.voice}">Select Voice</button>
          </div>
          \${linesHtml}
        \`;

        card.querySelector('[data-play-all]').addEventListener('click', (ev) => {
          playAllForVoice(entry.slug, ev.currentTarget);
        });

        card.querySelector('[data-select]').addEventListener('click', () => {
          selectedVoice = entry.voice;
          localStorage.setItem('cadre_audition_choice', selectedVoice);
          renderSelection();
        });

        card.querySelectorAll('audio').forEach((audioEl) => {
          audioEl.addEventListener('play', () => {
            document.querySelectorAll('audio').forEach((other) => {
              if (other !== audioEl) other.pause();
            });
            document.querySelectorAll('.line-box').forEach((el) => el.classList.remove('is-playing'));
            audioEl.closest('.line-box').classList.add('is-playing');
          });
          audioEl.addEventListener('ended', () => {
            audioEl.closest('.line-box').classList.remove('is-playing');
          });
        });

        grid.appendChild(card);
      });

      stopAllBtn.addEventListener('click', stopAllAudio);

      copyBtn.addEventListener('click', async () => {
        const picked = MANIFEST.voices.find((v) => v.voice === selectedVoice);
        if (!picked) return;
        const text = \`Use \${picked.voice} (\${picked.model}) for the Cadre studio voice bank.\`;
        try {
          await navigator.clipboard.writeText(text);
          copyBtn.textContent = 'Copied!';
          setTimeout(() => {
            copyBtn.textContent = 'Copy Voice Choice';
          }, 1800);
        } catch {
          window.prompt('Copy your selected voice:', text);
        }
      });

      footerEl.textContent = \`Generated \${MANIFEST.generatedAt} · \${MANIFEST.voices.length} voices × \${MANIFEST.voices[0]?.lines.length || 3} lines · 48 kbps mono MP3\`;
      renderSelection();
    </script>
  </body>
</html>
`;
}

async function main() {
  const apiKey = loadVeniceKey();
  if (!apiKey) {
    console.error('VENICE_API_KEY not found in environment or model-factory/.env');
    process.exit(1);
  }

  fs.mkdirSync(CLIPS_DIR, { recursive: true });

  const ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
  const estMaxCost = 0.25;
  if (ledger.totalSpentUsd + estMaxCost > BUDGET_CEILING_USD) {
    console.error(`Budget ceiling would be exceeded (${ledger.totalSpentUsd} + ${estMaxCost} > ${BUDGET_CEILING_USD})`);
    process.exit(1);
  }

  const manifestVoices = [];
  let newRequests = 0;
  let totalAddedUsdRaw = 0;
  let totalBytes = 0;

  for (const candidateBase of CANDIDATE_VOICES) {
    let activeCandidate = candidateBase;
    const voiceLines = [];

    for (let i = 0; i < AUDITION_LINES.length; i += 1) {
      const line = AUDITION_LINES[i];
      let outRel = `clips/${activeCandidate.slug}-line-${line.index}.mp3`;
      let outPath = path.join(AUDITION_DIR, outRel);

      if (fs.existsSync(outPath) && fs.statSync(outPath).size >= 500) {
        const bytes = fs.statSync(outPath).size;
        totalBytes += bytes;
        voiceLines.push({
          index: line.index,
          label: line.label,
          text: line.text,
          path: outRel,
          bytes,
        });
        console.log(`Cached: ${outRel} (${bytes} bytes)`);
        continue;
      }

      try {
        const res = await synthesizeClip({
          candidate: activeCandidate,
          line,
          outPath,
          apiKey,
        });
        newRequests += 1;
        totalAddedUsdRaw += res.usd;
        totalBytes += res.bytes;
        voiceLines.push({
          index: line.index,
          label: line.label,
          text: line.text,
          path: outRel,
          bytes: res.bytes,
        });
        console.log(
          `Synthesized ${activeCandidate.voice} (${activeCandidate.model}) line ${line.index}: ${res.bytes} bytes`
        );
      } catch (err) {
        if (i === 0 && activeCandidate.fallback) {
          console.warn(
            `Primary wildcard ${activeCandidate.voice} (${activeCandidate.model}) failed (${err.message}); falling back to ${activeCandidate.fallback.voice} (${activeCandidate.fallback.model}).`
          );
          activeCandidate = activeCandidate.fallback;
          outRel = `clips/${activeCandidate.slug}-line-${line.index}.mp3`;
          outPath = path.join(AUDITION_DIR, outRel);
          const res = await synthesizeClip({
            candidate: activeCandidate,
            line,
            outPath,
            apiKey,
          });
          newRequests += 1;
          totalAddedUsdRaw += res.usd;
          totalBytes += res.bytes;
          voiceLines.push({
            index: line.index,
            label: line.label,
            text: line.text,
            path: outRel,
            bytes: res.bytes,
          });
          console.log(
            `Synthesized fallback ${activeCandidate.voice} (${activeCandidate.model}) line ${line.index}: ${res.bytes} bytes`
          );
        } else {
          throw err;
        }
      }
    }

    manifestVoices.push({
      voice: activeCandidate.voice,
      slug: activeCandidate.slug,
      model: activeCandidate.model,
      note: activeCandidate.note,
      lines: voiceLines,
    });
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    voices: manifestVoices,
  };

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(HTML_PATH, buildAuditionHtml(manifest), 'utf8');
  console.log(`Wrote ${MANIFEST_PATH} and ${HTML_PATH} (${(totalBytes / 1024).toFixed(1)} KiB across 15 clips).`);

  if (newRequests > 0) {
    const addedUsd = Math.max(0.01, Math.round(totalAddedUsdRaw * 100) / 100);
    ledger.totalSpentUsd = Math.round((ledger.totalSpentUsd + addedUsd) * 100) / 100;
    ledger.providerBreakdown = ledger.providerBreakdown || {};
    ledger.providerBreakdown.venice = ledger.providerBreakdown.venice || { requests: 0, spentUsd: 0 };
    ledger.providerBreakdown.venice.requests += newRequests;
    ledger.providerBreakdown.venice.spentUsd =
      Math.round((ledger.providerBreakdown.venice.spentUsd + addedUsd) * 100) / 100;
    ledger.entries = ledger.entries || [];
    ledger.entries.push({
      timestamp: new Date().toISOString(),
      id: `voice-audition-${manifestVoices.length}x${AUDITION_LINES.length}`,
      provider: 'venice',
      model: manifestVoices.map((v) => `${v.voice}:${v.model}`).join(', '),
      kind: 'audio',
      durationSec: 0,
      resolution: 'mp3-48k-mono',
      estimatedUsd: addedUsd,
      status: 'succeeded',
      outputFile: `audition/clips (${newRequests} new clips, ${(totalBytes / 1024).toFixed(1)} KiB total)`,
    });
    fs.writeFileSync(LEDGER_PATH, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    console.log(
      `Updated corpus-ledger.json: +$${addedUsd.toFixed(2)}, totalSpentUsd = $${ledger.totalSpentUsd.toFixed(2)} / $${BUDGET_CEILING_USD.toFixed(2)}`
    );
  } else {
    console.log('All 15 clips already cached; corpus-ledger.json unchanged.');
  }
}

main().catch((err) => {
  console.error('Audition generation failed:', err.message || err);
  process.exit(1);
});
