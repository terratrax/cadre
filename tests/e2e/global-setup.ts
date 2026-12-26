import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';

export const MEDIA_DIR = process.env.CADRE_E2E_MEDIA_DIR || '/tmp/cadre-e2e-media';
const FIXTURE_DIR = path.resolve(import.meta.dirname, 'fixtures/images');

function buildY4mFromImage(opts: {
  inputPath: string;
  outputPath: string;
  vf: string;
  fps: number;
  durationSec: number;
}) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-loop',
      '1',
      '-i',
      opts.inputPath,
      '-t',
      String(opts.durationSec),
      '-r',
      String(opts.fps),
      '-vf',
      `${opts.vf},format=yuv420p`,
      opts.outputPath,
    ],
    { stdio: 'inherit' }
  );
}

export default async function globalSetup() {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  const qrPngPath = path.join(MEDIA_DIR, 'qr-pack.png');
  await QRCode.toFile(qrPngPath, 'cadre://v1?pack=legacy-back-view-session', {
    width: 640,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });

  // Layer 1A: QR Scanner stream (1280x720 centered QR on white background, 5 fps)
  buildY4mFromImage({
    inputPath: qrPngPath,
    outputPath: path.join(MEDIA_DIR, 'qr-scan.y4m'),
    vf: 'scale=640:640,pad=1280:720:(ow-iw)/2:(oh-ih)/2:white',
    fps: 5,
    durationSec: 6,
  });

  const standingPath = path.join(FIXTURE_DIR, 'pose-standing-frontal.jpg');

  // Layer 1B: Full high-res portrait stream (>= 4.0 MP) for T1/T2/T3 & ImageCapture
  buildY4mFromImage({
    inputPath: standingPath,
    outputPath: path.join(MEDIA_DIR, 'pose-highres.y4m'),
    vf: 'scale=1920:2560',
    fps: 5,
    durationSec: 6,
  });

  // Layer 1C: Lightweight 15 fps portrait stream for T4 FPS stability & auto-shutter hold/lock
  buildY4mFromImage({
    inputPath: standingPath,
    outputPath: path.join(MEDIA_DIR, 'pose-fps.y4m'),
    vf: 'scale=640:854',
    fps: 15,
    durationSec: 8,
  });
}
