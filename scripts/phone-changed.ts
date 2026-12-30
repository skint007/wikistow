// Whether a pull request changes the phone app itself, for CI's
// `mobile-android` job (docs/releasing.md#what-ci-does), which takes longer
// than most others.
//
//   git diff --name-only … | node scripts/phone-changed.ts
//
// Reads the changed files' paths, one a line, and writes `phone=true` or
// `phone=false` to $GITHUB_OUTPUT, or prints it. A change to what the app
// shares with the others, such as packages/client, is `false`: the job checks
// it on main, after the merge.
import { appendFileSync, readFileSync } from 'node:fs';

/** The phone app's own folders, and the files that say how CI checks it. */
export const PHONE = [
  'apps/mobile/',
  'apps/mobile-editor/',
  // Its C++, which nothing but the job compiles.
  'packages/sodium-native/',
  // Its web view's among them, which only the job compiles.
  'patches/',
  '.github/workflows/ci.yml',
  'scripts/phone-changed.ts',
] as const;

/** The changed `files` that are the phone app's own. */
export const phoneFiles = (files: readonly string[]): string[] =>
  files
    .map((file) => file.trim())
    .filter((file) => PHONE.some((at) => (at.endsWith('/') ? file.startsWith(at) : file === at)));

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
      ? `The phone app's own: ${found.slice(0, 10).join(', ') || 'no file was named'}\n`
      : 'Nothing of the phone app’s own.\n',
  );
}
