// A page as the phone reads it: its Markdown rendered by the reader's own
// rules (`@wikistow/client/reader`), the pipeline the server's public pages
// use (`packages/server/src/public-links/render.ts`), as a document for a
// WebView whose policy runs none of its script. Links to other pages,
// images and attachments are worked out here; the screen supplies what it
// found of each. What needs more (diagrams, query tables, other pages'
// values) stands in its place as a part, filled in by the reader's own
// script once the screen has it (`Part`). Kept apart from the screen, so
// it runs in Node's tests.

import type {
  Banner,
  OtherPage,
  PropertyData,
  PropertyScalar,
  PropertyValue,
  Wikilink,
} from '@wikistow/client';
import type { QueryLibrary, QueryShown } from './page-query';
import { COVER_STYLE, coverHtml, type CoverWords } from './cover';
import { valueHtml, type ValueScope } from './reader-values';
import { tokensCss, type Palette } from './palettes';
import { FONT_FACES, FONT_STACK } from './reader-fonts';
import type { StatePill } from './state-pills';

/** The reader's calls this needs, from the client library and `hast-util-to-html`. */
export interface ReaderLibrary extends QueryLibrary {
  splitFrontmatter: typeof import('@wikistow/client').splitFrontmatter;
  propertyData: typeof import('@wikistow/client').propertyData;
  readBody: typeof import('@wikistow/client/reader').readBody;
  highlightCode: typeof import('@wikistow/client/reader').highlightCode;
  renderMath: typeof import('@wikistow/client/reader/math').renderMath;
  bodyHtml: typeof import('@wikistow/client/reader').bodyHtml;
  embedHtml: typeof import('@wikistow/client/reader').embedHtml;
  attachmentOf: typeof import('@wikistow/client/reader').attachmentOf;
  attachmentsShown: typeof import('@wikistow/client/reader').attachmentsShown;
  headingId: typeof import('@wikistow/client/reader').headingId;
  /** A version's banner, emoji and icon, each checked (`coverOf`), as the cover draws them (#1244). */
  coverOf: typeof import('@wikistow/client').coverOf;
  /** Each task's checkbox marked with where its item starts, which a tick names (`setTask`). */
  taskMarks: typeof import('@wikistow/client/reader').taskMarks;
  taskLabels: typeof import('@wikistow/client/reader').taskLabels;
  bodyStart: typeof import('@wikistow/client').bodyStart;
  /** How the web resolves a page's wikilinks: its link table first, then titles and folders. */
  resolveLinked: typeof import('@wikistow/client').resolveLinked;
  linkablePages: typeof import('@wikistow/client').linkablePages;
  linkTableOf: typeof import('@wikistow/client').linkTableOf;
  linkKey: typeof import('@wikistow/client').linkKey;
  withHeading: typeof import('@wikistow/client/markdown').withHeading;
  toHtml: typeof import('hast-util-to-html').toHtml;
  /** What a page's references (`` `=key` ``) name, and the values they show. */
  parsePropertyReference: typeof import('@wikistow/client').parsePropertyReference;
  findProperty: typeof import('@wikistow/client').findProperty;
  parseWikilink: typeof import('@wikistow/client').parseWikilink;
  propertyText: typeof import('@wikistow/client').propertyText;
  formatPropertyDate: typeof import('@wikistow/client').formatPropertyDate;
  queryDateText: typeof import('@wikistow/client').queryDateText;
  propertyLabel: typeof import('@wikistow/client').propertyLabel;
  /** The code blocks the reader draws, by their language: a query table, a diagram. */
  QUERY_LANGUAGE: typeof import('@wikistow/client').QUERY_LANGUAGE;
  DIAGRAM_LANGUAGE: typeof import('@wikistow/client').DIAGRAM_LANGUAGE;
  /** A page's Properties box (`readProperties`), its tags (`tagProperties`), and a tag's search (`searchFilter`). */
  readProperties: typeof import('@wikistow/client').readProperties;
  tagProperties: typeof import('@wikistow/client').tagProperties;
  searchFilter: typeof import('@wikistow/client').searchFilter;
  /** The mark a placeholder span carries, which sanitizing keeps (`data-syntax`). */
  SYNTAX: typeof import('@wikistow/client/reader').SYNTAX;
  /** Other pages' values, as the index holds them (`otherPages`), and whether a body names any. */
  otherPages: typeof import('@wikistow/client').otherPages;
  mayReferOtherPages: typeof import('@wikistow/client').mayReferOtherPages;
  /** How a part drawn from outside the version reads in the page's own text, for comments' passages. */
  ownSource: typeof import('@wikistow/client').ownSource;
  /** What a plugin claims, which reads as its source, run or not. */
  claimedBlock: typeof import('@wikistow/client/reader').claimedBlock;
  claimedInline: typeof import('@wikistow/client/reader').claimedInline;
  /** The pages of link-table entries, and of query rows' links, a move may have taken elsewhere (#1316). */
  linksAway: typeof import('@wikistow/client').linksAway;
  rowLinksAway: typeof import('@wikistow/client').rowLinksAway;
  /** A comment's text read, its wikilinks resolved among the pages the viewer can open (#1339). */
  commentTree: typeof import('@wikistow/client/reader').commentTree;
}

// The tree's types, as the library's own calls take them.
type HastRoot = ReturnType<ReaderLibrary['bodyHtml']>;
type Element = Parameters<ReaderLibrary['attachmentOf']>[0];
type ElementContent = Element['children'][number];
type WikilinkNode = Parameters<Parameters<ReaderLibrary['bodyHtml']>[1]>[0];
type Tree = Parameters<ReaderLibrary['linkablePages']>[0];

/** An attachment as the page lists it. */
export type Listed = { id: string; name: string; mediaType: string };

/**
 * The scheme a link to another page goes out as:
 * `wikistow-page:<spaceId>/<pageId>`, with `#heading`.
 */
export const PAGE_SCHEME = 'wikistow-page:';

/**
 * The scheme a link that opens in the browser goes out as: `wikistow-out:<n>`,
 * the n-th of the document's `outside` addresses. Never a network address,
 * so a WebView that loads it on its own, as Android's does when the app is
 * slow to answer, fetches nothing.
 */
export const OUT_SCHEME = 'wikistow-out:';

/** The scheme a tag's search goes out as: `wikistow-search:<query>`, the query URI-encoded. */
export const SEARCH_SCHEME = 'wikistow-search:';

/** The scheme a code block's Copy goes out as: `wikistow-copy:<n>`, the n-th of the document's `codes`. */
export const COPY_SCHEME = 'wikistow-copy:';

/** The scheme a link to one of the page's files goes out as: `wikistow-file:<attachment ID>`. */
export const FILE_SCHEME = 'wikistow-file:';

/**
 * The scheme a note under the title goes out as, that readers can't see the
 * page (#1502): `wikistow-note:<n>`, the n-th of the document's `state` pills.
 */
export const NOTE_SCHEME = 'wikistow-note:';

/** Whether `url` is one of the reader's own links, which only the app opens. */
export const ownLink = (url: string): boolean =>
  [PAGE_SCHEME, OUT_SCHEME, SEARCH_SCHEME, COPY_SCHEME, FILE_SCHEME, NOTE_SCHEME].some((scheme) =>
    url.startsWith(scheme),
  );

/** The state pill a note's link in the document names (`NOTE_SCHEME`), if it names one. */
export function noteLink(url: string, state: readonly StatePill[]): StatePill | null {
  if (!url.startsWith(NOTE_SCHEME)) return null;
  const at = url.slice(NOTE_SCHEME.length);
  if (!/^\d{1,3}$/.test(at)) return null;
  const pill = state[Number(at)];
  return pill?.kind === 'note' && pill.hint !== null ? pill : null;
}

/** The search a tag's link in the document opens, if it is one. */
export function searchLink(url: string): string | null {
  if (!url.startsWith(SEARCH_SCHEME)) return null;
  try {
    const query = decodeURIComponent(url.slice(SEARCH_SCHEME.length));
    return query === '' ? null : query;
  } catch {
    return null;
  }
}

