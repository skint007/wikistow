// Whether a pull request changes anything the phone app is built from, for
// CI's `mobile-android` job (docs/releasing.md#what-ci-does), which takes
// longer than any other.
//
//   git diff --name-only … | node scripts/phone-changed.ts
//
// Reads the changed files' paths, one a line, and writes `phone=true` or
// `phone=false` to $GITHUB_OUTPUT, or prints it. It is false only when every
// file is in a place the phone app takes nothing from. Anywhere else, a new
// folder or the lockfile included, counts as the phone's.
import { appendFileSync, readFileSync } from 'node:fs';

/** What the phone app takes nothing from: folders, and files at the root. */
export const ELSEWHERE = [
  'apps/clipper/',
  'apps/cli/',
  'apps/desktop/',
  'apps/server/',
  // Not the rest of it: the phone's editor page is built with some of its files.
  'apps/web/e2e/',
  'apps/web/src/',
  'apps/web/sw/',
  'apps/web/test/',
  'aur/',
  'deploy/',
  'docker/',
  'docs/',
  'examples/',
  'landing/',
  'packages/server/',
  'packages/ui/test/',
  'wikistow/',
  'AGENTS.md',
  'README.md',
  'wikistow.md',
] as const;

/** The changed `files` the phone app may be built from. */
export const phoneFiles = (files: readonly string[]): string[] =>
  files
    .map((file) => file.trim())
    .filter(Boolean)
    .filter(
      (file) => !ELSEWHERE.some((at) => (at.endsWith('/') ? file.startsWith(at) : file === at)),
    );

if (import.meta.main) {
  const changed = readFileSync(0, 'utf8').split('\n');
  const found = phoneFiles(changed);
  // No file at all is a list that went wrong, not a change elsewhere.
  const phone = found.length > 0 || !changed.some((file) => file.trim());
  const line = `phone=${phone}\n`;
  const output = process.env['GITHUB_OUTPUT'];
  if (output) appendFileSync(output, line);
  else process.stdout.write(line);
  process.stderr.write(
    phone
      ? `The phone app may use: ${found.slice(0, 10).join(', ')}\n`
      : 'Nothing of the phone app’s.\n',
  );
}
