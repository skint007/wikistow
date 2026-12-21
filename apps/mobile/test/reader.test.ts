import { withHeading } from '@wikistow/client/markdown';
import {
  coverOf,
  DIAGRAM_LANGUAGE,
  findProperty,
  formatPropertyDate,
  linkablePages,
  linkKey,
  linkTableOf,
  mayReferOtherPages,
  otherPages,
  ownSource,
  parsePageQuery,
  parsePropertyReference,
  parseWikilink,
  propertyData,
  propertyLabel,
  propertyText,
  QUERY_LANGUAGE,
  queryDateText,
  readProperties,
  searchFilter,
  tagProperties,
  resolveLinked,
  runPageQuery,
  searchOperations,
  splitFrontmatter,
  bodyStart,
  linksAway,
  rowLinksAway,
} from '@wikistow/client';
import {
  attachmentOf,
  attachmentsShown,
  bodyHtml,
  claimedBlock,
  claimedInline,
  commentTree,
  embedHtml,
  headingId,
  highlightCode,
  readBody,
  SYNTAX,
  taskLabels,
  taskMarks,
} from '@wikistow/client/reader';
import { renderMath } from '@wikistow/client/reader/math';
import { toHtml } from 'hast-util-to-html';
import { describe, expect, it } from 'vite-plus/test';
import {
  linkedPages,
  OUT_SCHEME,
  ownLink,
  pageHref,
  copyLink,
  fileLink,
  fileName,
  searchLink,
  outsideLink,
  pageDocument,
  pageLink,
  readPage,
  type DocumentInput,
  type PartWords,
  type ReaderLibrary,
  FRAME_BOOT_HASH,
  READER_POLICY,
} from '../src/reader.ts';
import { FRAME_BOOT } from '../../mobile-editor/src/plugins/frame-boot.ts';

const lib: ReaderLibrary = {
  taskMarks,
  taskLabels,
  bodyStart,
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
  coverOf,
  resolveLinked,
  linkablePages,
  linkTableOf,
  linkKey,
  withHeading,
  toHtml,
  parsePropertyReference,
  findProperty,
  parseWikilink,
  propertyText,
  formatPropertyDate,
  queryDateText,
  propertyLabel,
  QUERY_LANGUAGE,
  DIAGRAM_LANGUAGE,
  SYNTAX,
  readProperties,
  tagProperties,
  searchFilter,
  parsePageQuery,
  runPageQuery,
  nameOf: searchOperations.nameOf,
  otherPages,
  mayReferOtherPages,
  ownSource,
  claimedBlock,
  claimedInline,
  linksAway,
  rowLinksAway,
  commentTree,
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

const PART_WORDS: PartWords = {
  empty: 'Empty',
  linkedFrom: 'Linked from',
  draft: 'Draft',
  unpublished: 'Unpublished',
  unreadableFolder: 'Unreadable folder',
  referenceHint: '{{key}} · property',
  propertiesCount: 'Properties · {{count}}',
  propertiesAsText: 'Properties (as text)',
  propertiesWhy: 'Shown as text: {{reason}}',
  showMore: 'Show {{count}} more',
  copyCode: 'Copy code',
  diagramAlt: 'Diagram',
  diagramDrawing: 'Drawing diagram…',
  diagramFailed: 'This diagram couldn’t be drawn.',
  diagramFailedWhy: 'This diagram couldn’t be drawn. {{reason}}',
  showSource: 'Show source',
  queryPage: 'Page',
  queryBuilding: 'Building the search index for this table…',
  queryNoIndex: 'No index',
  queryNoFolders: 'No folders',
  queryNone: 'No pages match.',
  queryTotal: 'Pages listed: {{count}}',
  queryFirst: 'Showing {{shown}} of {{count}} pages.',
};

const input = (
  page: ReturnType<typeof read>,
  over: Partial<DocumentInput> = {},
  extensions: Record<string, unknown> = {},
): DocumentInput => ({
  palette: 'light',
  spaceId: 'space-1',
  pageId: 'page-self',
  server: SERVER,
  title: 'Garden plan',
  emoji: '🌱',
  cover: { banner: { kind: 'theme' }, bannerImage: null, iconImage: null },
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
    untitled: 'Untitled',
    parts: PART_WORDS,
    cover: { badgeEmoji: 'Page emoji {{emoji}}', badgeImage: 'Page image' },
  },
  pages: linkablePages(TREE),
  table: new Map(),
  showProperties: false,
  ...over,
});

