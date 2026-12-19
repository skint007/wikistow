// A page body as sanitized HTML, for reading it outside the app: the
// server's public pages (ADR 0005) render it so, and the app works out
// from it which attachments a public copy needs. No React here, and no
// highlighting or math: callers that want them run `highlightCode` and
// `renderMath` (`@wikistow/client/reader/math`) first.
import type { Element, ElementContent, Root as HastRoot, Nodes as HastNodes } from 'hast';
import type { Root, WikilinkNode } from 'mdast';
import type { InlineMath, Math as MathBlock } from 'mdast-util-math';
import { toHast, type State } from 'mdast-util-to-hast';
import { resolveWikilinks } from '../links.ts';
import { sanitizedPage, SYNTAX } from './page-html.ts';

/** How a link or image names one of the page's attachments: `attachment:<id>`. */
export const ATTACHMENT_SCHEME = 'attachment:';

/** What a wikilink becomes in `bodyHtml`. */
export type WikilinkHtml = (link: WikilinkNode) => ElementContent | ElementContent[] | undefined;

/**
 * A page body, read as the reader reads it (`readBody`), as HTML: its raw
 * HTML parsed and the whole of it sanitized (`sanitizedPage`), each
 * wikilink made by `wikilink` first, so it is sanitized with the rest.
 * Math, which the page's HTML may not hold, goes in after, as `renderMath`
 * made it, or as its TeX if it didn't. `mark`, as `taskMarks`, marks the
 * tree before it is sanitized, while it still knows where each node came from.
 */
export function bodyHtml(
  tree: Root,
  wikilink: WikilinkHtml,
  mark?: (tree: HastRoot) => void,
): HastRoot {
  const math: ElementContent[] = [];
  const held = (state: State, node: MathBlock | InlineMath): Element => {
    const code: Element = { type: 'element', tagName: 'code', properties: {}, children: [] };
    code.children.push({ type: 'text', value: node.value });
    math.push(state.applyData(node, code));
    return {
      type: 'element',
      tagName: 'span',
      properties: { [SYNTAX]: math.length - 1 },
      children: [],
    };
  };
  const html = toHast(tree, {
    allowDangerousHtml: true,
    handlers: {
      wikilink: (_state, node: WikilinkNode) => wikilink(node),
      math: held,
      inlineMath: held,
    },
  });
  const root: HastRoot = html.type === 'root' ? html : { type: 'root', children: [] };
  mark?.(root);
  const clean = sanitizedPage(root);
  return math.length > 0 ? withMath(clean, math) : clean;
}

/** `tree` with each placeholder `bodyHtml` held math in replaced by that math. Without recursion. */
function withMath(tree: HastRoot, math: readonly ElementContent[]): HastRoot {
  const stack: HastNodes[] = [tree];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!('children' in node)) continue;
    node.children = node.children.map((child) => {
      const at = child.type === 'element' ? child.properties[SYNTAX] : undefined;
      return (at !== undefined && math[Number(at)]) || child;
    });
    stack.push(...node.children);
  }
  return tree;
}

/**
 * An embed (`![[file.png]]`) as the reader shows it: an image of the page's
 * attachment of that name if it is an image, else a link to it, each by
 * `attachment:<id>`; its text as written if the page has none of that name.
 */
export function embedHtml(
  link: WikilinkNode,
  attachments: readonly { id: string; name: string; mediaType: string }[],
): ElementContent {
  const [found] = resolveWikilinks([link], { pages: [], selfId: '', attachments });
  const ref =
    found?.status === 'resolved' ? attachments.find((a) => a.id === found.targets[0]) : undefined;
  if (!ref) return { type: 'text', value: link.source };
  const text = link.shown ?? ref.name;
  const href = `${ATTACHMENT_SCHEME}${ref.id}`;
  return ref.mediaType.startsWith('image/')
    ? { type: 'element', tagName: 'img', properties: { src: href, alt: text }, children: [] }
    : {
        type: 'element',
        tagName: 'a',
        properties: { href },
        children: [{ type: 'text', value: text }],
      };
}

/** The attachment a link or image names (`attachment:<id>`), or null. */
export function attachmentOf(element: Element): string | null {
  const url =
    element.tagName === 'a'
      ? element.properties['href']
      : element.tagName === 'img'
        ? element.properties['src']
        : undefined;
  return typeof url === 'string' && url.startsWith(ATTACHMENT_SCHEME)
    ? url.slice(ATTACHMENT_SCHEME.length)
    : null;
}

/** The attachments `tree` shows or links to, by ID, each once, in order. Read without recursion. */
export function attachmentsShown(tree: HastRoot): string[] {
  const found = new Set<string>();
  const stack: HastNodes[] = [tree];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.type === 'element') {
      const id = attachmentOf(node);
      if (id) found.add(id);
    }
    if (!('children' in node)) continue;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push(child);
    }
  }
  return [...found];
}

/** Whether a public copy keeps an attachment, or leaves it out for size. */
export type ChosenFile = { id: string; leftOut: boolean };

/**
 * Which of the attachments a copy uses (`used`, in order: the cover's, then
 * the body's) a public copy keeps: each once, up to `fileBytes`, until
 * together they would pass `copyBytes`. The server chooses so, and the app
 * opens only those.
 */
export function chooseFiles(
  used: readonly string[],
  attachments: readonly { id: string; size: number }[],
  { fileBytes, copyBytes }: { fileBytes: number; copyBytes: number },
): ChosenFile[] {
  const listed = new Map(attachments.map((a) => [a.id, a]));
  let total = 0;
  return [...new Set(used)].flatMap((id) => {
    const file = listed.get(id);
    if (!file) return [];
    const leftOut = file.size > fileBytes || total + file.size > copyBytes;
    if (!leftOut) total += file.size;
    return [{ id, leftOut }];
  });
}
