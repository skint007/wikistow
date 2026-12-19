import { describe, expect, it } from 'vite-plus/test';
import { type LinkablePage } from '../src/links.ts';
import { markdownNodes, parseMarkdown, type WikilinkNode } from '../src/markdown/index.ts';
import { commentTree, headingId, readBody } from '../src/reader/index.ts';
import { wikilinkView, type WikilinkScope } from '../src/wikilink-view.ts';

const link = (source: string): WikilinkNode => {
  const node = [...markdownNodes(parseMarkdown(source))].find((n) => n.type === 'wikilink');
  if (node?.type !== 'wikilink') throw new Error(`${source} is no wikilink`);
  return node;
};

const pages: LinkablePage[] = [
  { id: 'p-self', title: 'This page', folders: [] },
  { id: 'p-plan', title: 'Release Plan', folders: ['Work'] },
  { id: 'p-notes-1', title: 'Notes', folders: ['Work'] },
  { id: 'p-notes-2', title: 'Notes', folders: ['Home'] },
];
const reader: WikilinkScope = {
  pages,
  selfId: 'p-self',
  attachments: [
    { id: 'a-photo', name: 'photo.png', mediaType: 'image/png' },
    { id: 'a-doc', name: 'spec.pdf', mediaType: 'application/pdf' },
  ],
  links: new Map(),
  editor: false,
};
const editor: WikilinkScope = { ...reader, editor: true };
const view = (source: string, scope = reader) => wikilinkView(link(source), scope);

describe('a wikilink in the reader', () => {
  it('follows a table entry naming a page in the viewer’s tree, under its current title', () => {
    const renamed = { ...reader, links: new Map([['old plan', 'p-plan']]) };
    expect(view('[[Old plan#Dates]]', renamed)).toEqual({
      kind: 'page',
      pageId: 'p-plan',
      hash: headingId('Dates'),
      text: 'Release Plan › Dates',
      name: 'Release Plan › Dates',
    });
    expect(view('[[Old plan|the plan]]', renamed)).toMatchObject({
      pageId: 'p-plan',
      text: 'the plan',
    });
    // An earlier choice between pages of one title.
    const chosen = { ...editor, links: new Map([['notes', 'p-notes-2']]) };
    expect(view('[[Notes]]', chosen)).toMatchObject({ kind: 'page', pageId: 'p-notes-2' });
  });
});

describe('the reader’s Markdown pipeline', () => {
  it('reads any wikilink-like text without failing', () => {
    for (const body of ['See [[\t]] here', 'ab[[\t|shown]]'])
      expect(() => readBody(body), JSON.stringify(body)).not.toThrow();
  });
});

describe('commentTree', () => {
  const pages: LinkablePage[] = [
    { id: 'seeds', title: 'Seed list', folders: [] },
    { id: 'here', title: 'Plan', folders: [] },
  ];
  const links = { pages, selfId: 'here', spaceOf: () => 'home' as never };
  type Node = {
    type: string;
    url?: string;
    title?: string | null;
    value?: string;
    children?: Node[];
  };
  const all = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(all)];

  it('makes a wikilink to a page the viewer can open a link to its address', () => {
    const tree = commentTree('See [[Seed list#Peas|the peas]] and [[Nowhere]].', links) as Node;
    const found = all(tree).filter((node) => node.type === 'link');
    expect(found).toEqual([
      {
        type: 'link',
        url: `/s/home/p/seeds#${headingId('Peas')}`,
        title: 'Seed list › Peas',
        children: [{ type: 'text', value: 'the peas' }],
      },
    ]);
    // A page nobody can open is its text.
    expect(all(tree).some((node) => node.value?.includes('Nowhere'))).toBe(true);
  });

  it('keeps every link its text until the pages are known, and raw HTML as text', () => {
    const tree = commentTree('[[Seed list]] <b>bold</b>', { ...links, pages: null }) as Node;
    expect(all(tree).filter((node) => node.type === 'link' || node.type === 'html')).toEqual([]);
    expect(
      all(tree)
        .filter((node) => node.type === 'text')
        .map((node) => node.value),
    ).toEqual(['Seed list', ' ', '<b>', 'bold', '</b>']);
  });
});