/** The attachment a file's link in the document names, if it names one. */
export function fileLink(url: string): string | null {
  if (!url.startsWith(FILE_SCHEME)) return null;
  const id = url.slice(FILE_SCHEME.length);
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

/** A file's name as the phone can write it: no folders, nothing hidden, not too long. */
export function fileName(name: string): string {
  const chars = Array.from(whole(name), (char) =>
    char.charCodeAt(0) < 0x20 || '/\\:*?"<>|'.includes(char) ? '_' : char,
  );
  // At most 120 bytes as UTF-8, under every system's 255, its end (the
  // extension) kept; then trimmed, with no dot to start it.
  const encoder = new TextEncoder();
  let bytes = 0;
  let from = chars.length;
  while (from > 0) {
    const size = encoder.encode(chars[from - 1]).length;
    if (bytes + size > 120) break;
    bytes += size;
    from -= 1;
  }
  const kept = chars.slice(from).join('').trim().replace(/^\.+/, '_');
  return kept === '' || kept === '_' ? 'file' : kept;
}

/** Whether `text` is whole text: no lone surrogate, which `encodeURIComponent` refuses. */
export function wellFormed(text: string): boolean {
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(at + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      at += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** `text` with each lone surrogate a replacement character, as text is written out. */
export function whole(text: string): string {
  if (wellFormed(text)) return text;
  let out = '';
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    const next = text.charCodeAt(at + 1);
    if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      out += text.slice(at, at + 2);
      at += 1;
    } else if (unit >= 0xd800 && unit <= 0xdfff) {
      out += '�';
    } else {
      out += text.charAt(at);
    }
  }
  return out;
}

/** The code a Copy link in the document copies, by its place in `codes`, if it is one. */
export function copyLink(
  url: string,
  codes: readonly string[],
): { at: number; code: string } | null {
  if (!url.startsWith(COPY_SCHEME)) return null;
  const at = url.slice(COPY_SCHEME.length);
  const code = /^\d+$/.test(at) ? codes[Number(at)] : undefined;
  return code === undefined ? null : { at: Number(at), code };
}

/** Image types a WebView shows from a `data:` address. */
export const SHOWN_IMAGES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  // As an image only: in an `<img>`, an SVG's scripts never run, as on the web.
  'image/svg+xml',
]);

/** A page's body read once, before what it shows is fetched. */
export type ReadPage = {
  tree: HastRoot;
  /**
   * Its frontmatter as the Properties box shows it: its properties, or its
   * text and why it doesn't read as them; null for no block, or one with none.
   */
  box:
    | { kind: 'rows'; properties: PropertyData[] }
    | { kind: 'text'; text: string; reason: string }
    | null;
  /** Its properties, which its references show (`` `=key` ``); none for a block that doesn't read. */
  data: PropertyData[];
  /**
   * Its references to values (`` `=key` ``, `` `=[[Page]].key` ``): the body
   * holds the n-th as a span marked `<mark>-r<n>`, which sanitizing keeps
   * and nothing written in the page can make.
   */
  references: { source: string; name: string; page?: Wikilink | undefined }[];
  /**
   * The attachments it shows as images the phone can draw, by ID, with how
   * many times each is shown: each use is a copy in the document. Only
   * images it shows, not files it links to.
   */
  images: Map<string, number>;
  /**
   * Its wikilinks to other pages, with the heading each names: the body
   * links to the n-th as `#<mark>-<n>`, a mark chosen for this read alone,
   * which sanitizing keeps and nothing written in the page can make.
   */
  wikilinks: { link: WikilinkNode; hash: string }[];
  /**
   * What reads as its source in the page's own text (section 5.9), which a
   * comment's passage takes in its place: its wikilinks as written, and
   * the code plugins claim. The body holds the n-th in a span marked
   * `<mark>-q<n>`, which `pageDocument` marks with its source
   * (`data-quote-source`), as the web's reader marks it.
   */
  sources: string[];
  /** The inline code plugins claim (`plugin:<id>/<type> …`), as written, by its place in `sources`. */
  claimed: ReadonlyMap<number, string>;
  mark: string;
};

/**
 * Marks a part read as its source in the page's own text, for comments:
 * `data-quote-source`, the web's `QUOTE_SOURCE`, as a property of the tree.
 */
export const QUOTE_SOURCE = 'dataQuoteSource';
/** Marks such a part that stands as a block of its own: `data-quote-block` (`QUOTE_BLOCK`). */
export const QUOTE_BLOCK = 'dataQuoteBlock';

/** How many rows the Properties box shows before **Show N more**, as the web's (`SHOWN_ROWS`). */
const SHOWN_ROWS = 6;

/** A mark no page can hold: random, for one read. */
function newMark(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `wl${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const text = (value: string): ElementContent => ({ type: 'text', value });
const element = (
  tagName: string,
  properties: Element['properties'],
  children: ElementContent[],
): Element => ({ type: 'element', tagName, properties, children });

/**
 * What a Properties box shows of a frontmatter block: the text between its
 * delimiters, as the web's (`propertiesText`, `packages/ui/src/page/properties.ts`).
 */
function propertiesText(block: string): string {
  const open = /^---\r?\n/.exec(block)?.[0] ?? '';
  const rest = block.slice(open.length);
  const lastLine = rest.replace(/\n$/, '').lastIndexOf('\n') + 1;
  return rest.slice(0, lastLine).replace(/\r?\n$/, '');
}

/**
 * Read `markdown` as the reader does: its frontmatter as properties, and its
 * body as sanitized HTML, with code highlighted and math as MathML. A
 * wikilink to another page goes out marked (`wikilinks`), for
 * `pageDocument` to resolve; an embed of an attachment as the attachment.
 */
export function readPage(
  markdown: string,
  attachments: readonly Listed[],
  lib: ReaderLibrary,
): ReadPage {
  const { frontmatter, body } = lib.splitFrontmatter(markdown);
  const data = lib.propertyData(frontmatter);
  const block = frontmatter === null ? null : lib.readProperties(frontmatter);
  const box: ReadPage['box'] =
    frontmatter === null || !block
      ? null
      : block.ok
        ? data.length === 0
          ? null
          : { kind: 'rows', properties: data }
        : { kind: 'text', text: propertiesText(frontmatter), reason: block.reason };
  const mark = newMark();
  const wikilinks: ReadPage['wikilinks'] = [];
  const sources: string[] = [];
  // Held in a span that reads as `source` in the page's own text.
  const asSource = (source: string, children: ElementContent[]): Element => {
    sources.push(source);
    return element('span', { [lib.SYNTAX]: `${mark}-q${sources.length - 1}` }, children);
  };
  const linked = (link: WikilinkNode): ElementContent | undefined => {
    if (link.unsupported) return text(link.source);
    if (link.embed) return lib.embedHtml(link, attachments);
    const hash = link.heading ? `#${lib.headingId(link.heading)}` : '';
    if (link.target === '') return element('a', { href: hash || '#' }, [text(link.value)]);
    wikilinks.push({ link, hash });
    return element('a', { href: `#${mark}-${wikilinks.length - 1}` }, [text(link.value)]);
  };
  // As written, in the page's own text, as the web's reader reads a wikilink.
  const wikilink = (link: WikilinkNode): ElementContent | undefined => {
    const shown = linked(link);
    return shown && asSource(link.source, [shown]);
  };
  const read = lib.readBody(body);
  // Inline code that is a reference, marked for `pageDocument` to draw as
  // its value, as the web's reader draws `PropertyReferenceView`. Without
  // recursion: a page can nest deeper than the stack.
  const references: ReadPage['references'] = [];
  const claimed = new Map<number, string>();
  const marking: unknown[] = [read];
  for (let node = marking.pop(); node; node = marking.pop()) {
    const each = node as { type?: string; value?: string; data?: object; children?: unknown[] };
    if (each.type === 'inlineCode' && typeof each.value === 'string') {
      const reference = lib.parsePropertyReference(each.value);
      if (reference) {
        references.push({ source: each.value, name: reference.name, page: reference.page });
        each.data = {
          ...each.data,
          hName: 'span',
          hProperties: { [lib.SYNTAX]: `${mark}-r${references.length - 1}` },
          hChildren: [text(each.value)],
        };
      } else if (lib.claimedInline(each.value)) {
        // Code a plugin claims reads as its source, as the web's reader reads it.
        claimed.set(sources.length, each.value);
        const held = asSource(lib.ownSource.inlineCode(each.value), [
          element('code', {}, [text(each.value.replace(/\r?\n|\r/g, ' '))]),
        ]);
        each.data = {
          ...each.data,
          hName: 'span',
          hProperties: held.properties,
          hChildren: held.children,
        };
      }
    }
    if (each.children) marking.push(...[...each.children].reverse());
  }
  // Each task's box marked with where its item starts in the whole text, as the web's reader marks it.
  const marks = lib.taskMarks(lib.bodyStart(markdown), lib.taskLabels(read));
  const tree = lib.bodyHtml(lib.renderMath(lib.highlightCode(read)), wikilink, marks);
  const listed = new Map(attachments.map((a) => [a.id, a]));
  // In the document's order, so a budget fetches the first ones: without
  // recursion, children pushed last to first.
  const images = new Map<string, number>();
  const stack: unknown[] = [tree];
  for (let node = stack.pop(); node; node = stack.pop()) {
    const each = node as { type?: string; tagName?: string; children?: unknown[] };
    if (each.type === 'element' && each.tagName === 'img') {
      const id = lib.attachmentOf(node as Element);
      if (id !== null && SHOWN_IMAGES.has(listed.get(id)?.mediaType ?? '')) {
        images.set(id, (images.get(id) ?? 0) + 1);
      }
    }
    if (each.children) stack.push(...[...each.children].reverse());
  }
  return { tree, box, data, references, images, wikilinks, sources, claimed, mark };
}

