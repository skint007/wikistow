import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vite-plus/test';
import { PHONE, phoneFiles } from '../phone-changed.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** What the job reads for these changed files. */
const said = (input: string) =>
  spawnSync(process.execPath, [join(ROOT, 'scripts/phone-changed.ts')], {
    input,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: '' },
  }).stdout;

describe('the changes the phone app is checked for before they merge', () => {
  test('are not those of the other apps, shared packages, the lockfile, or docs', () => {
    expect(
      said(
        [
          'apps/server/src/app.ts',
          'apps/web/src/main.tsx',
          'packages/client/src/trust.ts',
          'packages/ui/src/editor.tsx',
          'pnpm-lock.yaml',
          'CHANGELOG.md',
          'docs/mobile.md',
          '',
        ].join('\n'),
      ),
    ).toBe('phone=false\n');
  });

  test('are its own, one among the rest too', () => {
    for (const file of [
      'apps/mobile/App.tsx',
      'apps/mobile-editor/src/main.tsx',
      'packages/sodium-native/cpp/sodium.cpp',
      'patches/react-native-webview@14.0.1.patch',
      '.github/workflows/ci.yml',
      'scripts/phone-changed.ts',
    ])
      expect(said(`packages/client/src/trust.ts\n${file}\n`), file).toBe('phone=true\n');
  });

  test('are taken as made when no file is named', () => {
    expect(said('\n')).toBe('phone=true\n');
  });
});

describe('the list of what is its own', () => {
  test('names only what is there, so a moved folder is noticed', () => {
    for (const at of PHONE) expect(existsSync(join(ROOT, at)), at).toBe(true);
  });

  // Nothing else in CI compiles it.
  test('has every package with Android code of its own', () => {
    const native = ['apps', 'packages'].flatMap((kind) =>
      readdirSync(join(ROOT, kind))
        .map((name) => `${kind}/${name}`)
        .filter((folder) => existsSync(join(ROOT, folder, 'android'))),
    );
    expect(native).toContain('packages/sodium-native');
    const named = native.map((folder) => `${folder}/android/CMakeLists.txt`);
    expect(phoneFiles(named)).toEqual(named);
  });

  test('has every app Expo builds', () => {
    const expo = readdirSync(join(ROOT, 'apps'))
      .map((name) => `apps/${name}/package.json`)
      .filter((file) => /"expo":/.test(readFileSync(join(ROOT, file), 'utf8')));
    expect(expo).toContain('apps/mobile/package.json');
    expect(phoneFiles(expo)).toEqual(expo);
  });
});
