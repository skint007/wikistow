// A comment's text as the web's `CommentText` and the phone's comments
// draw it: read as a comment (`readComment`), each wikilink resolved among
// the pages the viewer can open.
import type { SpaceId } from '@wikistow/contracts';
import type { Nodes, Root, RootContent } from 'mdast';
import type { LinkablePage } from '../links.ts';
import { wikilinkView } from '../wikilink-view.ts';
import { readComment } from './reading.ts';

/**
 * Where a text's wikilinks may go: the pages the viewer can open, by title,
 * since a comment or a reply has no link table; the page the text is on, if
 * any, for a link to one of its own headings; and the space each page is in.
 */
export type ReadingLinks = {
  /** The pages the viewer can open, or null until known (each link stays its text). */
  pages: readonly LinkablePage[] | null;
  /** The page the text is on, or '' for none. */
  selfId: string;
  spaceOf: (pageId: string) => SpaceId | undefined;
};

/**
 * The app's own address of a page a resolved wikilink becomes:
 * `/s/<spaceId>/p/<pageId>`, with `#<heading id>`.
 */
export const commentPageLink = /^\/s\/([^/]+)\/p\/([^/#]+)(?:#(.*))?$/;

/**
 * `tree` with wikilinks made links to the pages they name among
 * `links.pages` (`commentPageLink` addresses, titled with the page's name),
 * or their text; raw HTML made the text it is.
 */
export function resolveCommentLinks(tree: Root, links: ReadingLinks): Root {
  const map = (node: RootContent): RootContent => {
    if (node.type === 'html') return { type: 'text', value: node.value };
    if (node.type === 'wikilink') {
      const view = wikilinkView(node, {
        pages: links.pages,
        links: new Map(),
        selfId: links.selfId,
        attachments: [],
        editor: false,
      });
      const spaceId =
        view.kind === 'page' ? (view.spaceId ?? links.spaceOf(view.pageId)) : undefined;
      if (view.kind !== 'page' || !spaceId) return { type: 'text', value: view.text };
      const hash = view.hash ? `#${view.hash}` : '';
      return {
        type: 'link',
        url: `/s/${spaceId}/p/${view.pageId}${hash}`,
        title: view.name,
        children: [{ type: 'text', value: view.text }],
      };
    }
    if ('children' in node) {
      const parent: Nodes = node;
      return { ...parent, children: parent.children.map(map) } as RootContent;
    }
    return node;
  };
  return { ...tree, children: tree.children.map(map) };
}

/** A comment's text read (`readComment`), its wikilinks resolved (`resolveCommentLinks`). */
export const commentTree = (text: string, links: ReadingLinks): Root =>
  resolveCommentLinks(readComment(text), links);