/**
 * Where a wikilink goes: the page, in its space when another, and its title
 * as the tree lists it now. `absent` for a link-table entry the tree doesn't
 * list: shown as unresolved text unless the screen finds the page moved
 * where this person can open it (`movedTo`), as the web does.
 */
export type Linked = {
  pageId: string;
  spaceId?: string;
  title: string | null;
  absent?: boolean;
} | null;

/**
 * The page each of `read`'s wikilinks opens, in order, or null: resolved as
 * the web resolves them (`resolveLinked`), the page's own link table first,
 * then by title and folders among the space's pages, as the tree lists them.
 * An entry of the table for a page the tree doesn't list, as one a move took
 * to another space, goes to that page: opening it follows the move.
 */
export function linkedPages(
  read: ReadPage,
  {
    tree,
    selfId,
    extensions,
  }: { tree: Tree | null; selfId: string; extensions: Record<string, unknown> },
  lib: ReaderLibrary,
): Linked[] {
  const table = lib.linkTableOf({ extensions: extensions as never });
  const entry = (each: ReadPage['wikilinks'][number]): Linked => {
    const pageId = table.get(lib.linkKey(each.link));
    return pageId ? { pageId, title: null, absent: true } : null;
  };
  // Until the tree is in, nothing can be told apart: every link is text.
  if (!tree) return read.wikilinks.map(() => null);
  const titles = new Map(tree.pages.map((page) => [page.id as string, page.title]));
  const found = lib.resolveLinked(
    read.wikilinks.map((each) => each.link),
    { pages: lib.linkablePages(tree), selfId, table },
  );
  return found.map((each, at) => {
    const pageId = each.status === 'resolved' ? each.targets[0] : undefined;
    if (pageId) return { pageId, title: titles.get(pageId) ?? null };
    // Its entry only when no page here has its title, as the web follows a
    // move: one it can't tell between (`ambiguous`) stays text.
    const link = read.wikilinks[at];
    return link && each.status === 'missing' ? entry(link) : null;
  });
}

/** A link to a page's address in the app, by its path. */
const PAGE_PATH = /^\/s\/([A-Za-z0-9_-]{1,64})\/p\/([A-Za-z0-9_-]{1,64})\/?$/;

/** A page link's address in the document (`PAGE_SCHEME`). */
export const pageHref = (spaceId: string, pageId: string, hash = '', draft = false) =>
  `${PAGE_SCHEME}${spaceId}/${pageId}${draft ? '?view=draft' : ''}${hash}`;

/** The page a link in the document names, if it names one: its space, page and heading. */
export function pageLink(
  url: string,
): { spaceId: string; pageId: string; heading: string | null; draft: boolean } | null {
  if (!url.startsWith(PAGE_SCHEME)) return null;
  const found = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})(\?view=draft)?(?:#(.*))?$/.exec(
    url.slice(PAGE_SCHEME.length),
  );
  if (!found?.[1] || !found[2]) return null;
  return { spaceId: found[1], pageId: found[2], heading: found[4] ?? null, draft: !!found[3] };
}

/** The address a `wikistow-out:` link in the document stands for, if it stands for one. */
export function outsideLink(url: string, outside: readonly string[]): string | null {
  if (!url.startsWith(OUT_SCHEME)) return null;
  const at = url.slice(OUT_SCHEME.length);
  return /^\d+$/.test(at) ? (outside[Number(at)] ?? null) : null;
}

/** What the document is drawn with. */
export type DocumentInput = {
  /** The page's space and its own ID: its address, which links are read against. */
  spaceId: string;
  pageId: string;
  /** The signed-in server, which addresses are read against: only its pages open in the app. */
  server: string;
  title: string;
  /** The page's own emoji, shown in its badge. */
  emoji: string | null;
  /**
   * The page's banner, and its image banner and image icon as `data:`
   * addresses where they were fetched (`coverImages`), as the cover shows them (#1244).
   */
  cover: {
    banner: Banner;
    bannerImage: string | null;
    iconImage: string | null;
    /** Its icon of the icon set, drawn as SVG markup, or null (`coverHtml`). */
    symbol?: string | null;
  };
  /**
   * The attachments the cover shows (`coverImages`), which the list of the
   * page's other files leaves out, as the web's Attachments panel does (#1363).
   */
  coverFiles?: readonly string[];
  /** The page each wikilink opens, in order (`linkedPages`). */
  linked: readonly Linked[];
  /** Each image fetched, by attachment ID, as a `data:` address. */
  images: ReadonlyMap<string, string>;
  attachments: readonly Listed[];
  /**
   * The space's pages, as the tree lists them (`linkablePages`), which a
   * page link in a value opens; null until the tree is in, when each is text.
   */
  pages: Parameters<ReaderLibrary['resolveLinked']>[1]['pages'] | null;
  /** The page's link table (`linkTableOf`), which its own values' page links read first. */
  table: ReadonlyMap<string, string>;
  /**
   * Where the pages of its table's entries went, by the old page ID, where
   * a move took them into another space this person can open (`movedTo`):
   * a value's page link with such an entry opens it there, as the web's
   * does (#1316). Its body's links take theirs through `linked`.
   */
  moved?: Moved | undefined;
  /** Whether the Properties box starts open (**Show properties**), rather than one line. */
  showProperties: boolean;
  /**
   * The pills under the title (`statePills`, #1502) as the page is first
   * drawn: the version shown's, and its notes, one with a hint opening as
   * `NOTE_SCHEME`. Changed after, they go in place (`stateScript`).
   */
  state?: readonly StatePill[];
  /** The palette the page is drawn in, the app's (#1263). */
  palette: Palette;
  /** A plugin theme's stylesheet over it, the app's (#1270), as it goes in the page (`themeStyle`). */
  theme?: string;
  /** The words it says, in the language shown. */
  words: {
    imageNotLoaded: string;
    properties: string;
    attachments: string;
    /** Each callout's label, as the web's reader says it. */
    alerts: Record<'note' | 'tip' | 'important' | 'warning' | 'caution', string>;
    untitled: string;
    parts: PartWords;
    /** What the badge says to a screen reader. */
    cover: CoverWords;
  };
};

/** The words the parts the page fills in say (`Part`), as the web's reader says them. */
export type PartWords = {
  /** A property with no value. */
  empty: string;
  /** What a reference to this page's value says it is: `{{key}}`, a property. */
  referenceHint: string;
  linkedFrom: string;
  draft: string;
  unpublished: string;
  unreadableFolder: string;
  /** The Properties box's line: `{{count}}` properties. */
  propertiesCount: string;
  propertiesAsText: string;
  /** Why the block shows as text: `{{reason}}`. */
  propertiesWhy: string;
  /** The rows past the first six: `{{count}}` more. */
  showMore: string;
  copyCode: string;
  diagramAlt: string;
  diagramDrawing: string;
  /** Why a diagram didn't draw: `{{reason}}`. */
  diagramFailedWhy: string;
  diagramFailed: string;
  showSource: string;
  queryPage: string;
  queryBuilding: string;
  queryNoIndex: string;
  queryNoFolders: string;
  queryNone: string;
  /** `{{count}}` pages listed. */
  queryTotal: string;
  /** The first `{{shown}}` of `{{count}}`. */
  queryFirst: string;
};

/**
 * A part of the document the page fills in once the app has worked it out
 * (`PageDocument.partHtml`): a diagram, drawn in the diagram frame; a query
 * table, from the search index; a reference to another page's value, from
 * the index too. Each stands in its element, `id`, until then, saying what
 * the web's reader says meanwhile.
 */
export type Part =
  /** `copy` is its code's place in the document's `codes`, which its Copy copies. */
  | { id: string; kind: 'diagram'; source: string; pre: Element; copy: number }
  | { id: string; kind: 'query'; source: string; pre: Element; copy: number }
  | {
      id: string;
      kind: 'reference';
      source: string;
      name: string;
      page: Wikilink;
      /** In a link's text, where a page link value is its text, as the link can't hold another. */
      inLink: boolean;
    }
  /** Below the page: the pages linking to it, from the index. */
  | { id: string; kind: 'linkedFrom' };

