import type { LiveNote } from '@wikistow/client/live';
import { beforeAll, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { noteText } from '../src/page/live/live-notes.tsx';

// What a live session's note says, as whole sentences in each language
// (#919): who wrote it picks the sentence, never a word pasted into one.

beforeAll(() => i18n.loadLanguages('de'));

const note = (parts: number, carried = false) =>
  ({
    revision: 'r',
    parts: Array.from({ length: parts }, () => ({})),
    carried,
  }) as unknown as LiveNote;

it('says the person changed the page as a sentence about the person', () => {
  const en = i18n.getFixedT('en', 'editor');
  const de = i18n.getFixedT('de', 'editor');
  expect(noteText(en, note(2), { kind: 'you' })).toBe(
    'You changed this page from outside while you were editing, and 2 changes overlap yours.',
  );
  expect(noteText(de, note(1), { kind: 'you' })).toBe(
    'Du hast diese Seite von außerhalb geändert, während du sie hier bearbeitet hast, und 1 Änderung überschneidet sich mit deinen.',
  );
  expect(noteText(de, note(1), { kind: 'person', name: 'Sam' })).toMatch(/^Sam hat diese Seite/);
  expect(noteText(en, note(1, true), { kind: 'you' })).toBe(
    'A change saved from outside the live page waits for review, kept by you.',
  );
});
