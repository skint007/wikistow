// A page as the phone reads it: its Markdown rendered by the reader's own
// rules (`@wikistow/client/reader`), the pipeline the server's public pages
// use (`packages/server/src/public-links/render.ts`), as a document for a
// WebView with no script. Links to other pages, images and attachments are
// worked out here; the screen supplies what it found of each. Kept apart
// from the screen, so it runs in Node's tests.

/** The reader's calls this needs, from the client library and `hast-util-to-html`. */
export interface ReaderLibrary {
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
  foldTitle: typeof import('@wikistow/client/links').foldTitle;
  toHtml: typeof import('hast-util-to-html').toHtml;
}

// The tree's types, as the library's own calls take them.
type HastRoot = ReturnType<ReaderLibrary['bodyHtml']>;
type Element = Parameters<ReaderLibrary['attachmentOf']>[0];
type ElementContent = Element['children'][number];
type WikilinkNode = Parameters<Parameters<ReaderLibrary['bodyHtml']>[1]>[0];

/** An attachment as the page lists it. */
export type Listed = { id: string; name: string; mediaType: string };

/**
 * The scheme a link to another page goes out as:
 * `wikistow-page:<spaceId>/<pageId>`, with `#heading`.
 */
export const PAGE_SCHEME = 'wikistow-page:';

/** Image types a WebView shows from a `data:` address. */
const SHOWN_IMAGES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
]);

/** A page's body read once, before what it shows is fetched. */
export type ReadPage = {
  tree: HastRoot;
  /** The properties its frontmatter holds, as text, in order. */
  properties: { key: string; value: string }[];
  /** The attachments it shows as images the phone can draw, by ID, each once. */
  images: string[];
  /**
   * Its wikilinks to other pages, each as the title it names, folded
   * (`foldTitle`), and the heading: the body links to the n-th as
   * `#<mark>-<n>`, a mark chosen for this read alone, which sanitizing
   * keeps and nothing written in the page can make.
   */
  wikilinks: { key: string; hash: string }[];
  mark: string;
};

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

/** A property's value as one line of text. */
function valueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(valueText).join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value as string);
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
  const properties = lib
    .propertyData(frontmatter)
    .map(({ key, value }) => ({ key, value: valueText(value) }));
  const mark = newMark();
  const wikilinks: ReadPage['wikilinks'] = [];
  const wikilink = (link: WikilinkNode): ElementContent | undefined => {
    if (link.unsupported) return text(link.source);
    if (link.embed) return lib.embedHtml(link, attachments);
    const hash = link.heading ? `#${lib.headingId(link.heading)}` : '';
    if (link.target === '') return element('a', { href: hash || '#' }, [text(link.value)]);
    wikilinks.push({ key: lib.foldTitle(link.target), hash });
    return element('a', { href: `#${mark}-${wikilinks.length - 1}` }, [text(link.value)]);
  };
  const tree = lib.bodyHtml(lib.renderMath(lib.highlightCode(lib.readBody(body))), wikilink);
  const listed = new Map(attachments.map((a) => [a.id, a]));
  const images = lib
    .attachmentsShown(tree)
    .filter((id) => SHOWN_IMAGES.has(listed.get(id)?.mediaType ?? ''));
  return { tree, properties, images, wikilinks, mark };
}

/** A link to a page's address in a WikiStow app, on any host, as the public pages read one. */
const PAGE_PATH = /^\/s\/([A-Za-z0-9_-]{1,64})\/p\/([A-Za-z0-9_-]{1,64})(?=$|\/)/;

/** The space and page an address names, if it is a page's address in the app. */
function pageOfAddress(href: string): { spaceId: string; pageId: string } | undefined {
  let url: URL;
  try {
    url = new URL(href, 'https://wikistow.invalid/');
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const found = PAGE_PATH.exec(url.pathname);
  return found?.[1] && found[2] ? { spaceId: found[1], pageId: found[2] } : undefined;
}

/** A page link's address in the document (`PAGE_SCHEME`). */
export const pageHref = (spaceId: string, pageId: string, hash = '') =>
  `${PAGE_SCHEME}${spaceId}/${pageId}${hash}`;

/** The page a link in the document names, if it names one: its space, page and heading. */
export function pageLink(
  url: string,
): { spaceId: string; pageId: string; heading: string | null } | null {
  if (!url.startsWith(PAGE_SCHEME)) return null;
  const found = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})(?:#(.*))?$/.exec(
    url.slice(PAGE_SCHEME.length),
  );
  if (!found?.[1] || !found[2]) return null;
  return { spaceId: found[1], pageId: found[2], heading: found[3] ?? null };
}

/** What the document is drawn with. */
export type DocumentInput = {
  /** The page's space, which its wikilinks name pages in. */
  spaceId: string;
  title: string;
  /** The page's own emoji, shown before its title. */
  emoji: string | null;
  /** The page a title names, folded (`foldTitle`), in the page's space; null for none. */
  pageOf: (key: string) => string | null;
  /** Each image fetched, by attachment ID, as a `data:` address. */
  images: ReadonlyMap<string, string>;
  attachments: readonly Listed[];
  /** The words it says, in the language shown. */
  words: { imageNotLoaded: string; properties: string };
  /** The document's direction, for a page written right to left. */
  dir?: 'ltr' | 'rtl';
};

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

/**
 * The page as a whole document for the WebView: its title, its properties
 * and its body, with links to other pages as `wikistow-page:` (`pageHref`)
 * (unresolved ones as their text), images as the `data:` addresses
 * fetched (others as their name), other attachments as their name, and
 * every other link left for the screen to open in the browser. Its
 * policy lets it load nothing but its own style and those images.
 */