/** What a diagram is: still drawing, drawn as SVG, or why it couldn't be. */
export type DiagramState =
  | { kind: 'drawing' }
  | { kind: 'drawn'; svg: string }
  | { kind: 'failed'; why: string | null };

/** Where pages a move took into another space went, by their old page ID (`movedTo`). */
export type Moved = ReadonlyMap<string, { spaceId: string; pageId: string }>;

/** What each kind of part shows, as the app has worked it out. */
export type PartState =
  | { kind: 'diagram'; state: DiagramState }
  /** `moved`: where the pages its rows' values link to went, by each row's entry (`rowLinksAway`). */
  | { kind: 'query'; shown: QueryShown; moved?: Moved | undefined }
  /** The page the reference names; undefined while the index is built. */
  | { kind: 'reference'; other: OtherPage | undefined }
  /** The pages that link to this one (`PageIndex.linksTo`); none shows nothing, as on the web. */
  | { kind: 'linkedFrom'; pages: readonly LinkingPage[] };

/** A page that links to this one, as Linked from lists it. */
export type LinkingPage = {
  pageId: string;
  title: string;
  /** The folders it is in, by name, outermost first; null for one whose name doesn't open. */
  folders: readonly (string | null)[];
  /** A draft readers don't see, which opens as that draft, or a copy unpublished where it is. */
  draft: boolean;
  /** Only with `draft`: the publication restored, shown without a draft mark (#978). */
  restored?: boolean;
  unpublished: boolean;
};

/**
 * The document, and the addresses its `wikistow-out:` links stand for; the
 * parts it fills in, and each part's HTML as it is now, whose links go out
 * as the document's do, its `outside` growing with them.
 */
export type PageDocument = {
  html: string;
  outside: string[];
  /** The page's headings, in order, as its table of contents lists them. */
  headings: { id: string; text: string; level: number }[];
  /** Each code block's text, as written, which its Copy copies (`copyLink`). */
  codes: string[];
  parts: Part[];
  partHtml: (part: Part, state: PartState) => string;
  /**
   * What a running plugin may draw (#1270): each code block with a
   * language, and each span a plugin claims, by its element's ID, which
   * the reader's plugins draw beside (`reader-plugins.ts`).
   */
  plugins: PluginParts;
};

/** The code a plugin may draw in a page, by its elements' IDs (`PageDocument.plugins`). */
export type PluginParts = {
  blocks: { id: string; language: string; source: string }[];
  spans: { id: string; code: string }[];
};

/**
 * The hash of a plugin frame's one inline script (`FRAME_BOOT` in
 * `apps/mobile-editor/src/plugins/frames.ts`), which the reader's policy
 * runs, and nothing else inline: a test checks it against the script.
 */
export const FRAME_BOOT_HASH = 'sha256-ASN4JaasavfZjFa9xjE3hqUJ9P2uAHYVD+08sVplUlc=';

/**
 * The reader's policy: nothing loads, and no script of the page's runs. The
 * reader's own script is the app's, given outside it. A plugin's frame,
 * made by the reader's plugins, inherits it: its bootstrap runs by its hash,
 * and what that loads from `blob:` (#1270).
 */
export const READER_POLICY = [
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  `script-src '${FRAME_BOOT_HASH}' blob:`,
  'worker-src blob: data:',
  // A plugin's own fonts, inlined, as its frame's policy allows them.
  'font-src data:',
  "form-action 'none'",
  "frame-src 'none'",
].join('; ');

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

/**
 * The page as a whole document for the WebView: its title, its properties,
 * its body, and the attachments the body doesn't show or link to. Links to
 * other pages go out as `wikistow-page:` (`pageHref`), unresolved ones as
 * their text; addresses on another server, and every other web or mail
 * link, as `wikistow-out:` (`outsideLink`); images as the `data:`
 * addresses fetched, others as their name. Its policy lets it load
 * nothing but its own style and those images.
 */
