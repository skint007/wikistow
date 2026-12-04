// The parts CI's burn-in job runs (docs/testing.md#burn-in), from the web
// e2e specs a pull request adds or changes.
//
//   git diff --name-only … | node scripts/burn-in.ts
//
// Reads the changed files' paths, one a line, and writes `parts=<JSON>`, the
// job's matrix, to $GITHUB_OUTPUT, or prints it. Each part has its own
// runner, database and server, so a pull request that changes many specs
// finishes within the job's time limit. A part holds the specs of one
// project, live or chromium, as the Playwright config assigns them, so a
// chromium part never starts the live server. No changed spec, no parts.
import { appendFileSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { LIVE } from '../apps/web/e2e/projects.ts';

/**
 * The most specs in a part. Each runs five times; at about two minutes a
 * spec for its five runs, a part ends in about ten, well within the
 * 60-minute limit even when its specs are the slowest.
 */
export const SPECS_PER_PART = 5;

/** One part of the matrix: its name, and the arguments `playwright test` takes after `--repeat-each=5 --retries=0`. */
export type Part = { part: string; args: string };

/**
 * `spec`'s file as a Playwright file filter: a regular expression, as
 * `/e2e\/tree-order\.spec\.ts$/`, anchored to that one file. Playwright reads
 * a bare file argument as a pattern, so `tree.spec.ts` would match
 * `tree-order.spec.ts` too.
 */
export function filter(spec: string): string {
  const name = basename(spec);
  if (/\s/.test(name)) throw new Error(`Burn-in can't take a file name with spaces: ${spec}`);
  return `/e2e\\/${name.replace(/[^A-Za-z0-9_-]/g, '\\$&')}$/`;
}

/**
 * The parts for the changed `specs`: those of each project spread over as
 * few parts as hold `SPECS_PER_PART` each, sizes within one of each other.
 */
export function parts(specs: readonly string[], perPart = SPECS_PER_PART): Part[] {
  const unique = [...new Set(specs.map((spec) => spec.trim()).filter(Boolean))].sort();
  return (['chromium', 'live'] as const).flatMap((project) => {
    const mine = unique.filter((spec) => LIVE.test(basename(spec)) === (project === 'live'));
    const count = Math.ceil(mine.length / perPart);
    return Array.from({ length: count }, (_, at) => {
      const share = mine.filter((_spec, index) => index % count === at);
      return {
        part: `${project}-${at + 1}`,
        // Filters first: `--project` takes every value up to the next option.
        args: [...share.map(filter), '--project', project].join(' '),
      };
    });
  });
}

if (import.meta.main) {
  const changed = readFileSync(0, 'utf8').split('\n');
  const found = parts(changed);
  const line = `parts=${JSON.stringify(found)}\n`;
  const output = process.env['GITHUB_OUTPUT'];
  if (output) appendFileSync(output, line);
  else process.stdout.write(line);
  for (const { part, args } of found) process.stderr.write(`${part}: ${args}\n`);
  if (found.length === 0) process.stderr.write('No changed spec: no burn-in parts.\n');
}