export function pageDocument(read: ReadPage, input: DocumentInput, lib: ReaderLibrary): string {
  const listed = new Map(input.attachments.map((a) => [a.id, a]));

  const image = (node: Element): ElementContent => {
    const alt = typeof node.properties['alt'] === 'string' ? node.properties['alt'] : '';
    const id = lib.attachmentOf(node);
    const file = id === null ? undefined : listed.get(id);
    const shown = id === null ? undefined : input.images.get(id);
    if (!file || !shown) {
      // Nothing is fetched from anywhere else, as in the app.
      const name = alt || file?.name;
      return element('span', { className: ['not-loaded'] }, [
        text(name ? `${input.words.imageNotLoaded}: ${name}` : input.words.imageNotLoaded),
      ]);
    }
    const width = node.properties['width'];
    return element(
      'img',
      { src: shown, alt: alt || file.name, ...(typeof width === 'number' && { width }) },
      [],
    );
  };

  const link = (node: Element, inLink: boolean): ElementContent | ElementContent[] => {
    const href = node.properties['href'];
    const children = walk(node.children, true);
    if (typeof href !== 'string' || inLink) return children;
    const marked = href.startsWith(`#${read.mark}-`)
      ? read.wikilinks[Number(href.slice(read.mark.length + 2))]
      : undefined;
    if (marked) {
      const pageId = input.pageOf(marked.key);
      return pageId
        ? element(
            'a',
            { href: pageHref(input.spaceId, pageId, marked.hash), className: ['page'] },
            children,
          )
        : element('span', { className: ['unresolved'] }, children);
    }
    const attachment = lib.attachmentOf(node);
    if (attachment !== null) {
      return element('span', { className: ['file'] }, children);
    }
    const page = pageOfAddress(href);
    if (page)
      return element(
        'a',
        { href: pageHref(page.spaceId, page.pageId), className: ['page'] },
        children,
      );
    if (href.startsWith('#')) return { ...node, children };
    return {
      ...node,
      properties: { ...node.properties, rel: ['noopener', 'noreferrer'] },
      children,
    };
  };

  const walk = (nodes: readonly ElementContent[], inLink: boolean): ElementContent[] =>
    nodes.flatMap((node): ElementContent | ElementContent[] => {
      if (node.type !== 'element') return node;
      if (node.tagName === 'a') return link(node, inLink);
      if (node.tagName === 'img') return image(node);
      const children = walk(node.children, inLink);
      if (node.tagName === 'table') {
        return element('div', { className: ['table-scroll'] }, [{ ...node, children }]);
      }
      return { ...node, children };
    });

  const body = read.tree.children.filter((node): node is ElementContent => node.type !== 'doctype');
  const html = lib.toHtml({ type: 'root', children: walk(body, false) });
  const properties =
    read.properties.length === 0
      ? ''
      : `<dl class="properties" aria-label="${escape(input.words.properties)}">${read.properties
          .map((p) => `<dt>${escape(p.key)}</dt><dd>${escape(p.value)}</dd>`)
          .join('')}</dl>`;
  const heading = `<h1 class="title">${input.emoji ? `<span class="emoji">${escape(input.emoji)}</span> ` : ''}${escape(input.title)}</h1>`;
  return `<!doctype html><html dir="${input.dir ?? 'auto'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>${STYLE}</style></head><body>${heading}${properties}<article>${html}</article></body></html>`;
}

// The reader's look, as the web's page: the app's colours (`src/theme.ts`,
// from the web's light theme), and the shapes the reader's HTML has.
const STYLE = `
:root { color-scheme: light; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 4px 20px 40px; background: #f4f1ec; color: #2d2a26;
  font: 17px/1.6 -apple-system, system-ui, "Segoe UI", Roboto, sans-serif; overflow-wrap: anywhere; }
h1.title { font-size: 28px; line-height: 1.25; margin: 12px 0 16px; }
h1, h2, h3, h4 { line-height: 1.3; margin: 1.4em 0 0.5em; }
h2 { font-size: 22px; } h3 { font-size: 19px; } h4 { font-size: 17px; }
p, ul, ol, blockquote, pre, table, dl { margin: 0 0 1em; }
a { color: #c8461a; text-decoration: underline; text-underline-offset: 2px; }
a.page { text-decoration-style: solid; }
.unresolved { color: #71695f; text-decoration: underline dotted; }
img { max-width: 100%; height: auto; border-radius: 8px; }
.not-loaded, .file { color: #71695f; font-style: italic; }
code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; background: #ece6dc; padding: 0.1em 0.3em; border-radius: 4px; }
pre { background: #ece6dc; padding: 12px; border-radius: 8px; overflow-x: auto; }
pre code { background: none; padding: 0; }
blockquote { border-left: 3px solid #d9d1c4; margin-left: 0; padding-left: 12px; color: #5c544b; }
.table-scroll { overflow-x: auto; margin: 0 0 1em; }
table { border-collapse: collapse; }
th, td { border: 1px solid #d9d1c4; padding: 6px 10px; text-align: start; }
mark { background: #fde68a; }
li > input[type=checkbox] { margin-inline-end: 6px; }
ul.contains-task-list { list-style: none; padding-inline-start: 1em; }
.markdown-alert { border-left: 3px solid #c8461a; padding: 4px 12px; margin: 0 0 1em; background: #fff7ed; border-radius: 4px; }
dl.properties { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; padding: 12px; background: #fff; border: 1px solid #d9d1c4; border-radius: 12px; font-size: 15px; }
dl.properties dt { color: #71695f; font-weight: 600; } dl.properties dd { margin: 0; }
math { font-size: 1.05em; }
.hljs-keyword, .hljs-built_in { color: #9a3412; } .hljs-string { color: #3f6212; }
.hljs-comment { color: #71695f; font-style: italic; } .hljs-number, .hljs-literal { color: #1d4ed8; }
`;
