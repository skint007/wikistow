// What a page or folder's sheet in the tree offers (#1241), by the web's
// rules (`packages/ui/src/shell/sidebar.tsx`, `tree-menus.tsx`,
// `availability.ts`, `tree-order.tsx`, `page/move-model.ts`): who may do
// what where, whether it can run now, offline or with a change waiting on
// this phone, and where a move can go. Kept apart from the screens, so it
// runs in Node's tests.
import type { FolderId } from '@wikistow/contracts';
import { openedName, shown, type Tree } from './pages';

type Role = 'reader' | 'editor' | 'owner';

/** A name as typed, trimmed, or null where none was: nothing is renamed to nothing. */
export function nameOf(typed: string): string | null {
  const name = typed.trim();
  return name === '' ? null : name;
}

/**
 * The name of `node` as the tree shows it now, or null where the tree no
 * longer lists it, as after access was taken away: nothing from before is
 * shown then. `unnamed` names what has no name it can show.
 */
export function nodeName(
  tree: Tree | undefined,
  node: { id: string; kind: 'folder' | 'page' },
  unnamed: { folder: string; page: string },
): string | null {
  if (!tree) return null;
  if (node.kind === 'folder') {
    const folder = tree.folders.find((each) => each.id === node.id);
    return folder ? (openedName(folder.metadata) ?? unnamed.folder) : null;
  }
  const page = tree.pages.find((each) => each.id === node.id);
  return page ? page.title?.trim() || unnamed.page : null;
}

/** What waits on this phone for an item: nothing, a change to it, or the item itself, made here. */
export type Waiting = 'none' | 'changed' | 'made';

/** The fields of a queue entry this reads, as `queueOperations.QueueEntry` has them. */
export type Entry = { kind: string; id: string; newPage?: unknown };

/** What waits for `id` among `entries`, as the web's `waitingOf` says. */
export function waitingFor(entries: readonly Entry[], id: string | null): Waiting {
  if (id === null) return 'none';
  const mine = entries.filter((entry) => entry.id === id);
  if (mine.some((entry) => entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage))) {
    return 'made';
  }
  return mine.length > 0 ? 'changed' : 'none';
}

/** `folderId` and the folders above it, nearest first; a loop in a lying tree ends the walk. */
function upFrom(tree: Pick<Tree, 'folders'>, folderId: string | null): string[] {
  const ids: string[] = [];
  for (let id = folderId; id !== null && !ids.includes(id);) {
    const folder = tree.folders.find((each) => each.id === id);
    if (!folder) break;
    ids.push(id);
    id = folder.parentId;
  }
  return ids;
}

/** The share a node under `parentId` is in, or null for none, as the web's `shareCovering`. */
export function coveringShare(
  tree: Pick<Tree, 'folders' | 'shares'>,
  parentId: string | null,
): Tree['shares'][number] | null {
  for (const id of upFrom(tree, parentId)) {
    const share = tree.shares.find((each) => each.rootId === id);
    if (share) return share;
  }
  return tree.shares.find((each) => each.rootId === null) ?? null;
}

/** The person's role under `parentId`: the share covering it, or theirs in the space. */
const roleAt = (tree: Tree, parentId: string | null): Role | undefined =>
  coveringShare(tree, parentId)?.role ?? tree.space?.role;

/** Whether the person can change what is under `parentId`, as the web's `canEditAt`. */
export const editsAt = (tree: Tree, parentId: string | null): boolean => {
  const role = roleAt(tree, parentId);
  return role === 'editor' || role === 'owner';
};

/**
 * Whether the person can import under `parentId`, as the web's
 * `canImportAt`: importing publishes what it makes, so they edit and
 * publish there, by the share covering it or their standing in the space.
 */
export const importsAt = (tree: Tree, parentId: string | null): boolean => {
  const standing = coveringShare(tree, parentId) ?? tree.space;
  return editsAt(tree, parentId) && (standing?.canPublish ?? false);
};

/**
 * The top of a space's Export… and Import…, as the web's space menu has
 * them: Export for anyone who reads it, Import for one who may import at
 * its top, whose name opened. Both need the server.
 */
export function topTransfers(tree: Tree, offline: boolean): Offered[] {
  const held: Held | null = offline ? 'needsConnection' : null;
  const named = tree.space !== null && tree.space.metadata?.opened.kind === 'current';
  return [
    { action: 'export', held },
    ...(named && importsAt(tree, null) ? [{ action: 'import' as const, held }] : []),
  ];
}