export function pageDocument(
  read: ReadPage,
  input: DocumentInput,
  lib: ReaderLibrary,
): PageDocument {
  const listed = new Map(input.attachments.map((a) => [a.id, a]));
  const outside: string[] = [];
  // Each address once: a part drawn again links the same addresses.
  const out = (href: string) => {
    let at = outside.indexOf(href);
    if (at === -1) at = outside.push(href) - 1;
    return `${OUT_SCHEME}${at}`;
  };
  const named = new Set<string>(input.coverFiles);
  const { words } = input;
  const parts: Part[] = [];
  const plugins: PluginParts = { blocks: [], spans: [] };
  const partId = () => `${read.mark}-part-${parts.length}`;
  const codes: string[] = [];
  const headings: PageDocument['headings'] = [];

  /**
   * A code block under its language, `text` for none, and a Copy that
   * copies it as written, as the web's reader shows one (`WrittenCode`).
   * Its Copy has its own ID, which the page's script marks once copied.
   */
  const labelOf = (language: string, copy: number): Element =>
    element('div', { className: ['code-language'] }, [
      element('span', {}, [text(language)]),
      element(
        'a',
        // Not the page's text: Find on page leaves it out, as the web's button.
        {
          href: `${COPY_SCHEME}${copy}`,
          id: `${read.mark}-copy-${copy}`,
          className: ['copy'],
          dataFind: 'skip',
        },
        [text(words.parts.copyCode)],
      ),
    ]);
  const codeBlock = (pre: Element, language: string | null, copy: number): Element =>
    element('div', { className: ['code-block'] }, [labelOf(language ?? 'text', copy), pre]);

  // Where a value's links go: a page link resolved as a body's is, by the
  // table given (the page's own, or the row's), then by title among the
  // space's pages; a web address out, as the body's are.
  const valueScope = (
    selfId: string,
    table: ReadonlyMap<string, string>,
    moved: Moved | undefined,
  ): ValueScope => ({
    wikilink: (value) => {
      const link = lib.parseWikilink(value);
      if (!link) return { text: value };
      if (link.unsupported || link.embed || !input.pages) return { text: link.value };
      const [found] = lib.resolveLinked([link], { pages: input.pages, selfId, table });
      const pageId = found?.status === 'resolved' ? found.targets[0] : undefined;
      if (!pageId) {
        // A page a move took into another space, by its entry, when no page
        // here has the link's title, as the web's `wikilinkView` follows it.
        const away =
          found?.status === 'missing' ? moved?.get(table.get(lib.linkKey(link)) ?? '') : undefined;
        if (!away) return { text: link.value };
        const hash = link.heading ? `#${lib.headingId(link.heading)}` : '';
        return {
          href: pageHref(away.spaceId, away.pageId, hash),
          text: link.shown ?? lib.withHeading(link.target, link.heading),
        };
      }
      const title = input.pages.find((page) => page.id === pageId)?.title ?? link.target;
      const hash = link.heading ? `#${lib.headingId(link.heading)}` : '';
      return {
        href: pageHref(input.spaceId, pageId, hash),
        // A link to a heading of this page shows just the heading.
        text: link.shown ?? lib.withHeading(link.target && title, link.heading),
      };
    },
    out: (href) => {
      let url: URL;
      try {
        url = new URL(href);
      } catch {
        return null;
      }
      return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? out(url.href) : null;
    },
    words: { empty: words.parts.empty },
  });

  /**
   * A reference's value, as the web's `PropertyReferenceView` shows it:
   * the value, dotted underneath; a page link as a chip, or as its text in
   * a link's text; an empty one as a dash. One that shows no value shows as
   * written, the same whether the name is unknown or the page is missing,
   * unpublished or not this person's, so it never says which.
   */
  const referenceShown = (
    source: string,
    property: Readonly<PropertyData> | undefined,
    scope: ValueScope,
    inLink: boolean,
    /** The other page it is of, by its title; none for this page's own. */
    of?: string,
  ): ElementContent => {
    if (!property) return element('code', { className: ['reference-none'] }, [text(source)]);
    const said = lib.propertyText(property);
    const chip = property.type === 'wikilink' && !inLink;
    // Which property it is, and of which page, as the web's hint says (`referenceHint`).
    const hint =
      of === undefined
        ? filledIn(words.parts.referenceHint, { key: property.key })
        : `${property.key} · ${of}`;
    return element(
      'span',
      { className: ['reference'], 'aria-description': hint },
      chip
        ? (valueHtml(property, scope, lib) as ElementContent[])
        : said === ''
          ? [element('span', { className: ['empty'] }, [text('–')])]
          : [text(said)],
    );
  };
  const ownScope = valueScope(input.pageId, input.table, input.moved);
  // A tag's search, as `tag:` reads it (the web's `tagQuery`): none for an
  // item that isn't one, as nothing, a list, or no more than a `#`.
  const tagSearch = (item: PropertyValue): string | null => {
    if (item === null || Array.isArray(item)) return null;
    const query = lib.searchFilter('tag', String(item as PropertyScalar));
    // A tag that isn't whole text (a lone surrogate) is a pill, not a link.
    return query && wellFormed(query) ? `${SEARCH_SCHEME}${encodeURIComponent(query)}` : null;
  };
  // Another page's value: that page's link resolves by title, as its table isn't this one's.
  const otherScope = valueScope(input.pageId, new Map(), undefined);

  const image = (node: Element): ElementContent => {
    const alt = typeof node.properties['alt'] === 'string' ? node.properties['alt'] : '';
    const id = lib.attachmentOf(node);
    const file = id === null ? undefined : listed.get(id);
    if (id !== null) named.add(id);
    const shown = id === null ? undefined : input.images.get(id);
    if (!file || !shown) {
      // Nothing is fetched from anywhere else, as in the app.
      const name = alt || file?.name;
      // An image reads as nothing in the page's own text, loaded or not, as the web's does.
      return element('span', { className: ['not-loaded'], [QUOTE_SOURCE]: '' }, [
        text(name ? `${input.words.imageNotLoaded}: ${name}` : input.words.imageNotLoaded),
      ]);
    }
    const width = node.properties['width'];
    return element(
      'img',
      {
        src: shown,
        alt: alt || file.name,
        ...(typeof width === 'number' && { width }),
        // Which one a tap on it opens alone (`picture.ts`, #1527).
        dataPicture: file.id,
      },
      [],
    );
  };

  const link = (node: Element, inLink: boolean): ElementContent | ElementContent[] => {
    const href = node.properties['href'];
    const children = walk(node.children, true);
    // An anchor a link in the page goes to (`<a id>`): its place kept.
    const id = node.properties['id'];
    // An empty address is none, as the web's reader takes it.
    if ((typeof href !== 'string' || href === '') && typeof id === 'string') {
      return element('span', { id }, children);
    }
    if (typeof href !== 'string' || href === '' || inLink) return children;
    const marked = href.startsWith(`#${read.mark}-`)
      ? Number(href.slice(read.mark.length + 2))
      : Number.NaN;
    const wikilink = read.wikilinks[marked];
    if (wikilink) {
      const linked = input.linked[marked];
      if (!linked || linked.absent) return element('span', { className: ['unresolved'] }, children);
      // Unnamed, it says the page's title now, as the web says it after a rename.
      const said =
        (wikilink.link.shown ?? null) === null && linked.title
          ? [text(lib.withHeading(linked.title, wikilink.link.heading ?? null))]
          : children;
      return element(
        'a',
        {
          href: pageHref(linked.spaceId ?? input.spaceId, linked.pageId, wikilink.hash),
          className: ['page'],
        },
        said,
      );
    }
    const attachment = lib.attachmentOf(node);
    if (attachment !== null) {
      named.add(attachment);
      // The file's own name too, where the link says something else.
      const file = listed.get(attachment);
      const said = children.map((child) => (child.type === 'text' ? child.value : '')).join('');
      // Opened by the app, which decrypts it (`fileLink`); one the page doesn't list, its text.
      if (!file) return element('span', { className: ['file'] }, children);
      return element('a', { href: `${FILE_SCHEME}${file.id}`, className: ['file'] }, [
        ...children,
        // Not the page's own text: a comment's passage doesn't take it, as the web's has none.
        ...(said !== file.name
          ? [element('span', { dataQuoteSkip: '' }, [text(` (${file.name})`)])]
          : []),
      ]);
    }
    if (href.startsWith('#')) return { ...node, children };
    // Read against the page's own address, as the web app reads it there.
    let url: URL;
    try {
      url = new URL(href, `${input.server}/s/${input.spaceId}/p/${input.pageId}`);
    } catch {
      return children;
    }
    const server = new URL(input.server);
    // An address asking for more than the page (`?rev=`, `?view=`), which
    // the phone doesn't open: the browser shows what it asks for.
    const page =
      url.origin === server.origin && url.search === '' ? PAGE_PATH.exec(url.pathname) : null;
    if (page?.[1] && page[2]) {
      return element(
        'a',
        { href: pageHref(page[1], page[2], url.hash), className: ['page'] },
        children,
      );
    }
    if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return children;
    return element('a', { href: out(url.href) }, children);
  };

  const walk = (nodes: readonly ElementContent[], inLink: boolean): ElementContent[] =>
    nodes.flatMap((node, at): ElementContent | ElementContent[] => {
      // The line break the reader writes after a hard break (`<br>`), which
      // the web's reader holds as a text of its own and so reads as nothing:
      // drawn here into the next line's text, it would read as a space.
      const before = nodes[at - 1];
      if (
        node.type === 'text' &&
        node.value.startsWith('\n') &&
        before?.type === 'element' &&
        before.tagName === 'br'
      ) {
        const rest = node.value.slice(1);
        return rest === '' ? [] : { ...node, value: rest };
      }
      if (node.type !== 'element') return node;
      if (node.tagName === 'a') return link(node, inLink);
      if (node.tagName === 'img') return image(node);
      const marked = node.properties[lib.SYNTAX];
      if (
        node.tagName === 'span' &&
        typeof marked === 'string' &&
        marked.startsWith(`${read.mark}-q`)
      ) {
        const at = Number(marked.slice(read.mark.length + 2));
        const source = read.sources[at];
        const code = read.claimed.get(at);
        if (source !== undefined && code !== undefined) {
          // A plugin may draw it beside: marked, for the reader's plugins.
          const id = `${read.mark}-plugin-i${plugins.spans.length}`;
          plugins.spans.push({ id, code });
          return element('span', { id, [QUOTE_SOURCE]: source }, walk(node.children, inLink));
        }
        if (source !== undefined) {
          return element('span', { [QUOTE_SOURCE]: source }, walk(node.children, inLink));
        }
      }
      if (
        node.tagName === 'span' &&
        typeof marked === 'string' &&
        marked.startsWith(`${read.mark}-r`)
      ) {
        const reference = read.references[Number(marked.slice(read.mark.length + 2))];
        if (reference) {
          const { source, name, page } = reference;
          // Read as written in the page's own text, as the web's reader reads it.
          const own = { [QUOTE_SOURCE]: lib.ownSource.inlineCode(source) };
          if (!page) {
            return element('span', own, [
              referenceShown(source, lib.findProperty(read.data, name), ownScope, inLink),
            ]);
          }
          // Another page's, from the index: as readers see it while it's looked up.
          const id = partId();
          parts.push({ id, kind: 'reference', source, name, page, inLink });
          return element('span', own, [
            element('span', { id, className: ['part'] }, [
              element('code', { className: ['reference-none'] }, [text(source)]),
            ]),
          ]);
        }
      }
      // Math reads as its TeX, as Markdown writes it (`renderMath`'s element holds it).
      const math = mathOf(node);
      if (math) {
        const shown: Element = { ...node, children: walk(node.children, inLink) };
        return {
          ...shown,
          properties: {
            ...shown.properties,
            [QUOTE_SOURCE]: lib.ownSource.math(math.tex, math.display),
            ...(math.display && { [QUOTE_BLOCK]: '' }),
          },
        };
      }
      const language = node.tagName === 'pre' ? codeLanguage(node) : null;
      if (language === lib.QUERY_LANGUAGE || language === lib.DIAGRAM_LANGUAGE) {
        const id = partId();
        const source = textOf(node);
        const pre: Element = { ...node, children: walk(node.children, inLink) };
        const kind = language === lib.QUERY_LANGUAGE ? 'query' : 'diagram';
        const copy = codes.push(source) - 1;
        const part: Part = { id, kind, source, pre, copy };
        parts.push(part);
        // As the web's reader shows each while the app works it out, read as its fence.
        const own = { [QUOTE_SOURCE]: lib.ownSource.fence(language, source), [QUOTE_BLOCK]: '' };
        return element('div', { id, className: ['part'], ...own }, [
          kind === 'query'
            ? element('p', { className: ['status'] }, [text(words.parts.queryBuilding)])
            : element('div', { className: ['code-block'] }, [
                labelOf('mermaid', copy),
                element('p', { className: ['status'] }, [text(words.parts.diagramDrawing)]),
              ]),
        ]);
      }
      // A code block, not the page's own `<pre>` with no code in it, as the web's reader reads them.
      const hasCode = node.children.some(
        (child) => child.type === 'element' && child.tagName === 'code',
      );
      if (node.tagName === 'pre' && hasCode) {
        const written = textOf(node);
        const copy = codes.push(written) - 1;
        const block = codeBlock({ ...node, children: walk(node.children, inLink) }, language, copy);
        // Any language, a bare one too, may be a running plugin's (`fences`): marked, for the reader's plugins.
        const id = language === null ? null : `${read.mark}-plugin-b${plugins.blocks.length}`;
        if (id !== null && language !== null)
          plugins.blocks.push({ id, language, source: written });
        const marked = id === null ? {} : { id };
        // A block a plugin claims reads as its fence, whether its plugin runs or not.
        if (language !== null && lib.claimedBlock(language)) {
          const own = { [QUOTE_SOURCE]: lib.ownSource.fence(language, written), [QUOTE_BLOCK]: '' };
          return { ...block, properties: { ...block.properties, ...own, ...marked } };
        }
        return { ...block, properties: { ...block.properties, ...marked } };
      }
      const children = walk(node.children, inLink);
      // A heading with its ID, which the contents list; not the reader's hidden Footnotes one.
      const level = /^h([1-6])$/.exec(node.tagName)?.[1];
      const headingId = node.properties['id'];
      const names = node.properties['className'];
      if (
        level &&
        typeof headingId === 'string' &&
        !(Array.isArray(names) && names.map(String).includes('sr-only'))
      ) {
        // One with no text, as an image alone, isn't listed: it would be a blank row.
        const said = allText({ ...node, children }).trim();
        if (said !== '') headings.push({ id: headingId, text: said, level: Number(level) });
      }
      const alert = alertType(node);
      if (alert) {
        const title = element('p', { className: ['markdown-alert-title'] }, [
          text(input.words.alerts[alert]),
        ]);
        return { ...node, children: [title, ...children] };
      }
      if (node.tagName === 'table') {
        return element('div', { className: ['table-scroll'] }, [{ ...node, children }]);
      }
      return { ...node, children };
    });

  const body = read.tree.children.filter((node): node is ElementContent => node.type !== 'doctype');
  const html = lib.toHtml({ type: 'root', children: walk(body, false) });
  // Linked from, below the page, once the index has it (`linkedFromShown`).
  const linkedFrom: Part = { id: `${read.mark}-linked-from`, kind: 'linkedFrom' };
  parts.push(linkedFrom);
  // The page's other files, which its body neither shows nor links to.
  const others = input.attachments.filter((a) => !named.has(a.id));
  const files =
    others.length === 0
      ? ''
      : `<section class="attachments"><h2>${escape(input.words.attachments)}</h2><ul>${others
          .map(
            (a) =>
              `<li><a class="file" href="${FILE_SCHEME}${escape(a.id)}">${escape(a.name)}</a></li>`,
          )
          .join('')}</ul></section>`;
  // The band and its badge, then the title, as the web's published view
  // draws them; then the version's state, as a pill (#1502).
  const heading = `${coverHtml(input.cover, input.emoji, input.words.cover)}<h1 class="title">${escape(input.title)}</h1><p class="state" id="${STATE_ID}" data-find="skip">${statePillsHtml(input.state ?? [])}</p>`;
  /**
   * The Properties box, as the web's reader shows it (`PropertiesBox`):
   * one line, `Properties · N`, opening to a row for each, the first six
   * and then **Show N more**. Where **Show properties** is on, the panel of
   * rows alone, with no line above them to close it by, as the mockup has
   * it (#1508). Each value as its type shows it, each tag opening its
   * search. A block that doesn't read as properties shows as its text, and
   * why. Find on page leaves the properties out, as the web's does (#276).
   */
  const propertiesBox = (box: NonNullable<ReadPage['box']>): Element => {
    const panel = (line: string, attributes: Element['properties'], rows: ElementContent[]) =>
      input.showProperties
        ? element('section', attributes, rows)
        : element('details', attributes, [element('summary', {}, [text(line)]), ...rows]);
    if (box.kind === 'text') {
      const attributes = {
        className: ['properties'],
        dataFind: 'skip',
        // Open, with no line to say it, the section is named for a screen reader.
        ...(input.showProperties && { ariaLabel: words.parts.propertiesAsText }),
      };
      return panel(words.parts.propertiesAsText, attributes, [
        element('pre', {}, [text(box.text)]),
        element('p', { className: ['note'] }, [
          text(filledIn(words.parts.propertiesWhy, { reason: box.reason })),
        ]),
      ]);
    }
    const { properties } = box;
    const tags = new Set(lib.tagProperties(properties));
    const row = (property: PropertyData): Element =>
      element('div', { className: ['row'] }, [
        element('dt', {}, [text(lib.propertyLabel(property.key))]),
        element(
          'dd',
          {},
          valueHtml(
            property,
            { ...ownScope, tag: tags.has(property) ? tagSearch : undefined },
            lib,
          ) as ElementContent[],
        ),
      ]);
    const first = properties.slice(0, SHOWN_ROWS);
    const rest = properties.slice(SHOWN_ROWS);
    const shown = { className: ['properties'], ariaLabel: words.properties, dataFind: 'skip' };
    return panel(
      filledIn(words.parts.propertiesCount, { count: String(properties.length) }),
      shown,
      [
        element('dl', {}, first.map(row)),
        ...(rest.length === 0
          ? []
          : [
              element('details', { className: ['more'] }, [
                element('summary', {}, [
                  text(filledIn(words.parts.showMore, { count: String(rest.length) })),
                ]),
                element('dl', {}, rest.map(row)),
              ]),
            ]),
      ],
    );
  };

  /** A part as it is now: its HTML, for the page to put in its element. */
  const partHtml = (part: Part, state: PartState): string => {
    let shown: ElementContent[];
    if (part.kind === 'reference' && state.kind === 'reference') {
      const { other } = state;
      if (other === undefined) {
        shown = [element('code', { className: ['reference-none'] }, [text(part.source)])];
      } else {
        const property =
          other.kind === 'page' ? lib.findProperty(other.properties, part.name) : undefined;
        const of = other.kind === 'page' ? other.title : undefined;
        shown = [referenceShown(part.source, property, otherScope, part.inLink, of)];
      }
    } else if (part.kind === 'diagram' && state.kind === 'diagram') {
      shown = [diagramShown(part, state.state)];
    } else if (part.kind === 'linkedFrom' && state.kind === 'linkedFrom') {
      shown = linkedFromShown(state.pages);
    } else if (part.kind === 'query' && state.kind === 'query') {
      shown = queryShownHtml(part, state.shown, state.moved);
    } else {
      throw new Error(`A ${state.kind} for a ${part.kind}`);
    }
    return lib.toHtml({ type: 'root', children: shown });
  };

  /** A diagram, as the web's `DiagramBlock` shows it: drawn, with its source a tap away; or its source, and why not. */
  const diagramShown = (part: Part & { kind: 'diagram' }, state: DiagramState): Element => {
    const label = labelOf('mermaid', part.copy);
    const { pre } = part;
    if (state.kind === 'drawing') {
      return element('div', { className: ['code-block'] }, [
        label,
        element('p', { className: ['status'] }, [text(words.parts.diagramDrawing)]),
      ]);
    }
    if (state.kind === 'failed') {
      return element('div', { className: ['code-block'] }, [
        label,
        pre,
        element('p', { className: ['note'] }, [
          text(
            state.why
              ? filledIn(words.parts.diagramFailedWhy, { reason: state.why })
              : words.parts.diagramFailed,
          ),
        ]),
      ]);
    }
    return element('div', { className: ['code-block'] }, [
      label,
      element('div', { className: ['diagram'] }, [
        // As an image, where nothing in it runs.
        element(
          'img',
          {
            src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(whole(state.svg))}`,
            alt: words.parts.diagramAlt,
          },
          [],
        ),
      ]),
      element('details', {}, [element('summary', {}, [text(words.parts.showSource)]), pre]),
    ]);
  };

  /**
   * The pages linking here, as the web's `LinkedFrom` lists them: each by
   * its title, opening it, marked as a draft or unpublished copy as the web
   * marks them, with the folders it is in. Nothing when none does.
   */
  const linkedFromShown = (pages: readonly LinkingPage[]): ElementContent[] => {
    if (pages.length === 0) return [];
    const item = (page: LinkingPage): Element =>
      element('li', {}, [
        // A draft that links here opens as that draft, as the web's `LinkedFrom` does.
        element(
          'a',
          { href: pageHref(input.spaceId, page.pageId, '', page.draft), className: ['page'] },
          [element('bdi', {}, [text(page.title.trim() ? page.title : words.untitled)])],
        ),
        ...((page.draft && !page.restored) || page.unpublished
          ? [
              text(' '),
              element('span', { className: ['status-pill'] }, [
                text(page.draft && !page.restored ? words.parts.draft : words.parts.unpublished),
              ]),
            ]
          : []),
        ...(page.folders.length > 0
          ? [
              text(' '),
              element('span', { className: ['folders'] }, [
                ...page.folders.flatMap((name, at) => [
                  ...(at > 0 ? [text(' / ')] : []),
                  element('bdi', {}, [text(name ?? words.parts.unreadableFolder)]),
                ]),
              ]),
            ]
          : []),
      ]);
    return [
      element('section', { className: ['linked-from'], ariaLabel: words.parts.linkedFrom }, [
        element('h2', {}, [text(words.parts.linkedFrom)]),
        element('ul', {}, pages.map(item)),
      ]),
    ];
  };

  /** A query block, as the web's `QueryTable` shows it. */
  const queryShownHtml = (
    part: Part & { kind: 'query' },
    shown: QueryShown,
    moved: Moved | undefined,
  ): ElementContent[] => {
    const status = (said: string) => [element('p', { className: ['status'] }, [text(said)])];
    switch (shown.kind) {
      case 'failed':
        return [
          codeBlock(part.pre, lib.QUERY_LANGUAGE, part.copy),
          element('p', { className: ['note'] }, [text(shown.error)]),
        ];
      case 'building':
        return status(words.parts.queryBuilding);
      case 'noIndex':
        return status(words.parts.queryNoIndex);
      case 'noFolders':
        return status(words.parts.queryNoFolders);
      case 'table':
    }
    const { columns, rows, total } = shown;
    const head = element('tr', {}, [
      element('th', {}, [text(words.parts.queryPage)]),
      ...columns.map((column) => element('th', {}, [text(lib.propertyLabel(column))])),
    ]);
    const body = rows.map((row) => {
      // Each value's links are its own page's, as the index keeps them.
      const table = new Map(
        row.links.flatMap(({ key, pageId }) => (pageId === null ? [] : [[key, pageId] as const])),
      );
      const scope = valueScope(row.pageId, table, moved);
      return element('tr', {}, [
        element('td', {}, [
          element('a', { href: pageHref(input.spaceId, row.pageId), className: ['page'] }, [
            text(row.title.trim() ? row.title : words.untitled),
          ]),
        ]),
        ...row.values.map((value) =>
          element(
            'td',
            {},
            value ? (valueHtml(value, scope, lib, { queryDates: true }) as ElementContent[]) : [],
          ),
        ),
      ]);
    });
    const caption =
      total === 0
        ? words.parts.queryNone
        : rows.length < total
          ? filledIn(words.parts.queryFirst, { shown: String(rows.length), count: String(total) })
          : filledIn(words.parts.queryTotal, { count: String(total) });
    return [
      element('figure', { className: ['query-table'] }, [
        element('div', { className: ['table-scroll'] }, [
          element('table', {}, [element('thead', {}, [head]), element('tbody', {}, body)]),
        ]),
        element('figcaption', {}, [text(caption)]),
      ]),
    ];
  };

  const properties = read.box ? lib.toHtml(propertiesBox(read.box)) : '';
  return {
    parts,
    partHtml,
    codes,
    headings,
    plugins,
    html: `<!doctype html><html dir="auto" data-theme="${input.palette}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="wikistow-read" content="${read.mark}"><meta http-equiv="Content-Security-Policy" content="${READER_POLICY}"><style id="${TOKENS_ID}">${tokensCss(input.palette)}</style><style>${STYLE}${COVER_STYLE}</style><style id="${THEME_ID}">${input.theme ?? ''}</style></head><body>${heading}${properties}<article class="page-body" data-quote-root>${html}</article><div id="${linkedFrom.id}" class="part"></div>${files}</body></html>`,
    outside,
  };
}

/**
 * The TeX of math as `renderMath` draws it, a block (`div.math-display`)
 * or inline (`span.math-inline`): its MathML's `alttext`, or the code of
 * TeX KaTeX couldn't read.
 */
function mathOf(node: Element): { tex: string; display: boolean } | null {
  const names = node.properties['className'];
  const classes = Array.isArray(names) ? names.map(String) : [];
  const display =
    node.tagName === 'div' && classes.includes('math-display')
      ? true
      : node.tagName === 'span' && classes.includes('math-inline')
        ? false
        : null;
  if (display === null) return null;
  const [shown] = node.children;
  if (shown?.type !== 'element') return null;
  const alt = shown.properties['alttext'] ?? shown.properties['altText'];
  if (shown.tagName === 'math' && typeof alt === 'string') return { tex: alt, display };
  if (shown.tagName === 'code') return { tex: allText(shown), display };
  return null;
}

/** A code block's language, by its code's class (`language-…`), or null for none. */
function codeLanguage(pre: Element): string | null {
  const code = pre.children.find(
    (child): child is Element => child.type === 'element' && child.tagName === 'code',
  );
  const names = code?.properties['className'];
  const found = Array.isArray(names)
    ? names.map(String).find((name) => name.startsWith('language-'))
    : undefined;
  return found ? found.slice('language-'.length) : null;
}

/** All the text in `node`, its inline code included, as a heading reads. Without recursion. */
function allText(node: Element): string {
  let said = '';
  const stack: ElementContent[] = [...node.children].reverse();
  for (let each = stack.pop(); each; each = stack.pop()) {
    if (each.type === 'text') said += each.value;
    else if (each.type === 'element') stack.push(...[...each.children].reverse());
  }
  return said;
}

/**
 * A code block's text, as written: its code's, its highlighting aside, less
 * the line break the reader ends it with, as the web reads it (`textOf`).
 * Without recursion.
 */
function textOf(pre: Element): string {
  const code = pre.children.find(
    (child): child is Element => child.type === 'element' && child.tagName === 'code',
  );
  let said = '';
  const stack: ElementContent[] = [...(code ?? pre).children].reverse();
  for (let each = stack.pop(); each; each = stack.pop()) {
    if (each.type === 'text') said += each.value;
    else if (each.type === 'element') stack.push(...[...each.children].reverse());
  }
  return said.replace(/\n$/, '');
}

/** `said` with each `{{name}}` filled in, as the app's words are (`filled`). */
const filledIn = (said: string, values: Record<string, string>) =>
  said.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => values[name] ?? whole);

/** The callout a `div` is (`remarkAlerts`), by its class, or null, as the public pages read it. */
function alertType(node: Element): 'note' | 'tip' | 'important' | 'warning' | 'caution' | null {
  if (node.tagName !== 'div') return null;
  const names = node.properties['className'];
  const found = Array.isArray(names)
    ? names
        .map(String)
        .find((name) => name.startsWith('markdown-alert-'))
        ?.slice('markdown-alert-'.length)
    : undefined;
  return found === 'note' ||
    found === 'tip' ||
    found === 'important' ||
    found === 'warning' ||
    found === 'caution'
    ? found
    : null;
}

/** The reader page's palette, its own style, which a palette chosen later replaces in place. */
export const TOKENS_ID = 'wikistow-tokens';
/**
 * The reader page's plugin theme (#1270): its stylesheet, after the page's
 * own style, as the web loads one after the app's; replaced in place too.
 */
export const THEME_ID = 'wikistow-theme';

// The reader's look, as the web's page: the palette's tokens, by the web's
// names (`tokensCss`, from `src/theme.ts`), the web's face (`reader-fonts.ts`),
// and the shapes the reader's HTML has.
/** A check, as the published pill draws it: the outline icon set's (`check`). */
const CHECK =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

/** The ID of the pills' line under the title, which `stateScript` fills in place. */
export const STATE_ID = 'wikistow-state';

/**
 * The pills under the title (#1502): the version shown's, a publication's
 * green with a check and a draft's amber, outlined; and the notes, muted:
 * one with a hint is a link whose hint the app says, and which a screen
 * reader says with it.
 */
function statePillsHtml(state: readonly StatePill[]): string {
  return state
    .map((pill, at) =>
      pill.kind === 'note'
        ? pill.hint === null
          ? `<span class="state-pill note">${escape(pill.label)}</span>`
          : `<a class="state-pill note" href="${NOTE_SCHEME}${at}" aria-describedby="${STATE_ID}-${at}">${escape(pill.label)}<span id="${STATE_ID}-${at}" hidden>${escape(pill.hint)}</span></a>`
        : `<span class="state-pill ${pill.kind}">${pill.kind === 'published' ? CHECK : ''}${escape(pill.label)}</span>`,
    )
    .join('');
}

/**
 * The script that puts `state` in the pills' line of a page drawn already,
 * in place: the page isn't drawn afresh as its state changes, as when a
 * tick's Publish lands, so where it was read stays (#1502).
 */
export function stateScript(state: readonly StatePill[]): string {
  return `(function(p){if(p)p.innerHTML=${JSON.stringify(statePillsHtml(state))};})(document.getElementById(${JSON.stringify(STATE_ID)})); true;`;
}

const STYLE = `
${FONT_FACES}
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 4px 20px 40px; background: var(--background); color: var(--foreground);
  font: 17px/1.6 ${FONT_STACK}; overflow-wrap: anywhere; }
h1.title { font-size: 30px; line-height: 1.2; font-weight: 800; letter-spacing: -0.01em; margin: 16px 0 10px; }
p.state { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 18px; }
p.state:empty { display: none; }
.state-pill { display: inline-flex; align-items: center; gap: 4px; border: 1.5px solid currentColor; border-radius: 999px;
  padding: 2px 10px; font-size: 13px; font-weight: 600; line-height: 1.4; text-decoration: none; }
.state-pill.published { color: var(--status-published-foreground); }
.state-pill.draft { color: var(--status-draft-foreground); }
.state-pill.note { color: var(--muted-foreground); border-color: var(--line); }
h1, h2, h3, h4 { line-height: 1.3; margin: 1.4em 0 0.5em; }
h2 { font-size: 22px; } h3 { font-size: 19px; } h4 { font-size: 17px; }
p, ul, ol, blockquote, pre, table, dl { margin: 0 0 1em; }
a { color: var(--primary); text-decoration: underline; text-underline-offset: 2px; }
.unresolved { color: var(--muted-foreground); text-decoration: underline dotted; }
img { max-width: 100%; height: auto; border-radius: 8px; }
/* iOS gives a tap only to what looks pressable. */
img[data-picture], .diagram img { cursor: pointer; -webkit-tap-highlight-color: transparent; }
.not-loaded, .file { color: var(--muted-foreground); font-style: italic; }
a.file { color: var(--primary); font-style: normal; }
code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--border); padding: 0.1em 0.3em; border-radius: 4px; }
pre { background: var(--border); padding: 12px; border-radius: 8px; overflow-x: auto; }
pre code { background: none; padding: 0; }
blockquote { border-left: 3px solid var(--line); margin-left: 0; padding-left: 12px; color: var(--subtle-foreground); }
.table-scroll { overflow-x: auto; margin: 0 0 1em; }
table { border-collapse: collapse; }
/* As on the web, each column keeps room to read (min-w-24) and words break only when one
   alone is too wide, so a wide table scrolls in its box rather than squeezing to the screen. */
th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: start; min-width: 6rem; overflow-wrap: break-word; }
mark { background: var(--highlight); color: inherit; }
mark[data-color='red'] { background: var(--highlight-red); } mark[data-color='orange'] { background: var(--highlight-orange); }
mark[data-color='yellow'] { background: var(--highlight-yellow); } mark[data-color='green'] { background: var(--highlight-green); }
mark[data-color='blue'] { background: var(--highlight-blue); } mark[data-color='purple'] { background: var(--highlight-purple); }
span[data-color='red'] { color: var(--text-red); } span[data-color='orange'] { color: var(--text-orange); }
span[data-color='yellow'] { color: var(--text-yellow); } span[data-color='green'] { color: var(--text-green); }
span[data-color='blue'] { color: var(--text-blue); } span[data-color='purple'] { color: var(--text-purple); }
span[data-color] a { color: inherit; }
li > input[type=checkbox] { margin-inline-end: 6px; }
ul.contains-task-list { list-style: none; padding-inline-start: 1em; }
.markdown-alert { border-left: 3px solid var(--primary); padding: 4px 12px; margin: 0 0 1em; background: var(--primary-soft); border-radius: 4px; }
.markdown-alert-title { font-weight: 700; margin: 0.25em 0; }
.markdown-alert-warning, .markdown-alert-caution { border-left-color: var(--destructive); background: var(--highlight-red); }
.markdown-alert-tip { border-left-color: var(--status-published-foreground); background: var(--highlight-green); }
.properties { padding: 10px 14px; background: var(--border); border-radius: 14px; font-size: 15px; margin: 0 0 1.25em; }
details.properties > summary { font-weight: 700; color: var(--muted-foreground); padding: 2px 0; }
.properties dl { display: grid; gap: 4px; margin: 6px 0 0; }
.properties > dl:first-child { margin-top: 0; }
.properties .row { display: grid; grid-template-columns: 7.5rem minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 4px 0; }
.properties .row + .row { border-top: 1px solid var(--line); }
.properties dt { color: var(--subtle-foreground); font-weight: 600; font-size: 13px; overflow-wrap: anywhere; } .properties dd { margin: 0; min-width: 0; }
.properties pre { margin: 6px 0; white-space: pre-wrap; }
details.more > summary { color: var(--primary); font-size: 14px; padding: 6px 0 2px; }
a.pill.tag { text-decoration: none; }
.code-language { display: flex; align-items: center; gap: 8px; }
.code-language span { flex: 1; min-width: 0; }
a.copy { font: 13px ${FONT_STACK}; color: var(--primary); text-decoration: none; padding: 2px 4px; }
section.attachments { border-top: 1px solid var(--line); margin-top: 2em; }
math { font-size: 1.05em; }
.text { white-space: pre-wrap; }
::highlight(find-match) { background: var(--highlight); }
::highlight(find-current) { background: #f5a623; color: #000; }
section.linked-from { border-top: 1px solid var(--line); margin-top: 2em; font-size: 15px; }
section.linked-from h2 { font-size: 13px; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground); }
section.linked-from ul { list-style: none; padding: 0; display: grid; gap: 6px; }
section.linked-from a.page { font-weight: 600; text-decoration: none; }
.status-pill { border-radius: 999px; background: var(--highlight-purple); padding: 0 8px; font-size: 12px; font-weight: 700; }
.folders { color: var(--muted-foreground); font-size: 13px; }
.reference { text-decoration: underline dotted var(--primary); text-decoration-thickness: 1.5px; text-underline-offset: 4px; }
code.reference-none, .empty, .status, .note { color: var(--muted-foreground); }
.status, .note { font-size: 14px; }
.pills { display: inline-flex; flex-wrap: wrap; gap: 4px; vertical-align: middle; }
.pill { display: inline-block; border-radius: 999px; background: var(--highlight-blue); padding: 1px 8px; font-size: 13px; font-weight: 600; color: var(--foreground); text-decoration: none; }
.chip { border-radius: 6px; background: var(--primary-soft); padding: 1px 6px; font-weight: 700; color: var(--primary-ink); text-decoration: none; }
.chip.unresolved { background: none; padding: 0; font-weight: inherit; color: var(--muted-foreground); }
.code-block { background: var(--border); border-radius: 8px; margin: 0 0 1em; }
.code-block .code-language { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted-foreground); padding: 6px 8px 0 12px; }
.code-block pre { margin: 0; }
.code-block .status, .code-block .note { margin: 0; padding: 4px 12px 12px; }
.diagram { overflow-x: auto; padding: 4px 12px 12px; }
.diagram img { border-radius: 0; }
details summary { padding: 0 12px 10px; color: var(--primary); font-size: 14px; }
figure.query-table { margin: 0 0 1em; }
figure.query-table .table-scroll { margin: 0; }
figure.query-table figcaption { color: var(--muted-foreground); font-size: 13px; margin-top: 4px; }
.hljs-keyword, .hljs-built_in { color: var(--primary-ink); } .hljs-string { color: var(--status-published-foreground); }
/* Passages with open comment threads, underlined as read, as the web underlines them. */
::highlight(comment-passage) { text-decoration-line: underline; text-decoration-thickness: 2px; text-decoration-color: var(--primary); text-underline-offset: 3px; }
.hljs-comment { color: var(--muted-foreground); font-style: italic; } .hljs-number, .hljs-literal { color: var(--status-draft-foreground); }
`;

/**
 * A plugin's own page (`app.view`, #1270) as a document of its own, made as
 * the reader's are: its policy, the palette's tokens and the reader's look,
 * and a read mark only its own script knows, which every message it sends
 * carries. The plugins' script draws the view into `#plugin-view`.
 */
export function viewDocument(
  palette: Palette,
  padded = false,
  theme = '',
): { html: string; mark: string } {
  const mark = newMark();
  return {
    mark,
    html: `<!doctype html><html dir="auto" data-theme="${palette}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="wikistow-read" content="${mark}"><meta http-equiv="Content-Security-Policy" content="${READER_POLICY}"><style id="${TOKENS_ID}">${tokensCss(palette)}</style><style>${STYLE}body{margin:0;padding:0;overflow:hidden}${padded ? '#plugin-view{box-sizing:border-box;padding:0 16px}' : ''}</style><style id="${THEME_ID}">${theme}</style></head><body><div id="plugin-view"></div></body></html>`,
  };
}