/** The page's body in `html`, without its title, Properties and files. */
const article = (html: string) => html.slice(html.indexOf('<article'), html.indexOf('</article>'));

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
    expect(html).toContain(
      '<span class="badge"><span role="img" aria-label="Page emoji 🌱">🌱</span></span></div><h1 class="title">Garden plan</h1>',
    );
  });

  it('keeps a wide table’s columns readable, so it scrolls rather than squeezing to the screen', () => {
    const { html } = render('| A | B |\n| - | - |\n| 1 | 2 |');
    // The body may break a word anywhere; in a cell that would let every column shrink to a letter.
    expect(html).toMatch(/th, td \{[^}]*min-width: 6rem;[^}]*overflow-wrap: break-word;/);
    expect(html).toContain('<div class="table-scroll"><table>');
  });

  it('says the version’s state under the title, before its properties (#1502)', () => {
    const { html } = render('---\ntags: [soup]\n---\nText.', {
      state: [
        { kind: 'draft', label: 'Draft' },
        { kind: 'note', label: 'Not published yet', hint: 'Readers can’t see it.' },
        { kind: 'note', label: 'Draft has <changes>', hint: null },
      ],
    });
    const title = html.indexOf('<h1 class="title">');
    const state = html.indexOf('<p class="state" id="wikistow-state" data-find="skip">');
    expect(title).toBeGreaterThan(-1);
    expect(state).toBeGreaterThan(title);
    expect(html.indexOf('<details class="properties"')).toBeGreaterThan(state);
    expect(html).toContain('<span class="state-pill draft">Draft</span>');
    // A note with a hint opens it by its place; one without is text.
    expect(html).toContain(
      '<a class="state-pill note" href="wikistow-note:1" aria-describedby="wikistow-state-1">Not published yet<span id="wikistow-state-1" hidden>Readers can’t see it.</span></a>',
    );
    expect(html).toContain('<span class="state-pill note">Draft has &lt;changes&gt;</span>');
    const published = render('Text.', { state: [{ kind: 'published', label: 'Published v1' }] });
    expect(published.html).toMatch(
      /<span class="state-pill published"><svg[^>]*>.*<\/svg>Published v1<\/span>/,
    );
    // Empty, but there for a state that comes after (`stateScript`).
    expect(render('Text.').html).toContain(
      '<p class="state" id="wikistow-state" data-find="skip"></p>',
    );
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
    expect(html).toContain(
      `<a href="wikistow-file:${NOTES.id}" class="file">the notes<span data-quote-skip=""> (notes.pdf)</span></a>`,
    );
    const unfetched = pageDocument(page, input(page, { images: new Map() }), lib);
    expect(unfetched.html).toContain('Image not loaded: bed');
  });

  it('lists the attachments the body neither shows nor links to', () => {
    const { html } = render(`![bed](attachment:${PHOTO.id})`, {
      attachments: [PHOTO, NOTES, MAP],
    });
    expect(html).toContain('<h2>Attachments</h2>');
    expect(html).toContain(
      `<li><a class="file" href="wikistow-file:${NOTES.id}">notes.pdf</a></li>`,
    );
    expect(html).toContain(`<li><a class="file" href="wikistow-file:${MAP.id}">map.pdf</a></li>`);
    expect(html).not.toContain('bed.png</a></li>');
  });

  it('leaves the images the cover shows out of that list', () => {
    const { html } = render('Text.', { attachments: [NOTES, MAP], coverFiles: [MAP.id] });
    expect(html).toContain('notes.pdf</a></li>');
    expect(html).not.toContain('map.pdf</a></li>');
    expect(render('Text.', { attachments: [MAP], coverFiles: [MAP.id] }).html).not.toContain(
      '<h2>Attachments</h2>',
    );
  });

  it('shows the properties its frontmatter holds above the body, and not as text in it', () => {
    const page = read('---\nstatus: draft\ntags: [a, b]\n---\nBody text.');
    expect(page.box).toEqual({
      kind: 'rows',
      properties: [
        { key: 'status', type: 'text', value: 'draft' },
        { key: 'tags', type: 'list', value: ['a', 'b'] },
      ],
    });
    const { html } = pageDocument(page, input(page), lib);
    expect(html).toContain('<dt>Status</dt><dd><span class="text">draft</span></dd>');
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
      draft: false,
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
    expect(article(plain)).not.toMatch(/<a /);
  });

  it('knows its own links from any other address', () => {
    expect(ownLink(pageHref('space-a', 'page-b', ''))).toBe(true);
    expect(ownLink(`${OUT_SCHEME}0`)).toBe(true);
    expect(ownLink('https://wiki.example.com/s/a/p/b')).toBe(false);
    expect(ownLink('about:blank')).toBe(false);
  });

  it('opens a file’s link in the app, and only a file the page lists', () => {
    expect(fileLink(`wikistow-file:${NOTES.id}`)).toBe(NOTES.id);
    expect(fileLink('wikistow-file:../x')).toBeNull();
    expect(fileLink('wikistow-file:')).toBeNull();
    expect(ownLink('wikistow-file:a')).toBe(true);
    const { html } = render('[gone](attachment:att-none)');
    expect(html).toContain('<span class="file">gone</span>');
  });

  it('writes a file under a name the phone can keep, its end kept', () => {
    expect(fileName('notes.pdf')).toBe('notes.pdf');
    expect(fileName('../a/b:c.txt')).toBe('__a_b_c.txt');
    expect(fileName('.hidden')).toBe('_hidden');
    expect(fileName('  ')).toBe('file');
    // 120 bytes at most as UTF-8, the extension kept, no character cut in two.
    const long = `${'é'.repeat(100)}.pdf`;
    const kept = fileName(long);
    expect(new TextEncoder().encode(kept).length).toBeLessThanOrEqual(120);
    expect(kept.endsWith('é.pdf')).toBe(true);
    expect(kept).toBe(`${'é'.repeat(58)}.pdf`);
  });
});

