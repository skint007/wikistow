import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vite-plus/test';
import { phoneFiles } from '../phone-changed.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

/** What the job reads for these changed files. */
const said = (input: string) =>
  spawnSync(process.execPath, [join(ROOT, 'scripts/phone-changed.ts')], {
    input,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: '' },
  }).stdout;

describe('the changes the phone app is checked for', () => {
  test('are not those of the server, the desktop app, the web app’s tests, or docs', () => {
    expect(said('apps/server/src/app.ts\napps/web/e2e/pages.spec.ts\ndocs/testing.md\n')).toBe(
      'phone=false\n',
    );
  });

  test('are any others, one among the rest too', () => {
    for (const file of [
      'apps/mobile/App.tsx',
      'apps/mobile-editor/src/main.tsx',
      // The phone's editor page is built with it.
      'apps/web/workshop-library.ts',
      'packages/client/src/trust.ts',
      // What's new shows it.
      'CHANGELOG.md',
      'pnpm-lock.yaml',
      '.github/workflows/ci.yml',
      'a-new-folder/file.ts',
    ])
      expect(said(`apps/server/src/app.ts\n${file}\n`), file).toBe('phone=true\n');
  });

  test('are taken as made when no file is named', () => {
    expect(said('\n')).toBe('phone=true\n');
  });
});

describe('what the phone app is built from', () => {
  const APPS = ['apps/mobile', 'apps/mobile-editor'];

  test('includes every package of ours it depends on', () => {
    const folders = new Map(
      ['apps', 'packages'].flatMap((kind) =>
        readdirSync(join(ROOT, kind)).map((name) => {
          const folder = `${kind}/${name}`;
          return [(JSON.parse(read(`${folder}/package.json`)) as { name: string }).name, folder];
        }),
      ),
    );
    const seen = new Set<string>();
    const visit = (folder: string) => {
      if (seen.has(folder)) return;
      seen.add(folder);
      const { dependencies = {}, devDependencies = {} } = JSON.parse(
        read(`${folder}/package.json`),
      ) as Record<'dependencies' | 'devDependencies', Record<string, string> | undefined>;
      // A package's own development tools aren't in the app; the app's are its build.
      const taken = { ...dependencies, ...(APPS.includes(folder) ? devDependencies : {}) };
      for (const name of Object.keys(taken)) if (folders.has(name)) visit(folders.get(name)!);
    };
    APPS.forEach(visit);
    const sources = [...seen].map((folder) => `${folder}/src/index.ts`);
    expect(sources).toContain('packages/client/src/index.ts');
    expect(phoneFiles(sources)).toEqual(sources);
  });

  test('includes every file its own code names by path outside its folder', () => {
    // Not by `git ls-files`: CI's container has no Git.
    const made = new Set(['node_modules', 'android', 'ios', 'dist', 'build', '.expo', 'test']);
    const under = (folder: string): string[] =>
      readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
        if (entry.isDirectory())
          return made.has(entry.name) ? [] : under(`${folder}/${entry.name}`);
        return /\.(tsx?|m?js|json|css)$/.test(entry.name) ? [`${folder}/${entry.name}`] : [];
      });
    const files = APPS.flatMap(under);
    const named = files.flatMap((file) =>
      [...read(file).matchAll(/['"]((?:\.\.\/)+[^'"\s]+)['"]/g)]
        .map((found) => normalize(join(dirname(file), found[1]!)))
        .filter(
          (path) => !APPS.some((app) => path.startsWith(`${app}/`)) && !path.startsWith('..'),
        ),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(phoneFiles(named)).toEqual(named);
  });
});