/**
 * Whether a change in `spaceId` waits on this phone: an export, which
 * writes what the server has, says it isn't in the zip.
 */
export const spaceWaitsIn = (entries: readonly Entry[], spaceId: string): boolean =>
  entries.some((entry) => (entry as { spaceId?: string }).spaceId === spaceId);

/**
 * Whether the person can put things in order under `parentId`: they edit
 * there, and it is a place of the space, not the top of folders shared
 * with them, nor the top of a space whose name failed its checks.
 */
export const ordersAt = (tree: Tree, parentId: string | null): boolean =>
  editsAt(tree, parentId) &&
  (parentId !== null || (tree.space !== null && tree.space.metadata !== null));

/** The folders under `folderId`, and itself. */
export function foldersUnder(tree: Pick<Tree, 'folders'>, folderId: string): Set<string> {
  const under = new Set([folderId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const folder of tree.folders) {
      if (folder.parentId !== null && under.has(folder.parentId) && !under.has(folder.id)) {
        under.add(folder.id);
        grew = true;
      }
    }
  }
  return under;
}

/** A node of the tree, as its row knows it. */
export type Node = { id: string; kind: 'folder' | 'page'; parentId: FolderId | null };

/** Where a move can go: a folder, or the top for null, by its names from the top. */
export type Destination = { parentId: FolderId | null; path: string[] };

/** Folders made on this phone whose creation the server refused, and those made in them. */
export function stoppedFolders(
  entries: readonly (Entry & { parentId?: string | null; failure?: unknown })[],
): Set<string> {
  const folders = entries.filter((entry) => entry.kind === 'folder');
  const stopped = new Set(folders.flatMap((entry) => (entry.failure ? [entry.id] : [])));
  for (let grew = true; grew;) {
    grew = false;
    for (const entry of folders) {
      const parent = entry.parentId ?? null;
      if (!stopped.has(entry.id) && parent !== null && stopped.has(parent)) {
        stopped.add(entry.id);
        grew = true;
      }
    }
  }
  return stopped;
}

/**
 * The folders at or under one in `stopped` (`stoppedFolders`), as `folders`
 * place them: what is made there waits behind a folder whose creation
 * stopped. Each folder is walked up once, so a large tree costs little,
 * and nothing at all while none stopped. A loop in a lying tree ends the walk.
 */
export function heldFolders(
  folders: readonly { id: string; parentId: string | null }[],
  stopped: ReadonlySet<string>,
): Set<string> {
  const held = new Set<string>();
  if (stopped.size === 0) return held;
  const parents = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  const known = new Map<string, boolean>();
  for (const folder of folders) {
    const path: string[] = [];
    let answer = false;
    for (let at: string | null = folder.id; at !== null; at = parents.get(at) ?? null) {
      if (stopped.has(at)) {
        answer = true;
        break;
      }
      const seen = known.get(at);
      if (seen !== undefined) {
        answer = seen;
        break;
      }
      if (path.includes(at)) break;
      path.push(at);
    }
    for (const id of path) known.set(id, answer);
    if (answer) held.add(folder.id);
  }
  for (const id of stopped) held.add(id);
  return held;
}

/**
 * Whether moving `node` under `parentId` takes it across a shared folder's
 * edge, which changes who can read it: the share covering where it sits
 * differs from the one where it goes, as the web's `crossesShare`. A shared
 * folder keeps its own share wherever it goes, so only where it sits counts.
 */
export const crossesShare = (tree: Tree, node: Node, parentId: string | null): boolean =>
  (coveringShare(tree, node.parentId)?.shareId ?? null) !==
  (coveringShare(tree, parentId)?.shareId ?? null);

/**
 * Where `node` can move in its own space (#1241), by the web's rules
 * (`moveDestinations`): anywhere the person can edit, but not into itself
 * or anything under it, nor where it is already; a folder that is or holds
 * a shared folder never into a share; someone who doesn't act as an owner
 * (`owner`, as the web's `movesAsOwner`) only within the share it is in.
 * A move across a shared folder's edge (`crossesShare`) is among them: how
 * it can go now is `moveWay`'s to say, as offline it can't.
 * Not into a folder whose creation the server refused (`stopped`), where it
 * would wait for good. Folders whose name doesn't open aren't offered, nor
 * the top of a space whose own name failed its checks. In path order.
 */
export function moveDestinations(
  tree: Tree,
  node: Node,
  options: { owner: boolean; stopped?: ReadonlySet<string> },
): Destination[] {
  return [...destinationsOf(tree, node, options)].sort((a, b) =>
    a.path.join('\u0000').localeCompare(b.path.join('\u0000')),
  );
}

