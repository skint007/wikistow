import { Schema } from '@milkdown/kit/prose/model';
import { describe, expect, it } from 'vite-plus/test';
import { wordAt, wordEnd, wordEndIn, wordEnds } from '../src/page/editor/visual/words.ts';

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

  it('finds one where a link starts or ends, two side by side apart by their ids (#1108)', () => {
    const schema = new Schema({
      nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
      marks: { link: { attrs: { href: {}, id: { default: null } } } },
    });
    const link = (id: number) => schema.marks.link.create({ href: 'https://m.test/', id });
    const block = schema.node('paragraph', null, [
      schema.text('x'),
      schema.text('Meeting', [link(1)]),
      schema.text('Meeting', [link(2)]),
      schema.text('s'),
    ]);
    const end = wordEnds(block);
    // Where the first starts, where they meet, and where the second ends.
    for (const at of [1, 8, 15]) expect(end(at), `${at}`).toBe(true);
    // Not inside one.
    expect(end(4)).toBe(false);
    const doc = schema.node('doc', null, [block]);
    for (const at of [1, 8, 15]) expect(wordEndIn(doc.resolve(at + 1)), `${at}`).toBe(true);
    expect(wordEndIn(doc.resolve(5))).toBe(false);
    // One link over text of two nodes is one word.
    const one = schema.node('paragraph', null, [
      schema.text('Meet', [link(1)]),
      schema.text('ing', [link(1)]),
    ]);
    expect(wordEnds(one)(4)).toBe(false);
  });
});
