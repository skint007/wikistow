// What the Pages tab lists: the spaces, what is shared with the person, and
// a space's or folder's folders and pages, each as a row with the name it
// shows. Kept apart from the screens, so it runs in Node's tests.
import type { ClientContext, sharingOperations, spaceOperations } from '@wikistow/client';
import { UNSAFE_TEXT, type FolderId, type PageId, type SpaceId } from '@wikistow/contracts';
import { filled } from './words';

type Space = Awaited<ReturnType<typeof spaceOperations.loadSpaces>>[number];
type SharedItem = sharingOperations.SharedItem;
export type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;
type Metadata = Space['metadata'];

/** The client library's calls the tab makes, once libsodium is ready. */
export interface PagesLibrary {
  loadSpaces(ctx: ClientContext): Promise<Space[]>;
  sharedWithMe(ctx: ClientContext): Promise<SharedItem[]>;
  loadTree(ctx: ClientContext, spaceId: SpaceId): Promise<Tree>;
  childrenInOrder: typeof import('@wikistow/client').childrenInOrder;
}

/** What a row is called where its own name can't be shown, in the language shown. */
export type Unnamed = {
  /** A space whose name doesn't open. */
  space: string;
  /** A folder whose name doesn't open. */
  folder: string;
  /** A page with no title, or whose version doesn't open. */
  page: string;
};

/** A space, or something shared with the person: what opens to a tree. */
export type PlaceRow = {
  key: string;
  spaceId: SpaceId;
  /** The folder it opens at, or null for the whole space. */
  folderId: FolderId | null;
  name: string;
  /** Its emoji, or the initials of its name. */
  badge: string;
  /** A line under the name: who shared it. */
  detail?: string;
};

export type NodeRow =
  | { kind: 'folder'; id: FolderId; name: string; emoji: string }
  | { kind: 'page'; id: PageId; name: string; emoji: string | null };

// Invisible code points `UNSAFE_TEXT` lets through, which can hide part of a
// name: zero-width space, word joiner, invisible operators and the BOM.
const INVISIBLE = /[​⁠-⁤﻿]/;

/**
 * Text someone else chose, with every control, text-direction or invisible
 * code point shown as `[U+202E]`, so it can't reorder or hide the text
 * around it (protocol section 3.3), as the web shows names (`plainText`).
 */
export function shown(text: string): string {
  let out = '';
  for (const char of text) {
    if (UNSAFE_TEXT.test(char) || INVISIBLE.test(char) || !char.isWellFormed()) {
      out += `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`;
    } else out += char;
  }
  return out;
}

/** Up to two initials from a name, or `?` for none, as the web's tiles have. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase())
    .join('') || '?';

/** How a folder shows whose metadata names no emoji, as on the web (`DEFAULT_FOLDER_LOOK`). */
const FOLDER_EMOJI = '⭐';

const opened = (metadata: Metadata) =>
  metadata?.opened.kind === 'current' ? metadata.opened.metadata : null;

function place(
  key: string,
  spaceId: SpaceId,
  folderId: FolderId | null,
  metadata: Metadata,
  unnamed: string,
): PlaceRow {
  const name = opened(metadata);
  const text = name ? shown(name.name) : unnamed;
  return {
    key,
    spaceId,
    folderId,
    name: text,
    badge: name?.emoji ? shown(name.emoji) : name ? initials(text) : '⚠️',
  };
}

/** The spaces, in the order the server lists them: the home space first, then the person's. */
export const spaceRows = (spaces: readonly Space[], unnamed: Unnamed): PlaceRow[] =>
  spaces.map((space) => place(`space:${space.id}`, space.id, null, space.metadata, unnamed.space));

/** Who shared something, as the web says it, in the language shown. */
export type SharedWords = {
  spaceBy: string;
  folderBy: string;
  spaceByOwner: string;
  folderByOwner: string;
};

/**
 * What is shared with the person (section 7.7), as the web's Shared with me
 * lists it, in the server's order: a whole space or a folder, by its own
 * name, and who shared it. Nothing above a shared folder is named.
 */
export const sharedRows = (
  items: readonly SharedItem[],
  unnamed: Unnamed,
  words: SharedWords,
): PlaceRow[] =>
  items.map((item) => {
    const space = item.folderId === null;
    const by = item.sharedBy?.label;
    return {
      ...place(
        `share:${item.share.shareId}`,
        item.share.spaceId,
        item.folderId,
        item.root,
        space ? unnamed.space : unnamed.folder,
      ),
      detail: by
        ? filled(space ? words.spaceBy : words.folderBy, { name: shown(by) })
        : space
          ? words.spaceByOwner
          : words.folderByOwner,
    };
  });

/**
 * The folders and pages directly in `folderId`, or at the top of the space
 * for null, in the order the web lists them (`childrenInOrder`): the
 * folder's own, or by name, folders first.
 */
export function nodeRows(
  tree: Tree,
  folderId: FolderId | null,
  library: Pick<PagesLibrary, 'childrenInOrder'>,
  unnamed: Unnamed,
): NodeRow[] {
  const folderName = (folder: Tree['folders'][number]) => {
    const name = opened(folder.metadata);
    return name ? shown(name.name) : unnamed.folder;
  };
  const pageName = (page: Tree['pages'][number]) =>
    page.title?.trim() ? shown(page.title) : unnamed.page;
  return library
    .childrenInOrder(tree, folderId, { folder: folderName, page: pageName })
    .map((child) => {
      if (child.kind === 'folder') {
        const name = opened(child.node.metadata);
        return {
          kind: 'folder',
          id: child.node.id,
          name: child.label,
          emoji: name ? shown(name.emoji ?? FOLDER_EMOJI) : '⚠️',
        };
      }
      return {
        kind: 'page',
        id: child.node.id,
        name: child.label,
        emoji: child.node.emoji ? shown(child.node.emoji) : null,
      };
    });
}

/**
 * The name of the folder `folderId` in `tree`, or of the space for null, to
 * title its screen. Null when the tree doesn't list it: someone who holds
 * only folders in a space sees no space (section 7.7).
 */
export function placeName(tree: Tree, folderId: FolderId | null, unnamed: Unnamed): string | null {
  if (folderId === null) {
    if (!tree.space) return null;
    const name = opened(tree.space.metadata);
    return name ? shown(name.name) : unnamed.space;
  }
  const folder = tree.folders.find((each) => each.id === folderId);
  if (!folder) return null;
  const name = opened(folder.metadata);
  return name ? shown(name.name) : unnamed.folder;
}

/** The page's address in the web app, to open it in the browser until the phone reads it. */
export const pageAddress = (server: string, spaceId: string, pageId: string) =>
  `${server}/s/${encodeURIComponent(spaceId)}/p/${encodeURIComponent(pageId)}`;
