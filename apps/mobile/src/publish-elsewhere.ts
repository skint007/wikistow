// Publish to another space… and a page's copies there (protocol section
// 13), as the web's page does them (`publish-dialog.tsx`, `publish-model.ts`,
// `published-copies.tsx`, `unpublish-dialog.tsx`): where a copy can go,
// where each copy is, and what a refusal says. No screen here, so Node's
// tests run it; the sheets are `PublishElsewhereSheet`, `CopiesSheet` and
// `UnpublishSheet`.
import { ApiError } from '@wikistow/client/api';
import {
  placesOf as placesIn,
  readsAs as readsIn,
  type Holdings,
  type Located,
  type PlaceKey,
  type Step,
} from '@wikistow/client/copy-places';
import type { ClientContext, publicationOperations } from '@wikistow/client';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { coveringShare } from './manage';
import { isolated, openedName, shown, type Tree } from './pages';
import { heldText } from './publishing';
import { filled, type Words } from './words';

type Ops = typeof publicationOperations;

/** A copy of the page in another space that has a version: one the page lists. */
export type ListedCopy = Ops['publishedCopies'] extends (...args: never[]) => Promise<(infer C)[]>
  ? C & { copy: { state: 'live' | 'blocked' } }
  : never;

/** The client library's publication calls (`publicationOperations`), given by `device.ts`. */
export type PublicationLibrary = {
  previewPublication: Ops['previewPublication'];
  publishToSpace: Ops['publishToSpace'];
  endPublication: Ops['endPublication'];
  publishedCopies: Ops['publishedCopies'];
  /** The page is already published into that space, somewhere this person can't publish. */
  PublishedElsewhere: new (...args: never[]) => Error;
  /** A version too large to send (`PageTooLarge`). */
  PageTooLarge: new (...args: never[]) => Error;
  /** The client's `CryptoError`, for what this app refused before sending. */
  CryptoError: new (...args: never[]) => Error & { code: string };
  /**
   * Who someone is, as the web's `describePerson` names them: "You", this
   * person's own name for them, or the server's name for them; null where
   * none is known.
   */
  people: (ctx: ClientContext, identityIds: readonly string[]) => Promise<Map<string, PersonName>>;
};

/**
 * The version a page shows, which Publish to another space… sends, as the
 * web's `shownRevision`: the draft in the draft view; otherwise the
 * publication, or for an unpublished copy the newest version in its
 * history, which the page shows. Null when it shows none.
 */
export function versionShown(opened: {
  audience: 'draft' | 'published';
  info: { heads: { draftHead: string | null } };
  heads: { publishedHead: string | null };
  lastPublished: string | null;
}): string | null {
  if (opened.audience === 'draft') return opened.info.heads.draftHead;
  return opened.heads.publishedHead ?? opened.lastPublished;
}

/** How a person is named in a list: themself, or by a name (`name`), or by none known. */
export type PersonName = { self: true } | { self: false; name: string | null };

/** The copies the page lists: not one opened that never got a version, which nobody sees. */
export const listedCopies = (copies: Awaited<ReturnType<Ops['publishedCopies']>>): ListedCopy[] =>
  copies.filter((published): published is ListedCopy => published.copy.state !== 'pending');

type Role = 'reader' | 'editor' | 'owner';
type Space = { id: SpaceId; role: Role; metadata: Parameters<typeof openedName>[0] };
type Shared = {
  share: { spaceId: SpaceId; rootId: string | null };
  role: Role;
  root: Parameters<typeof openedName>[0];
};

/** A space a copy can go to, by the name the person sees. */
export type OfferedSpace = {
  spaceId: SpaceId;
  name: string;
  /** Held only through a folder shared with the person. */
  folderOnly: boolean;
};

/**
 * The spaces to offer a copy, as the web's `publishSpaces`: every space but
 * the page's own whose name opened, those the person holds whole by their
 * names, then those they hold only folders of by the shared folder's name,
 * whatever their role there (where they can publish is `publishPlaces`'s to
 * say). Each once, in name order.
 */
