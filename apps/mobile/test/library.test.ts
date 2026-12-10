// The app's check of the shared library must hold in Node, where the library
// is known to work: then a problem it reports on a phone is the phone's.
import { expect, it } from 'vite-plus/test';
import { libraryProblems, MERGE } from '../src/library.ts';

it('finds nothing wrong with the Markdown reader, the HTML and the merge in Node', () => {
  expect(libraryProblems()).toEqual([]);
});

it('expects a merged table that only counting an emoji as one character gives', () => {
  const rows = MERGE.merged.trimEnd().split('\n');
  const counted = new Intl.Segmenter();
  const asPeopleCount = rows.map((row) => [...counted.segment(row)].length);
  const asStringsCount = rows.map((row) => row.length);
  // Every row as wide as the others to a person, and the emoji's row one longer as a string:
  // an engine that padded by the string's count would have written it one space short.
  expect(new Set(asPeopleCount).size).toBe(1);
  expect(asStringsCount).toEqual([22, 22, 23, 22]);
  // And the row the merge had to pad is not as either side wrote it.
  expect(MERGE.yours).not.toContain(rows[2]);
  expect(MERGE.theirs).not.toContain(rows[2]);
});
