import { describe, expect, it } from 'vite-plus/test';
import {
  symbolSet,
  symbolShapes,
  symbolSvg,
  symbolWords,
  type SymbolData,
} from '../src/symbols.ts';

const terminal: SymbolData = {
  name: 'square-terminal',
  aliases: ['terminal-square'],
  node: [
    ['path', { d: 'm7 11 2-2-2-2', key: '1lz0vl' }],
    ['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2', key: 'k' }],
  ],
};
const star: SymbolData = { name: 'star', node: [['path', { d: 'M12 2l3 7h7' }]] };

describe('the icon set', () => {
  const set = symbolSet([terminal, undefined, { node: [] }, star]);

  it('lists each icon once, by name, and leaves out what has no name', () => {
    expect(set.list.map((icon) => icon.name)).toEqual(['square-terminal', 'star']);
    expect(set.list[0]?.words).toBe('square terminal terminal square');
  });

  it('finds an icon by its name or an older one', () => {
    expect(set.get('square-terminal')).toBe(terminal);
    expect(set.get('terminal-square')).toBe(terminal);
    expect(set.get('nope')).toBeUndefined();
  });

  it('finds the icons holding every word searched for, a hyphen as a space', () => {
    expect(set.find('').map((icon) => icon.name)).toEqual(['square-terminal', 'star']);
    expect(set.find('  Terminal-SQUARE ').map((icon) => icon.name)).toEqual(['square-terminal']);
    expect(set.find('st').map((icon) => icon.name)).toEqual(['star']);
    expect(set.find('star moon')).toEqual([]);
  });

  it('says a name as words', () => {
    expect(symbolWords('square-terminal')).toBe('square terminal');
  });
});

describe("an icon's drawing as SVG", () => {
  it('draws its shapes stroked in the colour given', () => {
    expect(symbolSvg(terminal.node, { colour: '#123' })).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#123"' +
        ' stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="m7 11 2-2-2-2"/><rect width="18" height="18" x="3" y="3" rx="2"/></svg>',
    );
  });

  it('is named for a screen reader when given a label, written safely', () => {
    expect(symbolSvg([], { label: 'a "b" <c>' })).toContain(
      'role="img" aria-label="a &quot;b&quot; &lt;c&gt;"',
    );
  });

  it('draws only shapes and their geometry, whatever else the data holds', () => {
    const svg = symbolSvg([
      ['script', { src: 'x' }],
      ['path', { d: '"/><script>', onload: 'x', style: 'y', href: 'z' }],
      ['circle', { cx: 12, cy: 12, r: 3 }],
    ]);
    expect(svg).toContain('<path d="&quot;/&gt;&lt;script&gt;"/><circle cx="12" cy="12" r="3"/>');
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('style');
  });
});

describe("an icon's shapes", () => {
  it('keeps each shape with its geometry as text, and nothing else', () => {
    expect(
      symbolShapes([
        ['circle', { cx: 12, cy: 12, r: 3, key: 'k' }],
        ['g', { d: 'M0 0' }],
        ['path', { d: 'M1 1', fill: 'red', onload: 'x' }],
        ['circle', { cx: 1, cy: 1, r: 1, fill: 'currentColor' }],
      ]),
    ).toEqual([
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '3' } },
      { tag: 'path', attrs: { d: 'M1 1' } },
      { tag: 'circle', attrs: { cx: '1', cy: '1', r: '1', fill: 'currentColor' } },
    ]);
  });
});
