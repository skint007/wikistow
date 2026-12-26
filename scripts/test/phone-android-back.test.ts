import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';

const app = join(import.meta.dirname, '../../apps/mobile');
const require = createRequire(join(app, 'app.config.js'));

type Mod = (config: Record<string, unknown>) => Promise<{ modResults: unknown }>;

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true });
});

/**
 * What the app's own config makes of the Android project: the manifest's
 * setting, and a reader of the resources written beside it.
 */
async function androidProject() {
  const { expo } = require('./app.config.js') as {
    expo: { name: string; slug: string; plugins: unknown[] };
  };
  const ours = expo.plugins.filter((plugin) => plugin === './plugins/android-back') as string[];
  expect(ours).toHaveLength(1);
  const plugin = require(ours[0]!) as (config: object) => {
    mods: { android: { manifest: Mod; dangerous: Mod } };
  };
  const platformProjectRoot = mkdtempSync(join(tmpdir(), 'wikistow-android-'));
  made.push(platformProjectRoot);
  const { mods } = plugin({ name: expo.name, slug: expo.slug });
  const modRequest = {
    projectRoot: app,
    platformProjectRoot,
    platform: 'android',
    introspect: false,
    nextMod: (config: unknown) => config,
  };
  const attributes: Record<string, string> = { 'android:name': '.MainApplication' };
  const manifest = { manifest: { $: {}, application: [{ $: attributes }] } };
  await mods.android.manifest({
    modRequest: { ...modRequest, modName: 'manifest' },
    modResults: manifest,
  });
  await mods.android.dangerous({
    modRequest: { ...modRequest, modName: 'dangerous' },
    modResults: {},
  });
  return {
    setting: attributes['android:enableOnBackInvokedCallback'],
    values: (folder: string) =>
      readFileSync(join(platformProjectRoot, 'app/src/main/res', folder, 'back.xml'), 'utf8'),
  };
}

describe('Back on Android (#1632)', () => {
  it('goes past the keyboard from Android 16, and only from there', async () => {
    const { setting, values } = await androidProject();
    const name = /^@bool\/(\w+)$/.exec(setting ?? '')?.[1];
    expect(name).toBeTruthy();
    // `values-v36` is what Android 16 and later read. React Native takes a
    // Back this way only there: `true` before it, any Back closes the app.
    expect(values('values')).toContain(`<bool name="${name}">false</bool>`);
    expect(values('values-v36')).toContain(`<bool name="${name}">true</bool>`);
  });
});