describe('moved links (#1316)', () => {
  const pages = linkablePages(TREE);
  it('looks for every table entry the tree doesn’t list, but the page itself', () => {
    const table = new Map([
      ['seed list', 'page-seeds'],
      ['gone', 'page-gone'],
      ['self', 'page-self'],
      ['again', 'page-gone'],
    ]);
    expect(lib.linksAway(pages, table, 'page-self')).toEqual(['page-gone']);
    expect(lib.linksAway(null, table, 'page-self')).toEqual([]);
  });

  it('looks for the pages query rows’ page link values name by each row’s entry', () => {
    const rows = [
      {
        page: { pageId: 'page-plan', links: [{ key: 'gone', pageId: 'page-gone' }] },
        values: [
          { key: 'status', type: 'wikilink' as const, value: '[[Gone]]' },
          { key: 'site', type: 'text' as const, value: '[[Gone]]' },
        ],
      },
      {
        page: { pageId: 'page-seeds', links: [{ key: 'plan', pageId: 'page-plan' }] },
        values: [{ key: 'status', type: 'wikilink' as const, value: '[[Plan]]' }, null],
      },
    ];
    expect(lib.rowLinksAway(pages, rows)).toEqual(['page-gone']);
  });
});

describe('the parts the page fills in', () => {
  const props = '---\nservings: 4\nnotes: ""\ngoes_with: "[[Seed list]]"\n---\n';

  it('shows a reference to the page’s own value as the value, and one that names none as written', () => {
    const { html, parts } = render(
      `${props}Serves \`=servings\`, with \`=goes_with\`; \`=notes\` and \`=missing\`, and \`=SUM(A1)\`.`,
    );
    expect(html).toContain(
      '<span class="reference" aria-description="servings · property">4</span>',
    );
    expect(html).toContain(
      '<span class="reference" aria-description="goes_with · property"><a href="wikistow-page:space-1/page-seeds" class="chip">Seed list</a></span>',
    );
    expect(html).toContain(
      '<span class="reference" aria-description="notes · property"><span class="empty">–</span></span>',
    );
    expect(html).toContain('<code class="reference-none">=missing</code>');
    // Not a reference: code.
    expect(html).toContain('<code>=SUM(A1)</code>');
    expect(parts.filter((part) => part.kind !== 'linkedFrom')).toEqual([]);
  });

  it('follows a value’s page link a move took into another space, by the page’s table (#1316)', () => {
    const page = read('---\ngoes_with: "[[Gone#Peas]]"\n---\nWith `=goes_with`.');
    const table = new Map([['gone', 'page-gone']]);
    const moved = new Map([['page-gone', { spaceId: 'space-2', pageId: 'page-there' }]]);
    const { html } = pageDocument(page, input(page, { table, moved }), lib);
    expect(html).toContain(
      `<span class="reference" aria-description="goes_with · property"><a href="wikistow-page:space-2/page-there#${headingId('Peas')}" class="chip">Gone › Peas</a></span>`,
    );
    // Not found moved: its text, as before.
    const { html: still } = pageDocument(page, input(page, { table }), lib);
    expect(still).not.toContain('page-there');
    expect(still).toContain('<span class="chip unresolved">Gone › Peas</span>');
    // A page here with the title wins, as the web's `wikilinkView` has it.
    const here = read('---\ngoes_with: "[[Seed list]]"\n---\nWith `=goes_with`.');
    const { html: titled } = pageDocument(
      here,
      input(here, { table: new Map([['seed list', 'page-gone']]), moved }),
      lib,
    );
    expect(titled).toContain('href="wikistow-page:space-1/page-seeds"');
    expect(titled).not.toContain('page-there');
  });

  it('shows a page link value in a link’s text as its text, as a link holds no other', () => {
    const { html } = render(`${props}[With \`=goes_with\`](https://example.com/)`);
    expect(html).toContain(
      '<span class="reference" aria-description="goes_with · property">Seed list</span>',
    );
    expect(article(html)).not.toContain('class="chip"');
  });

  it('never takes the page’s own HTML for a reference, whatever it marks', () => {
    const { html, parts } = render(
      `${props}<code>=servings</code> <span data-syntax="x-r0">kept</span>`,
    );
    expect(html).toContain('<code>=servings</code>');
    expect(html).toContain('kept');
    expect(html).not.toContain('class="reference"');
    expect(parts.filter((part) => part.kind !== 'linkedFrom')).toEqual([]);
  });

  it('fills in another page’s value once the index has it, and says nothing of one it can’t open', () => {
    const doc = render('Cook for `=[[Seed list]].cook_time`.');
    const [part] = doc.parts;
    expect(part).toMatchObject({ kind: 'reference', name: 'cook_time', inLink: false });
    if (!part) throw new Error('no part');
    // As readers see it while it's looked up.
    expect(doc.html).toContain(
      `<span id="${part.id}" class="part"><code class="reference-none">=[[Seed list]].cook_time</code></span>`,
    );
    const page = {
      kind: 'page' as const,
      pageId: 'page-seeds',
      title: 'Seed list',
      properties: [{ key: 'cook_time', type: 'number' as const, value: 20 }],
    };
    expect(doc.partHtml(part, { kind: 'reference', other: page })).toBe(
      '<span class="reference" aria-description="cook_time · Seed list">20</span>',
    );
    expect(doc.partHtml(part, { kind: 'reference', other: { kind: 'none' } })).toBe(
      '<code class="reference-none">=[[Seed list]].cook_time</code>',
    );
    expect(doc.partHtml(part, { kind: 'reference', other: undefined })).toBe(
      '<code class="reference-none">=[[Seed list]].cook_time</code>',
    );
  });

  it('fills in a query table: each page a link, each value as its type shows it', () => {
    const doc = render('```wikistow-query\nfrom: Trips\nshow: status, site, due\n```\n\nAfter.');
    const [part] = doc.parts;
    if (part?.kind !== 'query') throw new Error('no query part');
    expect(part.source).toBe('from: Trips\nshow: status, site, due');
    expect(doc.html).toContain('Building the search index for this table…');
    const table = doc.partHtml(part, {
      kind: 'query',
      shown: {
        kind: 'table',
        columns: ['status', 'site', 'due'],
        total: 3,
        rows: [
          {
            pageId: 'page-trip-plan',
            title: 'Plan',
            links: [{ key: 'plan', pageId: 'page-plan' }],
            values: [
              { key: 'status', type: 'wikilink', value: '[[Plan]]' },
              { key: 'site', type: 'url', value: 'https://example.com/<b>' },
              { key: 'due', type: 'date', value: '2026-12-15' },
            ],
          },
          { pageId: 'page-seeds', title: ' ', links: [], values: [null, null, null] },
        ],
      },
    });
    expect(table).toContain('<th>Page</th><th>Status</th><th>Site</th><th>Due</th>');
    expect(table).toContain('<a href="wikistow-page:space-1/page-trip-plan" class="page">Plan</a>');
    // The row's own link table says which Plan it means.
    expect(table).toContain('<a href="wikistow-page:space-1/page-plan" class="chip">Plan</a>');
    // A web address goes out, as the body's do, never as the address itself.
    const out = doc.outside.indexOf('https://example.com/%3Cb%3E');
    expect(out).toBeGreaterThanOrEqual(0);
    expect(table).toContain(
      `<a href="wikistow-out:${out}" class="url">https://example.com/&#x3C;b></a>`,
    );
    expect(table).toContain('<time datetime="2026-12-15">2026-12-15</time>');
    // A row's link to a page a move took elsewhere opens it there (#1316).
    const followed = doc.partHtml(part, {
      kind: 'query',
      shown: {
        kind: 'table',
        columns: ['status'],
        total: 1,
        rows: [
          {
            pageId: 'page-seeds',
            title: 'Seed list',
            links: [{ key: 'gone', pageId: 'page-gone' }],
            values: [{ key: 'status', type: 'wikilink', value: '[[Gone]]' }],
          },
        ],
      },
      moved: new Map([['page-gone', { spaceId: 'space-2', pageId: 'page-there' }]]),
    });
    expect(followed).toContain('<a href="wikistow-page:space-2/page-there" class="chip">Gone</a>');
    expect(table).toContain('>Untitled</a>');
    expect(table).toContain('<figcaption>Showing 2 of 3 pages.</figcaption>');
  });

  it('shows a query that can’t run as its code, with why', () => {
    const doc = render('```wikistow-query\nfrom: Nowhere\n```');
    const [part] = doc.parts;
    if (part?.kind !== 'query') throw new Error('no query part');
    const failed = doc.partHtml(part, {
      kind: 'query',
      shown: { kind: 'failed', error: 'No folder Nowhere' },
    });
    expect(failed).toContain(
      '<pre><code class="language-wikistow-query">from: Nowhere\n</code></pre>',
    );
    expect(failed).toContain('<p class="note">No folder Nowhere</p>');
    expect(doc.partHtml(part, { kind: 'query', shown: { kind: 'noIndex' } })).toContain('No index');
  });

  it('fills in a diagram as an image, its source a tap away, or its source and why it didn’t draw', () => {
    const doc = render('```mermaid\ngraph TD; A-->B\n```');
    const [part] = doc.parts;
    if (part?.kind !== 'diagram') throw new Error('no diagram part');
    expect(doc.html).toContain('Drawing diagram…');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>A & B</text></svg>';
    const drawn = doc.partHtml(part, { kind: 'diagram', state: { kind: 'drawn', svg } });
    expect(drawn).toContain(
      `<img src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replaceAll('&', '&#x26;')}" alt="Diagram">`,
    );
    expect(drawn).toContain(
      '<details><summary>Show source</summary><pre><code class="language-mermaid">graph TD; A-->B\n</code></pre></details>',
    );
    const failed = doc.partHtml(part, {
      kind: 'diagram',
      state: { kind: 'failed', why: 'Parse error on line 1' },
    });
    expect(failed).toContain(
      '<p class="note">This diagram couldn’t be drawn. Parse error on line 1</p>',
    );
    expect(failed).not.toContain('<img');
  });

  it('gives each part its own place, which nothing the page writes can take', () => {
    const doc = render(
      '<div id="x"></div>\n\n```mermaid\nA\n```\n\n```mermaid\nA\n```\n\n`=[[Plan]].a`',
    );
    const ids = doc.parts.filter((part) => part.kind !== 'linkedFrom').map((part) => part.id);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(doc.html.split(`id="${id}"`).length).toBe(2);
    expect(ids.every((id) => id.startsWith(read('x').mark.slice(0, 2)))).toBe(true);
  });
});

