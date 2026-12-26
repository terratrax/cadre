import React from 'react';
import { SiteLayout, type SitePageProps } from './SiteLayout';

const SAFETY_ROWS = [
  {
    category: 'Photos & Video Frames',
    standalone: 'Processed strictly on-device. Stored only in your browser IndexedDB.',
    studio: 'Held in RAM-only temporary memory and sent straight to your paired studio when you tap Send. Purged immediately after upload.',
  },
  {
    category: 'Pose & Facial Landmarks',
    standalone: 'Computed locally via MediaPipe WASM. Never serialized or transmitted.',
    studio: 'Computed locally via MediaPipe WASM. Never transmitted to Cadre or your studio.',
  },
  {
    category: 'Accounts, Email & Location',
    standalone: 'None collected. No sign-in required.',
    studio: 'None collected by Cadre. Pairing tokens contain no email or name.',
  },
  {
    category: 'Analytics, Ads & Tracking',
    standalone: 'None. Zero cookies, beacons, or third-party scripts.',
    studio: 'None. Zero cookies, beacons, or third-party scripts.',
  },
];

export const PrivacyPage: React.FC<SitePageProps> = ({ onNavigate }) => {
  return (
    <SiteLayout activePath="/privacy" onNavigate={onNavigate}>
      <article className="mx-auto max-w-4xl space-y-12 px-5 py-14 sm:px-8 sm:py-20">
        <header className="space-y-4">
          <p className="text-xs font-semibold tracking-widest text-[#D4AF7A] uppercase">
            Privacy Policy · Data Safety
          </p>
          <h1 className="font-serif text-4xl tracking-tight text-[#F5F3EF] sm:text-5xl">
            Data Not Collected.
          </h1>
          <p className="text-base leading-relaxed text-[#B5B0A6]">
            Cadre is operated by <strong className="text-[#F5F3EF]">Clarovi Technologies, LLC</strong>.
            We built Cadre so we cannot see, store, or train on your photos — even when you pair with
            a studio.
          </p>
          <p className="text-xs text-[#8E887E]">Effective date: December 26, 2026 · Contact: support@clarovi.io</p>
        </header>

        {/* Store Labels Summary */}
        <section className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-[#262624] bg-[#111110] p-6">
            <p className="font-mono text-[11px] tracking-wider text-[#10B981] uppercase">
              Apple App Store Privacy Label
            </p>
            <h2 className="mt-2 font-serif text-2xl text-[#F5F3EF]">Data Not Collected</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#A09A90]">
              The developer does not collect any data from this app. Camera frames, pose landmarks,
              and preferences stay on your device.
            </p>
          </div>
          <div className="rounded-2xl border border-[#262624] bg-[#111110] p-6">
            <p className="font-mono text-[11px] tracking-wider text-[#10B981] uppercase">
              Google Play Data Safety
            </p>
            <h2 className="mt-2 font-serif text-2xl text-[#F5F3EF]">No Data Shared or Collected</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#A09A90]">
              No data collected by Cadre. No data shared with third parties. All AI pose and face
              inference runs locally on-device.
            </p>
          </div>
        </section>

        {/* Standalone vs Studio-Only table */}
        <section className="space-y-4">
          <h2 className="font-serif text-2xl text-[#F5F3EF]">
            Standalone Mode vs. Connected Studio Mode
          </h2>
          <div className="overflow-hidden rounded-2xl border border-[#262624]">
            <div className="hidden grid-cols-3 border-b border-[#262624] bg-[#141412] px-5 py-3 text-xs font-semibold text-[#D6D2C9] sm:grid">
              <span>Data Category</span>
              <span>Standalone Mode</span>
              <span>Connected Studio Mode</span>
            </div>
            {SAFETY_ROWS.map((row, idx) => (
              <div
                key={row.category}
                className={`grid gap-2 px-5 py-4 text-xs sm:grid-cols-3 sm:gap-5 ${
                  idx > 0 ? 'border-t border-[#1E1E1C]' : ''
                }`}
              >
                <span className="font-semibold text-[#F5F3EF]">{row.category}</span>
                <span className="leading-relaxed text-[#A09A90]">
                  <strong className="text-[#D6D2C9] sm:hidden">Standalone: </strong>
                  {row.standalone}
                </span>
                <span className="leading-relaxed text-[#A09A90]">
                  <strong className="text-[#D6D2C9] sm:hidden">Connected Studio: </strong>
                  {row.studio}
                </span>
              </div>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-[#A09A90]">
            When pairing via an HTTPS link (<code className="font-mono text-[#D6D2C9]">/pair#...</code>{' '}
            or <code className="font-mono text-[#D6D2C9]">/connect#...</code>), bearer tokens live in
            the URL fragment (<code className="font-mono text-[#D6D2C9]">#</code>). Browsers never
            transmit URL fragments in HTTP requests or <code className="font-mono text-[#D6D2C9]">Referer</code>{' '}
            headers to <code className="font-mono text-[#D6D2C9]">cadre.clarovi.io</code>. When you
            connect to a third-party studio, that studio’s own privacy policy governs photos you
            explicitly choose to send to them.
          </p>
        </section>

        {/* Device Permissions */}
        <section className="space-y-3">
          <h2 className="font-serif text-2xl text-[#F5F3EF]">Device Permissions</h2>
          <ul className="space-y-2.5 text-sm leading-relaxed text-[#B5B0A6]">
            <li>
              <strong className="text-[#F5F3EF]">Camera (Required for shooting):</strong> Used only
              after you enter a shoot to display your preview, run local pose/expression coaching,
              and capture photos. Tapping Home releases the camera immediately.
            </li>
            <li>
              <strong className="text-[#F5F3EF]">Motion / Orientation (Optional):</strong> Used on
              mobile devices solely to display a level-horizon indicator.
            </li>
            <li>
              <strong className="text-[#F5F3EF]">Local Storage / Memory:</strong> Standalone shots
              are saved in on-device browser storage (never uploaded). Paired studio shoots default
              to volatile RAM unless you explicitly opt in to keeping a local copy after reading the
              cloud-sync warning.
            </li>
            <li>
              <strong className="text-[#F5F3EF]">Not Requested:</strong> Microphone, GPS location,
              contacts, call logs, background location, and advertising identifiers.
            </li>
          </ul>
        </section>

        {/* Verification & Contact */}
        <section className="rounded-2xl border border-[#262624] bg-[#111110] p-6 text-sm leading-relaxed text-[#B5B0A6]">
          <p>
            Cadre is open source (AGPL-3.0) so anyone can verify these claims directly:{' '}
            <a
              href="https://github.com/terratrax/cadre"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-[#D4AF7A] hover:underline"
            >
              github.com/terratrax/cadre
            </a>
            . Questions or deletion guidance for any standalone data (cleared directly in your
            browser or Contact Sheet) can be sent to{' '}
            <a href="mailto:support@clarovi.io" className="font-medium text-[#D4AF7A] hover:underline">
              support@clarovi.io
            </a>
            .
          </p>
        </section>
      </article>
    </SiteLayout>
  );
};
