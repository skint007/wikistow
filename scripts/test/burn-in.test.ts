import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vite-plus/test';
import { LIVE } from '../../apps/web/e2e/projects.ts';
import { filter, parts, SPECS_PER_PART } from '../burn-in.ts';

const E2E = fileURLToPath(new URL('../../apps/web/e2e', import.meta.url));
const spec = (name: string) => `apps/web/e2e/${name}.spec.ts`;
/** The specs a part's arguments name, back from their filters. */
const named = (args: string) =>
  args
    .split(' ')
    .filter((arg) => arg.startsWith('/'))
    .map((arg) =>
      arg
        .replace(/^\/e2e\\\//, '')
        .replace(/\$\/$/, '')
        .replace(/\\/g, ''),
    );

describe('filter', () => {
  test('matches its own file only, by a literal pattern', () => {
    const made = filter(spec('tree-order'));
    expect(made).toBe('/e2e\\/tree-order\\.spec\\.ts$/');
    const pattern = new RegExp(made.slice(1, -1));
    expect(pattern.test('/repo/apps/web/e2e/tree-order.spec.ts')).toBe(true);
    expect(pattern.test('/repo/apps/web/e2e/tree-orderXspec.ts')).toBe(false);
    expect(new RegExp(filter(spec('tree')).slice(1, -1)).test('e2e/tree-order.spec.ts')).toBe(
      false,
    );
  });

  test('refuses a name with a space, which the shell would split', () => {
    expect(() => filter('apps/web/e2e/two words.spec.ts')).toThrow(/spaces/);
  });
});

describe('parts', () => {
  test('none when no spec changed', () => {
    expect(parts([])).toEqual([]);
    expect(parts(['', '  '])).toEqual([]);
  });

  test('a few specs are one part, of the project that runs them', () => {
    expect(parts([spec('pages'), spec('live-editing'), spec('drawer')])).toEqual([
      {
        part: 'chromium-1',
        args: '/e2e\\/drawer\\.spec\\.ts$/ /e2e\\/pages\\.spec\\.ts$/ --project chromium',
      },
      { part: 'live-1', args: '/e2e\\/live-editing\\.spec\\.ts$/ --project live' },
    ]);
  });

  test('more specs spread over more parts, evenly, each spec once', () => {
    const many = Array.from({ length: 12 }, (_, n) => spec(`s${String(n).padStart(2, '0')}`));
    const found = parts([...many, many[0]!]);
    expect(found.map((part) => part.part)).toEqual(['chromium-1', 'chromium-2', 'chromium-3']);
    expect(found.map((part) => named(part.args).length)).toEqual([4, 4, 4]);
    expect(found.flatMap((part) => named(part.args)).sort()).toEqual(
      many.map((file) => file.replace('apps/web/e2e/', '')),
    );
  });

  test('the whole web suite fits, live specs in live parts', () => {
    const all = readdirSync(E2E).filter((file) => file.endsWith('.spec.ts'));
    const found = parts(all.map((file) => `apps/web/e2e/${file}`));
    for (const part of found) {
      const names = named(part.args);
      expect(names.length).toBeGreaterThan(0);
      expect(names.length).toBeLessThanOrEqual(SPECS_PER_PART);
      const live = part.part.startsWith('live-');
      expect(part.args.endsWith(live ? ' --project live' : ' --project chromium')).toBe(true);
      for (const name of names) expect(LIVE.test(name)).toBe(live);
    }
    expect(found.flatMap((part) => named(part.args)).sort()).toEqual(all.sort());
  });
});
