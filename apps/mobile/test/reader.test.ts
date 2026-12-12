import { withHeading } from '@wikistow/client/markdown';
import {
  linkablePages,
  linkKey,
  linkTableOf,
  propertyData,
  resolveLinked,
  splitFrontmatter,
} from '@wikistow/client';
import {
  attachmentOf,
  attachmentsShown,
  bodyHtml,
  embedHtml,
  headingId,
  highlightCode,
  readBody,
} from '@wikistow/client/reader';
import { renderMath } from '@wikistow/client/reader/math';
import { toHtml } from 'hast-util-to-html';
import { describe, expect, it } from 'vite-plus/test';
import {
  linkedPages,
  OUT_SCHEME,
  ownLink,
  pageHref,
  outsideLink,
  pageDocument,
  pageLink,
  readPage,
  type DocumentInput,
  type ReaderLibrary,
} from '../src/reader.ts';

const lib: ReaderLibrary = {
  splitFrontmatter,
  propertyData,
  readBody,
  highlightCode,
  renderMath,
  bodyHtml,
  embedHtml,
  attachmentOf,
  attachmentsShown,
  headingId,
  resolveLinked,
  linkablePages,
  linkTableOf,
  linkKey,
  withHeading,
  toHtml,
};

const SERVER = 'https://wiki.example.com';
const PHOTO = { id: 'att-photo', name: 'bed.png', mediaType: 'image/png' };
const NOTES = { id: 'att-notes', name: 'notes.pdf', mediaType: 'application/pdf' };
const MAP = { id: 'att-map', name: 'map.pdf', mediaType: 'application/pdf' };

/** A space with a folder Trips, a page Plan at the top and another inside it, and Seed list. */
const TREE = {
  folders: [
    {
      id: 'folder-trips',
      parentId: null,
      metadata: { opened: { kind: 'current', metadata: { name: 'Trips' } } },
    },
  ],
  pages: [
    { id: 'page-plan', title: 'Plan', parentId: null },
    { id: 'page-trip-plan', title: 'Plan', parentId: 'folder-trips' },
    { id: 'page-seeds', title: 'Seed list', parentId: null },
  ],
} as unknown as Parameters<ReaderLibrary['linkablePages']>[0];

const read = (markdown: string) => readPage(markdown, [PHOTO, NOTES, MAP], lib);

const input = (
  page: ReturnType<typeof read>,
  over: Partial<DocumentInput> = {},
  extensions: Record<string, unknown> = {},
): DocumentInput => ({
  spaceId: 'space-1',
  pageId: 'page-self',
  server: SERVER,
  title: 'Garden plan',
  emoji: '🌱',
  linked: linkedPages(page, { tree: TREE, selfId: 'page-self', extensions }, lib),
  images: new Map([[PHOTO.id, 'data:image/png;base64,AAAA']]),
  attachments: [PHOTO, NOTES],
  words: {
    imageNotLoaded: 'Image not loaded',
    properties: 'Properties',
    attachments: 'Attachments',
    alerts: {
      note: 'Note',
      tip: 'Tip',
      important: 'Important',
      warning: 'Warning',
      caution: 'Caution',
    },
  },
  ...over,
});

const render = (markdown: string, over: Partial<DocumentInput> = {}) => {
  const page = read(markdown);
  return pageDocument(page, input(page, over), lib);
};

