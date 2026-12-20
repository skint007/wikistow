// A comment's text as the phone draws it (#1339): the tree the web's
// `CommentText` reads (`commentTree` in `@wikistow/client/reader`, its
// wikilinks resolved among the pages the viewer can open), made into the
// few kinds of block and run `CommentText.tsx` draws natively. Nothing in
// a comment loads or runs: an image is its words, a task's box is drawn
// and never live, and a link goes only to a page in the app or, for
// http(s) and mailto, the browser. Kept apart from the screen, so it runs
// in Node's tests.

/** The mdast nodes this reads, as loosely as it needs them. */
type Node = {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  alt?: string | null;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  identifier?: string;
  label?: string | null;
  children?: Node[];
};

/** Where a link in a comment goes. */
export type CommentLink =
  | {
      kind: 'page';
      spaceId: string;
      pageId: string;
      /** The heading's ID in the page, as the reader's headings have it; null for its top. */
      heading: string | null;
    }
  | { kind: 'outside'; url: string };

export type CommentRun =
  | { kind: 'text'; text: string }
  | { kind: 'strong' | 'emphasis' | 'delete'; runs: CommentRun[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; to: CommentLink; runs: CommentRun[] }
  | { kind: 'break' }
  /** An image, drawn as its words, or the word for an image without any. */
  | { kind: 'image'; alt: string | null }
  /** A footnote's reference, by its number in the text. */
  | { kind: 'note'; n: number };

export type CommentBlock =
  | { kind: 'paragraph'; runs: CommentRun[] }
  | { kind: 'heading'; depth: number; runs: CommentRun[] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; blocks: CommentBlock[] }
  | {
      kind: 'list';
      ordered: boolean;
      start: number;
      items: { checked: boolean | null; blocks: CommentBlock[] }[];
    }
  | { kind: 'rule' }
  /** Rows of cells, the first row the header, whose cells are the `columns`; a row may have fewer. */
  | { kind: 'table'; columns: number; rows: CommentRun[][][] }
  /** The footnotes, in the order the text first refers to them, as the web's reader lists them. */
  | { kind: 'notes'; notes: { n: number; blocks: CommentBlock[] }[] };

// A page's address in the app, as the reader allows it (`PAGE_PATH` in `reader.ts`).
const ID = '[A-Za-z0-9_-]{1,64}';
const PAGE_PATH = new RegExp(`^/s/(${ID})/p/(${ID})/?$`);
const OUTSIDE = ['https:', 'http:', 'mailto:'];

/** The page a comment is on, whose address its relative links are read against. */
export type CommentPlace = { spaceId: string; pageId: string };

/**
 * Where `url` goes, read against the address of the page the comment is on
 * (`place`), as the web reads it there: a page of the signed-in `server`
 * opens in the app, as the address a resolved wikilink becomes
 * (`/s/<space>/p/<page>#<heading>`) and one written out in full, a lone
 * `#heading` being the page's own; http(s) and mailto open in the browser;
 * anything else, and an empty address, is no link, its words kept.
 */
export function commentLink(url: string, server: string, place: CommentPlace): CommentLink | null {
  if (url.trim() === '') return null;
  let at: URL;
  let home: URL;
  try {
    home = new URL(server);
    at = new URL(
      url,
      `${home.origin}/s/${encodeURIComponent(place.spaceId)}/p/${encodeURIComponent(place.pageId)}`,
    );
  } catch {
    return null;
  }
  // An address asking for more than the page (`?rev=`, `?view=`): the browser shows it, as the reader does.
  const page = at.origin === home.origin && at.search === '' ? PAGE_PATH.exec(at.pathname) : null;
  if (page?.[1] && page[2]) {
    let heading: string | null = at.hash.slice(1) || null;
    if (heading !== null) {
      try {
        heading = decodeURIComponent(heading);
      } catch {
        // As written.
      }
    }
    return { kind: 'page', spaceId: page[1], pageId: page[2], heading };
  }
  return OUTSIDE.includes(at.protocol) ? { kind: 'outside', url: at.href } : null;
}

/** The text a node holds, as read out. */
const textOf = (node: Node): string => node.value ?? (node.children ?? []).map(textOf).join('');

/**
 * `tree`, a comment's text read and its wikilinks resolved
 * (`commentTree`), as blocks to draw. Links go where `commentLink` says,
 * read against `server` and the page the comment is on (`place`).
 */
export function commentBlocks(
  tree: { children: readonly unknown[] },
  server: string,
  place: CommentPlace,
): CommentBlock[] {
  const root = tree as Node;
  // Link reference definitions (`[x]: https://…`), which references take their address from.
  const definitions = new Map<string, string>();
  const notes = new Map<string, Node>();
  const walk = (node: Node) => {
    if (node.type === 'definition' && node.identifier && node.url !== undefined) {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    }
    if (node.type === 'footnoteDefinition' && node.identifier && !notes.has(node.identifier)) {
      notes.set(node.identifier, node);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  // Footnotes are numbered as the text first refers to them; one never referred to isn't listed.
  const numbers = new Map<string, number>();
  const numberOf = (identifier: string) => {
    let n = numbers.get(identifier);
    if (n === undefined) {
      n = numbers.size + 1;
      numbers.set(identifier, n);
    }
    return n;
  };

  const runs = (nodes: readonly Node[]): CommentRun[] => nodes.flatMap(run);
  const linked = (url: string | undefined, children: readonly Node[]): CommentRun[] => {
    const inner = runs(children);
    const to = url === undefined ? null : commentLink(url, server, place);
    return to ? [{ kind: 'link', to, runs: inner }] : inner;
  };
  const run = (node: Node): CommentRun[] => {
    switch (node.type) {
      case 'text':
        return node.value ? [{ kind: 'text', text: node.value }] : [];
      case 'strong':
      case 'emphasis':
      case 'delete':
        return [{ kind: node.type, runs: runs(node.children ?? []) }];
      case 'inlineCode':
        return [{ kind: 'code', text: node.value ?? '' }];
      case 'break':
        return [{ kind: 'break' }];
      case 'link':
        return linked(node.url, node.children ?? []);
      case 'linkReference':
        return linked(definitions.get(node.identifier ?? ''), node.children ?? []);
      case 'image':
        return [{ kind: 'image', alt: node.alt || null }];
      case 'imageReference':
        return [{ kind: 'image', alt: node.alt || null }];
      case 'footnoteReference':
        // One that names no note reads as written, as Markdown leaves it.
        return node.identifier && notes.has(node.identifier)
          ? [{ kind: 'note', n: numberOf(node.identifier) }]
          : [{ kind: 'text', text: `[^${node.label ?? node.identifier ?? ''}]` }];
      default: {
        const text = textOf(node);
        return text ? [{ kind: 'text', text }] : [];
      }
    }
  };

  const blocks = (nodes: readonly Node[]): CommentBlock[] => {
    const out: CommentBlock[] = [];
    // Runs outside a block, as the text raw HTML becomes: one paragraph for each stretch of them.
    let loose: CommentRun[] | null = null;
    for (const node of nodes) {
      const made = block(node);
      if (made === 'inline') {
        if (!loose) {
          loose = [];
          out.push({ kind: 'paragraph', runs: loose });
        }
        loose.push(...run(node));
        continue;
      }
      loose = null;
      if (made) out.push(made);
    }
    return out;
  };
  const block = (node: Node): CommentBlock | null | 'inline' => {
    switch (node.type) {
      case 'paragraph':
        return { kind: 'paragraph', runs: runs(node.children ?? []) };
      case 'heading':
        return { kind: 'heading', depth: node.depth ?? 1, runs: runs(node.children ?? []) };
      case 'code':
        return { kind: 'code', text: node.value ?? '' };
      case 'blockquote':
        return { kind: 'quote', blocks: blocks(node.children ?? []) };
      case 'list':
        return {
          kind: 'list',
          ordered: node.ordered === true,
          start: node.start ?? 1,
          items: (node.children ?? []).map((item) => ({
            checked: item.checked ?? null,
            blocks: blocks(item.children ?? []),
          })),
        };
      case 'thematicBreak':
        return { kind: 'rule' };
      case 'table': {
        // As many columns as its header has, as the web's reader draws it:
        // a row's extra cells dropped. A short row keeps only its own cells,
        // the rest of its width left empty where it is drawn (`columns`),
        // so no cell is made that the text doesn't have.
        const rows = node.children ?? [];
        const columns = rows[0]?.children?.length ?? 0;
        return {
          kind: 'table',
          columns,
          rows: rows.map((row) =>
            (row.children ?? []).slice(0, columns).map((cell) => runs(cell.children ?? [])),
          ),
        };
      }
      // Read where they are used: listed after the text, or taken by references.
      case 'definition':
      case 'footnoteDefinition':
        return null;
      case 'html':
        return node.value ? 'inline' : null;
      default:
        return 'inline';
    }
  };

  const drawn = blocks(root.children ?? []);
  // The notes, read after the text that numbers them; a note may refer to another, numbered as it is read.
  const listed: { n: number; blocks: CommentBlock[] }[] = [];
  for (let at = 0; at < numbers.size; at++) {
    const [identifier, n] = [...numbers][at] as [string, number];
    const note = notes.get(identifier);
    if (note) listed.push({ n, blocks: blocks(note.children ?? []) });
  }
  if (listed.length > 0) drawn.push({ kind: 'notes', notes: listed });
  return drawn;
}