export function publishSpaces(
  spaces: readonly Space[],
  shared: readonly Shared[],
  sourceSpaceId: SpaceId,
  locale?: string,
): OfferedSpace[] {
  const out = new Map<SpaceId, OfferedSpace>();
  for (const space of spaces) {
    const name = openedName(space.metadata);
    if (name === null || space.id === sourceSpaceId) continue;
    out.set(space.id, { spaceId: space.id, name, folderOnly: false });
  }
  for (const item of shared) {
    const name = openedName(item.root);
    const { spaceId } = item.share;
    if (name === null || spaceId === sourceSpaceId || out.has(spaceId)) continue;
    out.set(spaceId, { spaceId, name, folderOnly: true });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** A place a copy can go: a folder, or the top of the space for null, with its names from the top. */
export type PublishPlace = { parentId: FolderId | null; path: string[] };

/**
 * Where in a space the person can publish a copy (section 13), as the web's
 * `publishPlaces`, in path order: wherever they can edit and publish, by the
 * share that covers it, or by their standing in the space outside shares.
 * Folders whose name this app can't open aren't offered, nor is the top of
 * a space whose own name failed its checks: nothing can be written at its
 * top. A folder under one whose name didn't open is named "Unreadable
 * folder" there, as the web's path does (`unreadable`). The tree is the
 * server's, so a folder made on this phone and not yet sent isn't in it.
 */
export function publishPlaces(
  tree: Pick<Tree, 'space' | 'shares' | 'folders'>,
  unreadable: string,
  locale?: string,
): PublishPlace[] {
  const allows = (parentId: string | null) => {
    const standing = coveringShare(tree, parentId) ?? tree.space;
    return standing !== null && standing.role !== 'reader' && standing.canPublish;
  };
  // The folders by ID, once for the whole tree, not once a place.
  const byId = foldersById(tree);
  const candidates: (FolderId | null)[] = [
    // The top of a space whose name opened, one in a newer format too.
    ...(tree.space && tree.space.metadata !== null ? [null] : []),
    ...tree.folders
      .filter((folder) => openedName(folder.metadata) !== null)
      .map((folder) => folder.id as FolderId),
  ];
  return candidates
    .filter(allows)
    .map((parentId) => ({ parentId, path: pathIn(byId, parentId, unreadable) }))
    .sort((a, b) => a.path.join('\u0000').localeCompare(b.path.join('\u0000'), locale));
}

/**
 * The names of the folders down to `parentId`, outermost first, as far as
 * `tree` lists them; one whose name didn't open is `unreadable`. A loop in a
 * lying tree ends the walk.
 */
export const pathTo = (
  tree: Pick<Tree, 'folders'>,
  parentId: string | null,
  unreadable: string,
): string[] => pathIn(foldersById(tree), parentId, unreadable);

type Folder = Tree['folders'][number];
const foldersById = (tree: Pick<Tree, 'folders'>) =>
  new Map<string, Folder>(tree.folders.map((folder) => [folder.id, folder]));

function pathIn(
  byId: ReadonlyMap<string, Folder>,
  parentId: string | null,
  unreadable: string,
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let at = parentId; at !== null && !seen.has(at);) {
    const folder = byId.get(at);
    if (!folder) break;
    seen.add(at);
    names.unshift(openedName(folder.metadata) ?? unreadable);
    at = folder.parentId;
  }
  return names;
}

/**
 * A name as it is put beside others or into the app's words: its controls
 * shown, and isolated, so right-to-left text in it can't carry into what is
 * around it (protocol section 3.3), as a Hebrew folder's numbered child
 * would show before it.
 */
const named = (name: string) => isolated(shown(name));

/** A place's name in the picker: "Top of <space>", or its folders from the top. */
export const placeLabel = (words: Words, place: PublishPlace, spaceName: string): string =>
  place.parentId === null
    ? filled(words.pageCopies.top, { space: named(spaceName) })
    : place.path.map(named).join(' › ');

/** What the person holds, to name copies in spaces whose names they can't read (`Holdings`). */
export function holdingsOf(
  spaces: readonly { id: string }[] | undefined,
  shared: readonly Shared[] | undefined,
): Holdings {
  const folders = new Map<string, (string | null)[]>();
  for (const item of shared ?? []) {
    // A whole space shared with them is one of their spaces.
    if (item.share.rootId === null) continue;
    const { spaceId } = item.share;
    folders.set(spaceId, [...(folders.get(spaceId) ?? []), openedName(item.root)]);
  }
  return { spaces: new Set(spaces?.map((space) => space.id)), folders };
}

const PLACE_KEYS: Record<'alone' | 'inSentence', Record<PlaceKey, keyof Words['pageCopies']>> = {
  alone: {
    unreadableFolder: 'unreadableFolder',
    unreadableSpace: 'unreadableSpace',
    anotherSpace: 'anotherSpace',
    sharedFolder: 'sharedFolder',
    holdingOne: 'holdingOne',
    holdingMany: 'holdingMany',
  },
  inSentence: {
    unreadableFolder: 'inSentenceUnreadableFolder',
    unreadableSpace: 'inSentenceUnreadableSpace',
    anotherSpace: 'inSentenceAnotherSpace',
    sharedFolder: 'inSentenceSharedFolder',
    holdingOne: 'inSentenceHoldingOne',
    holdingMany: 'inSentenceHoldingMany',
  },
};

/** Where each copy is (`placesOf`, shared with the web), in the phone's words. */
export const placesOf = (
  words: Words,
  copies: readonly ListedCopy[],
  held: Holdings,
): Map<SpaceId, Located> =>
  placesIn(copies, held, {
    say: (form, key, values) => filled(words.pageCopies[PLACE_KEYS[form][key]], values ?? {}),
    separator: words.pageCopies.separator,
    // Told apart by how they read; isolated only as they are shown.
    plain: shown,
    inSentence: named,
  });

/** What a place reads as on screen, each name shown with its controls and isolated. */
export const readsAs = (steps: Step[]) => readsIn(steps, named);

/** Whether the server refused a change because something changed since it was worked out. */
export const isStale = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.code === 'stale-head' ||
    error.code === 'key-version' ||
    error.code === 'permission-version');

