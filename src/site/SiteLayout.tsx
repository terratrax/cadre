import React from 'react';

export interface SitePageProps {
  onNavigate: (path: string) => void;
}

interface SiteLayoutProps {
  activePath: '/' | '/studios' | '/privacy' | '/support';
  onNavigate: (path: string) => void;
  children: React.ReactNode;
}

const NAV_ITEMS: ReadonlyArray<{ label: string; href: '/studios' | '/privacy' | '/support' }> = [
  { label: 'For Studios', href: '/studios' },
  { label: 'Privacy', href: '/privacy' },
  { label: 'Support', href: '/support' },
];

export const SiteLayout: React.FC<SiteLayoutProps> = ({ activePath, onNavigate, children }) => {
  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-[#0A0A0A] text-[#F5F3EF]">
      <header className="sticky top-0 z-30 border-b border-[#262624]/80 bg-[#0A0A0A]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
          <a
            href="/"
            onClick={(e) => handleLinkClick(e, '/')}
            className="flex shrink-0 items-center gap-2.5 text-[#F5F3EF] transition-opacity hover:opacity-85"
          >
            <img src="/icon.svg" alt="" className="h-7 w-7 rounded-md" aria-hidden="true" />
            <span className="font-serif text-xl tracking-tight">Cadre</span>
          </a>

          <nav aria-label="Primary navigation" className="flex items-center gap-1 sm:gap-2">
            {NAV_ITEMS.map((item) => {
              const isActive = activePath === item.href;
              return (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={(e) => handleLinkClick(e, item.href)}
                  className={`hidden rounded-full px-3 py-1.5 text-xs font-medium transition-colors sm:inline-flex ${
                    isActive
                      ? 'bg-[#1A1A18] text-[#F5F3EF]'
                      : 'text-[#B5B0A6] hover:text-[#F5F3EF]'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
            <a
              href="/app"
              onClick={(e) => handleLinkClick(e, '/app')}
              className="inline-flex min-h-[38px] items-center justify-center rounded-full bg-[#F5F3EF] px-4 text-xs font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
            >
              Open App
            </a>
          </nav>
        </div>

        {/* Compact secondary nav row on narrow mobile screens */}
        <div className="flex items-center justify-center gap-4 border-t border-[#1F1F1D] px-5 py-2 sm:hidden">
          {NAV_ITEMS.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={(e) => handleLinkClick(e, item.href)}
              className={`text-xs font-medium ${
                activePath === item.href ? 'text-[#F5F3EF]' : 'text-[#A09A90]'
              }`}
            >
              {item.label}
            </a>
          ))}
        </div>
      </header>

      <main>{children}</main>

      <footer className="border-t border-[#262624] bg-[#0A0A0A]">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <img src="/icon.svg" alt="" className="h-5 w-5 rounded" aria-hidden="true" />
              <span className="font-serif text-base text-[#F5F3EF]">Cadre</span>
            </div>
            <p className="text-xs text-[#8E887E]">
              Operated by Clarovi Technologies, LLC · 100% on-device portrait camera
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[#B5B0A6]">
            <a href="/app" onClick={(e) => handleLinkClick(e, '/app')} className="hover:text-[#F5F3EF]">
              Web App
            </a>
            <a
              href="/studios"
              onClick={(e) => handleLinkClick(e, '/studios')}
              className="hover:text-[#F5F3EF]"
            >
              For Studios
            </a>
            <a
              href="/privacy"
              onClick={(e) => handleLinkClick(e, '/privacy')}
              className="hover:text-[#F5F3EF]"
            >
              Privacy
            </a>
            <a
              href="/support"
              onClick={(e) => handleLinkClick(e, '/support')}
              className="hover:text-[#F5F3EF]"
            >
              Support
            </a>
            <a href="mailto:support@clarovi.io" className="hover:text-[#F5F3EF]">
              support@clarovi.io
            </a>
            <a
              href="https://github.com/terratrax/cadre"
              target="_blank"
              rel="noreferrer"
              className="hover:text-[#F5F3EF]"
            >
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
