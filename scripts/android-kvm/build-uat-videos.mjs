#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const VIDEOS_DIR = path.join(REPO_ROOT, 'tests/e2e/fixtures/videos');
const OUT_DIR = process.env.CADRE_UAT_MEDIA_DIR || '/tmp/cadre-uat-media';

const BASE_QEMU_VF =
  'scale=540:720:force_original_aspect_ratio=decrease,pad=960:720:0:(720-ih)/2:black,fps=16,format=yuv420p,setsar=1';

function runFfmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    stdio: 'inherit',
  });
}

function probeVideo(filePath) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,duration,r_frame_rate',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8' }
  );
  const parsed = JSON.parse(raw);
  const stream = parsed.streams?.[0] ?? {};
  return {
    width: Number(stream.width ?? 0),
    height: Number(stream.height ?? 0),
    durationSec: Number(Number(stream.duration ?? 0).toFixed(2)),
    rFrameRate: String(stream.r_frame_rate ?? ''),
  };
}

function src(name) {
  const full = path.join(VIDEOS_DIR, name);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing source fixture video: ${full}`);
  }
  return full;
}

function buildConcatTimeline(outPath, segments) {
  const inputs = [];
  const filterParts = [];

  segments.forEach((seg, idx) => {
    if (seg.stillAtSec !== undefined) {
      inputs.push('-ss', String(seg.stillAtSec), '-i', seg.input);
      const vf = seg.extraVf ? `${seg.extraVf},${BASE_QEMU_VF}` : BASE_QEMU_VF;
      filterParts.push(
        `[${idx}:v]trim=start_frame=0:end_frame=1,loop=loop=${Math.round(seg.durationSec * 16)}:size=1:start=0,setpts=N/(16*TB),${vf},trim=duration=${seg.durationSec},setpts=PTS-STARTPTS[v${idx}]`
      );
    } else if (seg.loopToDurationSec !== undefined) {
      inputs.push('-stream_loop', '-1', '-t', String(seg.loopToDurationSec), '-i', seg.input);
      const vf = seg.extraVf ? `${seg.extraVf},${BASE_QEMU_VF}` : BASE_QEMU_VF;
      filterParts.push(
        `[${idx}:v]${vf},trim=duration=${seg.loopToDurationSec},setpts=PTS-STARTPTS[v${idx}]`
      );
    } else {
      inputs.push('-i', seg.input);
      const vf = seg.extraVf ? `${seg.extraVf},${BASE_QEMU_VF}` : BASE_QEMU_VF;
      const trimExpr = seg.durationSec ? `,trim=duration=${seg.durationSec}` : '';
      filterParts.push(`[${idx}:v]${vf}${trimExpr},setpts=PTS-STARTPTS[v${idx}]`);
    }
  });

  const concatInputs = segments.map((_, idx) => `[v${idx}]`).join('');
  filterParts.push(`${concatInputs}concat=n=${segments.length}:v=1:a=0[outv]`);

  runFfmpeg([
    ...inputs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[outv]',
    '-r',
    '16',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    outPath,
  ]);
}

export function getUatVideoDefinitions() {
  return [
    {
      filename: 'uat-wle-pack.mp4',
      description:
        'Window Light Editorial 3-scene timeline (01-soft-editorial -> 04-over-shoulder-allure -> 05-serene-chin-tilt, 28s each)',
      segments: [
        { input: src('01-soft-editorial.mp4'), loopToDurationSec: 28 },
        { input: src('04-over-shoulder-allure.mp4'), loopToDurationSec: 28 },
        { input: src('05-serene-chin-tilt.mp4'), loopToDurationSec: 28 },
      ],
    },
    {
      filename: 'uat-wle-hflip.mp4',
      description: 'Horizontally flipped 01-soft-editorial (28s) for left/right handedness audit',
      segments: [
        { input: src('01-soft-editorial.mp4'), loopToDurationSec: 28, extraVf: 'hflip' },
      ],
    },
    {
      filename: 'uat-studio-pack.mp4',
      description:
        'Studio Portrait & Headshot 2-scene timeline (02-warm-smile -> 03-confident-smize, 28s each)',
      segments: [
        { input: src('02-warm-smile.mp4'), loopToDurationSec: 28 },
        { input: src('03-confident-smize.mp4'), loopToDurationSec: 28 },
      ],
    },
    {
      filename: 'uat-living-room-pack.mp4',
      description:
        'Natural Living Room Session 2-scene timeline (06-candid-laugh -> 05-serene-chin-tilt, 28s each)',
      segments: [
        { input: src('06-candid-laugh.mp4'), loopToDurationSec: 28 },
        { input: src('05-serene-chin-tilt.mp4'), loopToDurationSec: 28 },
      ],
    },
    {
      filename: 'uat-backview-pack.mp4',
      description:
        'Editorial Back-View Session 3-scene timeline (09-bes1-back-view -> 08-bes2-reclining -> close-crop 04-over-shoulder-allure, 28s each)',
      segments: [
        { input: src('09-bes1-back-view.mp4'), loopToDurationSec: 28 },
        { input: src('08-bes2-reclining.mp4'), loopToDurationSec: 28 },
        {
          input: src('04-over-shoulder-allure.mp4'),
          loopToDurationSec: 28,
          extraVf: 'crop=iw*0.75:ih*0.75:iw*0.125:ih*0.05',
        },
      ],
    },
    {
      filename: 'uat-messy-late-entry.mp4',
      description: 'Empty neutral studio wall (8s) followed by 05-serene-chin-tilt (18s)',
      segments: [
        { input: src('07-abort-mid-countdown.mp4'), stillAtSec: 3.5, durationSec: 8 },
        { input: src('05-serene-chin-tilt.mp4'), loopToDurationSec: 18 },
      ],
    },
    {
      filename: 'uat-messy-wrong-dir.mp4',
      description: 'Frontal 05-serene-chin-tilt (12s) followed by back-view 09-bes1-back-view (16s)',
      segments: [
        { input: src('05-serene-chin-tilt.mp4'), loopToDurationSec: 12 },
        { input: src('09-bes1-back-view.mp4'), loopToDurationSec: 16 },
      ],
    },
    {
      filename: 'uat-messy-abort-break.mp4',
      description:
        'Mid-countdown abort clip (07-abort-mid-countdown.mp4, 11.4s) + clean recovery dwell (05-serene-chin-tilt, 12.6s)',
      segments: [
        { input: src('07-abort-mid-countdown.mp4') },
        { input: src('05-serene-chin-tilt.mp4'), loopToDurationSec: 12.6 },
      ],
    },
    {
      filename: 'uat-messy-lighting.mp4',
      description:
        'Occluded arm + backlit + pitch-dark clip (10-occluded-and-lighting.mp4, 16.4s) + steady backlit segment (6s) + bright glare segment (8.6s)',
      segments: [
        { input: src('10-occluded-and-lighting.mp4') },
        {
          input: src('05-serene-chin-tilt.mp4'),
          loopToDurationSec: 6,
          extraVf:
            'eq=brightness=-0.18:contrast=1.05,drawbox=x=0:y=0:w=iw*0.24:h=ih:color=white@0.95:t=fill,drawbox=x=iw*0.76:y=0:w=iw*0.24:h=ih:color=white@0.95:t=fill',
        },
        {
          input: src('05-serene-chin-tilt.mp4'),
          loopToDurationSec: 8.6,
          extraVf: 'eq=brightness=0.35:contrast=1.15',
        },
      ],
    },
    {
      filename: 'uat-messy-blur.mp4',
      description: 'Soft/out-of-focus blurred 05-serene-chin-tilt (20s) for capture blur advisory verification',
      segments: [
        {
          input: src('05-serene-chin-tilt.mp4'),
          loopToDurationSec: 20,
          extraVf: 'boxblur=18:3',
        },
      ],
    },
    {
      filename: 'uat-r2-glare-boundary.mp4',
      description:
        'Round 2 glare boundary timeline: non-blocking bright advisory (lum ~218..222, 14s) -> blocking bright glare (lum >= 228, 14s)',
      segments: [
        {
          input: src('05-serene-chin-tilt.mp4'),
          loopToDurationSec: 14,
          extraVf: 'eq=brightness=0.315:contrast=0.12',
        },
        {
          input: src('05-serene-chin-tilt.mp4'),
          loopToDurationSec: 14,
          extraVf: 'eq=brightness=0.45:contrast=0.75',
        },
      ],
    },
    {
      filename: 'uat-r2-wrong-dir-edge.mp4',
      description:
        'Round 2 wrong-direction edge turns: 3/4 over-shoulder (04-over-shoulder-allure, 12s) -> back-view (09-bes1-back-view, 12s) -> frontal (05-serene-chin-tilt, 12s)',
      segments: [
        { input: src('04-over-shoulder-allure.mp4'), loopToDurationSec: 12 },
        { input: src('09-bes1-back-view.mp4'), loopToDurationSec: 12 },
        { input: src('05-serene-chin-tilt.mp4'), loopToDurationSec: 12 },
      ],
    },
  ];
}

export function buildAllUatVideos({ force = false, outDir = OUT_DIR } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const defs = getUatVideoDefinitions();
  const manifest = [];

  for (const def of defs) {
    const outPath = path.join(outDir, def.filename);
    let shouldBuild = force || !fs.existsSync(outPath) || fs.statSync(outPath).size < 4096;
    if (!shouldBuild) {
      const outMtime = fs.statSync(outPath).mtimeMs;
      for (const seg of def.segments) {
        if (fs.statSync(seg.input).mtimeMs > outMtime) {
          shouldBuild = true;
          break;
        }
      }
    }

    if (shouldBuild) {
      buildConcatTimeline(outPath, def.segments);
    }

    const probe = probeVideo(outPath);
    if (probe.width !== 960 || probe.height !== 720) {
      throw new Error(
        `Unexpected dimensions for ${outPath}: ${probe.width}x${probe.height} (expected 960x720)`
      );
    }
    manifest.push({
      filename: def.filename,
      path: outPath,
      description: def.description,
      ...probe,
    });
  }

  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const force = process.argv.includes('--force');
  const results = buildAllUatVideos({ force });
  console.log(JSON.stringify({ outDir: OUT_DIR, count: results.length, videos: results }, null, 2));
}