/** The places `moveDestinations` lists, unsorted, one at a time. */
function* destinationsOf(
  tree: Tree,
  node: Node,
  { owner, stopped = new Set() }: { owner: boolean; stopped?: ReadonlySet<string> },
): Generator<Destination> {
  const under = node.kind === 'folder' ? foldersUnder(tree, node.id) : new Set<string>();
  const holdsShare = tree.shares.some((share) => share.rootId !== null && under.has(share.rootId));
  const here = coveringShare(tree, node.kind === 'folder' ? node.id : node.parentId);
  for (const parentId of candidatesIn(tree)) {
    if (parentId === node.parentId || (parentId !== null && under.has(parentId))) continue;
    if (parentId !== null && stopped.has(parentId)) continue;
    if (!editsAt(tree, parentId)) continue;
    if (holdsShare && coveringShare(tree, parentId) !== null) continue;
    if (!owner && !(here !== null && coveringShare(tree, parentId)?.shareId === here.shareId)) {
      continue;
    }
    const place = placeAt(tree, parentId);
    if (place) yield place;
  }
}

/** Where anything might go in `tree`: the top of the space when its name opened, and every folder. */
export const candidatesIn = (tree: Pick<Tree, 'space' | 'folders'>): (FolderId | null)[] => [
  ...(tree.space && openedName(tree.space.metadata) !== null ? [null] : []),
  ...tree.folders.map((folder) => folder.id as FolderId),
];

/**
 * `parentId` as a place, by its names from the top: null where a folder on
 * the way has a name that doesn't open, which has no path to show, or where
 * there is no name at all to show it by.
 */
export function placeAt(
  tree: Pick<Tree, 'space' | 'folders'>,
  parentId: FolderId | null,
): Destination | null {
  const spaceName = tree.space ? openedName(tree.space.metadata) : null;
  const names = upFrom(tree, parentId)
    .reverse()
    .map((id) => {
      const folder = tree.folders.find((each) => each.id === id);
      return folder ? openedName(folder.metadata) : null;
    });
  if (names.some((name) => name === null)) return null;
  // Someone who holds only folders sees them from the shared folder down.
  const path = [...(spaceName !== null ? [spaceName] : []), ...(names as string[])].map(shown);
  return path.length > 0 ? { parentId, path } : null;
}

/**
 * What deleting says goes for good, as the web's `deleteNote`: `made`, made
 * on this phone and never sent (`droppedOnDelete`), so it goes with what
 * was made in it; `madeMoved`, the same, but something the server has was
 * moved into it offline, which goes to the trash; else `trash`.
 */
export function deleteKind<E extends Entry & { parentId?: string | null }>(
  tree: Tree,
  node: Node,
  entries: readonly E[],
  droppedOnDelete: (entry: E) => boolean,
): 'trash' | 'made' | 'madeMoved' {
  const own = entries.find((entry) => entry.id === node.id && droppedOnDelete(entry));
  if (!own) return 'trash';
  if (node.kind !== 'folder') return 'made';
  const under = foldersUnder(tree, node.id);
  const moved = new Set(entries.flatMap((entry) => (entry.kind === 'move' ? [entry.id] : [])));
  const movedIn = [...tree.folders, ...tree.pages].some(
    (each) => moved.has(each.id) && each.parentId !== null && under.has(each.parentId),
  );
  return movedIn ? 'madeMoved' : 'made';
}

/**
 * How a move goes now, as the web's `moveAvailability` for one that stays
 * where the same people read it: on this phone, sent after what waits,
 * while offline, while the item has a change waiting, or into a folder made
 * offline; otherwise on the server.
 */
export const moveRoute = (offline: boolean, item: Waiting, place: Waiting): 'server' | 'device' =>
  offline || item !== 'none' || place === 'made' ? 'device' : 'server';

/** One child of a folder, in the order shown, with its position. */
export type Shown = { id: string; position: string | null };

/**
 * The children whose order this phone writes: not one made offline, which
 * the server places as it is made.
 */
export const ordered = (children: readonly Shown[], waiting: (id: string) => Waiting): Shown[] =>
  children.filter((child) => waiting(child.id) !== 'made');

/** Whether Move up (-1) or Move down (1) can move `id` among `children`: not first or last of what's ordered. */
export function canStep(
  children: readonly Shown[],
  waiting: (id: string) => Waiting,
  id: string,
  step: -1 | 1,
): boolean {
  const ids = ordered(children, waiting).map((child) => child.id);
  const at = ids.indexOf(id);
  return at >= 0 && at + step >= 0 && at + step < ids.length;
}

