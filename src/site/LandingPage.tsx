import React from 'react';
import { SiteLayout, type SitePageProps } from './SiteLayout';

interface FeatureStep {
  eyebrow: string;
  title: string;
  body: string;
  bullets: string[];
  image: string;
  alt: string;
}

const FEATURES: readonly FeatureStep[] = [
  {
    eyebrow: '01 · Calm Launch',
    title: 'Camera stays off until you choose a shoot.',
    body: 'Cadre opens to a quiet darkroom Home Hub with no surprise viewfinder or permissions nag. Pick a balanced pose pack, start a clean self-timer shoot, clone a reference pose, or connect a studio invite.',
    bullets: [
      'Balanced Women and Men portrait packs with a 1-tap filter',
      'Zero sign-up, zero accounts, zero cloud photo library',
      '1-tap Home button silences coaching and releases the camera',
    ],
    image: '/marketing/home-hub.webp',
    alt: 'Cadre Home Hub on mobile with camera off and four clear action buttons',
  },
  {
    eyebrow: '02 · Live Direction',
    title: 'Hands-free pose, lighting, and expression cues.',
    body: 'On-device pose and face models watch your posture, head angle, framing, and light in real time. Calm spoken coaching guides one adjustment at a time and fires the shutter automatically when everything locks.',
    bullets: [
      '100% local MediaPipe WASM inference — never uploads video frames',
      'Works offline after first visit with cached voice coaching',
      'Automatic level indicator and backlit exposure guidance',
    ],
    image: '/marketing/window-editorial-viewfinder.webp',
    alt: 'Cadre guided camera viewfinder coaching a three-quarter window-light collarbone portrait with live skeleton overlay',
  },
  {
    eyebrow: '03 · Private Cloning',
    title: 'Pose Like This, analyzed strictly on your phone.',
    body: 'Save any inspiration photo into your personal deck without uploading it anywhere. Cadre extracts a pose skeleton and mood guide right inside your browser or app memory so you can recreate the shot in seconds.',
    bullets: [
      'Built-in balanced sample strip plus your own local photos',
      'Skeleton geometry extracted locally with zero server calls',
      'Saves directly to My Poses for instant guided shooting',
    ],
    image: '/marketing/pose-like-this.webp',
    alt: 'Pose Like This modal displaying on-device privacy notice and portrait filter strip',
  },
  {
    eyebrow: '04 · Studio-Only Privacy',
    title: 'Temporary memory mode when paired with a studio.',
    body: 'When you join a connected studio shoot via QR code or invite link, Cadre defaults to RAM-only Studio-Only mode. Photos go straight to your studio on tap and clear from phone memory immediately — never touching your camera roll or cloud backups.',
    bullets: [
      'Zero IndexedDB, Gallery, iCloud, or Google Photos writes by default',
      'Bearer token stays in the URL #fragment and never hits our servers',
      'Explicit opt-in warning before keeping any local copy',
    ],
    image: '/marketing/studio-contact-sheet.webp',
    alt: 'Cadre Studio-Only temporary memory contact sheet ready to send directly to a connected studio',
  },
];

const PROOF_CARDS = [
  {
    title: 'Zero Cloud Vision',
    body: 'Pose and face tracking run completely inside your device CPU/WebGL. Live camera frames never leave your phone.',
  },
  {
    title: 'Zero Trackers or CDNs',
    body: 'No analytics pixels, no ad SDKs, no Google Fonts beacons, and no remote script CDNs inside active shooting sessions.',
  },
  {
    title: 'Auditable Open Source (AGPL-3.0)',
    body: 'Verify every privacy boundary, cache rule, and camera permission in the public GitHub repository — protected under AGPL-3.0 so derivatives stay open.',
    linkLabel: 'Inspect source on GitHub →',
    href: 'https://github.com/terratrax/cadre',
  },
];

