// What the person typed in a merge's Edit… (`typedPlaces`), which a host
// keeps should the merge go unsaved, as the phone's recovery does (#1290).
import { newPayload, pageMerge, type PagePayload } from '@wikistow/client';
import type { TFunction } from 'i18next';
import { expect, it } from 'vite-plus/test';
import { typedPlaces } from '../src/page/merge/merge-model.ts';

const t = ((key: string, values?: Record<string, unknown>) =>
  key === 'merge.number'
    ? `${values?.number} of ${values?.total}`
    : key) as unknown as TFunction<'editor'>;

const page = (markdown: string): PagePayload => newPayload({ title: 'Plan', markdown });

it('names each place typed at, and leaves out those as Edit… began or not edited', () => {
  const base = page('# Plan\n\nWater weekly.\n\nFeed monthly.\n');
  const yours = page('# Plan\n\nWater daily.\n\nFeed weekly.\n');
  const theirs = page('# Plan\n\nWater never.\n\nFeed never.\n');
  const merge = pageMerge.mergePayloads(base, yours, theirs);
  expect(merge.overlaps.length).toBeGreaterThan(0);
  const [first, second] = merge.overlaps;
  expect(typedPlaces(t, merge, {})).toEqual([]);
  // Edit… chosen and left as it began: nothing the person typed.
  const began = first && 'draft' in first ? first.draft : '';
  expect(typedPlaces(t, merge, { [first!.id]: { edit: began } })).toEqual([]);
  // Typed at: kept, named as its card is.
  const typed = typedPlaces(t, merge, {
    [first!.id]: { edit: 'Water when dry.' },
    ...(second && { [second.id]: 'yours' as const }),
  });
  expect(typed).toEqual([
    {
      place: [first!.part === 'body' ? first!.under : null, `1 of ${merge.overlaps.length}`]
        .filter(Boolean)
        .join(' · '),
      text: 'Water when dry.',
    },
  ]);
});
