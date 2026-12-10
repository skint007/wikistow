// The app's check of the shared library must hold in Node, where the library
// is known to work: then a problem it reports on a phone is the phone's.
import { expect, it } from 'vite-plus/test';
import { libraryProblems } from '../src/library.ts';

it('finds nothing wrong with the Markdown reader, the HTML and the merge in Node', () => {
  expect(libraryProblems()).toEqual([]);
});
