import type { Release } from '@wikistow/client/whats-new';
import { describe, expect, it } from 'vite-plus/test';
import { categoryText, listedFor, releaseDay } from '../src/whats-new.ts';
import { wordsFor } from '../src/words.ts';

const release = (version: string, date: string, items: string[]): Release => ({
  version,
  date,
  prerelease: version.includes('-'),
  highlights: [{ category: 'Features', items }],
  changes: '',
});

const releases = [
  release('0.41.0-beta.1', '2026-12-14', ['Import and export on the `phone`.']),
  release('0.40.0', '2026-12-01', ['Search by meaning.', 'A phone app.']),
  release('0.39.0', '2026-11-20', ['Faster sync.']),
];
const day = (date: string) => releaseDay(date, 'en-US');

describe('What’s new on the phone', () => {
  it('lists every release, newest first, for nothing typed', () => {
    expect(listedFor(releases, '  ', day).map((each) => each.release.version)).toEqual([
      '0.41.0-beta.1',
      '0.40.0',
      '0.39.0',
    ]);
  });

  it('finds a release by its version or its date, with nothing to mark', () => {
    expect(listedFor(releases, '0.40', day)).toEqual([{ release: releases[1], words: [] }]);
    expect(listedFor(releases, 'november', day)).toEqual([{ release: releases[2], words: [] }]);
  });

  it('finds releases by every word typed in a highlight, ignoring backticks, to mark there', () => {
    expect(listedFor(releases, 'Phone', day)).toEqual([
      { release: releases[0], words: ['phone'] },
      { release: releases[1], words: ['phone'] },
    ]);
    expect(listedFor(releases, 'export phone', day).map((each) => each.release.version)).toEqual([
      '0.41.0-beta.1',
    ]);
    expect(listedFor(releases, 'nothing like it', day)).toEqual([]);
  });

  it('writes a release’s day as it was in UTC, wherever the phone is', () => {
    expect(releaseDay('2026-12-01', 'en-US')).toBe('December 1, 2026');
  });

  it('heads each kind of highlight in the phone’s words', () => {
    expect(categoryText(wordsFor('de'), 'Fixes')).toBe(wordsFor('de').whatsNew.fixes);
  });
});
