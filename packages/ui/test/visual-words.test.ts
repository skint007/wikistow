import { describe, expect, it } from 'vite-plus/test';
import { wordAt, wordEnd } from '../src/page/editor/visual/words.ts';

describe('word ends in the visual editor (#1067)', () => {
  it('counts letters, the marks on them, digits and _ as word characters', () => {
    for (const char of ['a', 'Ж', 'क', 'ि', '7', '𝟙', '_'])
      expect(wordAt(`${char}`, 0), char).toBe(true);
    // Numbers other than decimal digits stand beside a word, as a sign does.
    for (const char of [' ', '.', '-', '\uFFFC', '😅', 'Ⅲ', '½'])
      expect(wordAt(char, 0), char).toBe(false);
  });

  it('reads both halves of a pair as the character they make', () => {
    expect(wordAt('𝟙', 1)).toBe(true);
    expect(wordAt('😅', 1)).toBe(false);
  });

  it('finds a word end where the characters either side are not both of a word', () => {
    expect(wordEnd('Ann now', 3)).toBe(true);
    expect(wordEnd('Anna', 3)).toBe(false);
    expect(wordEnd('कि', 1)).toBe(false);
    expect(wordEnd('a_b', 1)).toBe(false);
    expect(wordEnd('x𝟙', 1)).toBe(false);
    // Its start and end, and beside a leaf.
    expect(wordEnd('Ann', 0)).toBe(true);
    expect(wordEnd('Ann', 3)).toBe(true);
    expect(wordEnd('a\uFFFCb', 1)).toBe(true);
  });

  it('never finds one between the halves of a pair', () => {
    expect(wordEnd('😅😅', 1)).toBe(false);
    expect(wordEnd('😅😅', 2)).toBe(true);
  });
});
