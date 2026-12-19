import { describe, expect, it } from 'vite-plus/test';
import { EMOJI_GROUPS, parseGroups, searchEmoji } from '../src/emoji/index.ts';

const GROUPS = parseGroups(EMOJI_GROUPS);

describe('the emoji list', () => {
  it('has each emoji with the words it is found by', () => {
    const smileys = GROUPS.find((group) => group.title === 'Smileys');
    expect(smileys?.entries[0]).toEqual({ emoji: '😀', words: 'grinning face' });
    for (const group of GROUPS) {
      for (const entry of group.entries) {
        expect(entry.emoji).not.toBe('');
        expect(entry.words).not.toBe('');
      }
    }
  });

  it('shows every group for no search, and the matches of every word searched for', () => {
    expect(searchEmoji(GROUPS, '  ')).toEqual(GROUPS);
    const [results] = searchEmoji(GROUPS, 'Grinning SMILING eyes');
    expect(results?.title).toBe('Results');
    expect(results?.entries.map((entry) => entry.emoji)).toContain('😁');
    expect(results?.entries.every((entry) => entry.words.includes('grinning'))).toBe(true);
  });

  it('finds an emoji typed or pasted, with or without its variation selector', () => {
    const heart = GROUPS.flatMap((group) => group.entries).find((entry) =>
      entry.emoji.startsWith('❤'),
    );
    expect(heart).toBeDefined();
    const bare = heart!.emoji.replace('️', '');
    expect(searchEmoji(GROUPS, bare)[0]?.entries).toContainEqual(heart);
  });

  it('finds nothing for words no emoji has', () => {
    expect(searchEmoji(GROUPS, 'zzqx')).toEqual([{ title: 'Results', entries: [] }]);
  });
});
