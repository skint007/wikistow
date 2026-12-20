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

it('names each place typed at, whatever is chosen there now, and leaves out text as Edit… began', () => {
  const base = page('# Plan\n\nWater weekly.\n\nFeed monthly.\n');
  const yours = page('# Plan\n\nWater daily.\n\nFeed weekly.\n');
  const theirs = page('# Plan\n\nWater never.\n\nFeed never.\n');
  const merge = pageMerge.mergePayloads(base, yours, theirs);
  expect(merge.overlaps.length).toBeGreaterThan(0);
  const [first] = merge.overlaps;
  expect(typedPlaces(t, merge, {})).toEqual([]);
  // Typed back to what Edit… began with: nothing of the person's own.
  const began = first && 'draft' in first ? first.draft : '';
  expect(typedPlaces(t, merge, { [first!.id]: began })).toEqual([]);
  // Typed at, and kept as the card keeps it, named as its card is; a place
  // no longer in the merge is left out.
  const typed = typedPlaces(t, merge, { [first!.id]: 'Water when dry.', gone: 'Lost place' });
  expect(typed).toEqual([
    {
      place: [first!.part === 'body' ? first!.under : null, `1 of ${merge.overlaps.length}`]
        .filter(Boolean)
        .join(' · '),
      text: 'Water when dry.',
    },
  ]);
});
