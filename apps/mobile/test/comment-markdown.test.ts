import { commentTree, headingId } from '@wikistow/client/reader';
import { describe, expect, it } from 'vite-plus/test';
import { commentBlocks, commentLink, type CommentBlock } from '../src/comment-markdown';

const SERVER = 'https://wiki.example';
const HERE = { spaceId: 'home', pageId: 'here' };
const links = {
  pages: [
    { id: 'seeds', title: 'Seed list', folders: [] },
    { id: 'here', title: 'Plan', folders: [] },
  ],
  selfId: 'here',
  spaceOf: () => 'home' as never,
};
const read = (text: string): CommentBlock[] =>
  commentBlocks(commentTree(text, links), SERVER, HERE);

describe('commentLink', () => {
  it('opens pages of the signed-in server in the app, with their heading', () => {
    expect(commentLink('/s/home/p/seeds#heading-peas', SERVER, HERE)).toEqual({
      kind: 'page',
      spaceId: 'home',
      pageId: 'seeds',
      heading: 'heading-peas',
    });
    expect(commentLink('https://wiki.example/s/home/p/seeds', SERVER, HERE)).toEqual({
      kind: 'page',
      spaceId: 'home',
      pageId: 'seeds',
      heading: null,
    });
  });

  it('sends other addresses to the browser, and drops what it may not open', () => {
    expect(commentLink('https://wiki.example/s/home/p/seeds?rev=x', SERVER, HERE)).toEqual({
      kind: 'outside',
      url: 'https://wiki.example/s/home/p/seeds?rev=x',
    });
    expect(commentLink('https://other.example/s/home/p/seeds', SERVER, HERE)?.kind).toBe('outside');
    expect(commentLink('mailto:pat@example.com', SERVER, HERE)?.kind).toBe('outside');
    expect(commentLink('javascript:alert(1)', SERVER, HERE)).toBeNull();
    expect(commentLink('data:text/html,hi', SERVER, HERE)).toBeNull();
    expect(commentLink('', SERVER, HERE)).toBeNull();
  });

  it('reads a relative address against the page the comment is on', () => {
    expect(commentLink('#heading-peas', SERVER, HERE)).toEqual({
      kind: 'page',
      spaceId: 'home',
      pageId: 'here',
      heading: 'heading-peas',
    });
    expect(commentLink('../../other/p/x', SERVER, HERE)).toEqual({
      kind: 'page',
      spaceId: 'other',
      pageId: 'x',
      heading: null,
    });
    expect(commentLink('/settings', SERVER, HERE)).toEqual({
      kind: 'outside',
      url: 'https://wiki.example/settings',
    });
  });
});

describe('commentBlocks', () => {
  it('draws emphasis, code and wikilinks resolved as the web resolves them', () => {
    expect(read('Some **bold**, _soft_, `x = 1` and [[Seed list#Peas]] or [[Nowhere]].')).toEqual([
      {
        kind: 'paragraph',
        runs: [
          { kind: 'text', text: 'Some ' },
          { kind: 'strong', runs: [{ kind: 'text', text: 'bold' }] },
          { kind: 'text', text: ', ' },
          { kind: 'emphasis', runs: [{ kind: 'text', text: 'soft' }] },
          { kind: 'text', text: ', ' },
          { kind: 'code', text: 'x = 1' },
          { kind: 'text', text: ' and ' },
          {
            kind: 'link',
            to: { kind: 'page', spaceId: 'home', pageId: 'seeds', heading: headingId('Peas') },
            runs: [{ kind: 'text', text: 'Seed list › Peas' }],
          },
          { kind: 'text', text: ' or ' },
          { kind: 'text', text: 'Nowhere' },
          { kind: 'text', text: '.' },
        ],
      },
    ]);
  });

  it('draws lists, tasks, code blocks, quotes and rules', () => {
    expect(read('- one\n- [x] done\n\n3. three\n\n```\na\n  b\n```\n\n> said\n\n---')).toEqual([
      {
        kind: 'list',
        ordered: false,
        start: 1,
        items: [
          { checked: null, blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'one' }] }] },
          {
            checked: true,
            blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'done' }] }],
          },
        ],
      },
      {
        kind: 'list',
        ordered: true,
        start: 3,
        items: [
          {
            checked: null,
            blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'three' }] }],
          },
        ],
      },
      { kind: 'code', text: 'a\n  b' },
      { kind: 'quote', blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'said' }] }] },
      { kind: 'rule' },
    ]);
  });

  it('keeps links it may not open as their words, and images as theirs', () => {
    expect(
      read(
        '[run](javascript:alert(1)) ![a dot](https://x.example/a.png) [b][d]\n\n[d]: https://b.example',
      ),
    ).toEqual([
      {
        kind: 'paragraph',
        runs: [
          { kind: 'text', text: 'run' },
          { kind: 'text', text: ' ' },
          { kind: 'image', alt: 'a dot' },
          { kind: 'text', text: ' ' },
          {
            kind: 'link',
            to: { kind: 'outside', url: 'https://b.example/' },
            runs: [{ kind: 'text', text: 'b' }],
          },
        ],
      },
    ]);
  });

  it('shows raw HTML as the text it is', () => {
    expect(read('<b>hi</b>')).toEqual([
      {
        kind: 'paragraph',
        runs: [
          { kind: 'text', text: '<b>' },
          { kind: 'text', text: 'hi' },
          { kind: 'text', text: '</b>' },
        ],
      },
    ]);
    expect(read('<div>\nblock\n</div>')).toEqual([
      { kind: 'paragraph', runs: [{ kind: 'text', text: '<div>\nblock\n</div>' }] },
    ]);
  });

  it('numbers footnotes as the text refers to them, and lists them after it', () => {
    expect(read('A[^b] and B[^a] and A again[^b].\n\n[^a]: First.\n[^b]: Second.')).toEqual([
      {
        kind: 'paragraph',
        runs: [
          { kind: 'text', text: 'A' },
          { kind: 'note', n: 1 },
          { kind: 'text', text: ' and B' },
          { kind: 'note', n: 2 },
          { kind: 'text', text: ' and A again' },
          { kind: 'note', n: 1 },
          { kind: 'text', text: '.' },
        ],
      },
      {
        kind: 'notes',
        notes: [
          { n: 1, blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Second.' }] }] },
          { n: 2, blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'First.' }] }] },
        ],
      },
    ]);
  });

  it('draws a table with its header’s columns, as the web’s reader does', () => {
    expect(read('| a | b |\n| - | - |\n| 1 | 2 | [x](https://x.example) |\n| 3 |')).toEqual([
      {
        kind: 'table',
        columns: 2,
        rows: [
          [[{ kind: 'text', text: 'a' }], [{ kind: 'text', text: 'b' }]],
          [[{ kind: 'text', text: '1' }], [{ kind: 'text', text: '2' }]],
          // Only its own cell: the rest is left empty where it is drawn.
          [[{ kind: 'text', text: '3' }]],
        ],
      },
    ]);
  });

  it('draws a table as rows of cells', () => {
    expect(read('| a | b |\n| - | - |\n| **1** | 2 |')).toEqual([
      {
        kind: 'table',
        columns: 2,
        rows: [
          [[{ kind: 'text', text: 'a' }], [{ kind: 'text', text: 'b' }]],
          [
            [{ kind: 'strong', runs: [{ kind: 'text', text: '1' }] }],
            [{ kind: 'text', text: '2' }],
          ],
        ],
      },
    ]);
  });
});