describe('the reader', () => {
  it('renders a page’s text, code, math and tables as the reader does', () => {
    const { html } = render(
      '# Beds\n\nSome **bold** text.\n\n```js\nconst x = 1;\n```\n\n$x^2$\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
    );
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<pre');
    expect(html).toContain('<math');
    expect(html).toContain('<div class="table-scroll"><table>');
    expect(html).toContain('<h1 class="title"><span class="emoji">🌱</span> Garden plan</h1>');
  });

  it('resolves wikilinks as the web does: by folder, and by the page’s link table first', () => {
    const { html } = render('See [[Seed list#Peas]], [[Trips/Plan]] and [[Nowhere]].');
    expect(html).toContain(`href="wikistow-page:space-1/page-seeds#${headingId('Peas')}"`);
    expect(html).toContain('href="wikistow-page:space-1/page-trip-plan"');
    expect(html).toContain('<span class="unresolved">Nowhere</span>');
    // Two pages titled Plan: the link table says which this one meant.
    const page = read('See [[Plan]].');
    const table = {
      'wikistow.links': { format: 1, links: [{ key: 'plan', pageId: 'page-trip-plan' }] },
    };
    const { html: tabled } = pageDocument(page, input(page, {}, table), lib);
    expect(tabled).toContain('href="wikistow-page:space-1/page-trip-plan"');
  });

  it('opens page addresses on the signed-in server in the app, heading kept, and all else outside', () => {
    const { html, outside } = render(
      '[here](https://wiki.example.com/s/space-2/p/page-9#heading-peas) [there](https://example.com/) [elsewhere](https://other.example.com/s/a/p/b) [help](/help)',
    );
    expect(html).toContain('href="wikistow-page:space-2/page-9#heading-peas"');
    expect(outside).toEqual([
      'https://example.com/',
      'https://other.example.com/s/a/p/b',
      'https://wiki.example.com/help',
    ]);
    // No network address in the document: a WebView that loads one on its own fetches nothing.
    expect(html).toContain('href="wikistow-out:0"');
    expect(html).not.toContain('href="https://');
    expect(outsideLink('wikistow-out:1', outside)).toBe('https://other.example.com/s/a/p/b');
    expect(outsideLink('wikistow-out:9', outside)).toBeNull();
    expect(outsideLink('https://example.com/', outside)).toBeNull();
  });

  it('shows the images fetched, names the rest, and never loads one from elsewhere', () => {
    const page = read(
      `![bed](attachment:${PHOTO.id}) ![far](https://example.com/x.png) [the notes](attachment:${NOTES.id})`,
    );
    expect(page.images).toEqual(new Map([[PHOTO.id, 1]]));
    const { html } = pageDocument(page, input(page), lib);
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).not.toContain('https://example.com/x.png');
    expect(html).toContain('<span class="file">the notes (notes.pdf)</span>');
    const unfetched = pageDocument(page, input(page, { images: new Map() }), lib);
    expect(unfetched.html).toContain('Image not loaded: bed');
  });

  it('lists the attachments the body neither shows nor links to', () => {
    const { html } = render(`![bed](attachment:${PHOTO.id})`, {
      attachments: [PHOTO, NOTES, MAP],
    });
    expect(html).toContain('<h2>Attachments</h2>');
    expect(html).toContain('<li class="file">notes.pdf</li>');
    expect(html).toContain('<li class="file">map.pdf</li>');
    expect(html).not.toContain('<li class="file">bed.png</li>');
  });

  it('shows the properties its frontmatter holds above the body, and not as text in it', () => {
    const page = read('---\nstatus: draft\ntags: [a, b]\n---\nBody text.');
    expect(page.properties).toEqual([
      { key: 'status', value: 'draft' },
      { key: 'tags', value: 'a, b' },
    ]);
    const { html } = pageDocument(page, input(page), lib);
    expect(html).toContain('<dt>status</dt><dd>draft</dd>');
    expect(html).not.toContain('<hr');
  });

  it('keeps raw HTML in the page from running, and lets the document load nothing else', () => {
    const { html } = render(
      '<script>alert(1)</script><img src="https://evil.example/x" onerror="alert(2)"> <b>ok</b> <form action="https://evil.example"><button>go</button></form>\n\n[x](javascript:alert(3))',
    );
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("default-src 'none'; img-src data:");
  });

  it('escapes the title, emoji and properties it writes itself', () => {
    const { html } = render('---\n"<b>": "</dd><script>"\n---\n', {
      title: '<i>x</i>',
      emoji: '"><',
    });
    expect(html).toContain('&lt;i&gt;x&lt;/i&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;');
  });

  it('reads back the page a link in the document names, and nothing else', () => {
    expect(pageLink('wikistow-page:space-1/page-9#heading-peas')).toEqual({
      spaceId: 'space-1',
      pageId: 'page-9',
      heading: 'heading-peas',
    });
    expect(pageLink('wikistow-page:space-1/page-9')).toMatchObject({ heading: null });
    expect(pageLink('wikistow-page:../x')).toBeNull();
    expect(pageLink('https://example.com/')).toBeNull();
  });

  it('counts each use of an image, and fetches none the page only links to', () => {
    const PNG = { id: 'att-linked', name: 'big.png', mediaType: 'image/png' };
    const page = readPage(
      `![a](attachment:${PHOTO.id}) ![b](attachment:${PHOTO.id}) [big](attachment:${PNG.id})`,
      [PHOTO, PNG],
      lib,
    );
    expect(page.images).toEqual(new Map([[PHOTO.id, 2]]));
  });

  it('sends a version of a page (`?rev=`) to the browser, which shows it', () => {
    const { html, outside } = render('[old](https://wiki.example.com/s/space-2/p/page-9?rev=abc)');
    expect(html).not.toContain('wikistow-page:');
    expect(outside).toEqual(['https://wiki.example.com/s/space-2/p/page-9?rev=abc']);
  });

  it('says a renamed page’s title now, and follows a table entry for a page the tree doesn’t list', () => {
    const page = read('See [[Seeds]] and [[Old place]].');
    const table = {
      'wikistow.links': {
        format: 1,
        links: [
          { key: 'seeds', pageId: 'page-seeds' },
          { key: 'old place', pageId: 'page-moved' },
        ],
      },
    };
    const { html } = pageDocument(page, input(page, {}, table), lib);
    expect(html).toContain('href="wikistow-page:space-1/page-seeds" class="page">Seed list</a>');
    // Not listed: text, unless the screen finds it moved where this person can open it.
    expect(html).toContain('<span class="unresolved">Old place</span>');
    const linked = linkedPages(page, { tree: TREE, selfId: 'page-self', extensions: table }, lib);
    const moved = linked.map((each) =>
      each?.absent ? { pageId: 'page-new', spaceId: 'space-9', title: null } : each,
    );
    const { html: followed } = pageDocument(page, input(page, { linked: moved }, table), lib);
    expect(followed).toContain('href="wikistow-page:space-9/page-new" class="page">Old place</a>');
  });

  it('reads relative links against the page, and sends ones asking for more to the browser', () => {
    const { html, outside } = render(
      '[older](?rev=abc) [published](/s/space-2/p/page-9?view=published) [same](./page-self)',
    );
    expect(html).not.toContain('wikistow-page:space-2');
    expect(outside).toEqual([
      'https://wiki.example.com/s/space-1/p/page-self?rev=abc',
      'https://wiki.example.com/s/space-2/p/page-9?view=published',
    ]);
  });

  it('labels each callout as the web’s reader does', () => {
    const { html } = render('> [!WARNING]\n> Mind the frost.\n\n> [!NOTE]\n> Water at dawn.');
    expect(html).toContain('<p class="markdown-alert-title">Warning</p>');
    expect(html).toContain('<p class="markdown-alert-title">Note</p>');
  });

  it('lists the images it shows in the document’s order', () => {
    const A = { id: 'att-a', name: 'a.png', mediaType: 'image/png' };
    const B = { id: 'att-b', name: 'b.png', mediaType: 'image/png' };
    const page = readPage(`![a](attachment:${A.id})\n\n![b](attachment:${B.id})`, [A, B], lib);
    expect([...page.images.keys()]).toEqual([A.id, B.id]);
  });

  it('leaves a link text when two pages here have its title, whatever its old entry', () => {
    const page = read('See [[Plan]].');
    const table = {
      'wikistow.links': { format: 1, links: [{ key: 'plan', pageId: 'page-gone' }] },
    };
    const linked = linkedPages(page, { tree: TREE, selfId: 'page-self', extensions: table }, lib);
    expect(linked).toEqual([null]);
  });

  it('opens only a page’s own address in the app, not a path below it', () => {
    const { html, outside } = render('[x](https://wiki.example.com/s/space-2/p/page-9/extra)');
    expect(html).not.toContain('wikistow-page:');
    expect(outside).toEqual(['https://wiki.example.com/s/space-2/p/page-9/extra']);
  });

  it('leaves every wikilink text until the space’s tree is in', () => {
    const page = read('See [[Seed list]] and [[Old place]].');
    const table = {
      'wikistow.links': { format: 1, links: [{ key: 'old place', pageId: 'page-moved' }] },
    };
    expect(linkedPages(page, { tree: null, selfId: 'page-self', extensions: table }, lib)).toEqual([
      null,
      null,
    ]);
  });

  it('shows an SVG attachment as an image, and keeps an anchor a link goes to', () => {
    const SVG = { id: 'att-svg', name: 'plan.svg', mediaType: 'image/svg+xml' };
    const page = readPage(`![plan](attachment:${SVG.id})`, [SVG], lib);
    expect(page.images).toEqual(new Map([[SVG.id, 1]]));
    const { html } = render('<a id="reference"></a>Notes\n\n[jump](#reference)');
    expect(html).toMatch(/<span id="[^"]*reference"><\/span>/);
    const empty = render('<a id="notes" href="">Notes</a>').html;
    expect(empty).toMatch(/<span id="[^"]*notes">Notes<\/span>/);
    // No address and no anchor: plain text, not a link to the page itself.
    const plain = render('Before <a href="">Plain</a> after').html;
    expect(plain).toContain('Before Plain after');
    expect(plain).not.toMatch(/<a /);
  });

  it('knows its own links from any other address', () => {
    expect(ownLink(pageHref('space-a', 'page-b', ''))).toBe(true);
    expect(ownLink(`${OUT_SCHEME}0`)).toBe(true);
    expect(ownLink('https://wiki.example.com/s/a/p/b')).toBe(false);
    expect(ownLink('about:blank')).toBe(false);
  });
});
