import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const CLOUDFLARE_PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;

function walkFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe('Cloudflare Pages deployment configuration', () => {
  it('configures strict security and PWA cache headers in public/_headers', () => {
    const headers = fs.readFileSync(path.join(rootDir, 'public', '_headers'), 'utf8');

    expect(headers).toContain('Referrer-Policy: no-referrer');
    expect(headers).toContain('X-Content-Type-Options: nosniff');
    expect(headers).toContain('X-Frame-Options: DENY');
    expect(headers).toContain(
      'Permissions-Policy: camera=(self), microphone=(), geolocation=(), interest-cohort=()'
    );
    expect(headers).toMatch(/\/sw\.js[\s\S]*Cache-Control:\s*no-cache/);
    expect(headers).toMatch(/\/assets\/\*[\s\S]*Cache-Control:[^\n]*immutable/);
    expect(headers).toMatch(/\/mediapipe\/\*[\s\S]*Cache-Control:[^\n]*max-age=/);
  });

  it('relies on wrangler.jsonc single-page-application without _redirects causing 307 -> /', () => {
    expect(fs.existsSync(path.join(rootDir, 'public', '_redirects'))).toBe(false);
  });

  it('keeps every built dist/ file strictly under Cloudflare Pages 25 MiB asset limit', () => {
    const distDir = path.join(rootDir, 'dist');
    if (!fs.existsSync(distDir)) {
      return;
    }

    expect(fs.existsSync(path.join(distDir, '_headers'))).toBe(true);
    expect(fs.existsSync(path.join(distDir, '_redirects'))).toBe(false);

    const files = walkFiles(distDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const size = fs.statSync(file).size;
      expect(size, `${path.relative(rootDir, file)} exceeds 25 MiB`).toBeLessThan(
        CLOUDFLARE_PAGES_MAX_FILE_BYTES
      );
    }
  });

  it('configures wrangler.jsonc for Cloudflare Workers Static Assets with SPA handling', () => {
    const raw = fs.readFileSync(path.join(rootDir, 'wrangler.jsonc'), 'utf8');
    const parsed = JSON.parse(raw) as {
      name?: string;
      assets?: { directory?: string; not_found_handling?: string };
    };
    expect(parsed.name).toBe('cadre');
    expect(parsed.assets?.directory).toBe('./dist');
    expect(parsed.assets?.not_found_handling).toBe('single-page-application');
  });
});

describe('Hyperion k3s deployment configuration', () => {
  it('uses pinned non-root multi-stage Dockerfile builds without :latest', () => {
    const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
    const fromLines = dockerfile
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('FROM '));

    expect(fromLines.length).toBeGreaterThanOrEqual(2);
    for (const line of fromLines) {
      expect(line).not.toMatch(/:latest(\s|$)/i);
      expect(line).toMatch(/FROM\s+\S+:\S+/);
    }
    expect(dockerfile).toMatch(/^USER\s+(?!root\b|0\b)\S+/m);
    expect(dockerfile).toContain('npm run build');
    expect(dockerfile).toContain('/usr/share/nginx/html');
  });

  it('configures nginx SPA fallback, /sw.js no-store, and security headers', () => {
    const nginx = fs.readFileSync(path.join(rootDir, 'deploy', 'nginx.conf'), 'utf8');
    const headers = fs.readFileSync(
      path.join(rootDir, 'deploy', 'nginx-security-headers.inc'),
      'utf8'
    );

    expect(nginx).toContain('try_files $uri $uri/ /index.html;');
    expect(nginx).toMatch(/location\s*=\s*\/sw\.js[\s\S]*no-store/);
    expect(nginx).toMatch(/location\s*\^~\s*\/\.well-known\/[\s\S]*default_type\s+application\/json;[\s\S]*try_files\s+\$uri\s+=404;/);
    expect(nginx).toContain('include /etc/nginx/snippets/security-headers.inc;');
    expect(headers).toContain('Referrer-Policy "no-referrer"');
    expect(headers).toContain('X-Content-Type-Options "nosniff"');
    expect(headers).toContain('X-Frame-Options "DENY"');

    const cfHeaders = fs.readFileSync(path.join(rootDir, 'public', '_headers'), 'utf8');
    expect(cfHeaders).toContain('/.well-known/apple-app-site-association');
    const distWellKnown = path.join(rootDir, 'dist', '.well-known');
    if (fs.existsSync(path.join(rootDir, 'dist'))) {
      expect(fs.existsSync(path.join(distWellKnown, 'assetlinks.json'))).toBe(true);
      expect(fs.existsSync(path.join(distWellKnown, 'apple-app-site-association'))).toBe(true);
    }
  });

  it('hardens k8s deployment and configures traefik-public ingress for cadre.clarovi.io', () => {
    const deploy = fs.readFileSync(
      path.join(rootDir, 'deploy', 'k8s', 'base', 'deployment.yaml'),
      'utf8'
    );
    const ingress = fs.readFileSync(
      path.join(rootDir, 'deploy', 'k8s', 'overlays', 'prod', 'ingress.yaml'),
      'utf8'
    );

    expect(deploy).toContain('readOnlyRootFilesystem: true');
    expect(deploy).toContain('runAsNonRoot: true');
    expect(deploy).not.toMatch(/image:\s*\S+:latest(\s|$)/i);
    expect(ingress).toContain('ingressClassName: traefik-public');
    expect(ingress).toContain('cert-manager.io/cluster-issuer: letsencrypt-prod');
    expect(ingress).toContain('cadre.clarovi.io');
  });
});
