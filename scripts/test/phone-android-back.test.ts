import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';

const app = join(import.meta.dirname, '../../apps/mobile');
const require = createRequire(join(app, 'app.config.js'));

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true });
});

/**
 * The manifest's setting as Expo makes it from the app's config, every
 * plugin's say and its own in their order: Expo sets this one too.
 */
function manifestSetting(): string | undefined {
  const cli = require.resolve('expo/bin/cli');
  const args = [cli, 'config', '--type', 'introspect', '--json'];
  const config = JSON.parse(
    execFileSync(process.execPath, args, { cwd: app, encoding: 'utf8' }),
  ) as {
    _internal: {
      modResults: {
        android: { manifest: { manifest: { application: { $: Record<string, string> }[] } } };
      };
    };
  };
  const [application] = config._internal.modResults.android.manifest.manifest.application;
  return application?.$['android:enableOnBackInvokedCallback'];
}

/** The resources the plugin writes in the Android project, which introspection leaves out. */
async function resources(): Promise<(folder: string) => string> {
  const plugin = require('./plugins/android-back') as (config: object) => {
    mods: { android: { dangerous: (config: object) => Promise<unknown> } };
  };
  const platformProjectRoot = mkdtempSync(join(tmpdir(), 'wikistow-android-'));
  made.push(platformProjectRoot);
  await plugin({ name: 'WikiStow', slug: 'wikistow' }).mods.android.dangerous({
    modRequest: {
      projectRoot: app,
      platformProjectRoot,
      platform: 'android',
      modName: 'dangerous',
      introspect: false,
      nextMod: (config: unknown) => config,
    },
    modResults: {},
  });
  return (folder) =>
    readFileSync(join(platformProjectRoot, 'app/src/main/res', folder, 'back.xml'), 'utf8');
}

describe('Back on Android (#1632)', () => {
  it('goes past the keyboard from Android 16, and only from there', async () => {
    const name = /^@bool\/(\w+)$/.exec(manifestSetting() ?? '')?.[1];
    expect(name).toBeTruthy();
    // `values-v36` is what Android 16 and later read. React Native takes a
    // Back this way only there: `true` before it, any Back closes the app.
    const values = await resources();
    expect(values('values')).toContain(`<bool name="${name}">false</bool>`);
    expect(values('values-v36')).toContain(`<bool name="${name}">true</bool>`);
  });
});
