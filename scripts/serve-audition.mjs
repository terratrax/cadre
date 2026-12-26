#!/usr/bin/env node
/**
 * Cadre 5-Voice Tailnet Audition HTTP Server
 *
 * Binds exclusively to the host's Tailscale IPv4 on a dedicated port (default 5180,
 * refusing 5173 so the existing Vite server is never disturbed).
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AUDITION_DIR = path.join(REPO_ROOT, 'audition');
const CLIPS_DIR = path.join(AUDITION_DIR, 'clips');

function parsePort() {
  const argIdx = process.argv.indexOf('--port');
  const eqArg = process.argv.find((a) => a.startsWith('--port='));
  const raw =
    (argIdx !== -1 ? process.argv[argIdx + 1] : null) ??
    (eqArg ? eqArg.slice('--port='.length) : null) ??
    process.env.AUDITION_PORT ??
    '5180';
  const port = Number.parseInt(raw, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  if (port === 5173) {
    throw new Error('Refusing port 5173 to avoid colliding with the Vite preview server.');
  }
  return port;
}

function resolveTailscaleIp() {
  try {
    const out = execSync('tailscale ip -4', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split(/\s+/)[0];
    if (/^\d+\.\d+\.\d+\.\d+$/.test(out)) {
      return out;
    }
  } catch {
    // Fallback below
  }
  return '100.78.255.102';
}

function sendJson(res, statusCode, payload, headOnly = false) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(headOnly ? undefined : body);
}

function serveFile(req, res, filePath, contentType, headOnly = false) {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: 'Not found' }, headOnly);
    return;
  }

  const stat = fs.statSync(filePath);
  const total = stat.size;
  const rangeHeader = req.headers.range;

  if (rangeHeader && contentType === 'audio/mpeg') {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.writeHead(416, {
        'Content-Range': `bytes */${total}`,
      });
      res.end();
      return;
    }

    let start = match[1] ? Number.parseInt(match[1], 10) : 0;
    let end = match[2] ? Number.parseInt(match[2], 10) : total - 1;

    if (!match[1] && match[2]) {
      const suffixLen = Number.parseInt(match[2], 10);
      start = Math.max(0, total - suffixLen);
      end = total - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end >= total || start > end) {
      res.writeHead(416, {
        'Content-Range': `bytes */${total}`,
      });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': chunkSize,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    });
    if (headOnly) {
      res.end();
      return;
    }
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': total,
    'Accept-Ranges': 'bytes',
    'Cache-Control': contentType === 'audio/mpeg' ? 'public, max-age=3600' : 'no-store',
  });
  if (headOnly) {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

function main() {
  const port = parsePort();
  const host = resolveTailscaleIp();

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    const headOnly = method === 'HEAD';
    const urlPath = new URL(req.url || '/', `http://${host}:${port}`).pathname;

    if (urlPath === '/' || urlPath === '/index.html') {
      serveFile(req, res, path.join(AUDITION_DIR, 'index.html'), 'text/html; charset=utf-8', headOnly);
      return;
    }

    if (urlPath === '/manifest.json') {
      serveFile(req, res, path.join(AUDITION_DIR, 'manifest.json'), 'application/json; charset=utf-8', headOnly);
      return;
    }

    if (urlPath === '/healthz') {
      const clipCount = fs.existsSync(CLIPS_DIR)
        ? fs.readdirSync(CLIPS_DIR).filter((f) => f.endsWith('.mp3')).length
        : 0;
      sendJson(res, 200, { ok: true, host, port, clips: clipCount }, headOnly);
      return;
    }

    if (urlPath.startsWith('/clips/')) {
      const rel = urlPath.slice('/clips/'.length);
      if (!/^[a-z0-9-]+\.mp3$/i.test(rel)) {
        sendJson(res, 400, { error: 'Invalid clip path' }, headOnly);
        return;
      }
      serveFile(req, res, path.join(CLIPS_DIR, rel), 'audio/mpeg', headOnly);
      return;
    }

    sendJson(res, 404, { error: 'Not found' }, headOnly);
  });

  server.listen(port, host, () => {
    console.log(`Cadre audition server listening at http://${host}:${port}/`);
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
    });
  }
}

main();