export const LandingPage: React.FC<SitePageProps> = ({ onNavigate }) => {
  const go = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <SiteLayout activePath="/" onNavigate={onNavigate}>
      {/* Hero */}
      <section className="mx-auto max-w-6xl px-5 pt-14 pb-16 sm:px-8 sm:pt-20 sm:pb-24">
        <div className="grid items-center gap-12 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <p className="inline-flex items-center gap-2 rounded-full border border-[#2C2C29] bg-[#141413] px-3.5 py-1.5 text-[11px] font-medium tracking-wide text-[#D4AF7A] uppercase">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" aria-hidden="true" />
              100% On-Device · No Account Required
            </p>

            <h1 className="font-serif text-4xl leading-[1.08] tracking-tight text-[#F5F3EF] sm:text-6xl">
              Your private portrait director.
            </h1>

            <p className="max-w-xl text-base leading-relaxed text-[#B5B0A6] sm:text-lg">
              Take studio-grade headshots, comp cards, and solo portraits hands-free with real-time
              pose and lighting coaching — or pair directly with any compatible studio in RAM-only
              temporary memory.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <a
                href="/app"
                onClick={(e) => go(e, '/app')}
                className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-[#F5F3EF] px-6 text-sm font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
              >
                Launch Web App
              </a>
              <a
                href="/studios"
                onClick={(e) => go(e, '/studios')}
                className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-[#343430] bg-[#121210] px-6 text-sm font-medium text-[#F5F3EF] transition-colors hover:border-[#5C5B55]"
              >
                Connect as a Studio
              </a>
            </div>

            {/* App Store & Google Play Coming Soon placeholder badges */}
            <div className="flex flex-wrap items-center gap-3 pt-2" aria-label="Mobile app availability">
              <span
                aria-disabled="true"
                className="inline-flex min-h-[44px] items-center gap-2.5 rounded-xl border border-[#262624] bg-[#111110] px-4 py-2 text-left opacity-80"
              >
                <span className="text-lg leading-none" aria-hidden="true">
                  ⌘
                </span>
                <span className="leading-tight">
                  <span className="block text-[10px] tracking-wide text-[#8E887E] uppercase">
                    App Store
                  </span>
                  <span className="block text-xs font-semibold text-[#D6D2C9]">Coming Soon</span>
                </span>
              </span>
              <span
                aria-disabled="true"
                className="inline-flex min-h-[44px] items-center gap-2.5 rounded-xl border border-[#262624] bg-[#111110] px-4 py-2 text-left opacity-80"
              >
                <span className="text-sm leading-none text-[#10B981]" aria-hidden="true">
                  ▶
                </span>
                <span className="leading-tight">
                  <span className="block text-[10px] tracking-wide text-[#8E887E] uppercase">
                    Google Play
                  </span>
                  <span className="block text-xs font-semibold text-[#D6D2C9]">Coming Soon</span>
                </span>
              </span>
              <span className="text-xs text-[#8E887E]">Works right now in Safari &amp; Chrome.</span>
            </div>
          </div>

          {/* Hero real phone screenshot */}
          <div className="flex justify-center lg:col-span-5 lg:justify-end">
            <div className="relative w-full max-w-[300px] rounded-[2.25rem] border border-[#2C2C29] bg-[#121210] p-2.5 shadow-[0_32px_90px_rgba(0,0,0,0.75)]">
              <div className="overflow-hidden rounded-[1.75rem] border border-[#222220] bg-[#0A0A0A]">
                <img
                  src="/marketing/hero-viewfinder.webp"
                  alt="Cadre live guided portrait viewfinder coaching a three-quarter executive headshot on device"
                  className="block w-full"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Feature walkthrough with real screenshots */}
      <section className="border-t border-[#1D1D1B] bg-[#0C0C0B]">
        <div className="mx-auto max-w-6xl space-y-20 px-5 py-16 sm:px-8 sm:py-24">
          <div className="max-w-2xl space-y-3">
            <p className="text-xs font-semibold tracking-widest text-[#D4AF7A] uppercase">
              How Cadre Works
            </p>
            <h2 className="font-serif text-3xl tracking-tight text-[#F5F3EF] sm:text-4xl">
              Built like a darkroom, guided like a studio session.
            </h2>
          </div>

          <div className="space-y-20 sm:space-y-28">
            {FEATURES.map((feat, idx) => {
              const reverse = idx % 2 === 1;
              return (
                <article
                  key={feat.eyebrow}
                  className="grid items-center gap-10 lg:grid-cols-12 lg:gap-16"
                >
                  <div
                    className={`space-y-4 lg:col-span-6 ${reverse ? 'lg:order-2' : 'lg:order-1'}`}
                  >
                    <p className="font-mono text-xs tracking-wider text-[#8E887E] uppercase">
                      {feat.eyebrow}
                    </p>
                    <h3 className="font-serif text-2xl tracking-tight text-[#F5F3EF] sm:text-3xl">
                      {feat.title}
                    </h3>
                    <p className="text-sm leading-relaxed text-[#B5B0A6] sm:text-base">
                      {feat.body}
                    </p>
                    <ul className="space-y-2 pt-1 text-sm text-[#D6D2C9]">
                      {feat.bullets.map((bullet) => (
                        <li key={bullet} className="flex items-start gap-2.5">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#10B981]" />
                          <span>{bullet}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div
                    className={`flex justify-center lg:col-span-6 ${
                      reverse ? 'lg:order-1 lg:justify-start' : 'lg:order-2 lg:justify-end'
                    }`}
                  >
                    <div className="w-full max-w-[280px] rounded-[2rem] border border-[#282825] bg-[#141412] p-2">
                      <div className="overflow-hidden rounded-[1.5rem] border border-[#20201E] bg-[#0A0A0A]">
                        <img src={feat.image} alt={feat.alt} loading="lazy" className="block w-full" />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* For Studios & Retouchers */}
      <section className="border-t border-[#1D1D1B]">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-24">
          <div className="rounded-3xl border border-[#262624] bg-[#111110] p-8 sm:p-12">
            <div className="grid gap-8 lg:grid-cols-12 lg:items-center">
              <div className="space-y-4 lg:col-span-7">
                <p className="text-xs font-semibold tracking-widest text-[#D4AF7A] uppercase">
                  For Studios &amp; Retouchers
                </p>
                <h2 className="font-serif text-3xl tracking-tight text-[#F5F3EF] sm:text-4xl">
                  Give remote clients a guided camera — with zero photo residue.
                </h2>
                <p className="text-sm leading-relaxed text-[#B5B0A6] sm:text-base">
                  Send a single Protocol v2 link or QR code (
                  <code className="font-mono text-xs text-[#D6D2C9]">cadre://connect#...</code> or{' '}
                  <code className="font-mono text-xs text-[#D6D2C9]">
                    https://cadre.clarovi.io/connect#...
                  </code>
                  ). Cadre loads your shoot plan, applies your studio accent color and tint,
                  enforces RAM-only privacy, and uploads takes directly to your backend with a
                  scoped write-only bearer token.
                </p>
                <div className="flex flex-wrap gap-3 pt-2">
                  <a
                    href="/studios"
                    onClick={(e) => go(e, '/studios')}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#F5F3EF] px-5 text-sm font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
                  >
                    Read the Studio Protocol →
                  </a>
                  <a
                    href="/privacy"
                    onClick={(e) => go(e, '/privacy')}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[#30302C] px-5 text-sm font-medium text-[#D6D2C9] hover:border-[#5C5B55] hover:text-[#F5F3EF]"
                  >
                    Review Data Safety
                  </a>
                </div>
              </div>

              <div className="rounded-2xl border border-[#242422] bg-[#0A0A0A] p-5 lg:col-span-5">
                <p className="mb-2 font-mono text-[11px] tracking-wider text-[#8E887E] uppercase">
                  Zero-Install Invite Format
                </p>
                <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-[#D6D2C9]">
{`https://cadre.clarovi.io/connect#
  endpoint=https://your-studio.example
  &token=studio_tok_...
  &studio=Northlight%20Atelier
  &capabilities=guided_shoot,retouching
  &accent=%23D4AF7A
  &tint=warm-noir
  &v=2`}
                </pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Privacy & Open-Source Proof Strip */}
      <section className="border-t border-[#1D1D1B] bg-[#0C0C0B]">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <div className="grid gap-5 md:grid-cols-3">
            {PROOF_CARDS.map((card) => (
              <div
                key={card.title}
                className="flex flex-col justify-between rounded-2xl border border-[#262624] bg-[#0A0A0A] p-6"
              >
                <div className="space-y-2">
                  <h3 className="font-serif text-xl text-[#F5F3EF]">{card.title}</h3>
                  <p className="text-sm leading-relaxed text-[#A09A90]">{card.body}</p>
                </div>
                {card.href ? (
                  <a
                    href={card.href}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-4 inline-block text-xs font-semibold text-[#D4AF7A] hover:underline"
                  >
                    {card.linkLabel}
                  </a>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </section>
    </SiteLayout>
  );
};
