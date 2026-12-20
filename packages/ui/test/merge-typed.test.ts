// What the person typed in a merge's Edit… (`typedPlaces`), which a host
// keeps should the merge go unsaved, as the phone's recovery does (#1290).
import { newPayload, pageMerge, type PagePayload } from '@wikistow/client';
import type { TFunction } from 'i18next';
import { expect, it } from 'vite-plus/test';
import { typedAt, typedPlaces } from '../src/page/merge/merge-model.ts';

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
  expect(typedPlaces(t, merge, { [first!.id]: typedAt(t, merge, first!, began) })).toEqual([]);
  // Typed at, and kept as the card keeps it, named as its card is.
  const label = [first!.part === 'body' ? first!.under : null, `1 of ${merge.overlaps.length}`]
    .filter(Boolean)
    .join(' · ');
  const typed = { [first!.id]: typedAt(t, merge, first!, 'Water when dry.') };
  expect(typedPlaces(t, merge, typed)).toEqual([{ place: label, text: 'Water when dry.' }]);
  // Its place replaced, as by a choice that didn't fit: still kept, named as it was.
  const replaced = { ...merge, overlaps: merge.overlaps.filter((each) => each !== first) };
  expect(typedPlaces(t, replaced, typed)).toEqual([{ place: label, text: 'Water when dry.' }]);
});

it('counts text typed back as Edit… began as nothing, in a page of CRLF line breaks', () => {
  const merge = pageMerge.mergePayloads(
    page('# Plan\r\n\r\nWater weekly.\r\n'),
    page('# Plan\r\n\r\nWater daily.\r\n'),
    page('# Plan\r\n\r\nWater never.\r\n'),
  );
  const [first] = merge.overlaps;
  const began = first && 'draft' in first ? first.draft : '';
  const typed = { [first!.id]: typedAt(t, merge, first!, began.replace(/\r\n?/g, '\n')) };
  expect(typedPlaces(t, merge, typed)).toEqual([]);
});
