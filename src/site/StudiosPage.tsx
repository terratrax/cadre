import React, { useMemo, useState } from 'react';
import { buildStudioConnectLinks, renderStudioQrSvg } from './qrSvg';
import { SiteLayout, type SitePageProps } from './SiteLayout';

const ENDPOINTS = [
  { method: 'GET', path: '/api/v1/studio', desc: 'Studio display name, theme tint/accent, and supported capabilities.' },
  { method: 'GET', path: '/api/v1/shoots', desc: 'Assigned shoots list (Ready / In Progress / Complete) for the Studios tab.' },
  { method: 'GET', path: '/api/v1/shoots/:id/manifest', desc: 'Compiled shot choreography, reference pose URLs, and framing cues.' },
  { method: 'POST', path: '/api/v1/shoots/:id/takes', desc: 'Multipart take upload (file, poseGroupKey, takeIndex, Idempotency-Key).' },
  { method: 'POST', path: '/api/v1/shoots/:id/submit', desc: 'Finalize shoot and invalidate the scoped upload bearer token.' },
  { method: 'POST', path: '/api/v1/retouch-submissions', desc: 'Optional standalone retouching handoff from a client’s own photos.' },
];

export const StudiosPage: React.FC<SitePageProps> = ({ onNavigate }) => {
  const [studioName, setStudioName] = useState('Northlight Atelier');
  const [endpoint, setEndpoint] = useState('https://studio.example.com');
  const [token, setToken] = useState('studio_demo_token_2026');
  const [guided, setGuided] = useState(true);
  const [retouching, setRetouching] = useState(true);
  const [accentColor, setAccentColor] = useState('#D4AF7A');
  const [surfaceTint, setSurfaceTint] = useState<'obsidian' | 'warm-noir' | 'slate'>('warm-noir');
  const [copied, setCopied] = useState<'https' | 'native' | 'curl' | null>(null);

  const capabilities = useMemo(() => {
    const out: Array<'guided_shoot' | 'retouching'> = [];
    if (guided) out.push('guided_shoot');
    if (retouching) out.push('retouching');
    return out;
  }, [guided, retouching]);

  const links = useMemo(
    () =>
      buildStudioConnectLinks({
        endpoint,
        token,
        studioName,
        capabilities,
        accentColor,
        surfaceTint,
      }),
    [accentColor, capabilities, endpoint, studioName, surfaceTint, token]
  );

  const qrSvg = useMemo(() => {
    try {
      return { svg: renderStudioQrSvg(links.httpsUrl, 208), error: null };
    } catch (err) {
      return { svg: '', error: err instanceof Error ? err.message : 'Unable to encode QR.' };
    }
  }, [links.httpsUrl]);

  const curlSample = `curl -sS -X OPTIONS "${endpoint.trim().replace(/\/+$/, '') || 'https://studio.example.com'}/api/v1/studio" \\
  -H "Origin: https://cadre.clarovi.io" \\
  -H "Access-Control-Request-Method: GET" \\
  -H "Access-Control-Request-Headers: Authorization, X-Cadre-Protocol"`;

  const copyText = async (key: 'https' | 'native' | 'curl', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // Clipboard unavailable in restricted contexts.
    }
  };

  return (
    <SiteLayout activePath="/studios" onNavigate={onNavigate}>
      <div className="mx-auto max-w-6xl space-y-16 px-5 py-14 sm:px-8 sm:py-20">
        <header className="max-w-3xl space-y-4">
          <p className="text-xs font-semibold tracking-widest text-[#D4AF7A] uppercase">
            Studio Integration · Protocol v2
          </p>
          <h1 className="font-serif text-4xl tracking-tight text-[#F5F3EF] sm:text-5xl">
            Connect your studio to Cadre.
          </h1>
          <p className="text-base leading-relaxed text-[#B5B0A6]">
            Any photography studio, portrait coach, or retouching service can send clients a single
            signed link or QR code. Cadre stays 100% client-side — photos upload straight to your
            HTTPS endpoint with zero camera-roll saves by default.
          </p>
        </header>

        {/* Interactive Link & QR Builder */}
        <section
          aria-label="Interactive Protocol v2 link and QR builder"
          className="rounded-3xl border border-[#262624] bg-[#111110] p-6 sm:p-8"
        >
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-serif text-2xl text-[#F5F3EF]">Interactive Link &amp; QR Builder</h2>
              <p className="mt-1 text-xs text-[#A09A90]">
                100% client-side — nothing you type here leaves your browser.
              </p>
            </div>
          </div>

          <div className="grid gap-8 lg:grid-cols-12">
            <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-[#D6D2C9]">Studio Name</span>
                <input
                  type="text"
                  value={studioName}
                  onChange={(e) => setStudioName(e.target.value)}
                  className="w-full rounded-xl border border-[#2C2C29] bg-[#0A0A0A] px-3.5 py-2.5 text-sm text-[#F5F3EF] outline-none focus:border-[#D4AF7A]"
                />
              </label>
              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-[#D6D2C9]">Surface Tint</span>
                <select
                  value={surfaceTint}
                  onChange={(e) =>
                    setSurfaceTint(e.target.value as 'obsidian' | 'warm-noir' | 'slate')
                  }
                  className="w-full rounded-xl border border-[#2C2C29] bg-[#0A0A0A] px-3.5 py-2.5 text-sm text-[#F5F3EF] outline-none focus:border-[#D4AF7A]"
                >
                  <option value="obsidian">obsidian</option>
                  <option value="warm-noir">warm-noir</option>
                  <option value="slate">slate</option>
                </select>
              </label>
              <label className="space-y-1.5 text-xs sm:col-span-2">
                <span className="font-medium text-[#D6D2C9]">HTTPS API Endpoint</span>
                <input
                  type="url"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  className="w-full rounded-xl border border-[#2C2C29] bg-[#0A0A0A] px-3.5 py-2.5 font-mono text-sm text-[#F5F3EF] outline-none focus:border-[#D4AF7A]"
                />
              </label>
              <label className="space-y-1.5 text-xs sm:col-span-2">
                <span className="font-medium text-[#D6D2C9]">Scoped Bearer Token (demo placeholder)</span>
                <input
                  type="text"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="w-full rounded-xl border border-[#2C2C29] bg-[#0A0A0A] px-3.5 py-2.5 font-mono text-sm text-[#F5F3EF] outline-none focus:border-[#D4AF7A]"
                />
              </label>
              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-[#D6D2C9]">Accent Color</span>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(accentColor) ? accentColor : '#D4AF7A'}
                    onChange={(e) => setAccentColor(e.target.value)}
                    className="h-10 w-12 cursor-pointer rounded-lg border border-[#2C2C29] bg-[#0A0A0A]"
                  />
                  <input
                    type="text"
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    className="w-full rounded-xl border border-[#2C2C29] bg-[#0A0A0A] px-3 py-2 font-mono text-sm text-[#F5F3EF] outline-none focus:border-[#D4AF7A]"
                  />
                </div>
              </label>
              <div className="space-y-2 text-xs">
                <span className="block font-medium text-[#D6D2C9]">Capabilities</span>
                <div className="flex flex-wrap gap-4 pt-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[#D6D2C9]">
                    <input
                      type="checkbox"
                      checked={guided}
                      onChange={(e) => setGuided(e.target.checked)}
                      className="h-4 w-4 accent-[#D4AF7A]"
                    />
                    guided_shoot
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[#D6D2C9]">
                    <input
                      type="checkbox"
                      checked={retouching}
                      onChange={(e) => setRetouching(e.target.checked)}
                      className="h-4 w-4 accent-[#D4AF7A]"
                    />
                    retouching
                  </label>
                </div>
              </div>
            </div>

            <div className="flex flex-col items-center gap-4 rounded-2xl border border-[#242422] bg-[#0A0A0A] p-5 lg:col-span-5">
              {qrSvg.svg ? (
                <div
                  className="overflow-hidden rounded-xl bg-white p-2.5"
                  dangerouslySetInnerHTML={{ __html: qrSvg.svg }}
                />
              ) : (
                <p className="py-12 text-center text-xs text-[#E03E2D]">{qrSvg.error}</p>
              )}

              <div className="w-full space-y-2.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] tracking-wider text-[#8E887E] uppercase">
                      HTTPS Fragment Link (Zero-Install)
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText('https', links.httpsUrl)}
                      className="rounded-md border border-[#30302C] px-2.5 py-1 text-[11px] font-medium text-[#F5F3EF] hover:border-[#D4AF7A]"
                    >
                      {copied === 'https' ? 'Copied' : 'Copy HTTPS'}
                    </button>
                  </div>
                  <code
                    data-testid="studio-builder-https-url"
                    className="block max-h-20 overflow-auto break-all rounded-lg border border-[#222220] bg-[#121210] px-3 py-2 font-mono text-[11px] text-[#B5B0A6]"
                  >
                    {links.httpsUrl}
                  </code>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] tracking-wider text-[#8E887E] uppercase">
                      Native Scheme URI
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText('native', links.nativeUri)}
                      className="rounded-md border border-[#30302C] px-2.5 py-1 text-[11px] font-medium text-[#F5F3EF] hover:border-[#D4AF7A]"
                    >
                      {copied === 'native' ? 'Copied' : 'Copy cadre://'}
                    </button>
                  </div>
                  <code
                    data-testid="studio-builder-native-url"
                    className="block max-h-16 overflow-auto break-all rounded-lg border border-[#222220] bg-[#121210] px-3 py-2 font-mono text-[11px] text-[#B5B0A6]"
                  >
                    {links.nativeUri}
                  </code>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Endpoints Table */}
        <section className="space-y-5">
          <div className="space-y-2">
            <h2 className="font-serif text-3xl text-[#F5F3EF]">API Endpoints</h2>
            <p className="text-sm text-[#A09A90]">
              Tokens sit inside the URL <code className="font-mono text-[#D6D2C9]">#fragment</code>{' '}
              so they are never sent in HTTP requests or <code className="font-mono text-[#D6D2C9]">Referer</code>{' '}
              headers to <code className="font-mono text-[#D6D2C9]">cadre.clarovi.io</code>.
            </p>
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#262624]">
            {ENDPOINTS.map((ep, idx) => (
              <div
                key={ep.path}
                className={`flex flex-col gap-1.5 px-5 py-4 sm:flex-row sm:items-center sm:gap-5 ${
                  idx > 0 ? 'border-t border-[#1E1E1C]' : ''
                }`}
              >
                <span className="w-14 shrink-0 font-mono text-xs font-semibold text-[#10B981]">
                  {ep.method}
                </span>
                <code className="min-w-[260px] shrink-0 font-mono text-xs text-[#F5F3EF]">
                  {ep.path}
                </code>
                <span className="text-xs text-[#A09A90]">{ep.desc}</span>
              </div>
            ))}
          </div>
        </section>

        {/* CORS & Example Payload */}
        <section className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-3 rounded-2xl border border-[#262624] bg-[#111110] p-6">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-serif text-xl text-[#F5F3EF]">Bearer-Only CORS Preflight</h3>
              <button
                type="button"
                onClick={() => void copyText('curl', curlSample)}
                className="rounded-md border border-[#30302C] px-2.5 py-1 text-[11px] font-medium text-[#F5F3EF] hover:border-[#D4AF7A]"
              >
                {copied === 'curl' ? 'Copied' : 'Copy curl'}
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[#A09A90]">
              Allow <code className="font-mono text-[#D6D2C9]">https://cadre.clarovi.io</code> and
              never emit <code className="font-mono text-[#D6D2C9]">Access-Control-Allow-Credentials: true</code>.
              All requests use <code className="font-mono text-[#D6D2C9]">credentials: &apos;omit&apos;</code>.
            </p>
            <pre className="overflow-x-auto rounded-xl border border-[#222220] bg-[#0A0A0A] p-4 font-mono text-[11px] leading-relaxed text-[#D6D2C9]">
              {curlSample}
            </pre>
          </div>

          <div className="space-y-3 rounded-2xl border border-[#262624] bg-[#111110] p-6">
            <h3 className="font-serif text-xl text-[#F5F3EF]">GET /api/v1/studio Response</h3>
            <p className="text-xs leading-relaxed text-[#A09A90]">
              Cadre sanitizes theme fields strictly (hex colors only, bounded strings, zero remote
              script injection). Protocol v1 single-shoot endpoints remain supported without
              implementing <code className="font-mono text-[#D6D2C9]">/api/v1/studio</code>.
            </p>
            <pre className="overflow-x-auto rounded-xl border border-[#222220] bg-[#0A0A0A] p-4 font-mono text-[11px] leading-relaxed text-[#D6D2C9]">
{`{
  "studioName": "${studioName || 'Northlight Atelier'}",
  "capabilities": ${JSON.stringify(capabilities)},
  "theme": {
    "accentColor": "${accentColor}",
    "surfaceTint": "${surfaceTint}"
  }
}`}
            </pre>
          </div>
        </section>
      </div>
    </SiteLayout>
  );
};
