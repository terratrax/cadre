import React from 'react';
import { SiteLayout, type SitePageProps } from './SiteLayout';

const FAQS = [
  {
    q: 'Why does the camera stay off when I open Cadre?',
    a: 'By design. Cadre launches on a calm Home Hub with the camera strictly off so you can browse pose packs, inspect privacy settings, or paste a studio link before granting camera access. Tap the Home button anytime during a shoot to stop the camera immediately.',
  },
  {
    q: 'Does Cadre work offline?',
    a: 'Yes. After your first visit in Safari or Chrome, Cadre caches its app shell, on-device MediaPipe vision models, and spoken coaching clips locally so standalone shoots continue even with spotty Wi-Fi or Airplane Mode.',
  },
  {
    q: 'I cannot hear voice coaching on my iPhone.',
    a: 'Check your physical Mute/Ring switch (flip it to Ring if needed), turn up media volume, and tap once inside the viewfinder ("I’m Ready" or "Read Instructions Aloud") so iOS Safari unlocks audio playback.',
  },
  {
    q: 'What is the difference between Studio-Only mode and saving locally?',
    a: 'Studio-Only mode (the default for paired studio shoots) holds photos temporarily in RAM and removes them immediately after they finish uploading — zero writes to your camera roll, iCloud Photos, or Google Photos. Turning on "Keep a copy on this device" requires explicit opt-in.',
  },
  {
    q: 'My studio pairing link or QR code did not connect.',
    a: 'Double-check that the entire link (including everything after #) was pasted into Connect a Studio -> Paste Link. If the token expired or the shoot was already submitted, generate a fresh invite link from your studio.',
  },
  {
    q: 'How do I delete my standalone photos?',
    a: 'Open Your Photos (Contact Sheet) inside the app to delete individual frames or clear the roll. Because Cadre has no accounts or cloud servers, deleting them locally removes them permanently.',
  },
];

export const SupportPage: React.FC<SitePageProps> = ({ onNavigate }) => {
  return (
    <SiteLayout activePath="/support" onNavigate={onNavigate}>
      <div className="mx-auto max-w-4xl space-y-12 px-5 py-14 sm:px-8 sm:py-20">
        <header className="space-y-4">
          <p className="text-xs font-semibold tracking-widest text-[#D4AF7A] uppercase">
            Support &amp; Troubleshooting
          </p>
          <h1 className="font-serif text-4xl tracking-tight text-[#F5F3EF] sm:text-5xl">
            How can we help?
          </h1>
          <p className="text-base leading-relaxed text-[#B5B0A6]">
            Cadre is maintained by <strong className="text-[#F5F3EF]">Clarovi Technologies, LLC</strong>.
            Most setup questions are answered below — or email us directly anytime.
          </p>
        </header>

        <section className="space-y-3">
          {FAQS.map((item) => (
            <details
              key={item.q}
              className="group rounded-2xl border border-[#262624] bg-[#111110] px-5 py-4"
            >
              <summary className="cursor-pointer list-none font-serif text-lg text-[#F5F3EF] marker:hidden">
                <span className="flex items-center justify-between gap-4">
                  <span>{item.q}</span>
                  <span
                    aria-hidden="true"
                    className="shrink-0 font-mono text-sm text-[#8E887E] transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </span>
              </summary>
              <p className="mt-3 text-sm leading-relaxed text-[#A09A90]">{item.a}</p>
            </details>
          ))}
        </section>

        <section className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2 rounded-2xl border border-[#262624] bg-[#111110] p-6">
            <h2 className="font-serif text-xl text-[#F5F3EF]">Recommended Devices</h2>
            <ul className="space-y-1.5 text-sm text-[#A09A90]">
              <li>iOS 16+ in Safari (rear or front camera)</li>
              <li>Android 11+ in Chrome (rear or front camera)</li>
              <li>Desktop Chrome, Edge, or Safari for testing &amp; studio setup</li>
              <li>Camera permission allowed for cadre.clarovi.io</li>
            </ul>
          </div>

          <div className="space-y-3 rounded-2xl border border-[#262624] bg-[#111110] p-6">
            <h2 className="font-serif text-xl text-[#F5F3EF]">Contact Support</h2>
            <p className="text-sm leading-relaxed text-[#A09A90]">
              Reach Clarovi Technologies, LLC directly for bugs, compatibility reports, or studio
              integration help.
            </p>
            <div className="flex flex-wrap gap-3 pt-1">
              <a
                href="mailto:support@clarovi.io"
                className="inline-flex min-h-[42px] items-center justify-center rounded-full bg-[#F5F3EF] px-5 text-xs font-semibold text-[#0A0A0A] hover:opacity-90"
              >
                Email support@clarovi.io
              </a>
              <a
                href="https://github.com/terratrax/cadre"
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[42px] items-center justify-center rounded-full border border-[#30302C] px-4 text-xs font-medium text-[#D6D2C9] hover:border-[#5C5B55] hover:text-[#F5F3EF]"
              >
                GitHub Issues
              </a>
            </div>
          </div>
        </section>
      </div>
    </SiteLayout>
  );
};
