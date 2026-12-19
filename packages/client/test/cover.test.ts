import { describe, expect, it } from 'vite-plus/test';
import {
  AttachmentId,
  COVER_NAMESPACE,
  coverOf,
  emojiTest,
  newId,
  newPayload,
  type AttachmentRef,
  type PagePayload,
  type ShownCover,
} from '../src/index.ts';
import { EMOJI_GROUPS, parseGroups } from '../src/emoji/index.ts';

const image = newId(AttachmentId);
const ref = { id: image } as AttachmentRef;
const withCover = (
  cover: PagePayload['extensions'][string],
  attachments: AttachmentRef[] = [ref],
) =>
  newPayload({ title: 'T', markdown: '', attachments, extensions: { [COVER_NAMESPACE]: cover } });

describe('page emoji', () => {
  // An engine with the `u` flag's emoji properties and no `v` flag, as the phones' Hermes.
  const withoutV = (source: string, flags: string) => {
    if (flags.includes('v'))
      throw new SyntaxError("Invalid flags supplied to RegExp constructor 'v'");
    return new RegExp(source, flags);
  };

  it('checks near enough without the v flag, so the phones can choose an emoji', () => {
    const near = emojiTest(withoutV);
    for (const emoji of ['🍞', '👍🏽', '🇳🇴', '1️⃣', '👩‍💻', '❤️', '🏴󠁧󠁢󠁳󠁣󠁴󠁿']) expect(near(emoji)).toBe(true);
    for (const text of ['a', '🍞🍞', 'é', '🍞\u0301', '', '1', '🇳']) expect(near(text)).toBe(false);
  });

  it('takes every emoji the pickers offer, with the v flag and without it', () => {
    const near = emojiTest(withoutV);
    const strict = emojiTest();
    for (const { entries } of parseGroups(EMOJI_GROUPS)) {
      for (const { emoji } of entries) {
        expect(strict(emoji), emoji).toBe(true);
        expect(near(emoji), emoji).toBe(true);
      }
    }
  });

  it('refuses everything, rather than throwing, where the engine has neither', () => {
    let built = 0;
    const lacking = emojiTest(() => {
      built += 1;
      throw new SyntaxError('Invalid flags supplied to RegExp constructor');
    });
    expect(built).toBe(0);
    expect(lacking('🍞')).toBe(false);
    expect(lacking('a')).toBe(false);
    expect(built).toBe(2);
  });
});

describe('cover', () => {
  it('falls back part by part, never failing on what a newer client wrote', () => {
    const theme = { kind: 'theme' } as const;
    const cases: [PagePayload['extensions'][string], ShownCover][] = [
      [
        { format: 1, emoji: '🍞', banner: { kind: 'video', src: 'x' } },
        { emoji: '🍞', banner: theme, icon: null, symbol: null },
      ],
      [
        { format: 2, emoji: '🍞' },
        { emoji: null, banner: theme, icon: null, symbol: null },
      ],
      [
        { format: 1, emoji: '🍞', icon: { attachmentId: image } },
        { emoji: '🍞', banner: theme, icon: { attachmentId: image }, symbol: null },
      ],
      [
        { format: 1, emoji: '🍞', icon: { attachmentId: newId(AttachmentId) } },
        { emoji: '🍞', banner: theme, icon: null, symbol: null },
      ],
      [
        { format: 1, emoji: '🍞', symbol: { name: 'square-terminal' } },
        { emoji: '🍞', banner: theme, icon: null, symbol: { name: 'square-terminal' } },
      ],
      [
        { format: 1, emoji: '🍞', symbol: { name: 'Square Terminal', set: 'other' } },
        { emoji: '🍞', banner: theme, icon: null, symbol: null },
      ],
    ];
    for (const [cover, shown] of cases)
      expect(coverOf(withCover(cover)), JSON.stringify(cover)).toEqual(shown);
  });
});
