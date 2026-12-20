// Copy to…, and moves across a shared folder's edge or into another space
// (#1241), by the web's rules (`packages/ui/src/page/move-model.ts`,
// `move-dialog.tsx`, `quiet-moves.tsx`, `shell/availability.ts`,
// `lib/folder-paths.ts`): where a copy can go, which spaces to offer, how a
// move goes now, what a move or copy says before it runs, and what its
// failure says. Kept apart from the screens, so it runs in Node's tests.
import type {
  copyOperations,
  moveOperations,
  MoveSaid,
  PageTooLarge,
  Region,
} from '@wikistow/client';
import type { SpaceId } from '@wikistow/contracts';
import {
  candidatesIn,
  editsAt,
  placeAt,
  type Destination,
  type Held,
  type Waiting,
} from './manage';
import { isolated, openedName, shown, sizeText, type Tree } from './pages';
import { listed, shareName, sharingMessage, type Refusals } from './sharing';
import { filled, type Words } from './words';

type Role = 'reader' | 'editor' | 'owner';
type Metadata = Parameters<typeof openedName>[0];

/**
 * Where a copy, or a move from another space, can go in `tree` (ADR 0007),
 * in path order: anywhere the person can make pages, by the share that
 * covers it, or by their role in the space outside shares. Nothing in
 * `inside`, what is copied when it is in this space, is offered: nothing
 * copies into itself. Its own folder is: a copy can go beside it. Not into
 * a folder made on this phone and not sent yet (`waiting` is `made`): the
 * server doesn't have it.
 */
export function copyDestinations(
  tree: Tree,
  inside: ReadonlySet<string>,
  waiting: (id: string | null) => Waiting,
): Destination[] {
  const out: Destination[] = [];
  for (const parentId of candidatesIn(tree)) {
    if (parentId !== null && inside.has(parentId)) continue;
    if (!editsAt(tree, parentId)) continue;
    if (parentId !== null && waiting(parentId) === 'made') continue;
    const place = placeAt(tree, parentId);
    if (place) out.push(place);
  }
  return out.sort((a, b) => a.path.join('\u0000').localeCompare(b.path.join('\u0000')));
}

/** A space a copy or move can go to, by the name the person sees. */
export type OfferedSpace = {
  spaceId: SpaceId;
  /** Shown safely, as a row shows it; null for this space when its own name didn't open. */
  name: string | null;
  /** Held only through a folder shared with the person. */
  folderOnly: boolean;
};

const RANK: Record<Role, number> = { reader: 0, editor: 1, owner: 2 };

/**
 * The spaces to offer a copy or move from `sourceSpaceId`, as the web's
 * `copySpaces`: that space first, whatever the person's role (where in it
 * they can go is the place list's to say), then every other space where
 * they can make pages, by name: those they hold whole by their own names,
 * then those they hold only folders of by the shared folder's name. Each
 * once; none whose name didn't open.
 */
export function spacesToOffer(
  {
    spaces,
    shared,
  }: {
    spaces: readonly { id: SpaceId; role: Role; metadata: Metadata }[];
    shared: readonly { share: { spaceId: SpaceId }; role: Role; root: Metadata | null }[];
  },
  sourceSpaceId: SpaceId,
): OfferedSpace[] {
  const offered = (spaceId: SpaceId, role: Role) =>
    spaceId === sourceSpaceId || RANK[role] >= RANK.editor;
  const out = new Map<SpaceId, OfferedSpace & { name: string }>();
  for (const space of spaces) {
    const name = openedName(space.metadata);
    if (name === null || !offered(space.id, space.role)) continue;
    out.set(space.id, { spaceId: space.id, name: shown(name), folderOnly: false });
  }
  for (const item of shared) {
    const name = item.root ? openedName(item.root) : null;
    const { spaceId } = item.share;
    if (name === null || out.has(spaceId) || !offered(spaceId, item.role)) continue;
    out.set(spaceId, { spaceId, name: shown(name), folderOnly: true });
  }
  const source: OfferedSpace = out.get(sourceSpaceId) ?? {
    spaceId: sourceSpaceId,
    name: null,
    folderOnly: false,
  };
  out.delete(sourceSpaceId);
  return [source, ...[...out.values()].sort((a, b) => a.name.localeCompare(b.name))];
}

/** How a move goes now: on the server, on this phone after what waits, or not now, and why. */
export type MoveWay = { route: 'server' | 'device' } | { route: null; held: Held };

/**
 * How moving an item with `item` waiting to a place with `place` waiting
 * goes, as the web's `moveAvailability`. One `across` a shared folder's
 * edge, or into another space, changes keys or copies, with the server:
 * online only, never after a change waiting here, nor into a folder made
 * offline. Any other waits on this phone while offline, while the item
 * has something waiting, or into a folder made offline.
 */
export function moveWay(offline: boolean, item: Waiting, place: Waiting, across: boolean): MoveWay {
  if (across) {
    if (offline) return { route: null, held: 'needsConnection' };
    if (item !== 'none' || place === 'made') return { route: null, held: 'sendsFirst' };
    return { route: 'server' };
  }
  return { route: offline || item !== 'none' || place === 'made' ? 'device' : 'server' };
}

