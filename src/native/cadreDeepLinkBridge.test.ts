import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isSupportedNativeDeepLinkUrl } from './cadreDeepLinkBridge';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function readText(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

describe('isSupportedNativeDeepLinkUrl', () => {
  it('accepts cadre://, silent legacy bc2://, and verified App/Universal Links', () => {
    expect(
      isSupportedNativeDeepLinkUrl(
        'cadre://connect#endpoint=https://studio.example&token=tok_1234567890&v=2'
      )
    ).toBe(true);
    expect(
      isSupportedNativeDeepLinkUrl(
        'cadre://pair#endpoint=https://studio.example&shootId=shoot_1&token=bc2_up_12345678'
      )
    ).toBe(true);
    expect(
      isSupportedNativeDeepLinkUrl(
        'bc2://pair?endpoint=https://studio.example&shootId=shoot_1&token=bc2_up_12345678'
      )
    ).toBe(true);
    expect(
      isSupportedNativeDeepLinkUrl(
        'https://cadre.clarovi.io/connect#endpoint=https://studio.example&token=tok_1234567890&v=2'
      )
    ).toBe(true);
    expect(
      isSupportedNativeDeepLinkUrl(
        'https://cadre.clarovi.io/pair#endpoint=https://studio.example&shootId=shoot_1&token=bc2_up_12345678'
      )
    ).toBe(true);
    expect(
      isSupportedNativeDeepLinkUrl(
        'https://cadre.clarovi.io/connect/invite#endpoint=https://studio.example&token=tok_1234567890&v=2'
      )
    ).toBe(true);
  });

  it('rejects unrelated paths, hosts, insecure http App Links, and empty strings', () => {
    expect(isSupportedNativeDeepLinkUrl('')).toBe(false);
    expect(isSupportedNativeDeepLinkUrl('https://cadre.clarovi.io/')).toBe(false);
    expect(isSupportedNativeDeepLinkUrl('https://cadre.clarovi.io/privacy')).toBe(false);
    expect(isSupportedNativeDeepLinkUrl('https://cadre.clarovi.io/support')).toBe(false);
    expect(
      isSupportedNativeDeepLinkUrl(
        'https://evil.example/connect#endpoint=https://studio.example&token=tok_1234567890&v=2'
      )
    ).toBe(false);
    expect(
      isSupportedNativeDeepLinkUrl(
        'http://cadre.clarovi.io/connect#endpoint=https://studio.example&token=tok_1234567890&v=2'
      )
    ).toBe(false);
  });
});

describe('native OS deep-link manifests & domain association files', () => {
  it('registers cadre://, silent bc2://, and verified App Links in AndroidManifest.xml', () => {
    const manifest = readText('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android:scheme="cadre" android:host="connect"');
    expect(manifest).toContain('android:scheme="cadre" android:host="pair"');
    expect(manifest).toContain('android:scheme="bc2" android:host="pair"');
    expect(manifest).toContain('android:autoVerify="true"');
    expect(manifest).toContain('android:host="cadre.clarovi.io"');
    expect(manifest).toContain('android:pathPrefix="/connect"');
    expect(manifest).toContain('android:pathPrefix="/pair"');
  });

  it('registers cadre://, bc2://, Universal Links entitlements, and Swift plugin in iOS project', () => {
    const plist = readText('ios/App/App/Info.plist');
    expect(plist).toContain('<key>CFBundleURLTypes</key>');
    expect(plist).toContain('<string>cadre</string>');
    expect(plist).toContain('<string>bc2</string>');

    const entitlements = readText('ios/App/App/App.entitlements');
    expect(entitlements).toContain('com.apple.developer.associated-domains');
    expect(entitlements).toContain('<string>applinks:cadre.clarovi.io</string>');

    const pbxproj = readText('ios/App/App.xcodeproj/project.pbxproj');
    expect(pbxproj).toContain('CadreDeepLinkPlugin.swift');
    expect(pbxproj).toContain('CODE_SIGN_ENTITLEMENTS = App/App.entitlements;');

    const bridgeVc = readText('ios/App/App/Camera/CadreBridgeViewController.swift');
    expect(bridgeVc).toContain('CadreDeepLinkPlugin()');

    const mainActivity = readText('android/app/src/main/java/com/cadrestudio/camera/MainActivity.kt');
    expect(mainActivity).toContain('CadreDeepLinkPlugin::class.java');
  });

  it('ships valid assetlinks.json and apple-app-site-association under public/.well-known/', () => {
    const assetLinks = JSON.parse(readText('public/.well-known/assetlinks.json')) as Array<{
      relation?: string[];
      target?: { namespace?: string; package_name?: string; sha256_cert_fingerprints?: string[] };
    }>;
    expect(Array.isArray(assetLinks)).toBe(true);
    expect(assetLinks[0]?.relation).toContain('delegate_permission/common.handle_all_urls');
    expect(assetLinks[0]?.target?.package_name).toBe('com.cadrestudio.camera');
    expect(assetLinks[0]?.target?.sha256_cert_fingerprints?.length).toBeGreaterThanOrEqual(1);

    const aasa = JSON.parse(readText('public/.well-known/apple-app-site-association')) as {
      applinks?: {
        details?: Array<{ appIDs?: string[]; components?: Array<Record<string, string>> }>;
      };
    };
    const detail = aasa.applinks?.details?.[0];
    expect(detail?.appIDs?.[0]).toContain('.com.cadrestudio.camera');
    const paths = (detail?.components ?? []).map((c) => c['/']);
    expect(paths).toContain('/connect');
    expect(paths).toContain('/pair');
  });
});