const PUBLICATION_REFUSED: Record<string, keyof Words['pageCopies']> = {
  'stale-head': 'refusedStaleHead',
  'permission-version': 'refusedPermission',
  'key-version': 'refusedKeyVersion',
  forbidden: 'refusedForbidden',
  'not-found': 'refusedNotFound',
  'too-deep': 'refusedTooDeep',
  'storage-full': 'refusedStorageFull',
  'missing-blob': 'refusedMissingBlob',
  'rate-limited': 'refusedRateLimited',
};

const PUBLICATION_STOPPED: Record<string, keyof Words['pageCopies']> = {
  'binding-mismatch': 'stoppedBinding',
  'region-mismatch': 'stoppedRegion',
  'unsupported-format': 'stoppedNewer',
};

/** Why a publication into another space failed, as the web says it (`publicationMessage`). */
export function publicationMessage(
  words: Words,
  library: Pick<PublicationLibrary, 'PageTooLarge' | 'CryptoError'>,
  error: unknown,
): string {
  const said = words.pageCopies;
  if (error instanceof library.PageTooLarge) return said.tooLarge;
  const refused = error instanceof ApiError ? PUBLICATION_REFUSED[error.code] : undefined;
  if (refused) return said[refused];
  const stopped =
    error instanceof library.CryptoError ? PUBLICATION_STOPPED[error.code] : undefined;
  if (stopped) return said[stopped];
  return heldText(words, error) ?? words.pagePublish.generic;
}

/** Why ending a copy failed, as the web says it (`endMessage`). */
export function endMessage(words: Words, error: unknown): string {
  const code = error instanceof ApiError ? error.code : null;
  if (code === 'forbidden') return words.pageCopies.endForbidden;
  if (code === 'not-found') return words.pageCopies.endNotFound;
  return words.pagePublish.generic;
}

/** Why the list of copies didn't load: refused, as this person can no longer publish the page, or not. */
export const copiesRefused = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'forbidden';