/** Whether children have an order of their own, which Sort by name puts back to names. */
export const hasOwnOrder = (children: readonly Shown[]): boolean =>
  children.some((child) => child.position !== null);

/** What the sheet offers, in the web's order; each only where the person may, and where it can run now. */
export type Action =
  | 'rename'
  | 'restyle'
  | 'sortByName'
  | 'moveUp'
  | 'moveDown'
  | 'move'
  | 'copy'
  | 'share'
  | 'export'
  | 'import'
  | 'delete';

/** An action that opens a screen of its own, rather than running in the sheet. */
export type Opens = 'move' | 'copy' | 'share' | 'restyle' | 'export' | 'import';

/** The actions the sheet runs itself. */
export type RunAction = Exclude<Action, Opens>;

/** Why an action can't run now: it needs the server, or what waits here goes first. */
export type Held = 'needsConnection' | 'sendsFirst';

export type Offered = { action: Action; held: Held | null };

/**
 * A row's actions (`tree-menus.tsx`): for a folder, Rename…, Emoji and
 * colour… (#1244), Sort by name
 * where it has an order of its own, Move up and Move down where it can go
 * that way, Move to…, Share… for an owner who may share (#1260), Export…, Import…
 * where they may publish (#1273), and Delete folder; for a page, Move up, Move down,
 * Move to…, Copy to… and Delete page. Rename, Move to and Copy to need
 * edit rights where the folder is, or for a page where it sits; Delete is for an owner who may
 * (`deleter`, as the web's `mayDelete`). Sort by name needs the server and
 * waits while the folder made offline isn't sent; Move up and Move down
 * wait while the row itself isn't (`availability.ts`).
 */
export function offeredFor(
  tree: Tree,
  node: Node,
  {
    children,
    inside,
    waiting,
    offline,
    deleter,
    named,
    sharer = false,
  }: {
    /** The children of the folder the row is in, in the order shown. */
    children: readonly Shown[];
    /** For a folder, its own children in the order shown. */
    inside: readonly Shown[];
    waiting: (id: string | null) => Waiting;
    offline: boolean;
    deleter: boolean;
    /** For a folder, whether its own name opened, which a rename writes on top of. */
    named: boolean;
    /** An owner whose standing the check confirmed, who may share (`useOwnerStanding`). */
    sharer?: boolean;
  },
): Offered[] {
  const out: Offered[] = [];
  const add = (action: Action, held: Held | null = null) => out.push({ action, held });
  const self = waiting(node.id);
  const folder = node.kind === 'folder';
  // Edits to a folder are by the share covering it; a page's by where it sits.
  const edits = editsAt(tree, folder ? node.id : node.parentId);
  if (folder && edits && named) {
    add('rename');
    // As the web's folder menu: on top of the folder's metadata, so only where its name opened.
    add('restyle');
  }
  if (folder && ordersAt(tree, node.id) && hasOwnOrder(inside)) {
    // What waits here for the folder, as a reorder (kept under the folder's
    // ID, `writePositions`), goes first: a sort on the server before it
    // would see the old order put back as it lands.
    add('sortByName', offline ? 'needsConnection' : self !== 'none' ? 'sendsFirst' : null);
  }
  if (ordersAt(tree, node.parentId)) {
    const held = self === 'made' ? 'sendsFirst' : null;
    if (canStep(children, waiting, node.id, -1)) add('moveUp', held);
    if (canStep(children, waiting, node.id, 1)) add('moveDown', held);
  }
  // As the web's menus, for anyone who edits here: the Move screen says
  // where it can go, or why nowhere, and offers a copy where only an owner
  // could move it.
  if (edits) add('move');
  // A copy acts on what the server has: it needs the server, and what waits here goes first.
  if (edits) add('copy', offline ? 'needsConnection' : self !== 'none' ? 'sendsFirst' : null);
  // As the web's folder menu: it needs the server, and opens the folder's Share screen.
  if (folder && sharer) add('share', offline ? 'needsConnection' : null);
  // As the web's folder menu: Export for everyone, Import where they may
  // publish too. Both need the server, and a folder made here waits for it.
  if (folder) {
    const held = offline ? 'needsConnection' : self === 'made' ? 'sendsFirst' : null;
    add('export', held);
    if (named && importsAt(tree, node.id)) add('import', held);
  }
  if (edits && deleter) add('delete');
  return out;
}