describe('the reader’s details', () => {
  const ROWS =
    '---\nstatus: draft\ntags: [soup, "#winter", ""]\ndone: true\ndue: 2026-12-15\nsite: https://example.com/\nwith: "[[Seed list]]"\nseventh: 7\n---\nBody.';

  it('shows the Properties box as one line, opening to each value as its type shows it', () => {
    const { html } = render(ROWS);
    expect(html).toContain(
      '<details class="properties" aria-label="Properties" data-find="skip"><summary>Properties · 7</summary>',
    );
    expect(html).toContain(
      '<dt>Done</dt><dd><input type="checkbox" checked disabled aria-label="Done"></dd>',
    );
    expect(html).toContain('<dt>Due</dt><dd><time datetime="2026-12-15">');
    expect(html).toMatch(
      /<dt>Site<\/dt><dd><a href="wikistow-out:\d+" class="url">https:\/\/example.com\/<\/a><\/dd>/,
    );
    expect(html).toContain('<a href="wikistow-page:space-1/page-seeds" class="chip">Seed list</a>');
    // The first six, then the rest behind Show 1 more.
    expect(html).toContain(
      '<details class="more"><summary>Show 1 more</summary><dl><div class="row"><dt>Seventh</dt>',
    );
  });

  it('shows a tag that isn’t whole text as a pill, and draws the page all the same', () => {
    const { html } = render('---\ntags: ["\\uD800", soup]\n---\nBody.');
    expect(html).toContain('<span class="pill">');
    expect(html).toContain(`href="wikistow-search:${encodeURIComponent('tag:soup')}"`);
  });

  it('shows the rows alone where Show properties is on, with no line above them (#1508)', () => {
    const { html } = render(ROWS, { showProperties: true });
    expect(html).toContain(
      '<section class="properties" aria-label="Properties" data-find="skip"><dl><div class="row"><dt>',
    );
    expect(html).not.toContain('Properties · 7');
    expect(html).not.toContain('<details class="properties"');
    // The rows past the first six still wait behind Show 1 more.
    expect(html).toContain('<details class="more"><summary>Show 1 more</summary>');
  });

  it('shows a block that doesn’t read as properties as its text alone where Show properties is on', () => {
    const page = read('---\n: [nope\n---\nBody.');
    const { html } = pageDocument(page, { ...input(page), showProperties: true }, lib);
    expect(html).toContain(
      '<section class="properties" data-find="skip" aria-label="Properties (as text)"><pre>: [nope</pre><p class="note">Shown as text: ',
    );
    expect(html).not.toContain('<summary>Properties (as text)</summary>');
  });

  it('makes each tag a link to its search, and leaves what isn’t one a pill', () => {
    const { html } = render(ROWS);
    expect(html).toContain(
      `<a href="wikistow-search:${encodeURIComponent('tag:soup')}" class="pill tag">soup</a>`,
    );
    expect(html).toContain(
      `<a href="wikistow-search:${encodeURIComponent('tag:#winter')}" class="pill tag">#winter</a>`,
    );
    expect(html).toContain('<span class="pill"></span>');
    expect(searchLink(`wikistow-search:${encodeURIComponent('tag:soup')}`)).toBe('tag:soup');
    expect(searchLink('wikistow-search:%E0')).toBeNull();
  });

  it('shows a block that doesn’t read as properties as its text, and why', () => {
    const page = read('---\n: [nope\n---\nBody.');
    expect(page.box?.kind).toBe('text');
    const { html } = pageDocument(page, input(page), lib);
    expect(html).toContain(
      '<summary>Properties (as text)</summary><pre>: [nope</pre><p class="note">Shown as text: ',
    );
  });

  it('gives each code block a Copy of its code as written, a diagram’s too', () => {
    const doc = render('```js\nconst peas = 12;\n```\n\n```\nplain\n```\n\n```mermaid\nA-->B\n```');
    expect(doc.codes).toEqual(['const peas = 12;', 'plain', 'A-->B']);
    expect(doc.html).toContain(
      '<div class="code-language"><span>js</span><a href="wikistow-copy:0"',
    );
    expect(doc.html).toContain('<span>text</span><a href="wikistow-copy:1"');
    expect(doc.html).toContain('<span>mermaid</span><a href="wikistow-copy:2"');
    expect(copyLink('wikistow-copy:1', doc.codes)).toEqual({ at: 1, code: 'plain' });
    expect(copyLink('wikistow-copy:9', doc.codes)).toBeNull();
    expect(copyLink('wikistow-copy:x', doc.codes)).toBeNull();
    // The page's own `<pre>` with no code in it is left as written, as on the web.
    const raw = render('<pre>first<br>second</pre>');
    expect(raw.codes).toEqual([]);
    expect(raw.html).not.toContain('class="copy"');
    for (const own of ['wikistow-search:a', 'wikistow-copy:0']) expect(ownLink(own)).toBe(true);
  });
});