/**
 * The two things a move or copy says (#376), each only when it applies:
 * who will be able to read it that can't now, by the shared folder or
 * space it goes into, and what the move ends. Losing access goes unsaid.
 */
export type Notes = {
  reaches: { who: 'members' | 'owners'; name: string; folder: boolean } | null;
  ends: Ends | null;
};

type Ends = {
  shares: string[];
  agents: string[];
  publicLinks: string[];
  publications: { page: string; space: string }[];
  /** Pages that arrive without their published version, as the mover can't publish there. */
  unpublished: string[];
  /** Earlier versions, which a move into another space leaves out. */
  history: boolean;
};

const NO_ENDS: Ends = {
  shares: [],
  agents: [],
  publicLinks: [],
  publications: [],
  unpublished: [],
  history: false,
};

// Who reads `region` of `tree`: the owners of the space, or a share's members, by its folder or space.
function readersOf(
  words: Words,
  tree: Tree | undefined,
  region: Region,
  spaceName: string,
): Notes['reaches'] {
  if (region.kind === 'owner') return { who: 'owners', name: spaceName, folder: false };
  const rootId = tree?.shares.find((s) => s.shareId === region.shareId)?.rootId ?? null;
  return rootId === null
    ? { who: 'members', name: spaceName, folder: false }
    : { who: 'members', name: shown(shareName(words.sharing, tree, rootId)), folder: true };
}

/** What a move within one space says: who gains access to it, and agents whose folder ends. */
export const moveNotes = (
  words: Words,
  tree: Tree | undefined,
  preview: moveOperations.MovePreview,
  spaceName: string,
): Notes => ({
  reaches: preview.gains.length > 0 ? readersOf(words, tree, preview.to, spaceName) : null,
  ends:
    preview.endingPicks.length > 0
      ? { ...NO_ENDS, agents: preview.endingPicks.map((agent) => shown(agent.name)) }
      : null,
});

/**
 * A copy's preview without the titles its pages' versions gave (#1494),
 * shown in its place once the phone trusts less than it was read under
 * (`titled`): its pages' names, and the titles of those it leaves
 * unpublished; its folders' names stay, as the tree's do.
 */
export const untitledCopy = (preview: copyOperations.CopyPreview): copyOperations.CopyPreview => ({
  ...preview,
  nodes: preview.nodes.map((node) => (node.kind === 'page' ? { ...node, name: null } : node)),
  unpublished: preview.unpublished.map((page) => ({ ...page, title: null })),
});

/** What a line says, and what it says once the titles in it were checked under a trust narrowed since. */
export type Said = { message: string; named?: { trustAt: number; untitled: string } };

/**
 * The line under a copy's refusal for some pages (`PagesRefused`), naming
 * them by the names `preview` opened them by, which it read while the
 * phone trusted as at `trustAt` (#1494): once that narrows, as after a
 * decline under You, it names each Untitled (`saidUnder`).
 */
export function refusedPages(
  words: Words,
  refused: { reason: 'published-elsewhere' | 'nothing-to-copy'; pageIds: readonly string[] },
  preview: copyOperations.CopyPreview,
  trustAt: number,
): Said & { named: NonNullable<Said['named']> } {
  const names = new Map(
    preview.nodes.map((each) => [each.sourceId, shown(each.name?.trim() || words.pages.untitled)]),
  );
  const heading =
    refused.reason === 'published-elsewhere' ? words.moves.toDetach : words.moves.nothingToCopy;
  const line = (name: (id: string) => string) =>
    `${heading}: ${refused.pageIds.map((id) => isolated(name(id))).join(words.sharing.listSeparator)}`;
  return {
    message: line((id) => names.get(id) ?? words.pages.untitled),
    named: { trustAt, untitled: line(() => words.pages.untitled) },
  };
}

/** `text`, then `list` on its own line where there is one, each said as `saidUnder` says it. */
export function withList(text: string, list: Said | null): Said {
  if (list === null) return { message: text };
  return {
    message: `${text}\n${list.message}`,
    ...(list.named && {
      named: { trustAt: list.named.trustAt, untitled: `${text}\n${list.named.untitled}` },
    }),
  };
}

/**
 * What a copy, or a move into another space, says: who can read it there
 * that can't now, or everyone there when that can't be told, and for a
 * move, what it ends, earlier versions always among them.
 */
