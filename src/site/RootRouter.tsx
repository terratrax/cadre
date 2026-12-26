import { Capacitor } from '@capacitor/core';
import React, { Suspense, useCallback, useEffect, useState } from 'react';
import {
  isStandaloneDisplayMode,
  resolveCadreRoute,
  ROUTE_TITLES,
  type CadreRoute,
} from './router';

const LazyApp = React.lazy(() => import('@/src/App'));
const LazyLandingPage = React.lazy(() =>
  import('./LandingPage').then((m) => ({ default: m.LandingPage }))
);
const LazyPrivacyPage = React.lazy(() =>
  import('./PrivacyPage').then((m) => ({ default: m.PrivacyPage }))
);
const LazySupportPage = React.lazy(() =>
  import('./SupportPage').then((m) => ({ default: m.SupportPage }))
);
const LazyStudiosPage = React.lazy(() =>
  import('./StudiosPage').then((m) => ({ default: m.StudiosPage }))
);

function readCurrentRoute(): CadreRoute {
  if (typeof window === 'undefined') return 'landing';
  return resolveCadreRoute({
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
    isNative: Capacitor.isNativePlatform(),
    isStandalonePwa: isStandaloneDisplayMode(),
  });
}

function RouteFallback() {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-[#0A0A0A] text-[#F5F3EF]"
      aria-busy="true"
    >
      <span className="font-serif text-xl tracking-tight opacity-80">Cadre</span>
    </div>
  );
}

export function RootRouter() {
  const [route, setRoute] = useState<CadreRoute>(() => readCurrentRoute());

  useEffect(() => {
    document.title = ROUTE_TITLES[route];
  }, [route]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(readCurrentRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (typeof window === 'undefined') return;
    if (window.location.pathname + window.location.search + window.location.hash !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setRoute(readCurrentRoute());
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  return (
    <Suspense fallback={<RouteFallback />}>
      {route === 'app' ? (
        <LazyApp />
      ) : route === 'privacy' ? (
        <LazyPrivacyPage onNavigate={navigate} />
      ) : route === 'support' ? (
        <LazySupportPage onNavigate={navigate} />
      ) : route === 'studios' ? (
        <LazyStudiosPage onNavigate={navigate} />
      ) : (
        <LazyLandingPage onNavigate={navigate} />
      )}
    </Suspense>
  );
}