describe('finding your way around a page', () => {
  it('lists the page’s headings for its contents, but not the reader’s hidden ones', () => {
    const doc = render('# Beds\n\nText.\n\n## Peas *early*\n\nMore.[^1]\n\n[^1]: A note.');
    expect(doc.headings.map(({ text, level }) => [text, level])).toEqual([
      ['Beds', 1],
      ['Peas early', 2],
    ]);
    for (const { id } of doc.headings) expect(doc.html).toContain(`id="${id}"`);
  });

  it('lists a heading with code in it by all its text', () => {
    const doc = render('## Install `git` on Linux\n\n## Upgrade `git` on Windows');
    expect(doc.headings.map(({ text }) => text)).toEqual([
      'Install git on Linux',
      'Upgrade git on Windows',
    ]);
  });

  it('leaves out of the contents a heading with no text, as an image alone', () => {
    const doc = render(`# Beds\n\n## ![Apple](attachment:${PHOTO.id})`);
    expect(doc.headings.map(({ text }) => text)).toEqual(['Beds']);
  });

  it('lists a heading as the page shows it, its references’ values in', () => {
    const doc = render('---\nservings: 4\n---\n## Serves `=servings`');
    expect(doc.headings.map(({ text }) => text)).toEqual(['Serves 4']);
  });

  it('opens a restored draft as the draft, without a draft mark', () => {
    const doc = render('Body.');
    const part = doc.parts.find((each) => each.kind === 'linkedFrom');
    if (!part) throw new Error('no Linked from');
    const listed = doc.partHtml(part, {
      kind: 'linkedFrom',
      pages: [
        {
          pageId: 'page-plan',
          title: 'Plan',
          folders: [],
          draft: true,
          restored: true,
          unpublished: false,
        },
      ],
    });
    expect(listed).toContain('href="wikistow-page:space-1/page-plan?view=draft"');
    expect(listed).not.toContain('status-pill');
  });

  it('opens a draft that links here as the draft, and reads back the view a link asks for', () => {
    expect(pageLink('wikistow-page:space-1/page-plan?view=draft#x')).toEqual({
      spaceId: 'space-1',
      pageId: 'page-plan',
      heading: 'x',
      draft: true,
    });
    expect(pageLink('wikistow-page:space-1/page-plan?view=other')).toBeNull();
  });

  it('leaves Copy code out of Find on page', () => {
    const { html } = render('```js\nx\n```');
    expect(html).toMatch(/<a href="wikistow-copy:0"[^>]*data-find="skip"/);
  });

  it('marks what reads as its source in the page’s own text, as the web’s reader marks it', () => {
    const { html } = render(
      [
        'See [[Seed list|the seeds]], [[#Dates]] and `=servings` or `=[[Plan]].time`.',
        '',
        'Inline $x^2$ and `plugin:dice/roll 2d6` and plain `code`.',
        '',
        '$$',
        'a+b',
        '$$',
        '',
        '```wikistow-query',
        'from: Trips',
        '```',
        '',
        '```plugin:dice/table',
        'rows: 3',
        '```',
        '',
        '```js',
        'const x = 1;',
        '```',
      ].join('\n'),
    );
    const body = article(html);
    // Each mark's source, as the WebView reads the attribute back.
    const marked = [...body.matchAll(/data-quote-source="([^"]*)"( data-quote-block)?/g)].map(
      ([, source, block]) =>
        `${(source ?? '').replaceAll('&#x60;', '`')}${block ? ' (block)' : ''}`,
    );
    expect(marked).toEqual([
      '[[Seed list|the seeds]]',
      '[[#Dates]]',
      '`=servings`',
      '`=[[Plan]].time`',
      '$x^2$',
      '`plugin:dice/roll 2d6`',
      '$$\na+b\n$$ (block)',
      '```wikistow-query\nfrom: Trips\n``` (block)',
      '```plugin:dice/table\nrows: 3\n``` (block)',
    ]);
    // Plain code reads as its text.
    expect(body).toContain('plain <code>code</code>');
  });

  it('reads a hard break as the web’s reader does, with no space after it', () => {
    const body = article(render('One  \nTwo').html);
    expect(body).toContain('One<br>Two');
  });

  it('leaves a linked file’s name, which only the phone shows, out of the page’s own text', () => {
    const body = article(render(`[the notes](attachment:${NOTES.id})`).html);
    expect(body).toContain('the notes<span data-quote-skip=""> (notes.pdf)</span>');
  });

  it('reads an image that isn’t loaded as nothing in the page’s own text, as the web’s reader does', () => {
    const body = article(render('Before ![a map](https://example.com/map.png) after').html);
    expect(body).toContain('<span class="not-loaded" data-quote-source="">');
  });

  it('marks what a running plugin may draw, by IDs this read alone makes (#1270)', () => {
    const page = read(
      [
        'A `plugin:dice/roll 2d6` and plain `code`.',
        '',
        '```plugin:dice/table',
        'rows: 3',
        '```',
        '',
        '```chart',
        'a: 1',
        '```',
        '',
        '```',
        'no language',
        '```',
      ].join('\n'),
    );
    const { html, plugins } = pageDocument(page, input(page), lib);
    expect(plugins.spans).toEqual([{ id: `${page.mark}-plugin-i0`, code: 'plugin:dice/roll 2d6' }]);
    // Any language may be a plugin's bare one (`fences`); a block with none can't.
    expect(plugins.blocks).toEqual([
      { id: `${page.mark}-plugin-b0`, language: 'plugin:dice/table', source: 'rows: 3' },
      { id: `${page.mark}-plugin-b1`, language: 'chart', source: 'a: 1' },
    ]);
    for (const { id } of [...plugins.spans, ...plugins.blocks])
      expect(html).toContain(`id="${id}"`);
    // Still read as their source, run or not.
    expect(html).toContain('data-quote-source="&#x60;plugin:dice/roll 2d6&#x60;"');
  });

  it('runs no script of its own, but a plugin frame’s bootstrap by its hash (#1270)', async () => {
    const page = read('Body.');
    const { html } = pageDocument(page, input(page), lib);
    expect(html).toContain(`content="${READER_POLICY}"`);
    expect(READER_POLICY).toContain(`script-src '${FRAME_BOOT_HASH}' blob:`);
    // The hash is the bootstrap's, as the editor build makes it.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(FRAME_BOOT));
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    expect(FRAME_BOOT_HASH).toBe(`sha256-${hash}`);
  });

  it('names the read it was made from, which the script says with each message', () => {
    const page = read('Body.');
    const { html } = pageDocument(page, input(page), lib);
    expect(html).toContain(`<meta name="wikistow-read" content="${page.mark}">`);
  });

  it('lists the pages linking here below the page, once the index has them', () => {
    const doc = render('Body.');
    const part = doc.parts.find((each) => each.kind === 'linkedFrom');
    if (!part) throw new Error('no Linked from');
    expect(doc.html).toContain(`<article class="page-body" data-quote-root>`);
    expect(doc.html.indexOf(`id="${part.id}"`)).toBeGreaterThan(doc.html.indexOf('</article>'));
    expect(doc.partHtml(part, { kind: 'linkedFrom', pages: [] })).toBe('');
    const listed = doc.partHtml(part, {
      kind: 'linkedFrom',
      pages: [
        {
          pageId: 'page-plan',
          title: 'Plan',
          folders: ['Trips', null],
          draft: true,
          unpublished: false,
        },
        { pageId: 'page-seeds', title: '', folders: [], draft: false, unpublished: true },
      ],
    });
    expect(listed).toContain('<h2>Linked from</h2>');
    expect(listed).toContain(
      '<li><a href="wikistow-page:space-1/page-plan?view=draft" class="page"><bdi>Plan</bdi></a> <span class="status-pill">Draft</span> <span class="folders"><bdi>Trips</bdi> / <bdi>Unreadable folder</bdi></span></li>',
    );
    expect(listed).toContain(
      'class="page"><bdi>Untitled</bdi></a> <span class="status-pill">Unpublished</span></li>',
    );
  });

  it('leaves the properties out of Find on page, as the web does', () => {
    const { html } = render('---\nstatus: draft\n---\nBody.');
    expect(html).toMatch(/<details class="properties"[^>]* data-find="skip"/);
  });
});