export function copyNotes(
  words: Words,
  tree: Tree | undefined,
  preview: copyOperations.CopyPreview,
  spaceName: string,
  spaces: readonly { id: string; metadata: Metadata }[] | undefined,
): Notes {
  const titleOf = (title: string | null) => (title?.trim() ? shown(title) : words.pages.untitled);
  const names = new Map(preview.nodes.map((n) => [n.sourceId, titleOf(n.name)]));
  const named = (id: string) => names.get(id) ?? words.pages.untitled;
  const { ends } = preview;
  const spaceNamed = (spaceId: string) => {
    const metadata = spaces?.find((s) => s.id === spaceId)?.metadata;
    const name = metadata ? openedName(metadata) : null;
    return name === null ? words.moves.anotherSpace : shown(name);
  };
  return {
    reaches:
      preview.gains === null || preview.gains.length > 0
        ? readersOf(words, tree, preview.destination.region, spaceName)
        : null,
    ends: ends && {
      shares: ends.shares.map((share) => named(share.rootId)),
      agents: ends.agentPicks.map((agent) => shown(agent.name)),
      publicLinks: ends.publicLinks.map(named),
      publications: ends.publications.map(({ pageId, spaceId }) => ({
        page: named(pageId),
        space: spaceNamed(spaceId),
      })),
      unpublished: preview.unpublished
        .filter((page) => !ends.publicLinks.includes(page.pageId))
        .map((page) => titleOf(page.title)),
      history: true,
    },
  };
}

/** A name put in a sentence: isolated, so its direction can't carry. */
const isolate = (name: string) => `⁨${name}⁩`;

/** The notes that apply, one line each, as the web's `MoveNotesLines` says them. */
export function notesText(words: Words, notes: Notes | null): string[] {
  if (!notes) return [];
  const w = words.moves;
  const { reaches, ends } = notes;
  const lines: string[] = [];
  if (reaches) {
    const text =
      reaches.who === 'owners'
        ? w.reachesOwners
        : reaches.folder
          ? w.reachesMembersFolder
          : w.reachesMembers;
    lines.push(filled(text, { name: isolate(reaches.name) }));
  }
  if (!ends) return lines;
  // One of a kind by its name, or how many.
  const one = (names: readonly string[], single: string, many: string): string[] =>
    names.length === 0
      ? []
      : names.length === 1
        ? [filled(single, { name: isolate(names[0] ?? '') })]
        : [filled(many, { count: names.length.toLocaleString() })];
  const [publication] = ends.publications;
  const ended = [
    ...one(ends.shares, w.endsShare, w.endsShareMany),
    ...one(ends.agents, w.endsAgent, w.endsAgentMany),
    ...one(ends.publicLinks, w.endsPublicLink, w.endsPublicLinkMany),
    ...(ends.publications.length === 1 && publication
      ? [
          filled(w.endsPublication, {
            name: isolate(publication.page),
            space: isolate(publication.space),
          }),
        ]
      : ends.publications.length > 1
        ? [filled(w.endsPublicationMany, { count: ends.publications.length.toLocaleString() })]
        : []),
    ...one(ends.unpublished, w.endsUnpublished, w.endsUnpublishedMany),
  ];
  if (ended.length === 0) {
    if (ends.history) lines.push(w.history);
    return lines;
  }
  const list = listed(words.sharing, ended);
  lines.push(filled(ends.history ? w.endsAndHistory : w.endsOnly, { list }));
  return lines;
}

/** What a move across a share's edge says of items this app can't read, which it won't move across. */
export const unreadableText = (words: Words, count: number) =>
  filled(count === 1 ? words.moves.unreadableOne : words.moves.unreadableMany, {
    count: count.toLocaleString(),
  });

/** The phone's key for one of the web's `messages` keys, as the words list them. */
const keyOf = (path: string) =>
  path
    .split(/[.-]/)
    .map((part, i) => (i === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('') as keyof Words['moveMessages'];

/**
 * What `said` (`moveSaid`, `copySaid`) says in `words`: its message, or two
 * joined, or what a sharing action's failure says of `error`.
 */
export function saidText(words: Words, said: MoveSaid, error: unknown, refusals: Refusals): string {
  const m = words.moveMessages;
  const say = (path: string) => m[keyOf(path)] ?? words.trash.failed;
  const both = (first: string, second: string) => filled(m.join, { first, second });
  if (said.kind === 'other') return sharingMessage(words.sharing, error, refusals);
  if (said.kind === 'tooLarge') return both(tooLargeText(words, said.error), say(said.then));
  const [first, second] = said.keys;
  return second === undefined ? say(first) : both(say(first), say(second));
}

const tooLargeText = (words: Words, error: PageTooLarge) =>
  filled(
    error.part === 'markdown'
      ? words.moveMessages.tooLargeMarkdown
      : words.moveMessages.tooLargePayload,
    { size: sizeText(error.bytes), limit: sizeText(error.limit) },
  );

/** Where a copy or move goes, and the space by the name the person saw. */
export type Chosen = {
  spaceId: SpaceId;
  /** Shown safely; the source space's own when this is it. */
  spaceName: string;
  place: Destination;
};

/**
 * The place a notice says it went: the top of this space by its name, or
 * the names down to its folder, from the space's own where it opened, as
 * the place list shows it; in another space, from the space or the shared
 * folder it is held by, which a place's names start with.
 */
export const chosenText = (words: Words, to: Chosen, sameSpace: boolean): string =>
  sameSpace && to.place.parentId === null
    ? filled(words.moves.top, { space: isolate(to.spaceName) })
    : to.place.path.map(isolate).join(' › ');
