import { describe, expect, it } from 'vitest';
import { resolveCadreRoute } from './router';

describe('resolveCadreRoute', () => {
  const base = { search: '', hash: '', isNative: false, isStandalonePwa: false };

  it('serves the public site routes on a regular browser visit', () => {
    expect(resolveCadreRoute({ ...base, pathname: '/' })).toBe('landing');
    expect(resolveCadreRoute({ ...base, pathname: '/privacy' })).toBe('privacy');
    expect(resolveCadreRoute({ ...base, pathname: '/support' })).toBe('support');
    expect(resolveCadreRoute({ ...base, pathname: '/studios' })).toBe('studios');
    expect(resolveCadreRoute({ ...base, pathname: '/studios/' })).toBe('studios');
    expect(resolveCadreRoute({ ...base, pathname: '/unknown' })).toBe('landing');
  });

  it('routes /app, installed PWA, and native Capacitor straight to the camera app', () => {
    expect(resolveCadreRoute({ ...base, pathname: '/app' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/app/shoot' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/', isNative: true })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/privacy', isNative: true })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/', isStandalonePwa: true })).toBe('app');
  });

  it('bypasses the landing page on pairing deep links and query-launched sessions', () => {
    expect(resolveCadreRoute({ ...base, pathname: '/pair', hash: '#token=bc2_up_123' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/connect', hash: '#endpoint=https://x.test' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/', hash: '#endpoint=https://x.test&token=abc' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/', search: '?pack=window-light-editorial' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/', search: '?diagnostics=1' })).toBe('app');
    expect(resolveCadreRoute({ ...base, pathname: '/', search: '?debug=1' })).toBe('app');
  });
});
