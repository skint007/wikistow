// Changes made offline (ADR 0009, decision 7): the queue a device keeps of
// them, sealed, and their sending once the server answers.
import {
  FolderId,
  type InstallationId,
  JoinId,
  LiveSessionId,
  MetadataRevisionId,
  PageId,
  Position,
  publicLinkRoutes,
  RevisionId,
  SpaceId,
  pageRoutes,
} from '@wikistow/contracts';
import { z } from 'zod';
import {
  ApiError,
  noAnswer,
  outcomeUnknown,
  refusedForNow,
  type ApiClient,
} from '../api/client.ts';
import { COVER_NAMESPACE, coverLeftBehind, reviseCover } from '../cover.ts';
import type { ChangeSummary } from '../change.ts';
import { decodeUtf8, utf8 } from '../encoding.ts';
import { CryptoError } from '../errors.ts';
import { newId } from '../ids.ts';
import {
  listOrFail,
  type KeptItem,
  type KeptItems,
  type KeptSealer,
  type KeptStore,
  type Sender,
} from '../kept-store.ts';
import {
  dismissLost,
  foundAgain,
  noteLost,
  readLost,
  sealLostAgain,
  type Lost,
} from '../kept-lost.ts';
import { sealRecentAgain } from '../kept-recent.ts';
import { sealSettingsAgain } from '../kept-settings.ts';
import { UnreadCount } from '../kept-unread.ts';
import { NodeMetadata, reviseMetadata } from '../metadata.ts';
import { parsePayload, type AttachmentRef, type PagePayload } from '../payload.ts';
import { countQueued, QUEUED_CHANGE as ENTRY } from '../queued-names.ts';
import { OWNER_REGION, RegionJson, regionInTree, sameRegion, type Region } from '../regions.ts';
import { resealAttachment, sealAttachment } from '../revision.ts';
import { withLinkPicks, type ReadWikilinks } from '../link-table.ts';
import { TicksSent, type TicksPublished } from '../ticks-sent.ts';
import { FirstLanded, firstLandedName } from './first-landed.ts';
import { TypedLive, typedLiveName, type Served } from './typed-live.ts';
import { moveNode, previewMove } from './moves.ts';
import { arrange } from './order.ts';
import { pause } from './patience.ts';
import { positionsBetween } from '../positions.ts';
import {
  attachmentTarget,
  createPage,
  deleteNode,
  labelCover,
  loadPage,
  publishPage,
  saveDraft,
  uploadBlob,
  type PageRef,
} from './pages.ts';
import type { SavedVersion } from './search.ts';
import type { LoadedMetadata } from './records.ts';
import type { ClientContext } from './session.ts';
import {
  createFolderAs,
  listsNode,
  loadFolderName,
  loadStructure,
  updateMetadata,
  type loadTree,
} from './spaces.ts';

/**
 * Why an entry stopped, and waits for the person: someone saved the page
 * since its base (`conflict`), the page or the folder it goes in is gone or
 * out of reach (`gone`), or the server refused it for another reason.
 */
const Failure = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('conflict') }),
  z.strictObject({ kind: z.literal('gone') }),
  z.strictObject({ kind: z.literal('refused'), message: z.string() }),
]);
export type QueueFailure = z.output<typeof Failure>;

const Payload = z.json().transform((json, ctx) => {
  try {
    const opened = parsePayload(json);
    if (opened.kind === 'current') return opened.payload;
  } catch {
    // Reported below.
  }
  ctx.addIssue({ code: 'custom', message: 'Not a payload this app reads' });
  return z.NEVER;
});

/**
 * What a send was about to write, recorded before its request: the IDs it
 * uses, the entry's version it carries, and that version's payload, kept
 * until it is known to have landed. `partial` is a page made offline whose
 * first step leaves its attachments for the second.
 */
const Sending = z.strictObject({
  revisionId: RevisionId,
  version: z.number().int(),
  payload: Payload,
  partial: z.boolean(),
});
type Sending = z.output<typeof Sending>;

/**
 * Beside a draft change made from a page's live session's document (ADR
 * 0015 decisions 1 and 10): the text of its base, which holds everything
 * others typed that the app took in and, of its own, only what the latest
 * session draft it compared holds, so a merge from it counts only what the
 * person typed as theirs; the document as kept; the join it was typed in,
 * with the `seq` of that join's latest message the base holds, and of its
 * latest sealed, null if typing waited unsealed beyond it. Once the change
 * was put into a session, the join and `seq` of the message it went in as,
 * so it never goes in twice (section 5.10, **Putting typing back**).
 */
const KeptLiveJson = z.strictObject({
  base: Payload,
  typed: Payload,
  sessionId: LiveSessionId,
  joinId: JoinId,
  baseSeq: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative().nullable(),
  putIn: z
    .strictObject({
      sessionId: LiveSessionId,
      joinId: JoinId,
      seq: z.number().int().positive(),
    })
    .nullable(),
});
export type KeptLive = z.output<typeof KeptLiveJson>;

const QueuedPageJson = z.strictObject({
  kind: z.literal('page'),
  id: PageId,
  spaceId: SpaceId,
  /** A page made offline, until it is made on the server: where, and its first draft's ID. */
  newPage: z.strictObject({ parentId: FolderId.nullable(), revisionId: RevisionId }).nullable(),
  /** The draft this one goes on top of; null only while `newPage` isn't made. */
  basedOn: RevisionId.nullable(),
  /** The region its link table was worked out for, as the draft view opened it. */
  region: RegionJson.nullable(),
  payload: Payload,
  /** Counts up with each save into the entry. */
  version: z.number().int(),
  sending: Sending.nullable(),
  /** The pages the person picked for ambiguous links, by key (`LinkWrite.chosen`). */
  picks: z.record(z.string(), PageId),
  failure: Failure.nullable(),
  at: z.number(),
  /** Made from a live session's document: its base's text and where it was typed. */
  live: KeptLiveJson.nullable().optional(),
});
export type QueuedPage = z.output<typeof QueuedPageJson>;

const QueuedFolderJson = z.strictObject({
  kind: z.literal('folder'),
  id: FolderId,
  spaceId: SpaceId,
  parentId: FolderId.nullable(),
  metadata: NodeMetadata,
  /** What the tree names its name by until it is made. */
  head: MetadataRevisionId,
  /** A request to make it got no answer: it may be on the server already. */
  tried: z.literal(true).exactOptional(),
  failure: Failure.nullable(),
  at: z.number(),
});
export type QueuedFolder = z.output<typeof QueuedFolderJson>;

// What a rename changes: the name, emoji, colour, and icon by name. The
// image waits for the connection (#330).
const FolderChanges = z.strictObject({
  name: NodeMetadata.shape.name.exactOptional(),
  emoji: z.string().max(32).nullable().exactOptional(),
  tint: z.string().max(32).exactOptional(),
  extensions: NodeMetadata.shape.extensions.exactOptional(),
});
export type FolderChanges = z.output<typeof FolderChanges>;

/**
 * A folder the server has, renamed or given a new look offline: what
 * changed, on top of its metadata as the person saw it (`base`). A folder
 * made offline takes such changes into its own entry instead.
 */
const QueuedRenameJson = z.strictObject({
  kind: z.literal('rename'),
  id: FolderId,
  spaceId: SpaceId,
  base: z.strictObject({ head: MetadataRevisionId, metadata: NodeMetadata, region: RegionJson }),
  changes: FolderChanges,
  /** The version about to be sent, under its ID, with the changes it carries. */
  sending: z
    .strictObject({ metadataRevisionId: MetadataRevisionId, changes: FolderChanges })
    .nullable(),
  failure: Failure.nullable(),
  at: z.number(),
});
export type QueuedRename = z.output<typeof QueuedRenameJson>;

/**
 * A page or folder the server has, deleted offline: it goes to the trash
 * when sent. `name` names it should the server refuse, as the tree no
 * longer shows it.
 */
const QueuedDeleteJson = z.strictObject({
  kind: z.literal('delete'),
  id: z.union([PageId, FolderId]),
  node: z.enum(['page', 'folder']),
  spaceId: SpaceId,
  name: z.string(),
  /** A request went: one sent again, refused as `not-found`, landed then. */
  tried: z.literal(true).exactOptional(),
  failure: Failure.nullable(),
  at: z.number(),
});
export type QueuedDelete = z.output<typeof QueuedDeleteJson>;

/**
 * A page or folder the server has, moved within its space offline (#331):
 * under `parentId`, or to the top of the space for null. Only a move
 * within one share waits here, as one across a share's edge changes who
 * can read it. A later move takes the place of this one. `name` names it
 * should the server refuse. Nothing is recorded before its request: the
 * item's place says whether a move whose answer was lost landed. With
 * `position`, it goes there among what is in `parentId` (#400): a reorder
 * within its folder waits here too, as a move to where it is already.
 */
const QueuedMoveJson = z.strictObject({
  kind: z.literal('move'),
  id: z.union([PageId, FolderId]),
  node: z.enum(['page', 'folder']),
  spaceId: SpaceId,
  name: z.string(),
  parentId: FolderId.nullable(),
  position: Position.nullable().exactOptional(),
  failure: Failure.nullable(),
  at: z.number(),
});
export type QueuedMove = z.output<typeof QueuedMoveJson>;

/**
 * A page published offline (#331): the draft it publishes, `draftHead`,
 * once the server has it, and until then the page's change as it stood
 * when the person pressed Publish (`draft`, at that change's `version`),
 * so what is typed after goes after it. `sending` is the version about to
 * be sent, under its ID: that draft's, then the publication's.
 */
const QueuedPublishJson = z.strictObject({
  kind: z.literal('publish'),
  id: PageId,
  spaceId: SpaceId,
  title: z.string(),
  draftHead: RevisionId.nullable(),
  draft: z.strictObject({ version: z.number().int(), payload: Payload }).nullable(),
  sending: z.strictObject({ revisionId: RevisionId }).nullable(),
  /**
   * For what was ticked while reading (#695), or a page renamed from its
   * menu (#816): the publication it was made on, which it publishes over
   * only if it is still the page's, so it never publishes a page
   * unpublished, or published by someone, meanwhile.
   */
  publishedOn: RevisionId.exactOptional(),
  /**
   * Set where it took the place of a publish of ticks whose draft the server
   * has: what this device sent over `publishedOn` with no answer, over any
   * of which it publishes too (#1913). Empty where none was sent.
   */
  orOn: z.array(RevisionId).exactOptional(),
  /** What it ticked, for history to say as it does online (ADR 0008, #700). */
  change: z
    .strictObject({
      ticked: z.number().int().nonnegative(),
      unticked: z.number().int().nonnegative(),
      properties: z.array(z.string()),
    })
    .exactOptional(),
  failure: Failure.nullable(),
  at: z.number(),
});
export type QueuedPublish = z.output<typeof QueuedPublishJson>;

/**
 * A folder's order, or the top of a space's, changed offline (#400): the
 * positions of what is in it, by node, null to list one by name, sent in
 * one request (`arrange`). Keyed by the folder, or for the top by the space,
 * so a later reorder there adds to it. `name` names the folder, or the
 * space, should the server refuse. Sent, it gives positions only to what is
 * in that folder then: something moved out meanwhile keeps its place there.
 */
const QueuedOrderJson = z.strictObject({
  kind: z.literal('order'),
  id: z.union([FolderId, SpaceId]),
  spaceId: SpaceId,
  parentId: FolderId.nullable(),
  name: z.string(),
  positions: z.record(z.string(), Position.nullable()),
  failure: Failure.nullable(),
  at: z.number(),
});
export type QueuedOrder = z.output<typeof QueuedOrderJson>;

const QueueEntryJson = z.discriminatedUnion('kind', [
  QueuedPageJson,
  QueuedFolderJson,
  QueuedRenameJson,
  QueuedDeleteJson,
  QueuedMoveJson,
  QueuedPublishJson,
  QueuedOrderJson,
]);
export type QueueEntry =
  | QueuedPage
  | QueuedFolder
  | QueuedRename
  | QueuedDelete
  | QueuedMove
  | QueuedPublish
  | QueuedOrder;

/**
 * Which entry: a page or folder has at most one of each kind. Its own
 * (`page` or `folder`) holds it made offline, or its draft; each other
 * kind is one change to it, sent in the order made with the rest.
 */
export type QueueKey = Pick<QueueEntry, 'kind' | 'id'>;

// The kinds of change a page or folder can have waiting beside its own entry.
const CHANGE_KINDS = [
  'rename',
  'delete',
  'move',
  'publish',
  'order',
] as const satisfies readonly QueueEntry['kind'][];

/** Whether `entry` is the item itself made offline, which the server doesn't have yet. */
export const madeOffline = (entry: QueueEntry): entry is QueuedFolder | QueuedPage =>
  entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage !== null);

// Whether an item made offline may be on the server after all: a request
// to make it went, and its answer was lost.
const mayHaveLanded = (entry: QueuedFolder | QueuedPage) =>
  entry.kind === 'folder' ? entry.tried === true : entry.sending !== null;

/**
 * Whether deleting the item `entry` waits for drops it for good: made
 * offline, and never sent, so the server doesn't have it (`OfflineQueue.delete`).
 */
export const droppedOnDelete = (entry: QueueEntry): boolean =>
  madeOffline(entry) && !mayHaveLanded(entry);

/**
 * Whether deleting page `pageId` offers to drop its changes saved on this
 * device and not sent yet (the page writer's `dropChanges`): a change of a
 * page the server has. Otherwise they are sent first, and go to the trash
 * with it. A page made offline goes with its change anyway.
 */
export const dropOffered = (entries: readonly QueueEntry[], pageId: string): boolean =>
  entries.some((entry) => entry.kind === 'page' && entry.id === pageId && !entry.newPage);

/**
 * What changed in the queue, for whatever shows it: a draft saved into an
 * entry (`saved`), an entry added, gone, or stopped (`changed`), a version
 * about to be sent under its ID (`recorded`), which every session with the
 * page counts as its own, one that landed (`landed`), which they take
 * as their base, and a rename or delete that landed (`sent`), after which
 * what reads the space, its search and the trash, reads it again. A page's
 * change the person discarded (`discarded`, after `changed`) is gone with
 * what was typed in it, so what read that, such as search, reads the space again.
 * A change `putBack` is one a send left as it was before, having got no
 * answer: what shows it shows that, but it asks for no send, which would
 * fail the same way at once, and again (#1644).
 */
export type QueueEvent =
  | { kind: 'saved'; entry: QueuedPage }
  | { kind: 'changed'; spaceId: SpaceId; id: PageId | FolderId | SpaceId; putBack?: true }
  | { kind: 'sent'; spaceId: SpaceId }
  /** A publish of ticks landed: the person's own, in every tab (`ticksSent`, #1920). */
  | ({ kind: 'ticked'; spaceId: SpaceId; pageId: PageId } & TicksPublished)
  | { kind: 'discarded'; spaceId: SpaceId; pageId: PageId }
  /** A try about to go, told again before each request under its ID, on `basedOn`: null for a new page's. */
  | {
      kind: 'recorded';
      spaceId: SpaceId;
      pageId: PageId;
      revisionId: RevisionId;
      basedOn: RevisionId | null;
    }
  /** The page's change landed, as it stood at `version`: the entry made at `at`, whichever versions it had since. */
  | {
      kind: 'landed';
      spaceId: SpaceId;
      pageId: PageId;
      revisionId: RevisionId;
      version: number;
      at: number;
    };

// How long after a change landed a save on its base still goes on top of it.
const LANDING_MS = 10_000;

// How long after this session uploaded a file a save online leaves it out
// of the uploads before it: well within the day the server keeps an upload
// no version lists.
const UPLOADED_MS = 60 * 60 * 1000;

// Entries and their files share the queue's store. Names start with what
// they are, so they can be counted before anyone unlocks.
const BLOB = 'b';
// When each file no entry names was first seen so (`reclaim`).
const LOOSE = 'l';
// When the queue goes again, past the server's limit (`send`, #1134).
const LATER = 'w';
// The region a page made offline was made in, beside its entry (#1133):
// an item of its own, as an app from before it reads entries strictly, and
// one it couldn't read it would count as none, and save past.
const MADE_IN = 'r';

// What works out the names items are kept under.
type Names = Pick<KeptSealer, 'name'>;

/**
 * Beside a page's entry made offline: the region its creation was sealed
 * in, kept before that request goes, which the saves of its files go only
 * into, for as long as that entry (`at`) is there (#1133, #1170). Null when
 * a creation that may have landed was sent before any region was kept, so
 * none is known: its files go nowhere (#1170).
 */
const MadeInJson = z.strictObject({ at: z.number(), region: RegionJson.nullable() });
type MadeIn = z.output<typeof MadeInJson>;

const madeInNameOf = (sealer: Names, pageId: string) =>
  MADE_IN + sealer.name(`queued made in ${pageId}`);

// What a region item opened to, or null if it doesn't parse, as damaged.
const madeInOf = (opened: Uint8Array): MadeIn | null => {
  try {
    return MadeInJson.parse(JSON.parse(decodeUtf8(opened, 'made in')));
  } catch {
    return null;
  }
};

// That the base kept beside a page's entry may count another's text as the
// person's (#1199): an item of its own, as `MADE_IN` is.
const IN_DOUBT = 'd';

// A base kept beside a page's entry, known by the join and `seq`s it was kept for.
const BaseMarkJson = z.strictObject({
  sessionId: LiveSessionId,
  joinId: JoinId,
  baseSeq: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative().nullable(),
});
type BaseMark = z.output<typeof BaseMarkJson>;

/**
 * Beside a page's entries made from a live session's document: the bases
 * (`live`) kept for the page that may count another's text as the
 * person's, as Yjs held that text back from them (#1100), newest last
 * (#1199), each a few bytes, and only from a keep whose base was so. A later join never merges from such a base on its own. Kept by
 * base, not by entry, as an entry withdrawn can be made again from a view
 * that holds its base, and outliving a write that fails, so the entry's
 * own base is never left unmarked.
 */
const InDoubtJson = z.strictObject({ bases: z.array(BaseMarkJson) });

// The bases a record opened to marks, or null if it doesn't parse, as damaged.
const doubtBases = (opened: Uint8Array): BaseMark[] | null => {
  try {
    return InDoubtJson.parse(JSON.parse(decodeUtf8(opened, 'in doubt'))).bases;
  } catch {
    return null;
  }
};

const inDoubtNameOf = (sealer: Names, pageId: string) =>
  IN_DOUBT + sealer.name(`queued in doubt ${pageId}`);

const markOf = ({ sessionId, joinId, baseSeq, seq }: KeptLive): BaseMark => ({
  sessionId,
  joinId,
  baseSeq,
  seq,
});
const sameMark = (a: BaseMark, b: BaseMark) =>
  a.sessionId === b.sessionId &&
  a.joinId === b.joinId &&
  a.baseSeq === b.baseSeq &&
  a.seq === b.seq;

// How long a file no entry names stays, from when a session first saw it
// so: a draft view may hold one it attached, about to save it, for as long
// as it is open, and longer than the day the server keeps an upload nothing
// lists, so a save from that view can still send it.
const LOOSE_FOR_MS = 7 * 24 * 60 * 60 * 1000;

// Files held by what outlives a session in this process, as a phone share
// held across a lock (`OfflineQueue.hold`), by holder: never reclaimed while
// held, and carried along when the queue is sealed under a new key.
// Each holds the files' hashes, and the names they are stored under, the
// earlier key's too while a rotation hasn't moved them.
const heldFiles = new Map<
  object,
  { installationId: InstallationId; hashes: Set<string>; names: Set<string> }
>();
const loosesName = (sealer: KeptSealer) => LOOSE + sealer.name('queued loose files');

const LooseJson = z.record(z.string(), z.number());

// The deadline a send past the server's limit left (#1134), beside the queue,
// so every sender reads it: in this browser's other tabs and the desktop
// app's other windows too. An item of its own, never a field of an entry,
// which older tabs parse strictly. `at` is when it was set, so a clock set
// back since doesn't hold the queue for longer than it was asked to wait.
const laterName = (sealer: KeptSealer) => LATER + sealer.name('queued send later');
const LaterJson = z.object({ at: z.number(), notBefore: z.number() });
// Longer than any `Retry-After` the server gives: a deadline past it is taken for none.
const LATER_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * How many changes `store` holds that haven't been sent, read before any
 * vault opens, for the warnings before signing out or in as someone else
 * (ADR 0009, decision 10). Fails where the queue can't be listed for now,
 * never counting none (#1599). Changes to the account's settings
 * (`kept-settings.ts`) count as one, however many wait.
 */
export async function queuedChanges(store: Pick<KeptStore, 'queue'>): Promise<number> {
  const items = await listOrFail(store.queue);
  return countQueued(items.map(({ name }) => name));
}

// The files an entry names: a draft's, and the one being sent.
const refsOf = (entry: QueueEntry): AttachmentRef[] =>
  entry.kind === 'page'
    ? [...entry.payload.attachments, ...(entry.sending?.payload.attachments ?? [])]
    : entry.kind === 'publish' && entry.draft
      ? entry.draft.payload.attachments
      : [];
const filesOf = (entry: QueueEntry): string[] => refsOf(entry).map((ref) => ref.blobHash);

// The name a queued change of `kind` for `id` is kept under, by `sealer`.
const entryNameOf = (sealer: Names, kind: string, id: string) =>
  ENTRY +
  sealer.name(kind === 'page' || kind === 'folder' ? `queued ${id}` : `queued ${kind} ${id}`);
const blobNameOf = (sealer: Names, blobHash: string) =>
  BLOB + sealer.name(`queued blob ${blobHash}`);

/** What `sealQueueAgain` says it couldn't read when the queue couldn't be listed. No item is named so. */
export const LISTING = 'queue';

// The note of what couldn't be read of the queue (`UnreadCount`), beside it.
const UNREAD = 'u';

/** A page or folder this device knows of, for naming a change by its item's name (`lostChange`). */
export type KnownNode = {
  id: string;
  node: 'page' | 'folder' | 'space';
  spaceId: SpaceId;
  /** Its title or name, empty for one untitled, or null if the device can't tell. */
  name: () => Promise<string | null>;
};

/**
 * Seal the changes queued offline under `earlier`, the person's earlier
 * keys, newest first, again under `to`, their current key, with the files they name, and
 * remove the old items (section 4.6, **Opening with earlier keys**), so a
 * rotation drops nothing typed offline. Only from within `queueExclusive`.
 * Everything is read first: a read that fails throws and moves nothing, for
 * the next session to try again, so no change moves without one it goes with (a
 * Publish without its draft). An item that doesn't open under any of them is
 * left as it is. With nothing to move, a change that couldn't be read is left too, and
 * named in the answer; with `strict`, it throws as well, and a queue that
 * couldn't be listed is named so, which the desktop app's `list` answers
 * as an empty one (#1596).
 *
 * What can't be read for good (`UnreadCount`), a change, a file or what is
 * kept beside a change, is given up instead (#1613): the changes move
 * without it, and it goes, as left there it would hold up every send. In
 * this order, so a run cut short anywhere ends with the next one:
 * - what is lost is kept for the person to see (`noteLost`);
 * - each folder's delete that a change given up may have moved something
 *   out of stops (`MAY_HOLD_LOST`), those under `to` first, before any
 *   other change moves;
 * - it is removed last.
 *
 * `now` is the server's time, by which that is counted. `kept` lists the pages and folders kept here, to tell what a
 * change given up was for. Each change read that was sealed with wiped
 * keys (`wiped`) is noted in `found`, for `bringBackWiped`: looking for them
 * so reads nothing more.
 */
export async function sealQueueAgain(
  store: KeptStore,
  {
    earlier,
    to,
    strict,
    wiped,
    found,
    kept,
    now,
  }: {
    earlier: readonly KeptSealer[];
    to: KeptSealer;
    strict: boolean;
    wiped: Pick<KeptSealer, 'open'>;
    found: Set<string>;
    kept: () => Promise<readonly KnownNode[]>;
    now: number | null;
  },
): Promise<string[]> {
  const items = strict ? await listOrFail(store.queue).catch(() => null) : await store.queue.list();
  if (!items) return [LISTING];
  const names = items.map((item) => item.name);
  const listed = new Set(names);
  for (const from of earlier) {
    // The account's settings waiting, apart from the changes: left under the
    // earlier key if that fails, for the next unlock.
    await sealSettingsAgain(store, { from, to }, listed).catch(() => {});
    // So are the pages opened here lately, and what was lost and not dismissed.
    await sealRecentAgain(store, { from, to }, listed).catch(() => {});
    await sealLostAgain(store, { from, to }, listed).catch(() => {});
  }
  // Before anything it counts is read.
  const count = await UnreadCount.take(store.queue, to, 'unread', { listed, prefix: UNREAD });
  type Moving = {
    name: string;
    from: KeptSealer;
    plaintext: Uint8Array;
    /** As this app reads it, or null if it doesn't. */
    entry: QueueEntry | null;
    renamed: string;
    files: string[];
    /** What marks the page's bases in doubt (#1199), moved with its entry. */
    doubt: { old: string; renamed: string; plaintext: Uint8Array } | null;
    /** The region its page was made in (#1133), moved with its entry (#1221). */
    made: { old: string; renamed: string; kept: MadeIn } | null;
  };
  const moving: Moving[] = [];
  // The changes under `to` already.
  const there: QueueEntry[] = [];
  // Each file's old name, with what it opened to, read once however many changes name it.
  const files = new Map<string, { opened: Uint8Array; renamed: string }>();
  // What couldn't be read, by name, with what is lost where it is given up:
  // a change that can't be read may be one under any key, and what is kept
  // beside a change is nothing the person knows of.
  const unread = new Map<string, 'change' | Extract<Lost['what'], { kind: 'file' }> | null>();
  let failed: unknown = null;
  // An item listed that reads as missing failed too, as the desktop app's
  // files read every failure as nothing. One not listed is read all the same
  // but for a change, as a listing can miss a file it couldn't look at.
  const readNow = (name: string) =>
    listed.has(name) ? readListed(store.queue, name) : store.queue.read(name);
  const look = async (name: string, lost: 'change' | Lost['what'] | null) => {
    try {
      return await readNow(name);
    } catch (error) {
      failed = error;
      unread.set(name, lost === null || lost === 'change' || lost.kind === 'file' ? lost : null);
      return undefined;
    }
  };
  for (const name of names.filter((n) => n.startsWith(ENTRY))) {
    const sealed = await look(name, 'change');
    if (!sealed) continue;
    const from = earlier.find((key) => key.open(name, sealed) !== null);
    const plaintext = from?.open(name, sealed);
    if (!from || !plaintext) {
      const opened = to.open(name, sealed);
      const entry = opened && parsedEntry(opened);
      if (entry) there.push(entry);
      if (!opened && wiped.open(name, sealed)) found.add(name);
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(decodeUtf8(plaintext, 'queued change'));
    } catch {
      continue;
    }
    const kind = typeof json === 'object' && json !== null ? Reflect.get(json, 'kind') : null;
    const id = typeof json === 'object' && json !== null ? Reflect.get(json, 'id') : null;
    if (typeof kind !== 'string' || typeof id !== 'string') continue;
    const parsed = QueueEntryJson.safeParse(json);
    const named: string[] = [];
    for (const ref of parsed.success ? refsOf(parsed.data) : []) {
      const old = blobNameOf(from, ref.blobHash);
      if (files.has(old)) {
        named.push(old);
        continue;
      }
      if (unread.has(old)) continue;
      const page = parsed.success ? nameIn(parsed.data) : '';
      const blob = await look(old, { kind: 'file', name: ref.name, page });
      // Copied under `to` already, by a run that stopped before its change moved: nothing is lost.
      const copy = blob === undefined && blobNameOf(to, ref.blobHash);
      if (copy && listed.has(copy)) {
        const there = await store.queue.read(copy).catch(() => null);
        if (there && to.open(copy, there)) {
          unread.delete(old);
          named.push(old);
        }
      }
      if (!blob) continue;
      named.push(old);
      // One that doesn't open is damaged: the change moves without it.
      const opened = from.open(old, blob);
      if (opened) files.set(old, { opened, renamed: blobNameOf(to, ref.blobHash) });
    }
    let doubt: Moving['doubt'] = null;
    const doubtName = inDoubtNameOf(from, id);
    if (kind === 'page' && listed.has(doubtName)) {
      const sealedDoubt = await look(doubtName, null);
      const live = parsed.success && parsed.data.kind === 'page' ? parsed.data.live : null;
      // One that doesn't open or parse is damaged, or is given up: the entry's own base stays marked.
      const opened = sealedDoubt && from.open(doubtName, sealedDoubt);
      const kept =
        opened && doubtBases(opened)
          ? opened
          : live
            ? utf8(JSON.stringify({ bases: [markOf(live)] }))
            : null;
      if (kept) doubt = { old: doubtName, renamed: inDoubtNameOf(to, id), plaintext: kept };
    }
    // The region a page made offline was made in goes too, or under `to`
    // the page would count as one with none kept, and its files' save
    // follow it wherever it moved (#1221). Read even when the listing left
    // it out, as for a file. One that doesn't open or parse, as damaged, or
    // is given up, goes as none known for the entry, never as none kept (#1170).
    let made: Moving['made'] = null;
    const madeName = madeInNameOf(from, id);
    const entryAt = Reflect.get(json as object, 'at');
    if (kind === 'page' && typeof entryAt === 'number') {
      const sealedMade = await look(madeName, null);
      if (sealedMade !== null) {
        const opened = sealedMade && from.open(madeName, sealedMade);
        const kept = (opened && madeInOf(opened)) || { at: entryAt, region: null };
        made = { old: madeName, renamed: madeInNameOf(to, id), kept };
      }
    }
    const entry = parsed.success ? parsed.data : null;
    const renamed = entryNameOf(to, kind, id);
    moving.push({ name, from, plaintext, entry, renamed, files: named, doubt, made });
  }
  // The newest key's changes first: of two for the same item, its own stays.
  moving.sort((a, b) => earlier.indexOf(a.from) - earlier.indexOf(b.from));
  // The changes given up that may have moved something out of a folder: null for one nothing tells what it was.
  const lostMoves: (LostChange | null)[] = [];
  const stopsFor = (entry: QueueEntry | null) =>
    entry?.kind === 'delete' &&
    entry.node === 'folder' &&
    entry.failure?.kind !== 'gone' &&
    lostMoves.some((move) => !move || (move.spaceId === entry.spaceId && move.id !== entry.id));
  // What goes in the end: all that couldn't be read, but for what a change moved here takes the place of.
  const gone = new Set<string>();
  // What an earlier run gave up, cut short before it went.
  const read = [...moving.flatMap(({ name, files: named }) => [name, ...named])];
  await foundAgain(store, to, read, listed).catch(() => {});
  if (unread.size > 0) {
    const forGood = await count.raise([...unread.keys()], { now, reads: readNow });
    // With changes to move and something that couldn't be read, the run stops, and
    // the session keeps nothing there (`sealKeptAgain`), so no change moves
    // without one it goes with, and none is hidden. So it does while the
    // pages would move without a change that may be based on one (`strict`).
    // Else the session opens, which ends the count (`#uncount`).
    if (!forGood && (strict || moving.length > 0)) throw failed;
    if (!forGood || now === null) return [...unread.keys()];
    const known = [
      ...[...moving.flatMap(({ entry }) => entry ?? []), ...there].flatMap(knownFrom),
      // Any that can't be read now only leaves a change without a name.
      ...(await kept().catch(() => [])),
    ];
    const lost: Lost[] = [];
    for (const [item, what] of unread) {
      gone.add(item);
      if (what === null) continue;
      if (what !== 'change') {
        lost.push({ item, at: now, what });
        continue;
      }
      const change = lostChange(item, known, [to, ...earlier]);
      const name = change && (await change.name());
      const told = change && { kind: change.kind, name };
      lost.push({ item, at: now, what: { kind: 'change', change: told } });
      if (!change || change.kind === 'move') lostMoves.push(change);
    }
    await noteLost(store, to, lost);
    for (const entry of there.filter(stopsFor)) {
      const name = entryNameOf(to, entry.kind, entry.id);
      const stopped = utf8(JSON.stringify({ ...entry, failure: MAY_HOLD_LOST }));
      await store.queue.write(name, to.seal(name, stopped));
    }
  }
  const moved = new Set<string>();
  for (const { name, from, entry, renamed, files: named, doubt, made, ...as } of moving) {
    const plaintext = stopsFor(entry)
      ? utf8(JSON.stringify({ ...entry, failure: MAY_HOLD_LOST }))
      : as.plaintext;
    // Under `to` before its entry, so the entry never moves without it,
    // with the bases one there already marks, as one an interrupted run
    // copied, or a session under `to` wrote, so none is lost.
    if (doubt) {
      const under = listed.has(doubt.renamed) ? await readListed(store.queue, doubt.renamed) : null;
      const opened = under && to.open(doubt.renamed, under);
      const marks = [
        ...((opened && doubtBases(opened)) ?? []),
        ...(doubtBases(doubt.plaintext) ?? []),
      ];
      const union = marks.filter((mark, at) => marks.findIndex((m) => sameMark(m, mark)) === at);
      const merged = utf8(JSON.stringify({ bases: union }));
      await store.queue.write(doubt.renamed, to.seal(doubt.renamed, merged));
      listed.add(doubt.renamed);
    }
    // One there that is given up says nothing: this one goes in its place.
    if (listed.has(renamed) && !gone.has(renamed)) {
      // The same change, copied by a run that stopped before removing it:
      // the old copy goes. A different one, queued under the current key
      // meanwhile, is newer: it stays, and so does this one, as it was.
      const current = await store.queue.read(renamed).catch(() => null);
      const opened = current && to.open(renamed, current);
      // A copy of it made with wiped keys, before any more was typed into
      // it: this one goes in its place (#1720).
      const copy = current && !opened ? wiped.open(renamed, current) : null;
      const copied = copy && parsedEntry(copy);
      const replaces =
        copy !== null &&
        (sameBytes(copy, plaintext) ||
          (copied !== null && entry !== null && isLater(entry, copied)));
      // A delete an interrupted run copied may have been stopped since (`MAY_HOLD_LOST`).
      const now = opened && entry?.kind === 'delete' ? parsedEntry(opened) : null;
      const same =
        opened && (sameBytes(opened, plaintext) || (now && entry && isLater(now, entry)));
      if (same) {
        // Its region too, with one kept under `to` since: a session there,
        // or a tab still under an earlier key, may each have kept another for it.
        if (made) await keepMadeInAgain(store, to, made, { merge: true });
        // With its entry, so a run that stops leaves neither behind.
        await store.queue.remove(made ? [name, made.old] : [name]);
        for (const old of named) moved.add(old);
        if (doubt) moved.add(doubt.old);
      }
      if (!same && !replaces) {
        // It stays under its own key, a delete stopped too, and so does what is given up beside it,
        // as none known (#1170) and as in doubt: missing, they would count as none kept.
        if (stopsFor(entry)) await store.queue.write(name, from.seal(name, plaintext));
        for (const beside of [
          made && { name: made.old, plaintext: utf8(JSON.stringify(made.kept)) },
          doubt && { name: doubt.old, plaintext: doubt.plaintext },
        ]) {
          if (!beside || !gone.has(beside.name)) continue;
          await store.queue.write(beside.name, from.seal(beside.name, beside.plaintext));
          gone.delete(beside.name);
        }
      }
      if (!replaces) continue;
    }
    for (const old of named) {
      const file = files.get(old);
      if (file && !moved.has(old)) {
        await store.queue.write(file.renamed, to.seal(file.renamed, file.opened));
      }
      moved.add(old);
    }
    // Under `to` before its entry, so the entry never moves without it.
    // With the entry not there yet, no session under `to` has kept a region
    // for it: one there is an interrupted run's copy, and what the earlier key holds
    // now is as new or newer.
    if (made) await keepMadeInAgain(store, to, made, { merge: false });
    await store.queue.write(renamed, to.seal(renamed, plaintext));
    listed.add(renamed);
    gone.delete(renamed);
    // Each change goes from the old key as soon as it is copied, so a run
    // that stops leaves at most this one under both, its region with it.
    await store.queue.remove(made ? [name, made.old] : [name]);
    if (doubt) moved.add(doubt.old);
  }
  if (moved.size > 0) await store.queue.remove([...moved]);
  if (unread.size > 0) {
    // Nothing goes by them any more.
    await store.queue.remove([...gone]);
    await count.forget();
  }
  for (const from of earlier) {
    // Files held for what outlives a session (`hold`), which no change names
    // yet, move too, so the session under `to` can send them. Best effort:
    // one that doesn't move stays under `from`, where its hold keeps it.
    const heldMoved: string[] = [];
    for (const held of heldFiles.values()) {
      for (const blobHash of held.hashes) {
        const old = blobNameOf(from, blobHash);
        if (!listed.has(old) || moved.has(old)) continue;
        // Its name now, kept from reclaim should the move fail.
        held.names.add(old);
        try {
          const opened = from.open(old, await readListed(store.queue, old));
          if (!opened) continue;
          const renamed = blobNameOf(to, blobHash);
          await store.queue.write(renamed, to.seal(renamed, opened));
          held.names.add(renamed);
          heldMoved.push(old);
        } catch {
          // Left as it was.
        }
      }
    }
    if (heldMoved.length > 0) await store.queue.remove(heldMoved).catch(() => {});
    // The earlier key's reclaim marks go, as best effort: under `to`, each
    // loose file is seen afresh.
    const oldMarks = loosesName(from);
    if (listed.has(oldMarks)) await store.queue.remove([oldMarks]).catch(() => {});
    // So does its send-later deadline: under `to`, a send finds the limit afresh.
    const oldLater = laterName(from);
    if (listed.has(oldLater)) await store.queue.remove([oldLater]).catch(() => {});
    const oldFirsts = firstLandedName(from);
    if (listed.has(oldFirsts)) await store.queue.remove([oldFirsts]).catch(() => {});
    const oldTyped = typedLiveName(from);
    if (listed.has(oldTyped)) await store.queue.remove([oldTyped]).catch(() => {});
  }
  return [];
}

type LostChange = Pick<KnownNode, 'id' | 'spaceId' | 'name'> & { kind: QueueEntry['kind'] };

/**
 * Which change `item`, one that can't be read, was: its name is worked out
 * from its kind and what it is for (`entryNameOf`), so it is told by those
 * `known` here. Null for one of a page or folder nothing here knows.
 */
function lostChange(
  item: string,
  known: readonly KnownNode[],
  sealers: readonly Names[],
): LostChange | null {
  const nodes = Map.groupBy(known, ({ id }) => id);
  for (const by of sealers) {
    for (const [id, all] of nodes) {
      const own = item === entryNameOf(by, 'page', id);
      const changed = CHANGE_KINDS.find((kind) => item === entryNameOf(by, kind, id));
      const [first] = all;
      if (!first || (!own && !changed)) continue;
      const name = async () => {
        for (const each of all) {
          const found = await each.name();
          if (found !== null) return found;
        }
        return null;
      };
      const kind = changed ?? (first.node === 'page' ? 'page' : 'folder');
      return { id, spaceId: first.spaceId, kind, name };
    }
  }
  return null;
}

// What `entry` says of its page, folder or space, and of the folder it goes in.
function knownFrom(entry: QueueEntry): KnownNode[] {
  const { id, spaceId } = entry;
  const node =
    entry.kind === 'delete' || entry.kind === 'move'
      ? entry.node
      : entry.kind === 'page' || entry.kind === 'publish'
        ? 'page'
        : entry.kind === 'order' && entry.parentId === null
          ? 'space'
          : 'folder';
  const above = listedIn(entry);
  return [
    { id, node, spaceId, name: async () => nameIn(entry) },
    ...(above ? [{ id: above, node: 'folder' as const, spaceId, name: async () => null }] : []),
  ];
}

// What `entry` calls its page, folder or space.
const nameIn = (entry: QueueEntry): string => {
  switch (entry.kind) {
    case 'page':
      return entry.payload.title;
    case 'folder':
      return entry.metadata.name;
    case 'rename':
      return renamedMetadata(entry).name;
    case 'publish':
      return entry.title;
    default:
      return entry.name;
  }
};

/**
 * Bring back the changes `found` (`sealQueueAgain`) that an app from before
 * #1693 sealed with wiped keys: each sealed again under `to`, the person's
 * current key, with its files and what is kept beside it, and then the copy
 * found removed (#1720). Those may be named under wiped keys, `to`, or an
 * earlier key, by when the keys went. Only from within `queueExclusive`.
 *
 * What is there now may be newer, so nothing brought back goes on its own:
 * - it comes back stopped, for the person to try again, make again or
 *   discard as any change that stopped (`stoppedToLookOver`). Tried again, it
 *   meets what the server has as any other: as a conflict where a page or
 *   folder changed since;
 * - while another change of its kind waits for the same page or folder, it
 *   stays where it is, for a later unlock, once that one has gone;
 * - one that waits already, as it was or changed since (`isLater`), isn't
 *   brought back: its copy just goes. Nor is one whose original is there but
 *   can't be read now (`unread`).
 *
 * One this app can't parse stays, for a newer app. A read or write that
 * fails stops the run, each change by then either brought back or as it was.
 */
export async function bringBackWiped(
  store: KeptStore,
  {
    to,
    earlier,
    wiped,
    found,
    unread,
  }: {
    to: KeptSealer;
    earlier: readonly KeptSealer[];
    wiped: Pick<KeptSealer, 'name' | 'open'>;
    found: ReadonlySet<string>;
    /** The changes this run couldn't read, by name. */
    unread: ReadonlySet<string>;
  },
): Promise<void> {
  // A queue that couldn't be listed may hold any original.
  if (unread.has(LISTING)) return;
  const names = new Set((await listOrFail(store.queue)).map((item) => item.name));
  const changes: { name: string; entry: QueueEntry }[] = [];
  for (const name of found) {
    // Gone since, as the original took its place, or sealed again by it.
    const sealed = names.has(name) ? await readListed(store.queue, name) : null;
    const plaintext = sealed && wiped.open(name, sealed);
    const entry = plaintext && parsedEntry(plaintext);
    if (entry) changes.push({ name, entry });
  }
  // The newest of several copies first.
  const versionOf = (entry: QueueEntry) => (entry.kind === 'page' ? entry.version : 0);
  changes.sort((a, b) => b.entry.at - a.entry.at || versionOf(b.entry) - versionOf(a.entry));
  // The items still sealed with wiped keys, by name.
  const lost = new Map(changes.map(({ name, entry }) => [name, entry]));
  // What `nameOf` names beside a change, wherever it is, opened by whichever key it was sealed with.
  const pieces = async (nameOf: (by: Names) => string) => {
    const read: { name: string; opened: Uint8Array | null }[] = [];
    for (const by of [to, wiped, ...earlier]) {
      const name = nameOf(by);
      if (!names.has(name)) continue;
      const sealed = await readListed(store.queue, name);
      read.push({ name, opened: by.open(name, sealed) ?? wiped.open(name, sealed) });
    }
    return read;
  };
  const write = async (name: string, plaintext: Uint8Array) => {
    await store.queue.write(name, to.seal(name, plaintext));
    names.add(name);
  };
  const remove = async (gone: readonly string[]) => {
    await store.queue.remove(gone);
    for (const name of gone) names.delete(name);
  };
  for (const { name, entry } of changes) {
    // A later copy went in its place.
    if (!lost.has(name)) continue;
    const { kind, id } = entry;
    // Its original is there and can't be read now: that one goes on instead, once it can.
    if (earlier.some((by) => unread.has(entryNameOf(by, kind, id)))) continue;
    const renamed = entryNameOf(to, kind, id);
    if (renamed !== name && names.has(renamed)) {
      const other = lost.get(renamed);
      if (!other) {
        // What waits under its own name now.
        const opened = to.open(renamed, await readListed(store.queue, renamed));
        const now = opened && parsedEntry(opened);
        if (now && isLater(now, entry)) await remove([name]);
        continue;
      }
      // Another lost change of the page or folder there comes back first.
      if (!isLater(entry, other)) continue;
    }
    const back = stoppedToLookOver(entry);
    // All under `to` before the entry, so the entry never comes back without them.
    const gone = [name];
    for (const blobHash of new Set(filesOf(back))) {
      const target = blobNameOf(to, blobHash);
      const copies = await pieces((by) => blobNameOf(by, blobHash));
      // None that opens: it comes back without it, as one damaged.
      const file = copies.find((copy) => copy.opened !== null);
      if (!file?.opened) continue;
      await write(target, file.opened);
      gone.push(...copies.map((copy) => copy.name).filter((copy) => copy !== target));
    }
    if (kind === 'page') {
      const doubts = await pieces((by) => inDoubtNameOf(by, id));
      if (doubts.length > 0) {
        // One that doesn't open or parse, as damaged, marks the entry's own base.
        const own = entry.live ? [markOf(entry.live)] : [];
        const marks = doubts.flatMap(({ opened }) => (opened && doubtBases(opened)) ?? own);
        const bases = marks.filter((mark, at) => marks.findIndex((m) => sameMark(m, mark)) === at);
        const target = inDoubtNameOf(to, id);
        await write(target, utf8(JSON.stringify({ bases })));
        gone.push(...doubts.map((doubt) => doubt.name).filter((doubt) => doubt !== target));
      }
      const regions = await pieces((by) => madeInNameOf(by, id));
      const kept = regions.map(({ opened }) => opened && madeInOf(opened));
      // Those for another entry of the page say nothing of this one.
      const own = kept.filter((made) => made === null || made.at === entry.at);
      if (own.length > 0) {
        const [first] = own;
        const agree =
          first?.region &&
          own.every((made) => made?.region && sameRegion(made.region, first.region!));
        const target = madeInNameOf(to, id);
        const made: MadeIn = { at: entry.at, region: agree ? first.region : null };
        await write(target, utf8(JSON.stringify(made)));
        gone.push(...regions.map((region) => region.name).filter((region) => region !== target));
      }
    }
    await write(renamed, utf8(JSON.stringify(back)));
    lost.delete(renamed);
    // In place, where its name was worked out before the keys went.
    const old = gone.filter((each) => each !== renamed);
    if (old.length > 0) await remove(old);
  }
}

// A change's plaintext as this app reads it, or null if it doesn't.
export function parsedEntry(plaintext: Uint8Array): QueueEntry | null {
  try {
    return QueueEntryJson.parse(JSON.parse(decodeUtf8(plaintext, 'queued change')));
  } catch {
    return null;
  }
}

// Whether `now` is the change `before` was copied from, as it was then or changed since.
const isLater = (now: QueueEntry, before: QueueEntry): boolean =>
  now.kind === before.kind &&
  now.id === before.id &&
  now.at === before.at &&
  !(now.kind === 'page' && before.kind === 'page' && now.version < before.version);

/**
 * `entry`, brought back (`bringBackWiped`), stopped for the person to look
 * over, with nothing a later change here would take on from it:
 * - a publish, stopped as one whose page changed after Publish was pressed,
 *   lets go of its draft and its try, which the page's change now may not be
 *   the one it was taken from (`handOver`); the person publishes the page anew;
 * - an order lets go of its places, which one made again would add to.
 */
function stoppedToLookOver(entry: QueueEntry): QueueEntry {
  const failure = entry.failure ?? broughtBack(entry);
  switch (entry.kind) {
    case 'publish':
      return { ...entry, draft: null, draftHead: null, sending: null, failure: PUBLISH_CHANGED };
    case 'order':
      return { ...entry, positions: {}, failure };
    default:
      return { ...entry, failure };
  }
}

/**
 * Keep under `to` the region `made` moves (`sealQueueAgain`, #1221). With
 * `merge`, one already there for the same entry (`at`) and another region,
 * or damaged, makes it none known, as either may be the newer, so the
 * files go nowhere rather than to a region that may be wrong (#1170).
 */
async function keepMadeInAgain(
  store: KeptStore,
  to: KeptSealer,
  made: { renamed: string; kept: MadeIn },
  { merge }: { merge: boolean },
) {
  let kept = made.kept;
  if (merge) {
    const there = await store.queue.read(made.renamed);
    const opened = there && to.open(made.renamed, there);
    const theirs = opened && madeInOf(opened);
    if (there !== null && (!theirs || theirs.at === kept.at)) {
      const agree =
        theirs &&
        (theirs.region === null
          ? kept.region === null
          : kept.region !== null && sameRegion(theirs.region, kept.region));
      if (!agree) kept = { at: kept.at, region: null };
    }
  }
  await store.queue.write(made.renamed, to.seal(made.renamed, utf8(JSON.stringify(kept))));
}

/** An item `list` showed: its bytes, or a throw when it can't be read. */
export async function readListed(
  items: Pick<KeptItems, 'read'>,
  name: string,
): Promise<Uint8Array> {
  const sealed = await items.read(name);
  if (sealed === null) throw new Error(`The kept item ${name} could not be read`);
  return sealed;
}

/**
 * What `items` holds as `name`, or null if it holds none, for a caller that
 * lets go of what it doesn't get: one there that can't be read for now, or
 * not to be told from none, throws (`QueueReadFailed`), whether its store
 * answers a failed read with a throw or as nothing.
 */
export async function readOrFail(
  items: Pick<KeptItems, 'read' | 'list' | 'listOrFail'>,
  name: string,
): Promise<Uint8Array | null> {
  let there: boolean;
  try {
    const sealed = await items.read(name);
    if (sealed) return sealed;
    there = (await listOrFail(items)).some((item) => item.name === name);
  } catch (error) {
    throw new QueueReadFailed({ cause: error });
  }
  if (there) throw new QueueReadFailed({ cause: new Error(`${name} could not be read`) });
  return null;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

// Whether a page made offline needs two steps: uploads need the page.
const hasFiles = (payload: PagePayload) => payload.attachments.length > 0;

// Its first step: made without its files, and without the banner or icon
// they show, as `createFromTemplate` does.
function withoutFiles(payload: PagePayload): PagePayload {
  const covered = payload.extensions[COVER_NAMESPACE] !== undefined;
  return {
    ...payload,
    attachments: [],
    extensions: covered
      ? {
          ...payload.extensions,
          ...reviseCover(payload.extensions, coverLeftBehind(payload.extensions, new Set())),
        }
      : payload.extensions,
  };
}

/**
 * A write into a queue whose session ended (`OfflineQueue.close`), as the
 * vault locked: nothing was kept, so the caller says it wasn't saved, or
 * tries again in the next session (#670).
 */
export class QueueClosed extends Error {
  constructor() {
    super('The vault locked before this change was kept on this device');
    this.name = 'QueueClosed';
  }
}

// Another tab took over sending the queue: what is left is its to send, so
// a send treats this as its session's end.
class SendingTaken extends QueueClosed {}

// `sender` for one send: refused once, or its send ended, refused for good.
function untilRefused(sender: Sender): Sender & { end(): void } {
  let over = false;
  return {
    queueExclusive: (work) => sender.queueExclusive(work),
    online: () => sender.online(),
    still: async () => {
      if (!over && !(await sender.still().catch(() => false))) over = true;
      return !over;
    },
    end: () => void (over = true),
  };
}

/**
 * A change kept here couldn't be read for now, as when the device's storage
 * fails a read (#1069). Nothing is decided from it as if the change weren't
 * there: the read, and what was to follow from it, fails instead.
 */
export class QueueReadFailed extends Error {
  constructor(options?: ErrorOptions) {
    super('A change kept on this device couldn’t be read just now', options);
    this.name = 'QueueReadFailed';
  }
}

/**
 * Changes made offline wait on this device, but this session couldn't take
 * them up (`HeldChanges`), and what was asked would go ahead of one. The
 * operation refused sent nothing.
 */
export class ChangesHeld extends Error {
  constructor(options?: ErrorOptions) {
    super('Changes made offline wait on this device and can’t be read now', options);
    this.name = 'ChangesHeld';
  }
}

/**
 * The changes waiting on a device whose session keeps nothing there, as
 * sealing them again under the person's new key failed for now (#1549). It
 * can't read or send them; the next session may. An entry's name is worked out from
 * what it is for, so this says for a page or folder whether one waits,
 * without opening any. A listing that fails counts as one waiting.
 */
export class HeldChanges {
  readonly #store: Pick<KeptStore, 'queue'>;
  readonly #sealers: readonly KeptSealer[];

  /** `sealers`: the person's current key's and every earlier one's, as a run that stopped may have moved some. */
  constructor(store: Pick<KeptStore, 'queue'>, sealers: readonly KeptSealer[]) {
    this.#store = store;
    this.#sealers = sealers;
  }

  /** How many wait, for the app to say. Fails where the queue can't be listed. */
  count(): Promise<number> {
    return queuedChanges(this.#store);
  }

  /** Whether `refuse` would, for a caller that says so itself, or goes on. */
  holds(ids: readonly string[], kinds?: readonly QueueEntry['kind'][]): Promise<boolean> {
    return this.refuse(ids, kinds).then(
      () => false,
      () => true,
    );
  }

  /** Fails (`ChangesHeld`) while a change to any of `ids` waits, of `kinds` alone if given. */
  async refuse(
    ids: readonly string[],
    kinds: readonly QueueEntry['kind'][] = ['page', ...CHANGE_KINDS],
  ): Promise<void> {
    const waiting = await this.#names();
    if (waiting.size === 0) return;
    const held = ids.some((id) =>
      kinds.some((kind) => this.#sealers.some((by) => waiting.has(entryNameOf(by, kind, id)))),
    );
    if (held) throw new ChangesHeld();
  }

  /** Fails (`ChangesHeld`) while any change waits, for what one that can't be told from the others would undo. */
  async refuseAny(): Promise<void> {
    if ((await this.#names()).size > 0) throw new ChangesHeld();
  }

  /**
   * `tree`, a space's as loaded, without what a waiting delete takes, as
   * `withQueued` shows it, so nobody goes on working in what then goes to the
   * trash. As it is where the queue can't be listed.
   */
  async shown<
    T extends {
      folders: readonly { id: string; parentId: string | null }[];
      pages: readonly { id: string; parentId: string | null }[];
    },
  >(tree: T): Promise<T> {
    const waiting = await this.#names().catch(() => null);
    if (!waiting || waiting.size === 0) return tree;
    const parents = new Map<string, string | null>(
      tree.folders.map((folder) => [folder.id, folder.parentId]),
    );
    const known = new Map<string, boolean>();
    const goes = (id: string): boolean => {
      const before = known.get(id);
      if (before !== undefined) return before;
      // Set first, so folders that go round in a loop end.
      known.set(id, false);
      const above = parents.get(id) ?? null;
      const gone =
        this.#sealers.some((by) => waiting.has(entryNameOf(by, 'delete', id))) ||
        (above !== null && goes(above));
      known.set(id, gone);
      return gone;
    };
    return {
      ...tree,
      folders: tree.folders.filter((folder) => !goes(folder.id)),
      pages: tree.pages.filter(
        (page) => !goes(page.id) && !(page.parentId !== null && goes(page.parentId)),
      ),
    };
  }

  async #names(): Promise<ReadonlySet<string>> {
    try {
      const items = await listOrFail(this.#store.queue);
      return new Set(items.map((item) => item.name).filter((name) => name.startsWith(ENTRY)));
    } catch (error) {
      throw new ChangesHeld({ cause: error });
    }
  }
}

/**
 * A delete that would drop an item for good, made offline and never sent,
 * where the person was told it goes to the trash (#1600). Nothing went.
 */
export class DropsForGood extends Error {
  constructor() {
    super('This was made on this device and isn’t sent yet, so deleting it can’t be undone');
    this.name = 'DropsForGood';
  }
}

/** A move that would put a folder made offline inside itself (#1547). Nothing moved. */
export class InsideItself extends Error {
  constructor() {
    super('It can’t go inside itself, so nothing moved');
    this.name = 'InsideItself';
  }
}

/**
 * A queued Publish whose own request may have gone already, which `discard`
 * doesn't let go of: it may reach readers all the same (#1310).
 */
export class PublishSending extends Error {
  constructor() {
    super('This may already be publishing, so it can’t be canceled now');
    this.name = 'PublishSending';
  }
}

/**
 * One write of a change made of several (`#together`): an entry written over
 * `was`, as it was read before any of them, or null for none, or entries
 * removed, as they were read.
 */
type Step = { write: QueueEntry; was: QueueEntry | null } | { remove: readonly QueueEntry[] };

/**
 * A publish about to go, or be replaced, while the draft it was saving
 * first may have landed, its answer lost: the page's `change` takes that
 * save on as its own, so it is sent again under the same ID, and what was
 * typed after goes on top of it, never as a conflict with itself. It is
 * the change that draft was taken from: whatever ends a change, puts it on
 * another base, or makes one anew stops such a publish first (`orphaned`,
 * #1083).
 */
function handOver(publish: QueuedPublish, change: QueuedPage | null): Step[] {
  if (!publish.draft || !publish.sending || !change || change.sending) return [];
  const { revisionId } = publish.sending;
  const { version, payload } = publish.draft;
  const sending = { revisionId, version, payload, partial: false };
  return [{ write: { ...change, sending }, was: change }];
}

/**
 * `publish` once the page's change that its draft was taken from goes, is
 * put on top of another base, or went already, as an older app leaves it,
 * before another is made: that draft is the person's no more. The publish
 * stops, as one whose draft went without it (`PUBLISH_CHANGED`), with no
 * draft left to send, nor a try of it to hand over, so a change made after
 * takes nothing of it on (#1083). The files only its draft named stay for
 * `reclaim`: the change about to be written may name them again, as one put
 * on another base (#1139).
 */
const orphaned = (publish: QueuedPublish): QueuedPublish =>
  publish.draft
    ? { ...publish, draft: null, draftHead: null, sending: null, failure: PUBLISH_CHANGED }
    : publish;

/**
 * The stop of `publish` as its page's change goes or moves (`orphaned`),
 * before that is written. In one change with it (`#together`), so should
 * that fail, the change left on its old base still has its draft go first,
 * and a try that landed is still answered as itself (#1138).
 */
const orphan = (publish: QueuedPublish | null): Step[] =>
  publish?.draft ? [{ write: orphaned(publish), was: publish }] : [];

/** What `OfflineQueue.saveDraft` saves. */
type DraftSave = {
  page: PageRef;
  basedOn: RevisionId;
  region: Region | null;
  payload: PagePayload;
  seen: number | null;
  onTop?: boolean;
  linkChoices?: ReadonlyMap<string, PageId>;
  /** Made from a live session's document: what is kept beside it; left as it was when absent. */
  live?: KeptLive | null;
  /**
   * With `live`: whether that base may count another's text as the person's
   * (`inDoubt`, #1199), recorded beside the entry; left as it was when absent.
   */
  liveInDoubt?: boolean;
  /** With `live`: the texts its session may share with it (`TypedLive`, #1988); left as they were when absent. */
  liveServed?: readonly Served[];
  /**
   * Kept stopped as a conflict, never sent until the person merges it (a
   * provisional document), or, false, sendable whatever stopped it before;
   * left as it was when absent.
   */
  stopped?: boolean;
  /**
   * An ID a request for this very save may have gone under already, its
   * answer lost or unreadable: the change waits as being sent under it, as
   * `lost` keeps one, so it goes again under it and a `duplicate` says it
   * landed (#1049). Not where the change is being sent already, nor for a
   * page made offline, whose drafts can't have gone before it was made.
   */
  revisionId?: RevisionId;
  /**
   * The payload is `basedOn`'s own, changed (a page renamed from its menu,
   * #816): never moved onto a change of the page that landed meanwhile, whose
   * text it doesn't hold. Sent on `basedOn`, a draft saved since meets the
   * usual conflict.
   */
  asBased?: boolean;
};

/** What `OfflineQueue.publish` queues. */
type PublishOrder = {
  page: PageRef;
  title: string;
  draftHead: RevisionId;
  /** Only the page's change at this version, as it was just saved, never one saved into since. */
  version?: number;
  /** Only over this publication (`QueuedPublish.publishedOn`). */
  publishedOn?: RevisionId;
  /** What it ticks, for history (`QueuedPublish.change`). */
  change?: ChangeSummary;
  /** The ticks' publications it may go over besides (`QueuedPublish.orOn`). */
  orOn?: readonly RevisionId[];
  /** Sent already, under this ID, and its answer lost: kept as sent, of `draftHead` (#1913). */
  revisionId?: RevisionId;
};

/**
 * Changes made offline, waiting on the device for the account it keeps
 * for (ADR 0009, decision 7): new folders, new pages and drafts, one entry
 * per page, and folders renamed and pages and folders deleted, one entry
 * each (`QueueKey`), each sealed like any kept item, with the files added
 * offline, sealed for their page's draft. Entries go to the server in the order
 * made (`send`), each with the IDs it recorded before its request, so an
 * answer lost on the way is told from a change that never landed.
 *
 * What the app writes goes in through the page writer (`createPageWriter`),
 * which decides what goes here; whatever only reads the queue takes a
 * `QueueReader`.
 */
export class OfflineQueue {
  readonly #store: KeptStore;
  readonly #sealer: KeptSealer;
  readonly #installationId: InstallationId;
  readonly #listeners = new Set<(event: QueueEvent) => void>();
  // Each page whose change landed and went: the draft that change was based
  // on, and the version that landed, so a save already on its way into it,
  // on that same base, goes on top of what landed.
  readonly #landedOn = new Map<
    PageId,
    { base: RevisionId; landed: RevisionId; version: number; at: number }
  >();
  /** Which version of its change each page made here was made with (#1817). */
  readonly firstLanded: FirstLanded;
  readonly typedLive: TypedLive;
  /** What was published of the person's ticks since the vault opened (#1920). */
  readonly ticksSent = new TicksSent();
  #closed = false;
  // Aborted as the queue closes, which ends a wait for the rate limit.
  readonly #closing = new AbortController();
  #last = 0;
  // While a send runs that another tab may take over from (`KeptStore.sending`).
  #sender: Sender | undefined;
  // While a send runs: whether a tab is in a page's live session.
  #held: ((pageId: PageId) => Promise<boolean>) | undefined;
  // When each file held here was last uploaded from this session, by hash.
  readonly #uploaded = new Map<string, number>();
  // The pages whose change waits for a file that can't be read here for now:
  // as it is tried again, the files that went up lately don't go again (#1840).
  readonly #unread = new Set<string>();
  // For each folder's delete that waits for text held back in it (`#mayWait`),
  // by the folder: of which delete, as one pressed again waits afresh, for
  // which pages, how long it has waited, and when it last looked.
  readonly #waits = new Map<
    string,
    { at: number; pages: string[]; waited: number; looked: number }
  >();

  constructor(store: KeptStore, sealer: KeptSealer, installationId: InstallationId) {
    this.#store = store;
    this.#sealer = sealer;
    this.#installationId = installationId;
    this.firstLanded = new FirstLanded(store.queue, sealer);
    this.typedLive = new TypedLive(store.queue, sealer);
  }

  /** Hear of each change to the queue made here, until the returned function is called. */
  subscribe(listener: (event: QueueEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  #emit(event: QueueEvent) {
    for (const listener of this.#listeners) listener(event);
  }

  /**
   * The session ended: nothing more is sent, and no write begins, though a
   * change of several under way is finished (`#together`). What's queued
   * stays, sealed. A write asked for after this throws `QueueClosed`.
   */
  close(): void {
    this.#closed = true;
    this.#closing.abort();
    this.#listeners.clear();
  }

  // The store's queue items, to write into: none once closed, so a change
  // after a lock is never said kept (#670). A removal alone still works
  // (`#remove`), as a session's last clean-up does: what it removes is gone
  // either way. One the person asked for doesn't (`#together`), as with the
  // keys wiped it would find nothing by its name, and say it is gone.
  #writable() {
    if (this.#closed) throw new QueueClosed();
    return this.#store.queue;
  }

  // Before each of a send's writes, as its requests do (`#whileSending`): throws once another tab
  // took over sending, as from one that stalled, or that can't be told, and
  // from then on for the rest of this send (`untilRefused`, #1597). What it
  // had under way is then as one whose answer was lost: the next send takes
  // it up under the IDs recorded for it.
  async #stillSending() {
    if (this.#sender && !(await this.#sender.still())) throw new SendingTaken();
  }

  // `ctx` for a send another tab may take over from: each request asks
  // first, one that is left once the send has ended too, as of two asked
  // for at once whose other failed. Offline, none waits for the connection.
  // Locked as it asked, none goes, as where a wait ended just before (`#waitingOut`).
  // One held back counts as unanswered: what the person does meanwhile may wait on
  // the same load of a space's keys (`spaceKeys`), and is kept here then.
  #whileSending(ctx: ClientContext, sender: Sender): ClientContext {
    const { api } = ctx;
    const ask = async <T>(request: () => Promise<T>): Promise<T> => {
      const goes = (await sender.still()) && sender.online();
      if (this.#closed) throw new QueueClosed();
      if (!goes) throw new ApiError(0, 'network', 'Not sent: offline, or another tab sends now');
      return request();
    };
    const sending: ApiClient = {
      call: ((...args: Parameters<ApiClient['call']>) =>
        ask(() => api.call(...args))) as ApiClient['call'],
      upload: (...args) => ask(() => api.upload(...args)),
      download: (...args) => ask(() => api.download(...args)),
    };
    return { ...ctx, api: sending };
  }

  // The queue's turn, for what a send records or removes. What the person
  // does here meanwhile takes `queueExclusive` itself, whoever sends.
  async #sendTurn<T>(work: () => Promise<T>): Promise<T> {
    const sender = this.#sender;
    if (!sender) return this.#store.queueExclusive(work);
    try {
      return await sender.queueExclusive(async () => {
        await this.#stillSending();
        return work();
      });
    } catch (error) {
      // Taken over within the turn, whose write was refused for that.
      await this.#stillSending();
      throw error;
    }
  }

  // An item's own entry keeps the name it always had, so queues kept before
  // other kinds existed still open.
  #entryName = ({ kind, id }: QueueKey) => entryNameOf(this.#sealer, kind, id);
  #blobName = (blobHash: string) => blobNameOf(this.#sealer, blobHash);
  #madeInName = (pageId: PageId) => madeInNameOf(this.#sealer, pageId);

  // What is kept beside `entry` of the region its page was made in: null if
  // nothing is, or only for another entry of the page, and `'damaged'` if
  // it is there and can't be opened or read. One that can't be read for now
  // throws (`QueueReadFailed`).
  async #keptMadeIn(entry: QueuedPage): Promise<{ region: Region | null } | 'damaged' | null> {
    const name = this.#madeInName(entry.id);
    const sealed = await this.#readSealed(name);
    if (sealed === null) return null;
    const opened = this.#sealer.open(name, sealed);
    const kept = opened && madeInOf(opened);
    if (!kept) return 'damaged';
    return kept.at === entry.at ? { region: kept.region } : null;
  }

  // The region `entry`'s page was made in, kept beside it, `'unknown'` if
  // one kept says none is known, or null if none is kept, or one only for
  // another entry of the page. One that can't be read for now, or there and
  // unreadable, as damaged, throws, so nothing goes past it (#1133).
  async #madeIn(entry: QueuedPage): Promise<Region | 'unknown' | null> {
    const kept = await this.#keptMadeIn(entry);
    if (kept === 'damaged') {
      const name = this.#madeInName(entry.id);
      throw new QueueReadFailed({ cause: new Error(`${name} could not be read`) });
    }
    if (kept === null) return null;
    return kept.region ?? 'unknown';
  }

  // Keep `region` as the one `entry`'s page was made in, or null for none
  // known (`MadeInJson`). Only from within `queueExclusive`.
  async #keepMadeIn(entry: QueuedPage, region: Region | null) {
    const name = this.#madeInName(entry.id);
    const kept = { at: entry.at, region };
    await this.#writable().write(name, this.#sealer.seal(name, utf8(JSON.stringify(kept))));
  }

  // Before a creation's request goes, sealed in `region`: kept as where the
  // page is made, so its files' saves go only there, whatever answer comes
  // back, or none (#1170). One rule for every try, as tabs that each send,
  // or one that took over from another, may have tries of the same IDs under way at once, none knowing of the
  // others': what is kept stays if it is this same region, or none known;
  // with nothing kept, a first try (`fresh`) keeps its region, and a try
  // again under the IDs of one that may have landed, as one sent by an app
  // from before this, keeps none known. Kept for a region other than this,
  // or damaged, either try may be the one that lands: none is known, so its
  // files go nowhere, while the page itself still goes. Once made by a
  // request answered, the region it was made in is kept (`#landed`). So no
  // creation's request goes unless what is kept beside it holds for it,
  // written in the same turn that checks it is still that try: one made,
  // made again, or let go of since, as by another tab that found it never
  // went, is withdrawn, unsent (`TryWithdrawn`). One that can't be read or
  // written for now throws, so the request waits.
  async #sealedIn(entry: QueuedPage, region: Region, fresh: boolean) {
    await this.#sendTurn(async () => {
      const current = await this.#page(entry.id);
      const still =
        current?.at === entry.at &&
        current.newPage !== null &&
        current.sending !== null &&
        current.sending.revisionId === entry.sending?.revisionId;
      if (!still) throw new TryWithdrawn();
      const kept = await this.#keptMadeIn(current);
      // One this device couldn't write waits, unsent, for the next send, as
      // one it couldn't read: it is no refusal of the server's (#1741).
      const keep = (to: Region | null) =>
        this.#keepMadeIn(current, to).catch((error: unknown) => {
          throw new QueueReadFailed({ cause: error });
        });
      if (kept === null) return keep(fresh ? region : null);
      if (kept !== 'damaged' && (kept.region === null || sameRegion(kept.region, region))) return;
      await keep(null);
    });
  }

  // Stop `entry`, a page its try `attempt` made that is in the trash. That
  // try stays recorded: once what the page was made in is restored, it is
  // found made, and what was typed since goes on top of it. `madeIn`, the
  // region kept for that try, is kept again after, as one sealed elsewhere
  // since left none known (`#sealedIn`). Best effort, and only once it has
  // stopped: left as none known, its files wait for the person.
  async #stopTrashed(entry: QueuedPage, attempt: RevisionId, madeIn: Region | null) {
    await this.#stop(entry, { kind: 'gone' }, { attempt, keep: true });
    if (!madeIn) return;
    await this.#sendTurn(async () => {
      const current = await this.#page(entry.id);
      if (current?.at !== entry.at || !current.newPage) return;
      const kept = await this.#keptMadeIn(current);
      if (kept !== 'damaged' && kept?.region === null) await this.#keepMadeIn(current, madeIn);
    }).catch(() => {});
  }

  #inDoubtName = (pageId: PageId) => inDoubtNameOf(this.#sealer, pageId);

  /**
   * Whether the base kept beside `entry` (`live`) may count another's text
   * as the person's (#1199). One there that can't be opened or parsed, as
   * damaged, counts as in doubt; a read that fails for now throws.
   */
  async inDoubt(entry: QueuedPage): Promise<boolean> {
    if (!entry.live) return false;
    return this.#store.queueExclusive(async () => {
      // Read in turn with the entry: one changed or gone since the caller
      // read it, as discarded in another window, is stale, and so is what
      // the caller would do with it.
      const current = await this.#page(entry.id);
      if (!current || current.at !== entry.at || current.version !== entry.version) {
        throw new Error('The change waiting here changed meanwhile');
      }
      const doubt = await this.#readDoubt(entry.id);
      if (doubt === 'damaged') return true;
      const live = current.live;
      return (
        doubt !== null && live != null && doubt.bases.some((mark) => sameMark(mark, markOf(live)))
      );
    });
  }

  // What says the page's entry's bases are in doubt, or null if nothing
  // does. One there that can't be opened or parsed is `damaged`; a read
  // that fails for now throws.
  async #readDoubt(pageId: PageId): Promise<z.output<typeof InDoubtJson> | 'damaged' | null> {
    const name = this.#inDoubtName(pageId);
    const sealed = await this.#readSealed(name);
    if (sealed === null) return null;
    const opened = this.#sealer.open(name, sealed);
    const bases = opened && doubtBases(opened);
    return bases ? { bases } : 'damaged';
  }

  async #writeDoubt(pageId: PageId, doubt: z.output<typeof InDoubtJson>) {
    const name = this.#inDoubtName(pageId);
    await this.#writable().write(name, this.#sealer.seal(name, utf8(JSON.stringify(doubt))));
  }

  // Before `entry` is written with a base in doubt (`true`): that base is
  // added to those marked for the page, so it is marked whether the write
  // lands or fails. One that can't be opened, as damaged, marked whatever
  // base `before` held. A read that fails for now fails the save, as written
  // over, a base marked would be lost. Only from within `queueExclusive`.
  async #doubt(entry: QueuedPage, inDoubt: boolean | undefined, before: QueuedPage | null) {
    if (inDoubt !== true || !entry.live) return;
    const mark = markOf(entry.live);
    const read = await this.#readDoubt(entry.id);
    const bases =
      read === 'damaged' ? (before?.live ? [markOf(before.live)] : []) : (read?.bases ?? []);
    if (bases.some((kept) => sameMark(kept, mark))) return;
    await this.#writeDoubt(entry.id, { bases: [...bases, mark] });
  }

  // Once `entry` is written with a base not in doubt (`false`): that base's
  // mark goes, as best it can, and the others stay. One left only makes a
  // later join ask for Merge…. Only from within `queueExclusive`.
  async #undoubt(entry: QueuedPage, inDoubt: boolean | undefined) {
    if (inDoubt !== false || !entry.live) return;
    const mark = markOf(entry.live);
    try {
      const read = await this.#readDoubt(entry.id);
      if (read === null || read === 'damaged') return;
      const bases = read.bases.filter((kept) => !sameMark(kept, mark));
      if (bases.length === read.bases.length) return;
      if (bases.length > 0) await this.#writeDoubt(entry.id, { bases });
      else await this.#store.queue.remove([this.#inDoubtName(entry.id)]);
    } catch {
      // Left marked.
    }
  }

  // A new entry's first version: never one an entry for the page had before,
  // so a window that saw an entry that went can't take a new one for it.
  #firstVersion() {
    return Date.now() * 1000 + Math.floor(Math.random() * 1000);
  }

  // Each later than the one before, so entries keep the order they were made in.
  #at() {
    this.#last = Math.max(Date.now(), this.#last + 1);
    return this.#last;
  }

  // As `#at`, and later than every entry here, whatever the device's clock was
  // set to since they were made: which came first, a folder's delete or a
  // move's stop, says whether the delete goes (`mayKeep`, #1535). An entry
  // that can't be read for now doesn't count. Only from within `queueExclusive`.
  async #atAfterAll() {
    for (const { at } of await this.#entries({ lenient: true })) {
      this.#last = Math.max(this.#last, at);
    }
    return this.#at();
  }

  // The entry under `name`, or null if there's none, or it can't be opened
  // or parsed, as one sealed under another key: that counts as none for
  // good. A read that fails for now throws (`QueueReadFailed`), so nothing
  // is decided as if the entry weren't there (#1069).
  async #read(name: string): Promise<QueueEntry | null> {
    return this.#entryIn(name, await this.#readSealed(name));
  }

  // The entry `sealed` holds, read as `name`, or null as `#read` says.
  #entryIn(name: string, sealed: Uint8Array | null): QueueEntry | null {
    const plaintext = sealed && this.#sealer.open(name, sealed);
    return plaintext && parsedEntry(plaintext);
  }

  // The entry under `name`, or null only if there's none: one that can't
  // be read or opened throws, as for a caller about to write over it.
  async #readStrict(name: string): Promise<QueueEntry | null> {
    const sealed = await this.#readSealed(name);
    if (sealed === null) return null;
    const plaintext = this.#sealer.open(name, sealed);
    if (!plaintext) throw new Error(`The queued change ${name} could not be opened`);
    return QueueEntryJson.parse(JSON.parse(decodeUtf8(plaintext, 'queued change')));
  }

  async #readSealed(name: string): Promise<Uint8Array | null> {
    try {
      return await this.#store.queue.read(name);
    } catch (error) {
      throw new QueueReadFailed({ cause: error });
    }
  }

  async #write(entry: QueueEntry) {
    const items = this.#writable();
    const { name, sealed } = this.#sealed(entry);
    await items.write(name, sealed);
  }

  #sealed(entry: QueueEntry) {
    const name = this.#entryName(entry);
    return { name, sealed: this.#sealer.seal(name, utf8(JSON.stringify(entry))) };
  }

  /**
   * `steps`, writes that make one change to the queue, in order: all of
   * them or none. Refused (`QueueClosed`) where the session ended before
   * the first. Once that went, a lock stops none of the rest: everything is
   * named and sealed at once, before any of it is written, as the lock
   * wipes the keys, and a name worked out from wiped keys is nothing's
   * (#1715, #1716). Should one fail, as when the device's storage does, each
   * entry is put back as it was, as best it can: nothing else writes the
   * queue meanwhile, in this turn. An app killed between two leaves the
   * first ones, so what takes the place of an entry goes before its
   * removal. Everything is read before this. Only from within
   * `queueExclusive`.
   */
  async #together(steps: readonly Step[]) {
    if (steps.length === 0) return;
    const items = this.#writable();
    // Each entry these touch, as it was before the first that does.
    const before = new Map<string, Uint8Array | null>();
    const was = (name: string, entry: QueueEntry | null) => {
      if (!before.has(name)) before.set(name, entry && this.#sealed(entry).sealed);
    };
    const run = steps.map((step) => {
      if ('write' in step) {
        const { name, sealed } = this.#sealed(step.write);
        was(name, step.was);
        return () => items.write(name, sealed);
      }
      const names = step.remove.map((entry) => {
        const name = this.#entryName(entry);
        was(name, entry);
        return name;
      });
      return () => items.remove(names);
    });
    try {
      for (const go of run) await go();
    } catch (error) {
      for (const [name, sealed] of [...before].reverse()) {
        await (sealed ? items.write(name, sealed) : items.remove([name])).catch(() => {});
      }
      throw error;
    }
    await this.#removed(steps.flatMap((step) => ('remove' in step ? step.remove : [])));
  }

  /**
   * Every entry, in the order made, for what shows them. One that doesn't
   * open, or can't be read for now, counts as none: the queue's own reads,
   * which decide what it writes, sends or deletes, never do (`#entries`).
   */
  async entries(): Promise<QueueEntry[]> {
    return this.#entries({ lenient: true });
  }

  /**
   * `entries`, for a list that stays on screen: a queue that can't be listed
   * for now fails (`QueueReadFailed`), in every store, so whoever shows it
   * keeps the last list, never an empty one (#1600).
   */
  async entriesOrFail(): Promise<QueueEntry[]> {
    return this.#entries({ lenient: true, listed: await this.#listNow() });
  }

  // What the queue holds, or `QueueReadFailed` where it can't be listed for
  // now, which the desktop's `list` answers as empty.
  async #listNow(): Promise<KeptItem[]> {
    try {
      return await listOrFail(this.#store.queue);
    } catch (error) {
      throw new QueueReadFailed({ cause: error });
    }
  }

  // This session reads the queue, so what a run counted as not to be read
  // (`sealQueueAgain`) counts from the start again: it may read any of it,
  // now or later, or write it anew. `names` is what the queue holds. A note
  // under another key goes as well, as for a tab still under the earlier one.
  async #uncount(names: readonly string[]) {
    const notes = names.filter((name) => name.startsWith(UNREAD));
    if (notes.length === 0) return;
    const { queue } = this.#store;
    const at = { listed: new Set(names), prefix: UNREAD };
    await UnreadCount.take(queue, this.#sealer, 'unread', at).catch(() => {});
    const own = ['unread', 'unread void'].map((what) => UNREAD + this.#sealer.name(what));
    const others = notes.filter((name) => !own.includes(name));
    if (others.length > 0) await queue.remove(others).catch(() => {});
  }

  // Every entry, in the order made. One that can't be read for now fails
  // the lot (`QueueReadFailed`), unless `lenient`. `listed`: what the queue
  // holds, for a caller that must know it could be listed (`#listNow`).
  async #entries({
    lenient = false,
    listed,
  }: { lenient?: boolean; listed?: KeptItem[] } = {}): Promise<QueueEntry[]> {
    const all = (listed ?? (await this.#store.queue.list())).map((item) => item.name);
    await this.#uncount(all);
    const names = all.filter((name) => name.startsWith(ENTRY));
    const entries = await Promise.all(
      names.map((name) => (lenient ? orNone(this.#read(name)) : this.#read(name))),
    );
    return entries.filter((entry) => entry !== null).sort((a, b) => a.at - b.at);
  }

  /** What this device went on without, as it couldn't be read for good, until dismissed (#1613). */
  async lostItems(): Promise<Lost[]> {
    return readLost(this.#store, this.#sealer);
  }

  /** The person saw `lost`, as `lostItems` gave it. */
  async dismissLost(lost: readonly Lost[]): Promise<void> {
    await this.#store.queueExclusive(() => {
      this.#writable();
      return dismissLost(this.#store, this.#sealer, lost);
    });
  }

  /**
   * A page's or folder's own entry, made offline or holding its draft, or
   * null, for what shows it: one that can't be read for now counts as none.
   */
  async entry(id: PageId | FolderId): Promise<QueuedPage | QueuedFolder | null> {
    return orNone(this.#entry(id));
  }

  /**
   * Whether the queue still holds `revisionId`, a try it recorded for
   * `pageId`, as the page's own (`holdsTry`, #1155). The page's change and
   * publish read in one turn, and either that can't be read throws, never
   * counting as none, so the caller keeps the try as held.
   */
  async holdsTry(pageId: PageId, revisionId: RevisionId): Promise<boolean> {
    return this.#store.queueExclusive(async () => {
      const change = await this.#readStrict(this.#entryName({ kind: 'page', id: pageId }));
      const publish = await this.#readStrict(this.#entryName({ kind: 'publish', id: pageId }));
      const own = [change, publish].filter(
        (entry): entry is QueueEntry => entry !== null && entry.id === pageId,
      );
      return holdsTry(own, revisionId);
    });
  }

  async #entry(id: PageId | FolderId): Promise<QueuedPage | QueuedFolder | null> {
    const entry = await this.#read(this.#entryName({ kind: 'page', id }));
    return entry?.kind === 'page' || entry?.kind === 'folder' ? entry : null;
  }

  /**
   * Every entry waiting for a page or folder: its own, and each change to
   * it, in the order made. One that can't be read for now counts as none.
   */
  async waiting(id: PageId | FolderId): Promise<QueueEntry[]> {
    const read = await Promise.all([
      this.entry(id),
      ...CHANGE_KINDS.map((kind) => orNone(this.#keyed({ kind, id }))),
    ]);
    return read.filter((entry) => entry !== null).sort((a, b) => a.at - b.at);
  }

  /**
   * Every entry waiting for a page or folder, as `waiting` gives them, for
   * a decision that writes on what it finds, as whether a Publish goes to
   * the server or into the queue: one that can't be read for now fails the
   * lot (`QueueReadFailed`), never counting as none.
   */
  async waitingNow(id: PageId | FolderId): Promise<QueueEntry[]> {
    const read = await Promise.all([
      this.#entry(id),
      ...CHANGE_KINDS.map((kind) => this.#keyed({ kind, id })),
    ]);
    return read.filter((entry) => entry !== null).sort((a, b) => a.at - b.at);
  }

  /**
   * Whether a move, or a page's text, in `spaceId` waits to be sent, for a
   * folder's delete pressed online, which then goes into the queue, to be
   * sent after it, as one made offline is: the move may take its item out of
   * the folder, or into it, and the text may be of a page in it, which would
   * go to the trash without it (#1997), and nothing on this device says which
   * folder the server has an item in (#1306). Not one that stopped: a moved
   * item is shown where the server has it then, and text waits for the
   * person. An entry that can't be read for now, or a queue that can't be
   * listed, fails it (`QueueReadFailed`), never counting as none.
   */
  async goesBeforeFolder(spaceId: SpaceId): Promise<boolean> {
    return (await this.entriesNow()).some(
      (entry) =>
        (entry.kind === 'move' || entry.kind === 'page') &&
        entry.spaceId === spaceId &&
        entry.failure === null,
    );
  }

  /**
   * Every entry, in the order made, for a decision that writes on what it
   * finds, as `waitingNow` is for one item: an entry that can't be read for
   * now, or a queue that can't be listed, fails it (`QueueReadFailed`).
   */
  async entriesNow(): Promise<QueueEntry[]> {
    return this.#entries({ listed: await this.#listNow() });
  }

  // The entry under `key`, or null.
  async #keyed(key: QueueKey): Promise<QueueEntry | null> {
    const entry = await this.#read(this.#entryName(key));
    return entry?.kind === key.kind && entry.id === key.id ? entry : null;
  }

  async #page(pageId: PageId): Promise<QueuedPage | null> {
    const entry = await this.#entry(pageId);
    return entry?.kind === 'page' ? entry : null;
  }

  async #rename(folderId: FolderId): Promise<QueuedRename | null> {
    const entry = await this.#keyed({ kind: 'rename', id: folderId });
    return entry?.kind === 'rename' ? entry : null;
  }

  async #publish(pageId: PageId): Promise<QueuedPublish | null> {
    const entry = await this.#keyed({ kind: 'publish', id: pageId });
    return entry?.kind === 'publish' ? entry : null;
  }

  /**
   * Save `payload`, the draft of `page` as typed, on this device. Into the
   * page's entry if it has one, keeping its base, unless the person chose
   * to save theirs on top of someone else's after a conflict (`onTop`, or
   * an entry stopped as one): then `basedOn`.
   * Otherwise a new entry on top of `basedOn`. `seen` is the entry's version
   * the caller last saw, or null if it saw none: an entry another tab or
   * window saved into since, or made, is a conflict (`stale-head`), as the
   * server would answer. Returns the entry's version now.
   */
  async saveDraft(save: DraftSave): Promise<number> {
    const { entry, made } = await this.#store.queueExclusive(() => this.#saveDraft(save));
    this.#saved(entry, made);
    // Kept as sent under the caller's ID, as `lost` keeps one.
    if (save.revisionId && entry.sending?.revisionId === save.revisionId) {
      const { spaceId, pageId } = save.page;
      const { basedOn } = entry;
      this.#emit({ kind: 'recorded', spaceId, pageId, revisionId: save.revisionId, basedOn });
    }
    return entry.version;
  }

  /**
   * What was ticked while reading, or a page renamed from its menu (#816),
   * saved as the page's draft on this device as `saveDraft` saves it, and
   * with `publish`, its publish queued as `publish` queues it, both at once
   * (#700), so another tab can't type between them and leave the change
   * saved but never published.
   */
  async saveTicked(
    save: DraftSave,
    publish: Omit<PublishOrder, 'version'> | null,
  ): Promise<number> {
    if (publish && publish.page.pageId !== save.page.pageId) {
      throw new Error('What was ticked publishes its own page only');
    }
    const { entry, made } = await this.#store.queueExclusive(async () => {
      // Only over the entry as the caller saw it: not one another tab
      // dropped since, nor one whose publish isn't the ticks' own (#700).
      const before = await this.#page(save.page.pageId);
      const waiting = await this.#publish(save.page.pageId);
      if (
        (before?.version ?? null) !== save.seen ||
        (waiting && (!waiting.publishedOn || (waiting.draft?.version ?? null) !== save.seen)) ||
        // In place of a publish waiting alone (`orOn`) only while that waits, or was sent (#1913).
        (publish && !before && !publish.orOn?.length && !waiting !== !publish.orOn)
      ) {
        throw new ApiError(409, 'stale-head', 'This page was changed in another window');
      }
      // The change and its publish in one: should either fail, both are as
      // they were, never the ticks alone, and so is a publish the save
      // stopped (#1135).
      return this.#saveDraft(save, (change, stopped) =>
        publish
          ? this.#publishSteps(
              { ...publish, version: change.version },
              { change, before: stopped !== undefined ? stopped : waiting },
            )
          : [],
      );
    });
    this.#saved(entry, made || publish !== null);
    return entry.version;
  }

  #saved(entry: QueuedPage, made: boolean) {
    this.#emit({ kind: 'saved', entry });
    if (made) this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
  }

  // `saveDraft` itself, in one change with what `then` adds to it, given
  // the entry as written, and the page's publish as this leaves it, where
  // it read it. Only from within `queueExclusive`.
  async #saveDraft(
    {
      page,
      basedOn,
      region,
      payload,
      seen,
      onTop = false,
      linkChoices,
      live,
      liveInDoubt,
      liveServed,
      stopped,
      asBased = false,
      revisionId: tried,
    }: DraftSave,
    then: (entry: QueuedPage, publish: QueuedPublish | null | undefined) => Step[] = () => [],
  ): Promise<{ entry: QueuedPage; made: boolean }> {
    const picks = Object.fromEntries(linkChoices ?? []);
    // Read strictly: one that fails to read for now isn't written over.
    const read = await this.#readStrict(this.#entryName({ kind: 'page', id: page.pageId }));
    const before = read?.kind === 'page' ? read : null;
    if (before && before.version !== seen) {
      throw new ApiError(409, 'stale-head', 'This page was changed in another window');
    }
    // On a page's first draft, made with text the caller never saw (#1817).
    if (!before && !onTop && (await this.firstLanded.lacks(page.pageId, basedOn, seen))) {
      throw new ApiError(409, 'stale-head', 'This page was changed in another window');
    }
    // Only a page the server has: one made offline goes on top of nothing.
    const rebased =
      (onTop || before?.failure?.kind === 'conflict') &&
      before !== null &&
      before.newPage === null &&
      before.basedOn !== basedOn;
    // Put on another base, its publish of the draft as it stood stops; so
    // does one whose change went before this one is made, as an older app
    // leaves it (#1083). Read before anything is written.
    const publish = rebased || !before ? await this.#publish(page.pageId) : undefined;
    // The change the caller saw landed and went just now: this goes on top
    // of it, if the caller hadn't heard yet and is still on its base. One the
    // caller never saw, as another window's, isn't in its text: on its own
    // base, this meets it as a conflict (#1235).
    const went = before || asBased ? undefined : this.#landedOn.get(page.pageId);
    if (!asBased) this.#landedOn.delete(page.pageId);
    const landed =
      went?.base === basedOn &&
      seen !== null &&
      seen >= went.version &&
      Date.now() - went.at < LANDING_MS
        ? went.landed
        : undefined;
    // The person put theirs on top of the base it stopped on (Merge…, Save mine on top): settled.
    const settled = onTop && before?.failure?.kind === 'conflict' && before.basedOn === basedOn;
    const entry: QueuedPage = before
      ? {
          ...before,
          ...(settled && { failure: null }),
          payload,
          picks,
          version: before.version + 1,
          // What was being sent on the old base is the person's no more,
          // nor is the base its text was merged from.
          ...(rebased && { basedOn, failure: null, sending: null, live: null }),
          ...(live !== undefined && { live }),
          // Saved into by a view outside the session after it was put in: the
          // session holds the change as it was then, the base of what's new.
          ...(!rebased &&
            live === undefined &&
            before.live?.putIn && {
              live: {
                base: before.payload,
                typed: asPicked(before),
                sessionId: before.live.putIn.sessionId,
                joinId: before.live.putIn.joinId,
                baseSeq: before.live.putIn.seq,
                seq: before.live.putIn.seq,
                putIn: null,
              },
            }),
        }
      : {
          kind: 'page',
          id: page.pageId,
          spaceId: page.spaceId,
          newPage: null,
          basedOn: landed ?? basedOn,
          region,
          payload,
          version: this.#firstVersion(),
          sending: null,
          picks,
          failure: null,
          at: this.#at(),
          live: live ?? null,
        };
    const sent: QueuedPage =
      tried && !entry.sending && !entry.newPage
        ? {
            ...entry,
            sending: { revisionId: tried, version: entry.version, payload, partial: false },
          }
        : entry;
    const kept: QueuedPage =
      stopped === undefined ? sent : { ...sent, failure: stopped ? { kind: 'conflict' } : null };
    // What says its base is in doubt goes first: a write that fails then leaves no entry that hides it.
    await this.#doubt(kept, liveInDoubt, before);
    await this.#together([
      ...orphan(publish ?? null),
      { write: kept, was: before },
      ...then(kept, publish && orphaned(publish)),
    ]);
    await this.#undoubt(kept, liveInDoubt);
    if (liveServed) await this.typedLive.keep(kept, liveServed);
    return { entry: kept, made: !before || rebased || stopped !== undefined };
  }

  /**
   * A draft view's save of `page` got no answer: keep it as an entry
   * already being sent under `revisionId`, so the next send resends it under
   * the same ID, and a `duplicate` then says it landed. Refused
   * (`stale-head`) where another tab or window made an entry for the page
   * meanwhile, which this save, sent with none waiting, never saw: the
   * caller keeps its draft, to merge with that change.
   */
  async lost({
    page,
    basedOn,
    region,
    payload,
    revisionId,
    linkChoices,
    live,
    liveInDoubt,
  }: {
    page: PageRef;
    basedOn: RevisionId;
    region: Region | null;
    payload: PagePayload;
    revisionId: RevisionId;
    linkChoices?: ReadonlyMap<string, PageId>;
    live?: KeptLive | null;
    /** As `saveDraft` takes it. */
    liveInDoubt?: boolean;
  }): Promise<number> {
    const first = this.#firstVersion();
    const entry = await this.#store.queueExclusive(async () => {
      // Read strictly: one that fails to read for now isn't written over.
      if (await this.#readStrict(this.#entryName({ kind: 'page', id: page.pageId }))) {
        throw new ApiError(409, 'stale-head', 'This page was changed in another window');
      }
      // A publish whose change went, as an older app leaves it, stops (#1083).
      const publish = await this.#publish(page.pageId);
      const entry: QueuedPage = {
        kind: 'page',
        id: page.pageId,
        spaceId: page.spaceId,
        newPage: null,
        basedOn,
        region,
        payload,
        version: first,
        sending: { revisionId, version: first, payload, partial: false },
        picks: Object.fromEntries(linkChoices ?? []),
        failure: null,
        at: this.#at(),
        live: live ?? null,
      };
      await this.#doubt(entry, liveInDoubt, null);
      await this.#together([...orphan(publish), { write: entry, was: null }]);
      await this.#undoubt(entry, liveInDoubt);
      return entry;
    });
    this.#emit({ kind: 'recorded', ...page, revisionId, basedOn });
    this.#emit({ kind: 'changed', spaceId: page.spaceId, id: page.pageId });
    return entry.version;
  }

  /**
   * The page's own draft entry as it is now, read in turn with the queue's
   * sending, so one that is not `sending` now is not sent until a tab that
   * holds the page's live lock lets it go (ADR 0015 decision 1).
   */
  async entryNow(pageId: PageId): Promise<QueuedPage | null> {
    return this.#store.queueExclusive(() => orNone(this.#page(pageId)));
  }

  /**
   * The page's own draft entry as a live join puts it in (`entryNow`), read
   * in one turn with the page's publish: `publishTry` says whether that
   * publish holds a try of its draft, stopped or not, which a dismissal or
   * a press of Publish hands to this change (`handOver`), to go under its
   * ID with what was typed after. Such a change goes into no session until
   * that try is settled, as one being sent (#1226). While the page's live
   * lock is held, no publish records a try (`#recordPublish`).
   *
   * A draft that can't be read for now fails (`QueueReadFailed`), never
   * counting as none: the join would open on the change's text as if it were
   * the draft the change is based on (#1233).
   */
  async joinEntry(pageId: PageId): Promise<{ entry: QueuedPage | null; publishTry: boolean }> {
    return this.#store.queueExclusive(async () => {
      const entry = await this.#page(pageId);
      // One that can't be read for now may hold one: the change waits.
      const publish = await this.#publish(pageId).catch((error: unknown) => {
        if (error instanceof QueueReadFailed) return 'unread' as const;
        throw error;
      });
      const publishTry = publish === 'unread' || (!!publish?.draft && publish.sending !== null);
      return { entry, publishTry };
    });
  }

  /**
   * The entry at `version` went into the page's live session: `live`, kept
   * beside it, says as which change (`putIn`). Recorded without a new
   * version, so a draft view saving into it still can, and a later join
   * doesn't put it in again.
   */
  async markPutIn(pageId: PageId, version: number, live: KeptLive) {
    await this.#store.queueExclusive(async () => {
      const current = await this.#page(pageId);
      if (!current || current.version !== version) return;
      await this.#write({ ...current, live });
    });
  }

  /**
   * Withdraw the page's draft entry at `version`, which a draft of its live
   * session that the app compared holds (ADR 0015 decision 1): unless it
   * was saved into since, or is being sent. Whether it went.
   */
  async withdraw(pageId: PageId, version: number): Promise<boolean> {
    const gone = await this.#store.queueExclusive(async () => {
      const current = await this.#page(pageId);
      if (!current || current.version !== version || current.sending || current.newPage) {
        return null;
      }
      await this.#together([...orphan(await this.#publish(pageId)), { remove: [current] }]);
      return current;
    });
    if (!gone) return false;
    this.#emit({ kind: 'changed', spaceId: gone.spaceId, id: gone.id });
    return true;
  }

  /**
   * A new page in `spaceId`, under `parentId`, which may be a folder made
   * offline, holding `payload`. Its ID and its first draft's are made now,
   * or are `pageId` and `revisionId`. A `revisionId` given is one a request
   * that got no answer already used for `payload`: it is recorded as being
   * sent, so what is typed into the page later goes on top of it. With
   * `sent: false`, it is one the caller chose and never sent. Refused as
   * `duplicate`, as the server refuses a taken ID, where the page has an
   * entry already, as one another window queued for the page the server
   * made from a request whose answer was lost: that is never written over (#1089).
   * `madeIn` is the region a request that went was sealed in: kept, so the
   * saves of files added later go only there (#1170).
   */
  async newPage({
    spaceId,
    parentId,
    payload,
    pageId = newId(PageId),
    revisionId: given,
    sent = given !== undefined,
    madeIn,
  }: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    payload: PagePayload;
    pageId?: PageId;
    revisionId?: RevisionId;
    sent?: boolean;
    madeIn?: Region;
  }): Promise<QueuedPage> {
    const revisionId = given ?? newId(RevisionId);
    const first = this.#firstVersion();
    const entry: QueuedPage = {
      kind: 'page',
      id: pageId,
      spaceId,
      newPage: { parentId, revisionId },
      basedOn: null,
      region: null,
      payload,
      version: first,
      sending: sent ? { revisionId, version: first, payload, partial: false } : null,
      picks: {},
      failure: null,
      at: this.#at(),
    };
    await this.#store.queueExclusive(async () => {
      // Read strictly: one that fails to read for now isn't written over.
      if (await this.#readStrict(this.#entryName({ kind: 'page', id: pageId }))) {
        throw new ApiError(409, 'duplicate', 'That page ID is taken');
      }
      // Kept first: an entry is never there without it, as one a failed
      // write left would be sent again with no region known (#1170).
      if (sent && madeIn) await this.#keepMadeIn(entry, madeIn);
      await this.#write(entry);
    });
    this.#emit({ kind: 'changed', spaceId, id: pageId });
    return entry;
  }

  /** A new folder in `spaceId`, under `parentId`, holding `metadata` (`newFolderMetadata`). */
  async newFolder({
    spaceId,
    parentId,
    metadata,
    folderId = newId(FolderId),
    tried = false,
  }: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    metadata: NodeMetadata;
    folderId?: FolderId;
    /** A request to make it already went, and got no answer. */
    tried?: boolean;
  }): Promise<QueuedFolder> {
    const entry: QueuedFolder = {
      kind: 'folder',
      id: folderId,
      spaceId,
      parentId,
      metadata,
      head: newId(MetadataRevisionId),
      ...(tried && { tried: true }),
      failure: null,
      at: this.#at(),
    };
    await this.#store.queueExclusive(() => this.#write(entry));
    this.#emit({ kind: 'changed', spaceId, id: folderId });
    return entry;
  }

  /**
   * Rename a folder, or change its look, on this device: `changes` on top
   * of `current`, its metadata as the person saw it. A folder made offline
   * takes them into its own entry; another folder into its rename entry,
   * on top of those there already. `metadataRevisionId` is one a request
   * that got no answer already used for them: it is recorded as being sent.
   */
  async rename({
    spaceId,
    folderId,
    current,
    changes,
    metadataRevisionId,
  }: {
    spaceId: SpaceId;
    folderId: FolderId;
    current: LoadedMetadata;
    changes: FolderChanges;
    metadataRevisionId?: MetadataRevisionId;
  }): Promise<void> {
    await this.#store.queueExclusive(async () => {
      const own = await this.#entry(folderId);
      if (own?.kind === 'folder') {
        const metadata = reviseMetadata({ kind: 'current', metadata: own.metadata }, changes);
        return this.#write({ ...own, metadata });
      }
      // Renamed again while one waits, stopped or not: added to it, and a
      // conflict still waits for the person's choice.
      const before = await this.#rename(folderId);
      if (before) {
        return this.#write({ ...before, changes: mergeChanges(before.changes, changes) });
      }
      if (current.opened.kind !== 'current') {
        // Throws, as saving it online would.
        reviseMetadata(current.opened, changes);
        return;
      }
      await this.#write({
        kind: 'rename',
        id: folderId,
        spaceId,
        base: { head: current.head, metadata: current.opened.metadata, region: current.region },
        changes,
        sending: metadataRevisionId ? { metadataRevisionId, changes } : null,
        failure: null,
        at: this.#at(),
      });
    });
    this.#emit({ kind: 'changed', spaceId, id: folderId });
  }

  /**
   * Delete a page or folder on this device. One made offline goes with its
   * entry, and whatever was made offline in it, as the server never had
   * them (`'dropped'`). Another waits to go to the trash, after the
   * changes made before it (`'waiting'`), as does one made offline whose
   * request may have landed: it is made, then put in the trash. With
   * `mayDrop` false, one that would be dropped stays, and it fails
   * (`DropsForGood`): decided in the turn that drops it, as its creation
   * may be refused, and so never sent after all, just before (#1600).
   * `dropDraft` is the version of the draft waiting for a page the server has
   * that the person chose to drop: it goes with its publish in the same
   * change as the delete is written, all or none (#1617). One saved into
   * since, as in another tab, is sent first, and goes to the trash with the page.
   * Pressed again on one whose delete waits or stopped, as on a folder shown
   * again since, it is as one pressed now, and goes with what is in it (#1535).
   */
  async delete({
    spaceId,
    id,
    node,
    name,
    tried = false,
    mayDrop = true,
    dropDraft,
  }: {
    spaceId: SpaceId;
    id: PageId | FolderId;
    node: 'page' | 'folder';
    name: string;
    /** A request for it already went, and got no answer. */
    tried?: boolean;
    /** Whether the person knows it goes for good, if it does. */
    mayDrop?: boolean;
    /** The version of the page's draft waiting here that goes unsent. */
    dropDraft?: number;
  }): Promise<'dropped' | 'waiting'> {
    // Every read comes before any write: one that fails for now
    // (`QueueReadFailed`) then leaves the queue as it was.
    const { outcome, gone, draft } = await this.#store.queueExclusive(async () => {
      const own = await this.#entry(id);
      if (own && droppedOnDelete(own)) {
        if (!mayDrop) throw new DropsForGood();
        // All that goes with it, so never a queue that couldn't be listed (#1600).
        const entries = await this.#entries({ listed: await this.#listNow() });
        const parents = new Map<string, FolderId | null>(
          entries.flatMap((entry) => (madeOffline(entry) ? [[entry.id, parentOf(entry)]] : [])),
        );
        const inside = (at: string | null) => at !== null && foldersFrom(at, parents).has(id);
        const gone = entries.filter((entry) => madeOffline(entry) && inside(entry.id));
        // What was moved into it goes to the trash with it, as it would online.
        // Not where the move stopped: it is still where the server has it. Nor
        // a folder it is in itself, as two tabs can leave it: that move could
        // never go, and only it is let go of (#1547).
        const places = new Map<string, FolderId | null>([
          ...parents,
          ...entries.flatMap((entry) =>
            entry.kind === 'move' && entry.failure === null
              ? [[entry.id, entry.parentId] as const]
              : [],
          ),
        ]);
        const around = foldersFrom(id, places);
        const moved = entries.filter(
          (entry): entry is QueuedMove => entry.kind === 'move' && inside(entry.parentId),
        );
        const trashed = new Map(
          entries.flatMap((entry) => (entry.kind === 'delete' ? [[entry.id, entry] as const] : [])),
        );
        for (const { at } of entries) this.#last = Math.max(this.#last, at);
        // Each delete first, then the move it takes the place of: stopped
        // between them, what was moved in still goes to the trash (#1715).
        const deletes = moved
          .filter(
            (entry) =>
              entry.failure === null &&
              // One whose own delete stopped was seen, and moved in.
              trashed.get(entry.id)?.failure !== null &&
              !around.has(entry.id),
          )
          .map((entry): Step => {
            const { id, node, name } = entry;
            const at = this.#at();
            return {
              write: { kind: 'delete', id, node, spaceId, name, failure: null, at },
              was: trashed.get(id) ?? null,
            };
          });
        const unsure = keptOnlyBy(moved, entries);
        await this.#together([
          ...unsure.map(lookFirst),
          ...deletes,
          { remove: [...moved, ...gone] },
        ]);
        return { outcome: 'dropped' as const, gone: [...gone, ...unsure], draft: null };
      }
      const waiting = await this.#keyed({ kind: 'delete', id });
      // A folder deleted isn't put in order first.
      const order = node === 'folder' ? await this.#keyed({ kind: 'order', id }) : null;
      // A page deleted isn't published first.
      const publish = node === 'page' ? await this.#keyed({ kind: 'publish', id }) : null;
      const change = own?.kind === 'page' ? own : null;
      const draft = change && !change.newPage && change.version === dropDraft ? change : null;
      const deleted: QueuedDelete = {
        kind: 'delete',
        id,
        node,
        spaceId,
        name,
        ...((tried || (waiting?.kind === 'delete' && waiting.tried)) && { tried: true }),
        failure: null,
        at: await this.#atAfterAll(),
      };
      const letGo = [order, publish, draft].filter((entry) => entry !== null);
      await this.#together([
        // Its publish stops first: an app killed before the rest never
        // publishes the draft the person dropped.
        ...(publish?.kind === 'publish' && draft ? orphan(publish) : []),
        { write: deleted, was: waiting },
        ...(publish?.kind === 'publish' && !draft ? handOver(publish, change) : []),
        ...(letGo.length > 0 ? [{ remove: letGo }] : []),
      ]);
      return { outcome: 'waiting' as const, gone: [], draft };
    });
    for (const entry of gone) this.#emit({ kind: 'changed', spaceId, id: entry.id });
    this.#emit({ kind: 'changed', spaceId, id });
    if (draft) this.#emit({ kind: 'discarded', spaceId, pageId: draft.id });
    return outcome;
  }

  /**
   * Move a page or folder within its space on this device, under `parentId`
   * (null: the top of the space), within one share (#331). One made offline,
   * and never sent, moves in its own entry. Another waits in its move entry,
   * after the changes made before it, a later move taking the place of an
   * earlier one. Refused (`InsideItself`) where it would put a folder made
   * offline inside itself by the moves waiting now, as another tab's: none
   * of that loop could ever be made (#1547).
   */
  async move({
    spaceId,
    id,
    node,
    name,
    parentId,
    position,
  }: {
    spaceId: SpaceId;
    id: PageId | FolderId;
    node: 'page' | 'folder';
    name: string;
    parentId: FolderId | null;
    /** Where among what is there; left out, as the server places a move. */
    position?: Position | null;
  }): Promise<void> {
    await this.#store.queueExclusive(async () => {
      const own = await this.#entry(id);
      if (node === 'folder' && (await this.#wouldLoop(id, parentId))) {
        throw new InsideItself();
      }
      const before = await this.#keyed({ kind: 'move', id });
      // Made here, it is placed as the server places something new.
      if (own?.kind === 'folder' && !mayHaveLanded(own)) {
        // Out of a loop it stopped for, it goes.
        const failure = stoppedInLoop(own) ? null : own.failure;
        return this.#write({ ...own, parentId, failure });
      }
      if (own?.kind === 'page' && own.newPage && !mayHaveLanded(own)) {
        // One made while it may have landed goes: this takes its place (#1961).
        return this.#together([
          { write: { ...own, newPage: { ...own.newPage, parentId } }, was: own },
          ...(before ? [{ remove: [before] }] : []),
        ]);
      }
      // A later move takes the place of an earlier one, and of where that put it.
      const moved =
        before?.kind === 'move' ? before : { kind: 'move' as const, id, node, spaceId, name };
      await this.#write({
        kind: 'move',
        id: moved.id,
        node: moved.node,
        spaceId: moved.spaceId,
        name: moved.name,
        parentId,
        ...(position !== undefined && { position }),
        failure: null,
        // In the order made: after what it may need moved first.
        at: this.#at(),
      });
    });
    this.#emit({ kind: 'changed', spaceId, id });
  }

  // Whether folder `id` under `parentId` would be inside itself, by what
  // waits here, in a loop holding a folder made offline. Where the server has
  // a folder isn't known here, so that ends the walk: the server refuses a
  // loop through one, whose folders made offline are made all the same.
  async #wouldLoop(id: PageId | FolderId, parentId: FolderId | null): Promise<boolean> {
    let made = false;
    const seen = new Set<string>();
    for (let at: PageId | FolderId | null | undefined = parentId; at && !seen.has(at);) {
      seen.add(at);
      const own = await this.#entry(at);
      const move = await this.#keyed({ kind: 'move', id: at });
      made ||= own?.kind === 'folder';
      if (at === id) return made;
      at =
        move?.kind === 'move' && move.failure === null
          ? move.parentId
          : own?.kind === 'folder'
            ? own.parentId
            : null;
    }
    return false;
  }

  /**
   * Put what is in a folder, or at the top of a space for a null
   * `parentId`, in order on this device (#400): `positions` are added to
   * any waiting there, after the changes made before them.
   */
  async order({
    spaceId,
    parentId,
    name,
    positions,
  }: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    name: string;
    positions: readonly { nodeId: string; position: Position | null }[];
  }): Promise<void> {
    const id = parentId ?? spaceId;
    await this.#store.queueExclusive(async () => {
      const before = await this.#keyed({ kind: 'order', id });
      const kept = before?.kind === 'order' ? before.positions : {};
      await this.#write({
        kind: 'order',
        id,
        spaceId,
        parentId,
        name,
        positions: {
          ...kept,
          ...Object.fromEntries(positions.map((p) => [p.nodeId, p.position])),
        },
        failure: null,
        at: this.#at(),
      });
    });
    this.#emit({ kind: 'changed', spaceId, id });
  }

  /**
   * Publish a page on this device (#331): its draft as it stands now, the
   * page's change waiting here if it has one, else `draftHead`, the
   * server's. Sent after that change, and before what is typed after.
   * Publishing again takes the place of a publish still waiting.
   */
  async publish(order: PublishOrder): Promise<void> {
    const { pageId } = order.page;
    await this.#store.queueExclusive(async () => {
      const read = { change: await this.#page(pageId), before: await this.#publish(pageId) };
      await this.#together(this.#publishSteps(order, read));
    });
    this.#emit({ kind: 'changed', spaceId: order.page.spaceId, id: order.page.pageId });
  }

  // What `publish` writes, given the page's change and publish as they are,
  // or as the writes before these leave them.
  #publishSteps(
    {
      page,
      title,
      draftHead,
      version,
      publishedOn,
      orOn,
      change: ticked,
      revisionId,
    }: PublishOrder,
    { change: waiting, before }: { change: QueuedPage | null; before: QueuedPublish | null },
  ): Step[] {
    // One sent already is of the server's draft, and takes the place of none.
    const change = revisionId ? null : waiting;
    if (revisionId && before) throw new ApiError(409, 'stale-head', 'Another publish waits');
    if (change?.newPage) throw new Error('A page made offline is published once it is made');
    if (version !== undefined && change?.version !== version) {
      throw new ApiError(409, 'stale-head', 'The draft changed on this device meanwhile');
    }
    // The same publish, pressed again after it stopped while its request may
    // still land: under the same ID, so it never publishes twice (#1550).
    const same =
      before?.failure &&
      !change &&
      before.draft === null &&
      before.draftHead === draftHead &&
      before.publishedOn === publishedOn &&
      JSON.stringify(before.change) === JSON.stringify(ticked);
    // A publish it takes the place of may have been sent since `orOn` was
    // read. Once its own draft is saved, that one lands no more, as the
    // server takes a publish of the page's draft only (#1913).
    const sent = !before?.draft && before?.sending ? [before.sending.revisionId] : [];
    const publish: QueuedPublish = {
      kind: 'publish',
      id: page.pageId,
      spaceId: page.spaceId,
      title: change?.payload.title ?? title,
      draftHead: change ? null : draftHead,
      draft: change ? { version: change.version, payload: change.payload } : null,
      sending: revisionId ? { revisionId } : same ? before.sending : null,
      ...(publishedOn && { publishedOn }),
      ...(orOn && { orOn: [...new Set([...orOn, ...sent])] }),
      ...(ticked && { change: ticked }),
      failure: null,
      // Its own, never that of one it takes the place of, which a send of
      // that one tells them apart by (`#publishAsSent`).
      at: this.#at(),
    };
    return [...(before ? handOver(before, change) : []), { write: publish, was: before }];
  }

  /**
   * A file added to `page`'s draft offline: sealed for the draft now (protocol
   * section 5.3), and kept here until a save naming it lands.
   */
  async attach(
    page: PageRef,
    file: { name: string; mediaType: string; bytes: Uint8Array },
  ): Promise<AttachmentRef> {
    const { spaceId, pageId } = page;
    const { ref, blob } = sealAttachment({
      target: { installationId: this.#installationId, spaceId, pageId, audience: 'draft' },
      ...file,
    });
    await this.#keepBlob(ref.blobHash, blob);
    return ref;
  }

  /**
   * Keep the files of `refs` from `reclaim` for `holder`, something that
   * outlives this session in this process, as a phone share held across a
   * lock, until `release(holder)`, from this or a later session's queue. A view of one session needs none:
   * reclaim runs as a session opens, and its views go with the session.
   */
  hold(holder: object, refs: readonly AttachmentRef[]) {
    const held = heldFiles.get(holder) ?? {
      installationId: this.#installationId,
      hashes: new Set<string>(),
      names: new Set<string>(),
    };
    for (const ref of refs) {
      held.hashes.add(ref.blobHash);
      held.names.add(this.#blobName(ref.blobHash));
    }
    heldFiles.set(holder, held);
  }

  /** Let go of what `holder` held (`hold`): `reclaim`'s again, once no change names it. */
  release(holder: object) {
    heldFiles.delete(holder);
  }

  /**
   * A file added to `page`'s draft online: sealed for the draft, uploaded
   * (`put`) at once, so the server says then whether it takes it, and kept
   * here too until a save naming it lands, or it is let go of (`sent`). A
   * draft that goes into this queue after, offline or after a lost answer,
   * then sends it again before it, as the server lets go of an upload no
   * version lists after a day (#1048). Kept first: one this device can't
   * keep, as when its storage is full or the session ended (`QueueClosed`),
   * isn't uploaded, and the attach fails, so no draft can wait here naming
   * a file it doesn't hold. A refused upload keeps nothing.
   */
  async attachOnline(
    page: PageRef,
    file: { name: string; mediaType: string; bytes: Uint8Array },
    put: (blob: Uint8Array) => Promise<void>,
  ): Promise<AttachmentRef> {
    const { spaceId, pageId } = page;
    const { ref, blob } = sealAttachment({
      target: { installationId: this.#installationId, spaceId, pageId, audience: 'draft' },
      ...file,
    });
    await this.#keepBlob(ref.blobHash, blob);
    // Locked while it was kept: nothing goes up for a session that ended.
    if (this.#closed) {
      await this.sent([ref]).catch(() => {});
      throw new QueueClosed();
    }
    const started = Date.now();
    try {
      await put(blob);
    } catch (error) {
      await this.sent([ref]).catch(() => {});
      throw error;
    }
    this.#uploaded.set(ref.blobHash, started);
    return ref;
  }

  async #keepBlob(blobHash: string, blob: Uint8Array) {
    const items = this.#writable();
    const name = this.#blobName(blobHash);
    await items.write(name, this.#sealer.seal(name, blob));
  }

  /** Keep a file a queued change names, for one the version it is based on doesn't hold (`sealKeptAgain`, #1819). */
  async keepFile(blobHash: string, blob: Uint8Array): Promise<void> {
    if (!(await this.blob(blobHash))) await this.#keepBlob(blobHash, blob);
  }

  /** A file added offline, as the server will serve it, or null if the queue doesn't hold it. */
  async blob(blobHash: string): Promise<Uint8Array | null> {
    const name = this.#blobName(blobHash);
    const sealed = await this.#store.queue.read(name).catch(() => null);
    return sealed && this.#sealer.open(name, sealed);
  }

  // The same, where one here that can't be read for now throws
  // (`QueueReadFailed`). One damaged for good is null still.
  async #blobOrFail(blobHash: string): Promise<Uint8Array | null> {
    const name = this.#blobName(blobHash);
    const sealed = await readOrFail(this.#store.queue, name);
    return sealed && this.#sealer.open(name, sealed);
  }

  /**
   * Delete each entry `gone` names, and the files they name that no other entry does. A file
   * added since its last save, which no entry names yet, stays for the save
   * about to name it. The entries go first; their files then go as best
   * they can, as a file left goes later (`reclaim`), so a file that fails
   * to go never fails what the entries' going settled, such as a draft
   * that landed (#1070). Only from within `queueExclusive`.
   */
  async #remove(...gone: QueueEntry[]) {
    const entryNames = gone.map((entry) => this.#entryName(entry));
    await this.#store.queue.remove(entryNames);
    await this.#removed(gone);
  }

  // What was kept for entries now gone (`#remove`).
  async #removed(gone: readonly QueueEntry[]) {
    // A page's region kept beside it goes too, as best it can: one left
    // names an entry that is gone, so it counts for none (#1133). The bases
    // marked in doubt for it stay, as a view may make the entry again from
    // one it holds (#1199).
    const regions = gone.flatMap((entry) =>
      entry.kind === 'page' ? [this.#madeInName(entry.id)] : [],
    );
    if (regions.length > 0) await this.#store.queue.remove(regions).catch(() => {});
    await this.#letGoFiles(gone.flatMap(filesOf)).catch(() => {});
  }

  /**
   * The files the entries name, by hash, but those `except` names, or null
   * if the queue can't be listed for now (#1600), or any listed entry can't
   * be read, as when a read fails for now: it may name any of them, so
   * nothing goes on its account. Only from within `queueExclusive`.
   */
  async #namedFiles(
    except: ReadonlySet<string> = new Set(),
    listed?: readonly string[],
  ): Promise<Set<string> | null> {
    const all =
      listed ??
      (await listOrFail(this.#store.queue).then(
        (items) => items.map((item) => item.name),
        () => null,
      ));
    if (!all) return null;
    const names = all.filter((name) => name.startsWith(ENTRY) && !except.has(name));
    const named = new Set<string>();
    for (const name of names) {
      const entry = await this.#read(name);
      if (!entry) return null;
      for (const blobHash of filesOf(entry)) named.add(blobHash);
    }
    return named;
  }

  /**
   * Reclaim the files this queue holds that no entry names (#1049), as one
   * attached for a draft never saved, the app killed between. As a session
   * opens, before it writes anything. Another tab or window may hold one
   * it attached and is about to save, so none goes at once: each is noted
   * when first seen so, and goes once it has been so for `LOOSE_FOR_MS`.
   * Only what session openings see counts: one named and left out again
   * between two keeps its first note. One held for what outlives a
   * session (`hold`) is never noted. An entry that can't be read may name
   * any, so then nothing goes. How many went.
   */
  async reclaim(now = Date.now()): Promise<number> {
    return this.#store.queueExclusive(async () => {
      // One listing for entries and files alike, so a file is never seen
      // without the entries listed beside it. With an entry that can't be
      // read, which may name any file, nothing goes.
      const names = (await this.#store.queue.list()).map((item) => item.name);
      await this.#uncount(names);
      const files = await this.#namedFiles(new Set(), names);
      if (!files) return 0;
      const named = new Set([...files].map((blobHash) => this.#blobName(blobHash)));
      // Nor one held for what outlives a session (`hold`): under this
      // session's key, as one held mid-lock may have been named under none,
      // and any other name it is stored by.
      for (const held of heldFiles.values()) {
        if (held.installationId !== this.#installationId) continue;
        for (const blobHash of held.hashes) named.add(this.#blobName(blobHash));
        for (const name of held.names) named.add(name);
      }
      const loose = names.filter((name) => name.startsWith(BLOB) && !named.has(name));
      const marksName = loosesName(this.#sealer);
      const sealed = names.includes(marksName)
        ? await this.#store.queue.read(marksName).catch(() => null)
        : null;
      const opened = sealed && this.#sealer.open(marksName, sealed);
      let seen: Record<string, number> = {};
      try {
        if (opened) seen = LooseJson.parse(JSON.parse(decodeUtf8(opened, 'loose files')));
      } catch {
        // Unreadable: each is seen afresh.
      }
      const marks: Record<string, number> = {};
      const gone: string[] = [];
      for (const name of loose) {
        const since = seen[name];
        // A clock set back counts from now.
        if (since !== undefined && since <= now && now - since >= LOOSE_FOR_MS) gone.push(name);
        else marks[name] = since !== undefined && since <= now ? since : now;
      }
      await this.#store.queue.remove(gone);
      if (Object.keys(marks).length > 0) {
        await this.#writable().write(
          marksName,
          this.#sealer.seal(marksName, utf8(JSON.stringify(marks))),
        );
      } else if (sealed !== null || names.includes(marksName)) {
        await this.#store.queue.remove([marksName]);
      }
      return gone.length;
    });
  }

  /** Those of `refs` whose files this queue holds, added offline and not sent yet. */
  async held(refs: readonly AttachmentRef[]): Promise<AttachmentRef[]> {
    if (refs.length === 0) return [];
    const names = new Set((await this.#store.queue.list()).map((item) => item.name));
    return refs.filter((ref) => names.has(this.#blobName(ref.blobHash)));
  }

  /**
   * Upload (`put`) the files of `refs` this queue holds, before a save of
   * their page's draft that names them: staged uploads last a day on the
   * server. With `skipRecent`, not those this queue uploaded within the
   * hour (`UPLOADED_MS`), which the server still has, as for a save online
   * just after its files were attached, or a send tried again while one of
   * its files can't be read. A queue that can't be listed for
   * now, or a file in it that can't be read, fails it (`QueueReadFailed`)
   * once the others went up. The draft's own request goes all the same, as
   * the server may have the file: only `missing-blob` says it is needed,
   * and then the change waits, never stopped for a file that is here (#1840).
   */
  async upload(
    refs: readonly AttachmentRef[],
    put: (blob: Uint8Array) => Promise<void>,
    { skipRecent = false }: { skipRecent?: boolean } = {},
  ): Promise<void> {
    // The first refusal for good, thrown once the rest went up: a server
    // that takes no `hash` may refuse one it has, and the draft's own
    // request, sent anyway, says whether it needs it (`missing-blob`).
    let refused: { error: unknown } | null = null;
    // Why a file wasn't read, thrown so too, where none was refused.
    let unread: QueueReadFailed | null = null;
    if (refs.length === 0) return;
    const listed = new Set((await this.#listNow()).map((item) => item.name));
    // Named before any goes up, as a lock meanwhile wipes the keys.
    const files = refs
      .map((ref) => ({ ref, name: this.#blobName(ref.blobHash) }))
      .filter(({ name }) => listed.has(name));
    for (const { ref, name } of files) {
      // From when it started, so one whose answer came late, as in a tab
      // suspended meanwhile, never counts as fresher than it is.
      const at = this.#uploaded.get(ref.blobHash);
      const since = at === undefined ? Infinity : Date.now() - at;
      if (skipRecent && since >= 0 && since < UPLOADED_MS) continue;
      let sealed: Uint8Array;
      try {
        sealed = await readListed(this.#store.queue, name);
      } catch (error) {
        unread ??= new QueueReadFailed({ cause: error });
        continue;
      }
      // Damaged for good: the draft's own request says whether the server has it.
      const blob = this.#sealer.open(name, sealed);
      if (!blob) continue;
      const started = Date.now();
      try {
        await put(blob);
      } catch (error) {
        // No answer, or a session that ended: the rest wait too.
        if (!failureOf(error)) throw error;
        refused ??= { error };
        continue;
      }
      this.#uploaded.set(ref.blobHash, started);
    }
    // Only the recent are kept: the rest would be uploaded again anyway.
    for (const [blobHash, at] of this.#uploaded) {
      if (Date.now() - at >= UPLOADED_MS) this.#uploaded.delete(blobHash);
    }
    if (refused) throw refused.error;
    if (unread) throw unread;
  }

  /**
   * Those of `refs` held here that this session hasn't uploaded within the
   * hour (`UPLOADED_MS`), which the server took and still has: the files
   * only this device has, as for finding which one the server refuses.
   */
  async notUploaded(refs: readonly AttachmentRef[]): Promise<AttachmentRef[]> {
    return (await this.held(refs)).filter((ref) => {
      const at = this.#uploaded.get(ref.blobHash);
      const since = at === undefined ? Infinity : Date.now() - at;
      return !(since >= 0 && since < UPLOADED_MS);
    });
  }

  /**
   * After a save from the draft view landed online naming `refs`, or for
   * files attached that no draft will list: let go of their files here,
   * unless an entry names them.
   */
  async sent(refs: readonly AttachmentRef[]): Promise<void> {
    const held = await this.held(refs);
    if (held.length === 0) return;
    await this.#store.queueExclusive(() => this.#letGo(held));
  }

  // Inside `queueExclusive`: the files of `refs` held here go, unless an
  // entry names them, as one waiting still or one to save as a new page, or
  // one can't be read, which may.
  async #letGo(refs: readonly AttachmentRef[]) {
    await this.#letGoFiles(refs.map((ref) => ref.blobHash));
  }

  // The files of `blobHashes` go, unless an entry names them, or one can't
  // be read, which may. Only from within `queueExclusive`.
  async #letGoFiles(blobHashes: readonly string[]) {
    if (blobHashes.length === 0) return;
    const named = await this.#namedFiles();
    if (!named) return;
    const names = [...new Set(blobHashes)]
      .filter((blobHash) => !named.has(blobHash))
      .map((blobHash) => this.#blobName(blobHash));
    if (names.length > 0) await this.#store.queue.remove(names);
  }

  /**
   * Forget a change, as the person chose: with `version`, only the page's
   * change as it was then, never one saved into since, as in another tab;
   * with `at`, only the change made then, never one that took its place.
   * Not a publish whose own request may have gone (`publishUnderWay`,
   * `PublishSending`): one still to save its draft first goes, as nothing
   * publishes that draft without it. A move that stopped may be all that says
   * its item is still in a folder whose delete waits: that delete stops with
   * it, for the person to look first, and one stopped for it already says
   * that trying again takes the item too (`MAY_BE_INSIDE`, #1535).
   */
  async discard(
    key: QueueKey,
    { version, at }: { version?: number; at?: number } = {},
  ): Promise<void> {
    await this.#discard(key, { version, at });
  }

  // `discard` itself. Whether the change was still there: one gone already
  // was let go of before, or sent.
  async #discard(
    key: QueueKey,
    { version, at }: { version?: number | undefined; at?: number | undefined } = {},
    { sending = false } = {},
  ) {
    const turn = <T>(work: () => Promise<T>) =>
      sending ? this.#sendTurn(work) : this.#store.queueExclusive(work);
    const gone = await turn(async () => {
      const entry = await this.#keyed(key);
      if (at !== undefined && entry?.at !== at) return null;
      if (version !== undefined && entry?.kind === 'page' && entry.version !== version) {
        throw new ApiError(409, 'stale-head', 'The draft changed on this device meanwhile');
      }
      if (entry?.kind === 'publish' && publishUnderWay(entry)) throw new PublishSending();
      // Read before anything is written.
      const publish = entry?.kind === 'page' ? await this.#publish(entry.id) : null;
      const change = entry?.kind === 'publish' ? await this.#page(entry.id) : null;
      const waiting =
        entry?.kind === 'move' && entry.failure
          ? keptOnlyBy([entry], await this.#entries({ listed: await this.#listNow() }))
          : [];
      // A publish's try handed over, or the change's publish stopped, as the
      // entry goes, all or none (#1138).
      if (entry) {
        await this.#together([
          ...(entry.kind === 'publish' ? handOver(entry, change) : []),
          ...orphan(publish),
          ...waiting.map(lookFirst),
          { remove: [entry] },
        ]);
      }
      return entry && { entry, waiting };
    });
    if (!gone) return false;
    const { entry, waiting } = gone;
    for (const { spaceId, id } of waiting) this.#emit({ kind: 'changed', spaceId, id });
    this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: key.id });
    if (entry.kind === 'page') {
      this.#emit({ kind: 'discarded', spaceId: entry.spaceId, pageId: entry.id });
    }
    return true;
  }

  /**
   * Cancel a page's publish waiting here, as the person chose, before it is
   * sent. Refused (`PublishSending`) once its request may have gone, and
   * where it isn't there any more, as it may have been sent just before
   * (#1310): cancelled, it is known never to go.
   */
  async cancelPublish(pageId: PageId): Promise<void> {
    if (!(await this.#discard({ kind: 'publish', id: pageId }))) throw new PublishSending();
  }

  /**
   * Forget what was ticked while reading (#695): the page's draft at
   * `version` and the publish its ticks queued, both at once (#700). Refused
   * (`stale-head`) where either changed since, as when another tab saved
   * into the draft or pressed Publish, and while either is being sent, as it
   * may have landed already.
   */
  async undoTicked(page: PageRef, version: number): Promise<void> {
    await this.#store.queueExclusive(async () => {
      const change = await this.#page(page.pageId);
      const publish = await this.#publish(page.pageId);
      if (
        change?.version !== version ||
        change.sending ||
        !publish?.publishedOn ||
        // It took the place of one that may have published nothing yet (#1913).
        publish.orOn ||
        publish.sending ||
        publish.draft?.version !== version
      ) {
        throw new ApiError(409, 'stale-head', 'The draft changed on this device meanwhile');
      }
      // In one write, so neither goes without the other.
      await this.#together([{ remove: [publish, change] }]);
    });
    this.#emit({ kind: 'changed', spaceId: page.spaceId, id: page.pageId });
    this.#emit({ kind: 'discarded', spaceId: page.spaceId, pageId: page.pageId });
  }

  /**
   * Send a stopped change again at the next `send`, as for a page restored
   * from the trash. Not a page's change made from a live session's document
   * that stopped as a conflict (#1200): its base may count another's text
   * as the person's, so only **Merge…** settles it, never a join putting it
   * in by block on its own, nor a send of the whole document over a draft
   * it never compared. Whether it was tried again.
   */
  async retry(key: QueueKey): Promise<boolean> {
    const entry = await this.#store.queueExclusive(async () => {
      const entry = await this.#keyed(key);
      if (!entry?.failure || liveConflict(entry)) return null;
      await this.#write({ ...entry, failure: null });
      // A folder's delete waits afresh for text held back in it.
      if (entry.kind === 'delete') this.#waits.delete(entry.id);
      return entry;
    });
    if (entry) this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: key.id });
    return entry !== null;
  }

  /**
   * Try again a stopped publish whose draft as it stood waits still, with
   * what was typed after behind it (`heldBehind`, #1117): only the publish
   * as shown, of the draft at `draftVersion`, and only while trying it again
   * may still help, read in turn, so a choice from a window that hasn't
   * heard of a publish pressed again meanwhile changes nothing. Whether it
   * was tried again.
   */
  async retryPublish(pageId: PageId, draftVersion: number): Promise<boolean> {
    const entry = await this.#store.queueExclusive(async () => {
      const publish = await this.#publish(pageId);
      const change = await this.#page(pageId);
      if (publish?.draft?.version !== draftVersion || !change || change.failure) return null;
      if (!change.basedOn || !heldBehind(publish, change)) return null;
      await this.#write({ ...publish, failure: null });
      return publish;
    });
    if (entry) this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: pageId });
    return entry !== null;
  }

  /**
   * For a rename stopped because someone changed the folder since
   * (`conflict`), the person chose to keep their own (Yours): send it
   * again on top of `theirs`, the folder's metadata now.
   */
  async renameOnTop(folderId: FolderId, theirs: LoadedMetadata): Promise<void> {
    if (theirs.opened.kind !== 'current') return;
    const { metadata } = theirs.opened;
    const entry = await this.#store.queueExclusive(async () => {
      const entry = await this.#rename(folderId);
      if (!entry) return null;
      const base = { head: theirs.head, metadata, region: theirs.region };
      await this.#write({ ...entry, base, sending: null, failure: null });
      return entry;
    });
    if (entry) this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: folderId });
  }

  /**
   * The files of a page's change this device has, and those it doesn't,
   * such as one never opened here, for saving it as a new page elsewhere.
   * One here that can't be read for now counts as missing, for a list of
   * what would be left out, or with `orFail` fails it (`QueueReadFailed`),
   * for `saveAsNewPage`, which lets go of the only copy (#1884).
   */
  async filesHere(
    ctx: ClientContext,
    entry: QueuedPage,
    { orFail = false }: { orFail?: boolean } = {},
  ): Promise<{ here: Map<string, Uint8Array>; missing: AttachmentRef[] }> {
    const here = new Map<string, Uint8Array>();
    const missing: AttachmentRef[] = [];
    for (const ref of entry.payload.attachments) {
      const blob =
        (await this.blob(ref.blobHash)) ??
        (await ctx.keptContent?.blob(ref.blobHash).catch(() => null)) ??
        // Neither gave it: each says whether it has one it couldn't read.
        (orFail
          ? ((await this.#blobOrFail(ref.blobHash)) ??
            (await ctx.keptContent?.blobOrFail(ref.blobHash)))
          : null);
      if (blob) here.set(ref.blobHash, blob);
      else missing.push(ref);
    }
    return { here, missing };
  }

  /**
   * For a page gone or out of reach (ADR 0009, decision 7): its change as a
   * new page at the top of `spaceId`, the person's home space, with its
   * title, text and the files this device has, sealed again for the new
   * page. Files it doesn't have are left out, and the banner or icon they
   * showed with them. One it has and can't read for now fails it
   * (`QueueReadFailed`) before anything is made, and the change waits with
   * its files, as they may be the only copy (#1884). The change for the
   * page that's gone goes, unless it was saved into while it was copied.
   * With `version`, only the change as the person saw it: one saved into
   * since, as by a merge in another tab, is refused (`stale-head`), and
   * nothing is copied.
   */
  async saveAsNewPage(
    ctx: ClientContext,
    id: PageId,
    spaceId: SpaceId,
    { version }: { version?: number } = {},
  ): Promise<PageId> {
    const entry = await this.#page(id);
    if (!entry) throw new ApiError(404, 'not-found', 'That change was already sent or discarded');
    if (version !== undefined && entry.version !== version) {
      throw new ApiError(409, 'stale-head', 'The change was saved into on this device meanwhile');
    }
    const { here } = await this.filesHere(ctx, entry, { orFail: true });
    const pageId = newId(PageId);
    const source = attachmentTarget(ctx, { spaceId: entry.spaceId, pageId: entry.id }, 'draft');
    const target = attachmentTarget(ctx, { spaceId, pageId }, 'draft');
    const attachments: AttachmentRef[] = [];
    for (const ref of entry.payload.attachments) {
      const blob = here.get(ref.blobHash);
      if (!blob) continue;
      const resealed = resealAttachment({ from: source, to: target, ref, blob });
      await this.#keepBlob(resealed.ref.blobHash, resealed.blob);
      attachments.push(resealed.ref);
    }
    const { extensions } = entry.payload;
    const kept = new Set(attachments.map((ref) => ref.id));
    const covered = extensions[COVER_NAMESPACE] !== undefined;
    const payload: PagePayload = {
      ...entry.payload,
      attachments,
      extensions: covered
        ? { ...extensions, ...reviseCover(extensions, coverLeftBehind(extensions, kept)) }
        : extensions,
    };
    await this.newPage({ spaceId, parentId: null, payload, pageId });
    // Made: the change for the page that's gone goes, if it can be read
    // now, else stays, as one that couldn't be read did before (#1069).
    // Only as it was copied: one saved into meanwhile, as by a merge or a
    // keep in another tab, holds what the new page lacks, and stays. So
    // does one the vault locked before: the new page is kept all the same.
    await this.discard(entry, { version: entry.version }).catch((error: unknown) => {
      if (error instanceof QueueReadFailed || error instanceof QueueClosed) return;
      if (error instanceof ApiError && error.code === 'stale-head') return;
      throw error;
    });
    return pageId;
  }

  /**
   * Send what's queued, in the order made, through the same operations as
   * online, which seal with the share's keys of the moment and check the
   * region (decision 7). A page waits for the folder made offline it goes
   * in. Each request's IDs are recorded first; one resent after a lost
   * answer goes under them again, and `duplicate` then means it landed. An
   * entry the server refuses stops, with why (`failure`), and the rest go
   * on, unless they go in a folder that stopped. No answer stops sending
   * (`'offline'`), to go on when the server answers, as does a lock: what
   * is left goes from the next session. One sender at a time
   * (`KeptStore.sending`): `'busy'` if another is sending; one another took
   * over from sends and writes nothing more, and ends as `'offline'`. `read` reads a
   * draft's links, as for `saveDraft`.
   */
  async send(
    ctx: ClientContext,
    {
      read,
      held,
    }: {
      read?: ReadWikilinks;
      /**
       * Whether a tab or window of this app is in the page's live session
       * now (ADR 0015 decision 1): its draft entry is held back meanwhile,
       * as that tab puts it into the session, and what waits behind it with it.
       */
      held?: (pageId: PageId) => Promise<boolean>;
    } = {},
  ): Promise<SendOutcome> {
    let outcome: Exclude<SendOutcome, 'busy'> = 'sent';
    const run = async (sender?: Sender) => {
      this.#sender = sender;
      // Past the server's limit, as a send from here or another tab or
      // window found: nothing goes before then, from any of them (#1134).
      const left = await this.#laterLeft();
      if (left !== null && left > 0) {
        outcome = { later: left };
        return;
      }
      try {
        outcome = await this.#sendAll(sender ? this.#whileSending(ctx, sender) : ctx, read, held);
      } catch (error) {
        // Locked partway: what it couldn't record waits as it was, for the
        // next session to send. A change that couldn't be read for now
        // waits too, with what comes after it, for the next send.
        if (!(error instanceof QueueClosed || error instanceof QueueReadFailed)) throw error;
        outcome = 'offline';
      }
      await this.#keepLater(outcome, left !== null);
    };
    const ran = await this.#store.sending(async (given) => {
      const sender = given && untilRefused(given);
      try {
        await run(sender);
      } finally {
        sender?.end();
        this.#sender = undefined;
      }
    });
    return ran ? outcome : 'busy';
  }

  // How long is left of the deadline a send past the server's limit left
  // (#1134), or null if none is kept: 0 if past, set by a clock since set
  // back, or unreadable, which only costs a try the server refuses again.
  async #laterLeft(): Promise<number | null> {
    const name = laterName(this.#sealer);
    try {
      const sealed = await this.#store.queue.read(name);
      if (sealed === null) return null;
      const opened = this.#sealer.open(name, sealed);
      if (!opened) return 0;
      const { at, notBefore } = LaterJson.parse(JSON.parse(decodeUtf8(opened, 'send later')));
      const now = Date.now();
      if (at > now || notBefore - now > LATER_MAX_MS) return 0;
      return Math.max(0, notBefore - now);
    } catch {
      return 0;
    }
  }

  // Kept for every sender, past the server's limit, else gone, if one was
  // `kept` before this send. Best effort, as one not kept only costs another
  // sender a try the server refuses, and a lock meanwhile keeps nothing
  // more (`#writable`), nor one that another tab took over sending from.
  async #keepLater(outcome: Exclude<SendOutcome, 'busy'>, kept: boolean) {
    const name = laterName(this.#sealer);
    try {
      if (typeof outcome === 'object') {
        const at = Date.now();
        const later = { at, notBefore: at + outcome.later };
        const sealed = this.#sealer.seal(name, utf8(JSON.stringify(later)));
        await this.#sendTurn(() => this.#writable().write(name, sealed));
      } else if (kept) {
        await this.#sendTurn(() => this.#store.queue.remove([name]));
      }
    } catch {
      // Not kept: each sender finds the limit for itself.
    }
  }

  async #sendAll(
    ctx: ClientContext,
    read: ReadWikilinks | undefined,
    held: ((pageId: PageId) => Promise<boolean>) | undefined,
  ): Promise<Exclude<SendOutcome, 'busy'>> {
    // Pages held back in this run: their draft entries, and what waits behind them.
    const holding = new Set<string>();
    // Whether one waits for a file here that can't be read for now, so the send is tried again.
    let unread = false;
    // Folders whose delete waits, this run, for text held back in them (#1997).
    const waiting = new Set<string>();
    // By folder, what was typed in it since its delete, which goes first (`#sendDelete`).
    const before = new Map<string, Set<string>>();
    // Folders and pages to be made where their move takes them, in a folder
    // made offline too, as where they were to be made is gone (`#movedTo`).
    const behind = new Set<string>();
    // Each round sends one request, and every one either removes an entry,
    // moves it a step on, or stops it; a page typed into meanwhile takes more.
    for (let round = 0; round < 10_000 && !this.#closed; round += 1) {
      // A queue that can't be listed for now ends the send as one to try
      // again, never as an empty one, with all of it gone (#1740).
      const all = await this.entriesNow();
      const entries = all.filter((entry) => !holding.has(entry.id) || entry.kind === 'folder');
      const folders = new Map(
        entries.flatMap((entry) => (entry.kind === 'folder' ? [[entry.id, entry]] : [])),
      );
      const moves = new Map(
        entries.flatMap((entry) => (entry.kind === 'move' ? [[entry.id, entry]] : [])),
      );
      const drafts = new Map(
        entries.flatMap((entry) => (entry.kind === 'page' ? [[entry.id, entry]] : [])),
      );
      const publishes = new Map(
        entries.flatMap((entry) => (entry.kind === 'publish' ? [[entry.id, entry]] : [])),
      );
      // Folders made offline inside each other, as two tabs of an app from
      // before `move` refused it left them (#1547): none can be made before the
      // others, so one stops, and the person moves it out.
      const looped = inLoop(folders);
      if (looped) {
        await this.#stop(looped, IN_LOOP, 'parent');
        continue;
      }
      // Where an entry goes, made offline: a folder that must be made first.
      const folderOf = (entry: QueueEntry) => {
        const move = behind.has(entry.id) && madeOffline(entry) ? moves.get(entry.id) : null;
        const parentId = listedIn(move ?? entry);
        return parentId ? folders.get(parentId) : undefined;
      };
      // Whether an entry that didn't stop waits for no other.
      const goes = (entry: QueueEntry): boolean => {
        if (folderOf(entry)) return false;
        // Nor one that took a folder's place while its entry is there still,
        // as an app killed between the two leaves it (`#madeBefore`): that
        // entry may hold a newer name, and goes into this first (#1726).
        if (entry.kind === 'rename' && folders.has(entry.id)) return false;
        // A delete waits while a change to the same item waits for the
        // person, as its draft goes first, and a publish while the page's draft does.
        const held = entries.some((other) => other.id === entry.id && other.failure);
        if (entry.kind === 'delete' && held) return false;
        // And for its item's own text, and moves, those of pages held back in
        // this run too (#1543).
        if (entry.kind === 'delete' && all.some((other) => deleteWaitsFor(entry, other)))
          return false;
        if (entry.kind === 'publish' && drafts.get(entry.id)?.failure) return false;
        // A publish goes between its draft as it stood and what was typed
        // after, which waits for it while it is stopped too (#1117).
        if (entry.kind === 'page' && waitsForPublish(publishes.get(entry.id), entry)) return false;
        if (entry.kind === 'publish' && entry.draft) {
          const change = drafts.get(entry.id);
          if (change && !publishesFirst(entry, change)) return false;
        }
        return true;
      };
      let next: QueueEntry | undefined;
      for (const entry of entries) {
        if (entry.failure) continue;
        if (entry.kind === 'delete' && waiting.has(entry.id)) continue;
        if (folderOf(entry)?.failure?.kind === 'gone') {
          await this.#stop(entry, { kind: 'gone' }, 'parent');
          continue;
        }
        if (!goes(entry)) continue;
        next = entry;
        break;
      }
      if (!next) {
        // What one waits behind can't go, as folders moved into each other:
        // it stops, for the person to move out, and never waits unseen.
        const stuck = entries.find(
          (entry) => madeOffline(entry) && !entry.failure && behind.delete(entry.id),
        );
        if (!stuck) return unread ? 'offline' : 'sent';
        await this.#stop(stuck, { kind: 'gone' }, 'parent');
        continue;
      }
      // What was typed in a folder since its delete goes before that delete,
      // which keeps its place before all else, as that may go by the tree
      // without the folder. A delete in it goes by its own turn.
      const first = next.kind === 'delete' ? before.get(next.id) : undefined;
      if (first) {
        const typed = (entry: QueueEntry) => entry.kind !== 'delete' && first.has(entry.id);
        next = entries.find((entry) => !entry.failure && typed(entry) && goes(entry)) ?? next;
      }
      // A page's draft change, or its publish, which would send a draft of it too.
      const holdable =
        (next.kind === 'page' && !next.newPage && !next.sending) ||
        (next.kind === 'publish' && next.draft !== null && !next.sending);
      if (holdable && held) {
        const isHeld = await held(next.id as PageId).catch(() => false);
        if (isHeld) {
          holding.add(next.id);
          continue;
        }
      }
      this.#held = held;
      // Those still here can't go now, as behind a publish that stopped.
      const passed = new Set([
        ...holding,
        ...all.flatMap(({ kind, id }) => (kind === 'page' && first?.has(id) ? [id] : [])),
      ]);
      let sent: Sent | 'held' | 'unread' | 'behind' | 'waits' | { first: ReadonlySet<string> };
      try {
        sent =
          next.kind === 'delete'
            ? await this.#sendDelete(ctx, next, all, { passed, holding })
            : await this.#sendOne(ctx, next, entries, read, held);
      } finally {
        this.#held = undefined;
      }
      if (sent === 'offline') return 'offline';
      if (sent === 'behind') {
        behind.add(next.id);
        continue;
      }
      if (sent === 'waits') {
        waiting.add(next.id);
        continue;
      }
      if (typeof sent === 'object' && 'first' in sent) {
        before.set(next.id, new Set([...(first ?? []), ...sent.first]));
        continue;
      }
      // The server's limit: what is left goes once it has passed (#1111).
      if (typeof sent === 'object') return sent;
      if (sent === 'held' || sent === 'unread') holding.add(next.id);
      if (sent === 'unread') this.#unread.add(next.id);
      else this.#unread.delete(next.id);
      unread ||= sent === 'unread';
    }
    return unread ? 'offline' : 'sent';
  }

  #sendOne(
    ctx: ClientContext,
    entry: Exclude<QueueEntry, QueuedDelete>,
    entries: readonly QueueEntry[],
    read: ReadWikilinks | undefined,
    held?: (pageId: PageId) => Promise<boolean>,
  ): Promise<Sent | 'held' | 'unread' | 'behind'> {
    switch (entry.kind) {
      case 'folder':
        return this.#sendFolder(ctx, entry, entries);
      case 'page':
        return this.#sendPage(ctx, entry, read, held);
      case 'rename':
        return this.#sendRename(ctx, entry);
      case 'move':
        return this.#sendMove(ctx, entry);
      case 'publish':
        return this.#sendPublish(ctx, entry, entries, read);
      case 'order':
        return this.#sendOrder(ctx, entry);
    }
  }

  async #sendOrder(ctx: ClientContext, entry: QueuedOrder): Promise<'offline' | void> {
    const { spaceId, parentId } = entry;
    try {
      // Only what is there now: one moved out meanwhile keeps its place where it went.
      const { folders, pages } = await loadStructure(ctx, spaceId);
      const here = new Set<string>(
        [...folders, ...pages].flatMap((node) => (node.parentId === parentId ? [node.id] : [])),
      );
      const positions = Object.entries(entry.positions).flatMap(([nodeId, position]) =>
        here.has(nodeId) ? [{ nodeId, position }] : [],
      );
      // What is there without a place, made offline before this, as the
      // server made it in a folder then listed by name: last, as something
      // new goes, by ID, the server having no names to go by.
      const given = new Map<string, Position | null>(positions.map((p) => [p.nodeId, p.position]));
      const keyOf = (node: { id: string; position: Position | null }) =>
        given.has(node.id) ? (given.get(node.id) ?? null) : node.position;
      const there = [...folders, ...pages].filter((node) => node.parentId === parentId);
      const keys = there.flatMap((node) => keyOf(node) ?? []).toSorted();
      const unplaced = there
        .filter((node) => keyOf(node) === null)
        .map((node) => node.id)
        .toSorted();
      if (keys.length > 0 && unplaced.length > 0) {
        try {
          const added = positionsBetween(keys.at(-1) ?? null, null, unplaced.length);
          unplaced.forEach((nodeId, i) => positions.push({ nodeId, position: added[i] ?? null }));
        } catch {
          // Keys there grew too long: they stay listed by name after the rest.
        }
      }
      for (let i = 0; i < positions.length; i += ORDER_BATCH) {
        await arrange(ctx, { spaceId, parentId, positions: positions.slice(i, i + ORDER_BATCH) });
      }
    } catch (error) {
      const failure = failureOf(error);
      if (!failure) return 'offline';
      return this.#stop(entry, failure.kind === 'conflict' ? refused(error) : failure);
    }
    await this.#sendTurn(async () => {
      const current = await this.#keyed(entry);
      // Put in order again while this went: the next round sends that.
      if (current?.kind === 'order' && current.at === entry.at) await this.#remove(current);
    });
    this.#emit({ kind: 'changed', spaceId, id: entry.id });
    this.#emit({ kind: 'sent', spaceId });
  }

  async #sendFolder(
    ctx: ClientContext,
    entry: QueuedFolder,
    entries: readonly QueueEntry[],
  ): Promise<'offline' | 'behind' | void> {
    const { id: folderId, spaceId, parentId } = entry;
    // Recorded before its request, as one whose answer is lost may be made.
    // Gone meanwhile, as when deleted, it isn't sent.
    const current = await this.#sendTurn(async () => {
      const current = await this.#entry(folderId);
      if (current?.kind !== 'folder' || current.failure) return null;
      if (!current.tried) await this.#write({ ...current, tried: true });
      return current;
    });
    if (!current) return;
    const { metadata } = current;
    const make = (to: FolderId | null) =>
      createFolderAs(ctx, { spaceId, parentId: to, folderId, metadata });
    try {
      await make(parentId);
    } catch (error) {
      // Made by an earlier request whose answer was lost.
      if (error instanceof ApiError && error.code === 'duplicate') {
        return this.#madeBefore(ctx, entry);
      }
      let failure = failureOf(error);
      if (!failure) return 'offline';
      if (isNotFound(error)) {
        try {
          const made = await this.#makeWhereMoved(ctx, current, current.tried === true, make);
          if (made === 'behind') return 'behind';
          if (made === 'there') return this.#madeBefore(ctx, entry);
          // In the trash: stopped, its name kept here in case what it was
          // made in is restored.
          if (made === 'trashed') return this.#stop(entry, { kind: 'gone' });
          if (made === 'moved again') return;
          if (made === 'made') failure = null;
        } catch (error) {
          failure = failureOf(error);
          if (!failure) return 'offline';
        }
      }
      if (failure) {
        // An empty folder made offline whose parent is gone just goes.
        const holds = entries.some(
          (other) => other.id !== entry.id && madeOffline(other) && parentOf(other) === entry.id,
        );
        if (failure.kind === 'gone' && !holds)
          return void (await this.#discard(entry, {}, { sending: true }));
        return this.#stop(entry, failure);
      }
    }
    // It goes, unless renamed while this went: then the next round sends that.
    await this.#sendTurn(async () => {
      const now = await this.#entry(folderId);
      if (now?.kind === 'folder' && JSON.stringify(now.metadata) === JSON.stringify(metadata)) {
        await this.#remove(now);
      }
    });
    this.#emit({ kind: 'changed', spaceId, id: folderId });
  }

  // What becomes of a folder or page made offline once where it was to be
  // made isn't found, which the server says before it can answer `duplicate`.
  // Sent before (`sent`), it may be there all the same, moved out since
  // (#1759): `'there'`. Else it was never made, so `make` makes it where the
  // person moved it, if they did (#1951, #1961): `'made'`. Its move stays, to
  // put it in its place there, and its entry keeps where it was made in, as
  // that may be restored. `'behind'` while it was moved into a folder still to
  // be made, `'trashed'` where the server has it and doesn't list it, so in
  // the trash with what it was made in, `'moved again'` where that place
  // refused it and it goes elsewhere by now, for the next round, and null for
  // one that wasn't moved. Fails as the listing or `make` does. Not for one
  // refused (`forbidden`): where it was made in is there still, and what
  // waits in it would be refused too.
  async #makeWhereMoved(
    ctx: ClientContext,
    item: QueuedFolder | QueuedPage,
    sent: boolean,
    make: (parentId: FolderId | null) => Promise<unknown>,
  ): Promise<'there' | 'made' | 'behind' | 'trashed' | 'moved again' | null> {
    if (sent) {
      try {
        if (await listsNode(ctx, item.spaceId, item.id)) return 'there';
      } catch (error) {
        // Not a word on whether it is there, unless the space is gone too.
        if (failureOf(error)?.kind !== 'gone') throw error;
      }
    }
    const moved = await this.#movedTo(item);
    if (moved === 'behind' || !moved) return moved;
    try {
      await make(moved.to);
      return 'made';
    } catch (error) {
      if (error instanceof ApiError && error.code === 'duplicate') return 'trashed';
      if (!failureOf(error)) throw error;
      const move = await this.#keyed({ kind: 'move', id: item.id });
      if (move && move.at !== moved.at) return 'moved again';
      throw error;
    }
  }

  // Where a move takes `item`, which was never made, as where it was to be
  // made is gone: `'behind'` while that place is a folder made offline
  // itself, still to be made. Null with no move to go by, or for one back to
  // where it was. A move that stopped as gone, as it found nothing to move,
  // goes again once the item is made.
  async #movedTo(
    item: QueuedFolder | QueuedPage,
  ): Promise<{ to: FolderId | null; at: number } | 'behind' | null> {
    const { id, spaceId } = item;
    const move = await this.#sendTurn(async () => {
      const move = await this.#keyed({ kind: 'move', id });
      if (move?.kind !== 'move' || move.parentId === parentOf(item)) return null;
      if (move.failure && move.failure.kind !== 'gone') return null;
      const into = move.parentId && (await this.#entry(move.parentId));
      if (move.failure) {
        // One this device couldn't write waits, as one it couldn't read: it
        // is no refusal of the server's (#1741).
        await this.#write({ ...move, failure: null }).catch((error: unknown) => {
          throw new QueueReadFailed({ cause: error });
        });
      }
      return { ...move, behind: into ? into.kind === 'folder' : false };
    });
    if (move?.failure) this.#emit({ kind: 'changed', spaceId, id });
    if (!move) return null;
    return move.behind ? 'behind' : { to: move.parentId, at: move.at };
  }

  // A folder made offline, on the server already: its entry goes. Where its
  // name or look here isn't the server's, a rename of a folder the server
  // has takes its place, on top of the server's version, for a later round
  // to send. It records its try (`#recordRename`), so one whose answer is
  // lost is known as the person's own. Where the server's isn't the version
  // the folder was made with, someone renamed it since, or this person
  // elsewhere, and nothing says which name is the newer: the rename waits
  // for the person's choice, as one made on both sides does (#1726), unless
  // the folder goes to the trash next, whatever it is called.
  async #madeBefore(ctx: ClientContext, entry: QueuedFolder): Promise<'offline' | void> {
    const { spaceId, id: folderId } = entry;
    let served: Awaited<ReturnType<typeof loadFolderName>>;
    try {
      served = await loadFolderName(ctx, spaceId, folderId);
    } catch (error) {
      const failure = failureOf(error);
      return failure ? this.#stop(entry, failure) : 'offline';
    }
    await this.#sendTurn(async () => {
      // As it is now, renamed or not since it was sent.
      const now = await this.#entry(folderId);
      if (now?.kind !== 'folder') return;
      const rename = await this.#rename(folderId);
      const deleted = await this.#keyed({ kind: 'delete', id: folderId });
      // One that stopped may be discarded, and the folder stay.
      const goes = deleted !== null && deleted.failure === null;
      const owed = served && renameOwed({ served, now, rename, goes });
      await this.#together([...(owed ? [{ write: owed, was: rename }] : []), { remove: [now] }]);
    });
    this.#emit({ kind: 'changed', spaceId, id: folderId });
  }

  async #sendRename(ctx: ClientContext, entry: QueuedRename): Promise<'offline' | void> {
    const sending = entry.sending ?? (await this.#recordRename(entry));
    if (!sending) return;
    const { spaceId, id: folderId, base } = entry;
    const send = (region: Region) =>
      updateMetadata(ctx, {
        spaceId,
        subject: { kind: 'folder', folderId },
        current: { head: base.head, opened: { kind: 'current', metadata: base.metadata }, region },
        changes: sending.changes,
        metadataRevisionId: sending.metadataRevisionId,
      });
    let landed: LoadedMetadata;
    try {
      try {
        landed = await send(base.region);
      } catch (error) {
        // Moved into or out of a share since it was queued, as `saveDraft`
        // finds: sealed again for the region its name is in now. The check
        // refused it before anything was sealed under the keys it had.
        const moved =
          (error instanceof ApiError || error instanceof CryptoError) &&
          error.code === 'region-mismatch';
        if (!moved) throw error;
        const { folders } = await loadStructure(ctx, spaceId);
        const now = folders.find((folder) => folder.id === folderId)?.metadata;
        if (!now) throw error;
        landed = await send(now.region);
      }
    } catch (error) {
      const failure = failureOf(error);
      if (!failure) return 'offline';
      if (failure.kind !== 'conflict') return this.#stop(entry, failure);
      // Changed since: by this very change, whose answer was lost, or to
      // what it asks for anyway. Then nothing is left to send.
      let now: LoadedMetadata | undefined;
      try {
        const { folders } = await loadStructure(ctx, spaceId);
        now = folders.find((folder) => folder.id === folderId)?.metadata ?? undefined;
      } catch (error) {
        const failure = failureOf(error);
        return failure ? this.#stop(entry, failure) : 'offline';
      }
      if (now?.opened.kind !== 'current' || !reads(now.opened.metadata, sending.changes)) {
        return this.#stop(entry, failure);
      }
      landed = now;
    }
    await this.#renameLanded(entry, landed);
  }

  // Record what the next rename request sends, before it is sent.
  async #recordRename(entry: QueuedRename): Promise<QueuedRename['sending']> {
    return this.#sendTurn(async () => {
      const current = await this.#rename(entry.id);
      if (!current || current.failure) return null;
      if (current.sending) return current.sending;
      const sending = { metadataRevisionId: newId(MetadataRevisionId), changes: current.changes };
      await this.#write({ ...current, sending });
      return sending;
    });
  }

  // It landed as `landed`: the entry goes, unless renamed again meanwhile.
  // Then what's left goes on top of what landed.
  async #renameLanded(entry: QueuedRename, landed: LoadedMetadata) {
    await this.#sendTurn(async () => {
      const current = await this.#rename(entry.id);
      if (!current) return;
      if (landed.opened.kind !== 'current' || reads(landed.opened.metadata, current.changes)) {
        return this.#remove(current);
      }
      const base = { head: landed.head, metadata: landed.opened.metadata, region: landed.region };
      await this.#write({ ...current, base, sending: null });
    });
    this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
    this.#emit({ kind: 'sent', spaceId: entry.spaceId });
  }

  /**
   * Put `entry`'s item in the trash. A folder's delete first looks at what
   * the server has in it, where something waiting here says it may take what
   * the person didn't mean it to (#1535):
   * - what a move that stopped was to take out of it (`mayKeep`): still in
   *   it, the delete stops too, saying so (`STILL_INSIDE`). Never left
   *   waiting, unseen: the folder is there still, and what is put in it
   *   meanwhile would go with it once that move is settled.
   * - a page's text typed after the delete was made, as in one shown again
   *   since it stopped: that goes first (`first`), if it can. `passed` are
   *   the pages whose text can't, or is held back.
   * - a page's text held back in this run (`holding`), as by its live session:
   *   the delete waits for it (`'waits'`), for so long (`#mayWait`, #1997).
   */
  async #sendDelete(
    ctx: ClientContext,
    entry: QueuedDelete,
    entries: readonly QueueEntry[],
    { passed, holding }: { passed: ReadonlySet<string>; holding: ReadonlySet<string> },
  ): Promise<Sent | 'waits' | { first: ReadonlySet<string> }> {
    const typed = (among: readonly QueueEntry[]) =>
      typedSince(entry, among).filter((page) => !passed.has(page.id));
    const heldBack = (among: readonly QueueEntry[]) =>
      textIn(entry, among).filter((page) => holding.has(page.id));
    const stopped = mayKeep(entry, entries);
    let served: ReadonlyMap<string, string | null> | null = null;
    if (stopped.length === 0 && typed(entries).length === 0) {
      // Found in it as it last looked, and held back still: the tree isn't read at every look.
      const known = this.#waited(entry)?.pages ?? [];
      const still = heldBack(entries).flatMap(({ id }) => (known.includes(id) ? [id] : []));
      if (still.length > 0 && this.#mayWait(entry, still)) return 'waits';
    }
    if (stopped.length > 0 || typed(entries).length > 0 || heldBack(entries).length > 0) {
      try {
        const { folders, pages } = await loadStructure(ctx, entry.spaceId);
        served = new Map([...folders, ...pages].map((node) => [node.id, node.parentId]));
      } catch (error) {
        // It didn't say: the delete waits, never sent without knowing.
        const failure = failureOf(error);
        return unsaid(error) ?? (failure ? this.#stop(entry, failure) : 'offline');
      }
    }
    const looked = new Set(stopped.map((move) => `${move.id} ${move.at}`));
    // Decided in one turn, by the queue as it is now: reading the tree took a
    // while, in which the person or another tab may have changed what it goes
    // by. `null` has the next round look again.
    const decided = await this.#sendTurn(async () => {
      const current = await this.#keyed(entry);
      if (current?.kind !== 'delete' || current.failure || current.at !== entry.at) return null;
      const now = await this.entriesNow();
      if (now.some((other) => deleteWaitsFor(entry, other))) return null;
      // One that stopped since: the tree read may be from before.
      if (mayKeep(entry, now).some((move) => !looked.has(`${move.id} ${move.at}`))) return null;
      if (!served && typed(now).length + heldBack(now).length > 0) return null;
      if (served) {
        const { inside, path, lost } = insideOf(entry.id, served, now);
        const first = typed(now).filter((page) => inside(page.id));
        // With the folders made here they are in, which are made before them.
        if (first.length > 0) return { first: new Set(first.flatMap((page) => path(page.id))) };
        // Not one that was to stay in it, but for one into what is in its own
        // item by now, refused as that would put it inside itself.
        const stays = ({ id, parentId }: QueuedMove) =>
          parentId !== null && inside(parentId) && !path(parentId).includes(id);
        const kept = mayKeep(entry, now).some((move) => inside(move.id) && !stays(move));
        if (kept) {
          await this.#write({ ...current, failure: STILL_INSIDE });
          return 'stopped';
        }
        // Or in a folder the server leaves out, as one it can't serve, which may be in it.
        const held = heldBack(now).flatMap(({ id }) => (inside(id) || lost(id) ? [id] : []));
        if (held.length > 0 && this.#mayWait(entry, held)) return 'waits';
      }
      // Recorded before its request, as its answer may be lost.
      if (!current.tried) await this.#write({ ...current, tried: true });
      return current.tried ? 'sent before' : 'first time';
    });
    if (decided === null) return;
    if (decided === 'stopped') {
      return this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
    }
    if (decided === 'waits' || typeof decided === 'object') return decided;
    try {
      await deleteNode(ctx, { spaceId: entry.spaceId, nodeId: entry.id });
    } catch (error) {
      const failure = failureOf(error);
      if (!failure) return 'offline';
      // Sent before, and its answer lost: it is in the trash already.
      const landed =
        decided === 'sent before' && error instanceof ApiError && error.code === 'not-found';
      if (!landed) return this.#stop(entry, failure);
    }
    this.#waits.delete(entry.id);
    await this.#discard(entry, {}, { sending: true });
    this.#emit({ kind: 'sent', spaceId: entry.spaceId });
  }

  /**
   * Whether `entry`, a folder's delete, may wait for the text of `pages`,
   * held back in it: for `HELD_TEXT_MS` in all, as a hold may never end, by a
   * tab that hangs, and the delete goes in the end. Between two looks no more
   * than `LOOK_MS` counts, so a hold found after hours offline gets its chance
   * too, and nothing for a clock set back. Kept in memory: the vault opened
   * again, it waits afresh.
   */
  #mayWait(entry: QueuedDelete, pages: string[]): boolean {
    const now = Date.now();
    const before = this.#waited(entry);
    const since = before ? Math.min(Math.max(now - before.looked, 0), LOOK_MS) : 0;
    const waited = (before?.waited ?? 0) + since;
    this.#waits.set(entry.id, { at: entry.at, pages, waited, looked: now });
    return waited < HELD_TEXT_MS;
  }

  #waited({ id, at }: QueuedDelete) {
    const wait = this.#waits.get(id);
    return wait?.at === at ? wait : undefined;
  }

  async #sendMove(ctx: ClientContext, entry: QueuedMove): Promise<'offline' | void> {
    const { spaceId, id: nodeId, parentId, position } = entry;
    try {
      // Checked as online: where it is now, and whether keys would change.
      const preview = await previewMove(ctx, {
        spaceId,
        nodeId,
        parentId,
        ...(position !== undefined && { position }),
      });
      // There already: moved by this, whose answer was lost, or by someone
      // else, or put in its place there, which a position sets again.
      if (preview.fromParentId !== parentId) {
        if (preview.crossing) return this.#stop(entry, MOVES_ACROSS);
        await moveNode(ctx, { preview });
      } else if (position !== undefined) {
        await arrange(ctx, { spaceId, parentId, positions: [{ nodeId, position }] });
      }
    } catch (error) {
      const failure = failureOf(error);
      if (!failure) return 'offline';
      // Into itself, or it moved meanwhile: the person moves it again.
      return this.#stop(entry, failure.kind === 'conflict' ? refused(error) : failure);
    }
    await this.#sendTurn(async () => {
      const current = await this.#keyed(entry);
      // Moved again while this went: the next round sends that.
      if (
        current?.kind === 'move' &&
        current.parentId === parentId &&
        current.position === position
      ) {
        await this.#remove(current);
      }
    });
    this.#emit({ kind: 'changed', spaceId, id: nodeId });
    this.#emit({ kind: 'sent', spaceId });
  }

  async #sendPublish(
    ctx: ClientContext,
    entry: QueuedPublish,
    entries: readonly QueueEntry[],
    read: ReadWikilinks | undefined,
  ): Promise<Sent | 'unread'> {
    const page = { spaceId: entry.spaceId, pageId: entry.id };
    const change = entries.find(
      (other): other is QueuedPage => other.kind === 'page' && other.id === entry.id,
    );
    if (entry.draft) {
      // Its draft went without it: discarded, or sent with what was typed
      // after. Only while it is still the publish as listed: one pressed
      // again since is the next round's (#1195).
      const basedOn = change?.basedOn;
      if (!change || !basedOn) {
        return this.#stopPublishAsSent(entry, PUBLISH_CHANGED, entry.sending);
      }
      return this.#sendPublishedDraft(ctx, entry, entry.draft, { ...change, basedOn }, read);
    }
    const draftHead = entry.draftHead;
    if (!draftHead) return this.#stopPublishAsSent(entry, PUBLISH_CHANGED, entry.sending);
    // Its ID, recorded only right before its request goes: a try recorded
    // says it may have gone, until its answer is known, so till then the
    // person can cancel it (`discard`, #1310).
    const sending = entry.sending ?? { revisionId: newId(RevisionId) };
    // What the queue holds of it: the try as listed, then as recorded.
    let held = entry.sending;
    // Whether its request may have landed: gone before this round, then as
    // each of its answers in this one says.
    let unsure = entry.sending !== null;
    // Each stop from here is this publish's only while it is still the one
    // listed: one pressed again while it went is its own to send, and is
    // never stopped for the one it took the place of (#1156, #1195).
    // Stopped while its request may still land, it keeps its ID (#1550).
    const stop = (failure: QueueFailure) =>
      this.#stopPublishAsSent(entry, failure, held, { keep: unsure });
    // It landed, but was published over or unpublished since: the person looks
    // it over, as anything changed since, and its ID goes (#1550).
    const replaced = () => this.#stopPublishAsSent(entry, PUBLISH_CHANGED, held);
    // Its files, sealed again for readers, may pass the server's upload
    // limit. It isn't waited out here: a publish withdrawn or replaced
    // meanwhile would still upload its files, which count against the
    // account for a day, and a public link turned on meanwhile would go
    // unchecked. This send ends instead, asking to go again once the limit
    // has passed (`later`), and the next goes from the top (#1111).
    let limited: number | null = null;
    // The page's heads, once read, and what its own request, not a read or an
    // upload before it, failed with.
    let heads: PageHeads | null = null;
    let answer: unknown = null;
    const limiting: ClientContext = {
      ...ctx,
      api: {
        ...ctx.api,
        upload: async (...args) => {
          try {
            return await ctx.api.upload(...args);
          } catch (error) {
            if (error instanceof ApiError && error.code === 'rate-limited') {
              limited = (error.retryAfterSeconds ?? 1) * 1000;
            }
            throw error;
          }
        },
      },
    };
    try {
      // Sent before, its answer lost: what became of it, before anything of it
      // is got ready again, and the heads it is sent on if it isn't there.
      const before = entry.sending ? await publishedAs(ctx, page, sending.revisionId) : null;
      if (before?.became === 'replaced') return await replaced();
      heads = before?.heads ?? (await loadPage(ctx, entry.id)).heads;
      if (before?.became !== 'published') {
        // What was ticked publishes only over what it was ticked on (#695).
        const on = heads.publishedHead;
        if (entry.publishedOn && on !== entry.publishedOn && !(on && entry.orOn?.includes(on))) {
          return stop(TICKED_ON_CHANGED);
        }
        // Its public copy changes too, which the person checks online (ADR 0005).
        const { links } = await ctx.api.call(publicLinkRoutes.list, {
          params: { spaceId: entry.spaceId },
        });
        if (links.some((link) => link.pageId === entry.id)) return stop(LINKED);
        await publishPage(limiting, page, {
          expected: { draftHead, publishedHead: heads.publishedHead },
          revisionId: sending.revisionId,
          ...(entry.change && { change: entry.change }),
          ...(read && { read }),
          // Its files up, maybe after a while: sent only if it is still
          // there, not cancelled, published again, or its page deleted here,
          // meanwhile, and recorded in the same turn as that is read.
          sending: async () => {
            await this.#sendTurn(async () => {
              const publish = await this.#publishAsSent(entry, held);
              if (!publish) throw new TryWithdrawn();
              // One this device couldn't record waits, unsent, for the next
              // send, as one it couldn't read: it is no refusal of the server's.
              await this.#write({ ...publish, sending }).catch((error: unknown) => {
                throw new QueueReadFailed({ cause: error });
              });
            });
            held = sending;
          },
          requestFailed: (error) => {
            answer = error;
            unsure = mayStillHaveLanded(unsure, error);
          },
        });
      }
    } catch (error) {
      // What took its place is the next round's.
      if (error instanceof TryWithdrawn) return;
      const later = error instanceof ApiError && error.code === 'rate-limited' ? limited : null;
      const own = error === answer;
      // A read before its request didn't say, while an earlier one may have
      // landed: it waits under its ID, not asked again at once.
      const wait = later === null && unsure && !own ? unsaid(error) : null;
      if (wait) return wait;
      const failure = failureOf(error);
      // Its own answer, unreadable, whatever its status: the server is asked (below).
      const garbled = own && error instanceof ApiError && error.code === 'unreadable-response';
      if (later !== null || (!failure && !garbled)) {
        // Recorded, and known not to have landed, as refused as signed out,
        // its try goes. Best effort: one left can't be cancelled till the next send.
        if (held && !unsure) await this.#unrecordPublish(entry, held.revisionId).catch(() => {});
        return later !== null ? { later } : 'offline';
      }
      // It may have landed all the same, its answer one the app couldn't
      // read, as a success a proxy rewrote, or the server's own failure: the
      // server is asked at once (`publishedAs`, #1550), never the answer
      // waited on, as for a publish's draft (#1136). While that doesn't say
      // (`unsaid`), it waits under its ID. `duplicate` is of its own ID, so
      // an earlier request of it landed. Not asked again where asking is what
      // failed, the page out of reach, before any heads were read.
      const taken = error instanceof ApiError && error.code === 'duplicate';
      let became: Awaited<ReturnType<typeof publishedAs>>['became'] = 'not';
      if ((unsure || taken) && heads) {
        try {
          ({ became } = await publishedAs(ctx, page, sending.revisionId));
        } catch (check) {
          const wait = unsaid(check);
          if (wait) return wait;
        }
      }
      if (became === 'replaced' || (taken && became === 'not')) return replaced();
      if (became === 'not') {
        // A proxy's answer for a server that is down: it goes again under its ID.
        if (!failure) return { later: lookAgainIn(error) };
        return stop(failure.kind === 'conflict' ? PUBLISH_CHANGED : failure);
      }
    }
    // Known as the person's own before it leaves the queue, so a tick being
    // saved never finds it gone and takes it for someone else's (#1920).
    if (entry.publishedOn && entry.change) {
      const went = this.#landedOn.get(entry.id);
      const published = {
        pageId: entry.id,
        revisionId: sending.revisionId,
        draftHead,
        over: [entry.publishedOn, ...(entry.orOn ?? [])],
        version: went?.landed === draftHead ? went.version : null,
      };
      this.ticksSent.add(published);
      this.#emit({ kind: 'ticked', spaceId: entry.spaceId, ...published });
    }
    await this.#sendTurn(async () => {
      const current = await this.#publish(entry.id);
      // Published again while this went: the next round sends that.
      if (current?.sending?.revisionId === sending.revisionId) await this.#remove(current);
    });
    this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
    this.#emit({ kind: 'sent', spaceId: entry.spaceId });
  }

  // A publish's draft as it stood, saved before what was typed after it,
  // which then goes on top of it.
  async #sendPublishedDraft(
    ctx: ClientContext,
    entry: QueuedPublish,
    draft: NonNullable<QueuedPublish['draft']>,
    change: QueuedPage & { basedOn: RevisionId },
    read: ReadWikilinks | undefined,
  ): Promise<Sent | 'unread'> {
    const page = { spaceId: entry.spaceId, pageId: entry.id };
    // The region the page was made in, for files of a page made offline
    // (#1133). Read with the change, in turn with any discard of it: one
    // gone meanwhile took its region with it, so its draft goes no more.
    // Read before its try is recorded: one that can't be read throws, and
    // the publish waits as it was, unrecorded and unannounced, for the next
    // send.
    let heldTo: Region | null = null;
    if (hasFiles(draft.payload)) {
      const held = await this.#sendTurn(async () => {
        // Published again meanwhile, or stopped: not this one's to stop,
        // and the next round sends what is there.
        const publish = await this.#publishAsSent(entry, entry.sending);
        if (!publish) return 'stale';
        const now = await this.#page(change.id);
        if (now?.at === change.at) {
          const region = await this.#madeIn(now);
          if (region !== 'unknown') return { region };
        }
        // Its change discarded, made again or not, meanwhile: stopped, as
        // one whose page changed after Publish was pressed, in this same
        // write, so no publish made since is stopped in its place. So is
        // one of a page made offline whose region isn't known, its change
        // stopped in turn, saying why (#1170).
        await this.#write({ ...publish, failure: PUBLISH_CHANGED, sending: null });
        return 'stopped';
      });
      if (held === 'stale') return;
      if (held === 'stopped') {
        this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
        return;
      }
      heldTo = held.region;
    }
    const recorded = entry.sending
      ? entry
      : await this.#recordPublish(entry, (now) => now.draft?.version === draft.version);
    if (!recorded?.sending) return;
    // Published again meanwhile, of another version: the next round sends that one.
    if (recorded.draft?.version !== draft.version) return;
    const { revisionId } = recorded.sending;
    const { basedOn } = change;
    this.#emit({ kind: 'recorded', spaceId: entry.spaceId, pageId: entry.id, revisionId, basedOn });
    let asked = false;
    // Whether it may have landed, as for a page's change (`#sendPage`):
    // recorded before this round, then as each of its requests' answers says.
    let unsure = entry.sending !== null;
    const requestFailed = (error: unknown) => {
      unsure = mayStillHaveLanded(unsure, error);
    };
    // What refused its files for good, its request sent without them.
    let refusedFiles: unknown = null;
    try {
      // As for a page's change (`#sendPage`): files refused for good don't
      // stop its request, whose answer says whether it landed.
      try {
        await this.upload(
          draft.payload.attachments,
          (blob) => uploadBlob(ctx, page, 'draft', blob),
          { skipRecent: this.#unread.has(entry.id) },
        );
      } catch (error) {
        if (!goesWithout(error)) throw error;
        refusedFiles = error;
      }
      // Its files up, maybe after a while: sent only if still this try, of
      // this draft, as for a page's change (`#sendPage`). Not one withdrawn
      // meanwhile, its change discarded and the publish dismissed, nor one
      // published again, this try handed to the page's change (#1132).
      const now = await this.#sendTurn(() => this.#publish(entry.id));
      // Locked meanwhile: it waits as it is, for the next session.
      if (this.#closed) return 'offline';
      if (now?.sending?.revisionId !== revisionId || now.draft?.version !== draft.version) {
        // Recorded just now and never sent, it is no try at all, wherever it
        // went, as onto the page's change when the publish was dismissed or
        // pressed again (`handOver`): that change records afresh, and what
        // was typed after goes alone. An earlier try, which may have landed,
        // stays where it went.
        if (!unsure) await this.#unrecordPublish(entry, revisionId);
        return;
      }
      asked = true;
      await saveDraft(ctx, {
        page,
        basedOn: change.basedOn,
        payload: draft.payload,
        revisionId,
        ...(change.region && { tableRegion: change.region }),
        // A page made offline, its files not sent yet: only where it was made (#1133).
        ...(heldTo && { basedOnRegion: heldTo, onlyThere: true }),
        linkChoices: new Map(Object.entries(change.picks)),
        ...(read && { read }),
        requestFailed,
      });
    } catch (error) {
      // Moved into or out of a share before its files went: the publish
      // stops as one whose page changed after Publish was pressed, and its
      // change stops in turn, saying why (#1133). Unless an earlier try
      // under its ID, whose answer was lost, landed before the move: then
      // it goes on as landed, as a page's change does. Only the check's
      // answer decides: one that fails, however, leaves it as it is, its ID
      // and region kept, to check again on the next send (`waitsFor`).
      const moved = heldTo !== null && isRegionMismatch(error);
      let landed = false;
      if (moved && unsure) {
        try {
          landed = await landedAs(ctx, page, revisionId, error);
        } catch (check) {
          return waitsFor(check);
        }
      }
      if (moved && !landed) {
        return this.#stopPublishAsSent(entry, PUBLISH_CHANGED, recorded.sending);
      }
      if (!landed && !(error instanceof ApiError && error.code === 'duplicate')) {
        // Not landed, and its files can't go: stopped for them, as refused.
        const missing = refusedFiles && error instanceof ApiError && error.code === 'missing-blob';
        const failure = failureOf(missing ? refusedFiles : error);
        if (asked) {
          if (!failure) {
            // Known not to have landed (`unsure`), as a first try refused as
            // signed out: its try goes, so a dismissal never hands it to the
            // change as one that may have, as for a page's change (#1122).
            if (!unsure) await this.#unrecordPublish(entry, revisionId);
            // Its file is here, not to be read for now: it waits alone.
            return missing ? 'unread' : 'offline';
          }
          // Refused for now (429, 5xx) while it may have landed (`unsure`):
          // it waits as one whose answer was lost does, its ID kept, and goes
          // again under it, before what was typed after, never stopped
          // holding it (#1083). The app may be online still, so the send
          // asks to go again (#1584).
          if (unsure && refusedForNow(error)) return waitsFor(error);
          // An answer it couldn't read, as a success a proxy rewrote, or a
          // proxy's own page (a 413, a redirect, a login page fetch followed):
          // the server's listing says which (`landedAs`). The answer itself
          // is never waited on, as a proxy refusing only this request would
          // keep it waiting for good, holding back the queue behind it
          // (#1136). Only the listing, read, stops it: one unanswered,
          // refused for now (429 or 5xx), or unreadable itself, as when a
          // proxy's login page answers every request, so nothing else could
          // go either, waits under its ID. So does a conflict met while it
          // may have landed, as when draft retention removed the base its
          // save opens first, before the server could answer it as a replay:
          // it may be with its own landed draft, as for a page's change (#1060, #1227).
          let landed = false;
          if (unsure && (unreadable(error) || failure.kind === 'conflict')) {
            try {
              landed = await landedAs(ctx, page, revisionId, error);
            } catch (check) {
              const wait = unsaid(check);
              if (wait) return wait;
            }
          }
          // Stopped only while it still holds this try: one published again
          // meanwhile, this try handed to the page's change, is left as it is.
          // One that may have landed keeps its ID, stopped, as a page's
          // change does (`own.keep`): the page out of reach for a while,
          // which the server checks before a replay, says nothing of whether
          // it landed (#1178), and the listing can read before an earlier
          // try of it, still being saved, commits (#1165). Tried again, or
          // dismissed, which hands it to the page's change (`handOver`), it
          // goes under that ID, and the server answers one that landed as
          // itself, never as a conflict with its own draft. A conflict not
          // listed keeps it too, for that same reason (#1227).
          if (!landed) {
            const why = failure.kind === 'conflict' ? PUBLISH_CHANGED : failure;
            const keep =
              unsure &&
              (failure.kind === 'gone' || failure.kind === 'conflict' || unreadable(error));
            return this.#stopPublishAsSent(entry, why, recorded.sending, { keep });
          }
        } else {
          // Its draft never went, its files unanswered. An earlier try waits
          // as it is. Recorded just now, it is no try at all: the next is
          // recorded afresh.
          if (entry.sending) return 'offline';
          await this.#unrecordPublish(entry, revisionId, { tell: true });
          return 'offline';
        }
      }
    }
    await this.#sendTurn(async () => {
      // Both read before either is written (#1107), and what was typed after
      // moved onto what landed first: should the publish's write fail, it
      // still holds its draft and ID, whose next try the server answers as
      // a replay, and this runs again. The other way round, a publish
      // written alone would publish what landed, then send the change on
      // its old base, to meet its own landed draft as a conflict.
      const current = await this.#publish(entry.id);
      const after = await this.#page(entry.id);
      // Only the change it was sent before: one discarded and made again on
      // the same base meanwhile keeps its base, and meets what landed as a
      // conflict, as anything else typed on that base does (#1131).
      if (after?.at === change.at && after.basedOn === change.basedOn && !after.sending) {
        await this.#write({ ...after, basedOn: revisionId });
      }
      if (current?.draft?.version === draft.version) {
        await this.#write({ ...current, draftHead: revisionId, draft: null, sending: null });
      }
      // The files the draft as it stood named are on the server now, listed
      // by it: they go from here, unless what was typed after names them
      // still, which sends them again, as the server takes bytes it stores
      // whatever its limits now (as `#landed`).
      // Best effort: it landed all the same, and a file left goes later.
      await this.#letGo(draft.payload.attachments).catch(() => {});
    });
    this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
  }

  // A publish's draft try `revisionId`, known not to have landed, goes,
  // wherever it is now: on the publish, or, published again meanwhile, on
  // the page's change it was handed to (`handOver`), which then records
  // afresh. The new publish is the next round's.
  // Told only with `tell`, as `putBack`: the sender starts again on any other
  // `changed`, so a try let go as a send ends would send again at once, and
  // again (#1644).
  async #unrecordPublish(entry: QueuedPublish, revisionId: RevisionId, { tell = false } = {}) {
    await this.#sendTurn(async () => {
      // Both read before either is written; each holding it lets it go, as
      // one a window handed over without yet replacing the publish may.
      const current = await this.#publish(entry.id);
      const change = await this.#page(entry.id);
      if (current?.sending?.revisionId === revisionId) {
        await this.#write({ ...current, sending: null });
      }
      if (change?.sending?.revisionId === revisionId) {
        await this.#write({ ...change, sending: null });
      }
    });
    if (tell) {
      this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id, putBack: true });
    }
  }

  // `entry`'s publish while it is still the one sent: unstopped, pressed
  // when it was (`at`), of the same draft version, or on the same
  // `draftHead`, and holding `sending`, the try it was sent under, or none
  // yet. One published again meanwhile is another (`#publishSteps`), its
  // earlier try handed to the page's change (`handOver`), or dropped with
  // no draft to save first. Only from within `queueExclusive`.
  async #publishAsSent(
    entry: QueuedPublish,
    sending: QueuedPublish['sending'],
  ): Promise<QueuedPublish | null> {
    const publish = await this.#publish(entry.id);
    if (!publish || publish.failure || publish.at !== entry.at) return null;
    if ((publish.draft?.version ?? null) !== (entry.draft?.version ?? null)) return null;
    if (publish.draftHead !== entry.draftHead) return null;
    return (publish.sending?.revisionId ?? null) === (sending?.revisionId ?? null) ? publish : null;
  }

  // Stops `entry`'s publish for `failure`, only while it is still the one
  // sent (`#publishAsSent`), checked and written in one turn: one published
  // again meanwhile is the next round's, never stopped for the one it took
  // the place of (#1133, #1156, #1195).
  // With `keep`, its try stays recorded, stopped, to go again under its ID
  // (#1165, #1178).
  async #stopPublishAsSent(
    entry: QueuedPublish,
    failure: QueueFailure,
    sending: QueuedPublish['sending'],
    { keep = false } = {},
  ) {
    const stopped = await this.#sendTurn(async () => {
      const publish = await this.#publishAsSent(entry, sending);
      if (publish)
        await this.#write({ ...publish, failure, sending: keep ? publish.sending : null });
      return publish !== null;
    });
    if (stopped) this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
  }

  // Record the try a publish's draft is saved under, before it is sent; it
  // waits while a tab is in the page's live session.
  // The entry as recorded, which may have been published again since `entry` was read.
  // Only one still as `same` says, so a publish pressed meanwhile is recorded by the round that sends it.
  async #recordPublish(
    entry: QueuedPublish,
    same: (current: QueuedPublish) => boolean,
  ): Promise<QueuedPublish | null> {
    const held = this.#held;
    return this.#sendTurn(async () => {
      const current = await this.#publish(entry.id);
      if (!current || current.failure) return null;
      if (current.sending) return current;
      if (!same(current)) return null;
      if (current.draft && held && (await held(current.id).catch(() => false))) return null;
      const recorded = { ...current, sending: { revisionId: newId(RevisionId) } };
      await this.#write(recorded);
      return recorded;
    });
  }

  // `ctx` for uploading a page's draft's files again before it (#1048),
  // which may pass the server's upload limit: each waits it out as its
  // `Retry-After` says (a second if it doesn't), for up to `PATIENCE_MS`,
  // and goes again only while `still` holds, so a try withdrawn meanwhile
  // sends no more bytes, which would count against the account for a day
  // (`TryWithdrawn`). A lock ends a wait (#1068).
  #waitingOut(ctx: ClientContext, still: () => Promise<boolean>): ClientContext {
    const signal = this.#closing.signal;
    const upload: ApiClient['upload'] = async (...args) => {
      const until = Date.now() + PATIENCE_MS;
      for (;;) {
        try {
          return await ctx.api.upload(...args);
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'rate-limited') throw error;
          const ms = (error.retryAfterSeconds ?? 1) * 1000;
          if (Date.now() + ms > until) throw error;
          await pause(ms, () => new QueueClosed(), signal);
          // Withdrawn meanwhile: nothing more of it goes, whatever else.
          if (!(await still())) throw new TryWithdrawn();
          // Checked last, with nothing awaited after, right before it goes
          // again: a lock, or a wait past what it waits for, as a phone
          // suspended meanwhile.
          if (this.#closed) throw new QueueClosed();
          if (Date.now() > until) throw error;
        }
      }
    };
    return { ...ctx, api: { ...ctx.api, upload } };
  }

  async #sendPage(
    ctx: ClientContext,
    picked: QueuedPage,
    read: ReadWikilinks | undefined,
    held?: (pageId: PageId) => Promise<boolean>,
  ): Promise<Sent | 'held' | 'unread' | 'behind'> {
    const page = { spaceId: picked.spaceId, pageId: picked.id };
    const recorded = await this.#record(picked, held);
    if (recorded === 'held') return 'held';
    if (!recorded) return;
    // Sent as recorded, on its base and region then (#1141): a try recorded
    // now with the link choices of the payload it records, one listed
    // already with the choices it was listed with (#1130).
    const { entry } = recorded;
    const attempt = recorded.sending;
    // Recorded before this round, as by a try whose answer was lost, or by
    // a window that saved under its own ID meanwhile: it may have landed.
    const earlier = !recorded.made;
    this.#emit({
      kind: 'recorded',
      spaceId: entry.spaceId,
      pageId: entry.id,
      revisionId: attempt.revisionId,
      basedOn: entry.basedOn,
    });
    // Whether it may have landed, as each of its requests' answers says
    // (`requestFailed`): a failure before or between them says nothing.
    let unsure = earlier;
    const requestFailed = (error: unknown) => {
      unsure = mayStillHaveLanded(unsure, error);
    };
    // What refused an earlier try's files, whose request went without them.
    let refusedFiles: unknown = null;
    // The region its files are held to, kept since its creation (#1133).
    let heldTo: Region | null = null;
    // The region a creation answered was made in, kept from then (#1170).
    let madeIn: Region | null = null;
    try {
      if (entry.newPage) {
        const { title, markdown, extensions } = attempt.payload;
        const make = (parentId: FolderId | null) =>
          createPage(ctx, {
            spaceId: entry.spaceId,
            parentId,
            title,
            markdown,
            extensions,
            pageId: entry.id,
            revisionId: attempt.revisionId,
            linkChoices: new Map(Object.entries(entry.picks)),
            // Kept before its request goes, whatever it holds: files added
            // while it is under way go only there too (#1170, #1171).
            sealedIn: (region) => this.#sealedIn(entry, region, !earlier),
            madeIn: (region) => void (madeIn = region),
            requestFailed,
          });
        try {
          await make(entry.newPage.parentId);
        } catch (error) {
          if (!isNotFound(error)) throw error;
          // Read before a try elsewhere, for the one before it; none if it can't be for now.
          const kept = await this.#keptMadeIn(entry).catch(() => null);
          const made = await this.#makeWhereMoved(ctx, entry, earlier, make);
          if (made === 'behind') return 'behind';
          if (made === 'trashed') {
            const region = kept === 'damaged' ? null : (kept?.region ?? null);
            return this.#stopTrashed(entry, attempt.revisionId, region);
          }
          if (made === 'moved again') return;
          if (made === null) throw error;
        }
      } else if (entry.basedOn) {
        // Uploads are staged for a day: those of the files added offline go
        // up again before each save that names them. Refused for good, as
        // one too large or an account full, even by a server that takes no
        // `hash` for bytes it has: the request goes anyway, under its ID,
        // so the server says, in turn with any save of it still under way,
        // whether it landed (`duplicate`), whether it has the files (as
        // ones uploaded online), or, without them, that it didn't.
        // The region its files are held to is read first: one that can't be
        // read throws, so not a byte goes up for a draft that waits (#1133).
        // Made offline where none is known: stopped, its files sent nowhere
        // (#1170). Its try goes, kept or not: no try holding its files ever
        // goes while that is so, so none can have landed, and once the
        // person takes them out, what is left goes as any draft.
        const kept = hasFiles(attempt.payload) ? await this.#madeIn(entry) : null;
        if (kept === 'unknown') {
          return this.#stop(entry, NOWHERE_FOR_FILES, {
            attempt: attempt.revisionId,
            keep: false,
          });
        }
        heldTo = kept;
        try {
          const still = async () =>
            (await this.#sendTurn(() => this.#page(entry.id)))?.sending?.revisionId ===
            attempt.revisionId;
          await this.upload(
            attempt.payload.attachments,
            (blob) => uploadBlob(this.#waitingOut(ctx, still), page, 'draft', blob),
            { skipRecent: this.#unread.has(entry.id) },
          );
        } catch (error) {
          if (!goesWithout(error)) throw error;
          refusedFiles = error;
        }
        // Waited out the rate limit, maybe long: sent only if still this
        // try, not one discarded, or moved onto another base, meanwhile.
        const now = await this.#sendTurn(() => this.#page(entry.id));
        // Locked meanwhile: it waits as it is, for the next session.
        if (this.#closed) return 'offline';
        if (now?.sending?.revisionId !== attempt.revisionId) return;
        await saveDraft(ctx, {
          page,
          basedOn: entry.basedOn,
          payload: attempt.payload,
          revisionId: attempt.revisionId,
          // Its table's entries go only where it was worked out for.
          ...(entry.region && { tableRegion: entry.region }),
          // The files of a page made offline, only where its first step made
          // it, refused (`region-mismatch`) if it moved since (#1133).
          // Without files, as once the person took them out, it goes as any draft.
          ...(heldTo && { basedOnRegion: heldTo, onlyThere: true }),
          linkChoices: new Map(Object.entries(entry.picks)),
          ...(read && { read }),
          requestFailed,
        });
      }
    } catch (error) {
      // Withdrawn while its files waited: nothing more of it goes.
      if (error instanceof TryWithdrawn) return;
      if (!(error instanceof ApiError && error.code === 'duplicate')) {
        // Moved into or out of a share before its files went: stopped, for
        // good while it is there (#1133).
        const moved = heldTo !== null && isRegionMismatch(error);
        const failure = moved ? MOVED_BEFORE_FILES : failureOf(error);
        // Its try goes only once known not to have landed (`unsure`), and
        // stopped, it goes in the stop's own write, which touches no other
        // try, as one a window recorded meanwhile.
        const own = { attempt: attempt.revisionId, keep: unsure };
        // A page made offline goes under the IDs it was made with in any
        // case, and what that first carried while it may have landed: what
        // was typed since goes on top of it (#1084). Known not to have
        // landed, its try goes, as a draft's does, so a move or delete of
        // it still folds into it.
        if (entry.newPage) {
          if (failure) return this.#stop(entry, failure, own);
          if (!unsure) await this.#unrecord(entry, attempt.revisionId);
          return 'offline';
        }
        // Not landed, and its files can't go: stopped for them, as refused.
        if (refusedFiles && error instanceof ApiError && error.code === 'missing-blob') {
          // Or its file is here, not to be read for now: it waits alone (#1840).
          if (refusedFiles instanceof QueueReadFailed) {
            await this.#unrecord(entry, attempt.revisionId);
            return 'unread';
          }
          return this.#stop(entry, failureOf(refusedFiles) ?? refused(error), own);
        }
        // A conflict met before its request was answered, as when draft
        // retention removed the base it opens first: it may be with its own
        // save, which the page's draft head, or the version itself, shows (#1060).
        // So may one refused as moved, here before its request went, as an
        // earlier try under its ID, whose answer was lost, may have landed
        // before the move: its files are in, not left out (#1133).
        let landed = false;
        if ((failure?.kind === 'conflict' || moved) && unsure) {
          try {
            landed = await landedAs(ctx, page, attempt.revisionId, error);
          } catch (check) {
            // Unanswered: it waits as it is, its ID kept. Moved, only the
            // check's answer decides, so any failure of it waits (#1133).
            if (moved || !failureOf(check)) return waitsFor(check);
          }
        }
        if (!landed) {
          // Moved, and not landed by the check's answer: stopped, its region
          // kept, so nothing sends its files anywhere else, whatever comes
          // after. Its try goes, as no try sealed where the page was can land
          // where it is now (#1133).
          if (moved) return this.#stop(entry, MOVED_BEFORE_FILES, { ...own, keep: false });
          if (failure) return this.#stop(entry, failure, own);
          // No answer: known not to have landed, whatever came after, it
          // goes, so the next round never takes it for one that may have.
          // Else it waits as it is, its ID kept.
          if (!unsure) await this.#unrecord(entry, attempt.revisionId);
          return 'offline';
        }
      }
    }
    await this.#landed(entry, attempt, madeIn);
  }

  // A creation answered as made after its entry was taken as made already,
  // as by another tab's try of it answered `duplicate` (one from before tabs
  // took turns without Web Locks, #1597): the page was made by this request, in
  // `madeIn`. So while the entry is still that creation's, based on what it
  // made, a region kept as none known becomes this one, and a stop for none
  // known goes, so its files go there (#1220). A region kept stays: kept
  // past this request's own sealing (`#sealedIn`), it is the one this
  // request was sealed in. Best effort: left as it was, its files wait.
  // Only from within `queueExclusive`.
  async #madeAfterAll(current: QueuedPage, entry: QueuedPage, sent: Sending, madeIn: Region) {
    if (current.at !== entry.at || current.newPage || current.basedOn !== sent.revisionId) return;
    try {
      const kept = await this.#keptMadeIn(current);
      if (kept === 'damaged' || kept?.region !== null) return;
      await this.#keepMadeIn(current, madeIn);
      const { failure } = current;
      if (failure?.kind === 'refused' && failure.message === NOWHERE_FOR_FILES.message) {
        await this.#write({ ...current, failure: null });
      }
    } catch {
      // Left as it was.
    }
  }

  // What was recorded as `revisionId` is known not to have landed: it goes,
  // unless recorded again since.
  async #unrecord(entry: QueuedPage, revisionId: RevisionId) {
    await this.#sendTurn(async () => {
      const current = await this.#page(entry.id);
      if (sentFor(current, entry, revisionId)) await this.#write({ ...current, sending: null });
    });
  }

  // Record what the next request sends, before it is sent: unless a tab in
  // the page's live session holds it back, which `entryNow` reads in turn with this.
  // Returns the entry as recorded, which the request goes with.
  async #record(
    entry: QueuedPage,
    held?: (pageId: PageId) => Promise<boolean>,
  ): Promise<{ entry: QueuedPage; sending: Sending; made: boolean } | 'held' | null> {
    return this.#sendTurn(async () => {
      const current = await this.#page(entry.id);
      // Gone, stopped, or discarded and made again since it was picked:
      // the next round picks what is there, as it is (#1091). Put on another
      // base since (Save mine on top), it goes on that one, never once on
      // its old base first (#1141).
      if (!current || current.failure || current.at !== entry.at) return null;
      if (current.basedOn !== entry.basedOn) return null;
      // Made here and moved since, the move folded into it: made where it
      // is now, which the next round picks (#1126).
      if (current.newPage?.parentId !== entry.newPage?.parentId) return null;
      // Recorded already, as by a try whose answer was lost, or by a
      // window's save under its own ID meanwhile: not made here.
      if (current.sending) {
        // Recorded before it was listed: with the link choices the entry
        // held then, as before, not those of a save made since. Recorded
        // since, by a window's save under its own ID: with that save's.
        const { sending } = current;
        const listed = entry.sending?.revisionId === sending.revisionId;
        return {
          entry: listed ? { ...current, picks: entry.picks } : current,
          sending,
          made: false,
        };
      }
      if (!current.newPage && held && (await held(current.id).catch(() => false))) return 'held';
      const partial = current.newPage !== null && hasFiles(current.payload);
      const sending: Sending = {
        revisionId: current.newPage?.revisionId ?? newId(RevisionId),
        version: current.version,
        payload: partial ? withoutFiles(current.payload) : current.payload,
        partial,
      };
      const recorded = { ...current, sending };
      await this.#write(recorded);
      return { entry: recorded, sending, made: true };
    });
  }

  // It landed: the entry goes, unless it was saved into meanwhile, or this
  // was a new page's first step. Then it is based on what landed, and sent next.
  async #landed(entry: QueuedPage, sent: Sending, madeIn: Region | null = null) {
    const own = await this.#sendTurn(async () => {
      // Both read before either is written (#1107). The publish is written
      // first: should the change's write fail, it still holds its try, which
      // goes again under the same ID, and the server answers it as a replay.
      const publish = await this.#publish(entry.id);
      const current = await this.#page(entry.id);
      // Only the entry and try it was sent for: one discarded and made
      // again meanwhile, or holding another try, isn't this one's (#1091, #1131).
      const own = sentFor(current, entry, sent.revisionId);
      // The publish to stop as its change goes (`orphan`), below.
      let stopping: QueuedPublish | null = null;
      // A publish of the draft as it stood then publishes what landed.
      if (publish?.draft?.version === sent.version && !sent.partial) {
        // Its own ID, handed over before it stopped, is its draft's now, never its publish's.
        const handed = publish.sending?.revisionId === sent.revisionId;
        await this.#write({
          ...publish,
          draftHead: sent.revisionId,
          draft: null,
          ...(handed && { sending: null }),
        });
      } else if (current && current.version === sent.version && !sent.partial) {
        // The change another draft of it was taken from goes: that publish
        // stops, as on its next send (#1083).
        stopping = publish;
      } else if (current && publish?.draft && publish.sending) {
        // It moves onto what landed: that draft's try, sent on its old base,
        // goes, so no dismissal hands it to the change on its new one (#1083).
        await this.#write({ ...publish, sending: null });
      }
      if (!own) {
        await this.#together(orphan(stopping));
        if (madeIn && current) await this.#madeAfterAll(current, entry, sent, madeIn);
        return false;
      }
      // Not its first step alone, without its files, which this change still holds.
      if (current.newPage && !sent.partial) await this.firstLanded.note(current.id, sent);
      await this.typedLive.landed(current, sent.version, sent.revisionId);
      if (current.version === sent.version && !sent.partial) {
        const base = current.basedOn ?? current.newPage?.revisionId;
        // When it went, timed before its removal, which may take a while
        // letting go of its files, so `LANDING_MS` counts from then.
        const at = Date.now();
        // Stopped, and put back should the change's removal fail (#1138).
        await this.#together([...orphan(stopping), { remove: [current] }]);
        if (base) {
          const { revisionId: landed, version } = sent;
          this.#landedOn.set(entry.id, { base, landed, version, at });
        }
        return true;
      }
      // What was typed after grows from what landed, not from a session's
      // base. After a page's first step, its files, held back then or added
      // since, go only into the region it was made in, kept before its
      // request went (`#sealedIn`), for as long as the entry is there, so no
      // draft of its files, nor a publish's of them, goes anywhere else
      // (#1133, #1170, #1171). Made by this request, answered, rather than
      // found made (`duplicate`): the region it was made in, which an
      // earlier try's, sealed elsewhere, may not be. Kept first: should the
      // entry's write fail, the next send finds it made, and keeps this
      // only if sealed here again.
      if (madeIn) await this.#keepMadeIn(current, madeIn);
      await this.#write({
        ...current,
        newPage: null,
        basedOn: sent.revisionId,
        sending: null,
        live: null,
      });
      // What landed named is on the server now, listed by it: those files
      // go from here, unless what was typed after names them still. That
      // change sends them again, which the server takes whatever its limits
      // now, as bytes it stores for the page, and, should it never land, a
      // copy saved as a new page keeps them.
      // Best effort: it landed all the same, and a file left goes later.
      await this.#letGo(sent.payload.attachments).catch(() => {});
      return true;
    });
    // Its draft session takes what landed as its base. What landed for an
    // entry discarded, or made again, meanwhile is someone else's change to
    // whatever is open on the page now: the page loads again, and a session
    // meets it as a conflict, never saving on top of it unseen (#1125).
    if (own) {
      this.#emit({
        kind: 'landed',
        spaceId: entry.spaceId,
        pageId: entry.id,
        revisionId: sent.revisionId,
        version: sent.version,
        at: entry.at,
      });
    } else {
      this.#emit({ kind: 'sent', spaceId: entry.spaceId });
    }
    this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
  }

  // Stopped, waiting for the person. What was recorded didn't land, unless
  // a page's draft may have (`own.keep`): then it stays recorded, and goes
  // again under that ID, as one whose answer was lost does (#1061, #1084).
  // A publish's own try stops through `#stopPublishAsSent`: one that may
  // have landed waits unstopped while refused for now (#1083), and is kept,
  // stopped, while its page is out of reach or its answer unreadable
  // (#1165, #1178). A page's try (`own.attempt`) stops only the
  // entry and try it was sent for: one discarded and made again meanwhile,
  // or holding another try, is left as it is (#1091). A publish's own send
  // and checks never stop it here: it stops for those only while still the
  // one sent (`#stopPublishAsSent`, #1195), though a conflict of its page's
  // change below stops it too. One
  // stopped for its parent's failure (`'parent'`) sent nothing of its own:
  // its try, as a creation whose answer was lost, stays recorded, and only
  // the entry as it was listed is stopped, not one discarded and made again
  // since (#1129).
  async #stop(
    entry: QueueEntry,
    failure: QueueFailure,
    own?: { attempt: RevisionId; keep: boolean } | 'parent',
  ) {
    await this.#sendTurn(async () => {
      const current = await this.#keyed(entry);
      if (!current) return;
      // A parent's failure only for the entry as listed, still in it, or
      // still going there: not one made again, nor one moved out of it, or
      // moved again elsewhere, since (#1129, #1183). That one the next round sends.
      const parent = own === 'parent';
      if (parent && !(current.at === entry.at && listedIn(current) === listedIn(entry))) return;
      // A move's failure, as into a folder found gone, only for that move:
      // one made again since goes where it says, in the next round (#1183).
      if (current.kind === 'move' && current.at !== entry.at) return;
      // So for a delete, pressed again meanwhile.
      if (current.kind === 'delete' && current.at !== entry.at) return;
      if (current.kind === 'folder' || current.kind === 'delete' || current.kind === 'order') {
        return this.#write({ ...current, failure });
      }
      // From when it stopped, so a delete made while its item still showed
      // where it was to go is told from one made since (`mayKeep`, #1535).
      if (current.kind === 'move') {
        return this.#write({ ...current, failure, at: await this.#atAfterAll() });
      }
      if (current.kind === 'rename' || current.kind === 'publish') {
        return this.#write({ ...current, failure, sending: null });
      }
      if (typeof own === 'object' && !sentFor(current, entry, own.attempt)) return;
      // Put on top of theirs meanwhile (Save mine on top): sent next, on that.
      const rebased = entry.kind === 'page' && current.basedOn !== entry.basedOn;
      // Its own try (`own`) goes unless kept.
      const sending = parent || own?.keep ? current.sending : null;
      // Someone changed the page since Publish was pressed: the person looks
      // it over and publishes again, whatever they keep. Read before
      // anything is written, so a read that fails for now changes nothing.
      const publish =
        !rebased && failure.kind === 'conflict' ? await this.#publish(current.id) : null;
      await this.#write({ ...current, failure: rebased ? null : failure, sending });
      if (publish && !publish.failure) {
        await this.#write({ ...publish, failure: PUBLISH_CHANGED, sending: null });
      }
    });
    this.#emit({ kind: 'changed', spaceId: entry.spaceId, id: entry.id });
  }

  /**
   * The drafts waiting here for pages the server has, as `updateIndex` takes
   * a saved draft: on the draft they are based on, as typed (decision 9),
   * their links as picked, which a query table and Linked from go by (#1301).
   */
  async drafts(): Promise<SavedVersion[]> {
    return (await this.entries()).flatMap((entry) =>
      entry.kind === 'page' && entry.basedOn
        ? [
            {
              spaceId: entry.spaceId,
              pageId: entry.id,
              basedOn: entry.basedOn,
              revisionId: entry.basedOn,
              payload: asPicked(entry),
            },
          ]
        : [],
    );
  }

  /**
   * The versions the drafts waiting for `pages` are based on, by page: the
   * keeper keeps them, with their files, until their change is resolved
   * (decision 3). `'unread'` for a page whose own draft is there but can't
   * be read for now, which may be based on any version kept of it (#1552):
   * its item is named after the page, so what can't be read of one says
   * nothing of the others.
   */
  async bases(pages: Iterable<PageId>): Promise<Map<PageId, RevisionId | 'unread'>> {
    const { queue } = this.#store;
    const names = () =>
      listOrFail(queue).then(
        (items) => new Set(items.map((item) => item.name).filter((n) => n.startsWith(ENTRY))),
        () => null,
      );
    const bases = new Map<PageId, RevisionId | 'unread'>();
    // Not to be listed for now: each page's is looked for by its name.
    const listed = await names();
    if (listed?.size === 0) return bases;
    for (const pageId of pages) {
      const name = this.#entryName({ kind: 'page', id: pageId });
      if (listed && !listed.has(name)) continue;
      const sealed = await queue.read(name).catch(() => 'unread' as const);
      // Listed, and read as missing: gone since, unless it is still there.
      if (sealed === 'unread' || (!sealed && listed && (await names())?.has(name) !== false)) {
        bases.set(pageId, 'unread');
        continue;
      }
      const entry = this.#entryIn(name, sealed);
      if (entry?.kind === 'page' && entry.basedOn) bases.set(pageId, entry.basedOn);
    }
    return bases;
  }
}

/**
 * A waiting draft's payload with the pages picked for its links in its table:
 * the save that sends it works them in (`linkChoices`), and until then they
 * are kept beside it.
 */
export const asPicked = (entry: Pick<QueuedPage, 'payload' | 'picks'>): PagePayload =>
  withLinkPicks(entry.payload, new Map(Object.entries(entry.picks)));

/**
 * The queue as whatever only reads it takes it: what's waiting, the files a
 * change holds, and hearing of changes to it. Writes go through the page writer.
 */
export type QueueReader = Pick<
  OfflineQueue,
  | 'entries'
  | 'entriesOrFail'
  | 'entry'
  | 'waiting'
  | 'drafts'
  | 'filesHere'
  | 'subscribe'
  | 'holdsTry'
>;

/**
 * What the person can choose for a change waiting: send it again, discard
 * it, save it as a new page, or send a rename again on top of theirs.
 */
export type QueueChoices = Pick<
  OfflineQueue,
  | 'retry'
  | 'retryPublish'
  | 'discard'
  | 'cancelPublish'
  | 'saveAsNewPage'
  | 'renameOnTop'
  | 'undoTicked'
  | 'dismissLost'
>;

/**
 * Why the server refused a send, or null for no answer or no session,
 * which leaves the change to be sent when it answers, or after signing in.
 */
/** The server takes this many positions at once. */
const ORDER_BATCH = 1000;

// An answer that came back but couldn't be read, below 500 (a 5xx is refused for now).
const unreadable = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'unreadable-response' && error.status < 500;

const isNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'not-found';

function failureOf(error: unknown): QueueFailure | null {
  // A session that ended waits for the next one, which sends it (decision
  // 10), as does one that locked, or a change this device couldn't read
  // for now: none is the server's refusal.
  if (noAnswer(error) || (error instanceof ApiError && error.status === 401)) return null;
  if (error instanceof QueueClosed || error instanceof QueueReadFailed) return null;
  if (error instanceof TryWithdrawn) return null;
  const code = error instanceof ApiError || error instanceof CryptoError ? error.code : null;
  if (code === 'stale-head') return { kind: 'conflict' };
  if (code === 'not-found' || code === 'forbidden') return { kind: 'gone' };
  return { kind: 'refused', message: error instanceof Error ? error.message : String(error) };
}

// Whether a draft's own request goes though its files didn't all go up: those
// refused for good, or not to be read here for now, which the server may have.
const goesWithout = (error: unknown): boolean =>
  error instanceof QueueReadFailed || failureOf(error) !== null;

/**
 * Whether a draft of a page the server has, tried under a recorded ID, may
 * have landed (`unsure`, before: whether it was sent before), once one of
 * its requests failed with `error`. An answer whose outcome is unknown
 * (`outcomeUnknown`: none, none it could read, or a 5xx) says it may have.
 * Only a refusal the server gives after its check for a replay says it
 * didn't: not one for now (429), nor a session that ended (401), nor that
 * the page is out of reach (`not-found`, `forbidden`), which it checks
 * first; those leave it as it was. So does a
 * failure before or between its requests, as opening its base, which
 * `requestFailed` never hears (#1061, #1075).
 */
function mayStillHaveLanded(unsure: boolean, error: unknown): boolean {
  if (outcomeUnknown(error)) return true;
  const before =
    error instanceof ApiError &&
    (error.status === 401 || error.code === 'not-found' || error.code === 'forbidden');
  return refusedForNow(error) || before ? unsure : false;
}

/**
 * Whether a draft sent under `revisionId` landed, as a conflict met before
 * its request was answered (`error`) may hide: the page's draft head is
 * that version, or the server holds it, as a draft of this page, or for a
 * publish as a publication of it (`audience`). Read as
 * the server lists it, not opened, so no key or contacts read can count
 * for it. Only that, never a guess from its absence, as a save of it may
 * still be under way.
 */
async function landedAs(
  ctx: ClientContext,
  page: PageRef,
  revisionId: RevisionId,
  error: unknown,
  audience: 'draft' | 'published' = 'draft',
): Promise<boolean> {
  if (error instanceof ApiError && error.detail.draftHead === revisionId) return true;
  const { revisions } = await ctx.api.call(pageRoutes.fetchRevisions, {
    body: { ids: [revisionId] },
  });
  return revisions.some(({ revision: { record } }) => {
    return (
      record.revisionId === revisionId &&
      record.installationId === ctx.installationId &&
      record.spaceId === page.spaceId &&
      record.pageId === page.pageId &&
      record.audience === audience
    );
  });
}

type PageHeads = Awaited<ReturnType<typeof loadPage>>['heads'];

/**
 * What became of the publication sent under `revisionId`: `'published'`, as
 * readers have it now, `'replaced'`, published over or unpublished since, or
 * `'not'` on the server, though its request may still land; and the page's
 * heads it goes by. The listing is read first, then always the heads, which
 * have the last word: one that lands in between is published, neither
 * refused for the listing nor taken for replaced.
 */
async function publishedAs(
  ctx: ClientContext,
  page: PageRef,
  revisionId: RevisionId,
): Promise<{ became: 'published' | 'replaced' | 'not'; heads: PageHeads }> {
  const listed = await landedAs(ctx, page, revisionId, null, 'published');
  const { heads } = await loadPage(ctx, page.pageId);
  const now = heads.publishedHead === revisionId;
  return { became: now ? 'published' : listed ? 'replaced' : 'not', heads };
}

/**
 * How a send ended: all it could send went (`'sent'`), or what is left waits
 * for an answer, the connection or the next session (`'offline'`), or for
 * another sender (`'busy'`), or, past the server's limit, to be sent again
 * `later` milliseconds from now (#1111), which the caller schedules.
 */
export type SendOutcome = 'sent' | 'offline' | 'busy' | { later: number };

// How one entry's send ended: as `SendOutcome`, or with nothing to say.
type Sent = 'offline' | { later: number } | void;

// How long to wait before asking the server again what it didn't say: as it
// asks (`Retry-After`), or a while.
const lookAgainIn = (error: unknown): number =>
  ((error instanceof ApiError ? error.retryAfterSeconds : null) ?? 30) * 1000;

/**
 * How a send ends once a read an entry's fate hangs on failed with `error`,
 * or null if that is the server's answer. Answered, but refused for now (429
 * or 5xx) or unreadable, as a proxy's own page or JSON whatever its status,
 * the app stays online, so the send asks to go again `later`: `'offline'`,
 * for no answer or a session that ended, waits for the connection or the
 * next session, though the app's sender looks again after a while if it stays
 * online all the same (#1614, #1739).
 */
function unsaid(error: unknown): 'offline' | { later: number } | null {
  const garbled = error instanceof ApiError && error.code === 'unreadable-response';
  if (garbled || refusedForNow(error)) return { later: lookAgainIn(error) };
  return failureOf(error) ? null : 'offline';
}

/**
 * As `unsaid`, for an entry that waits whatever `error` is: refused for good
 * too, the send asks to go again `later`, as the app may be online (#1584).
 */
const waitsFor = (error: unknown): 'offline' | { later: number } =>
  unsaid(error) ?? { later: lookAgainIn(error) };

// How long a folder's delete waits for text held back in it, in all (`#mayWait`,
// #1997): well past the two minutes a page's live session goes on once it was
// left offline. And the most of it one look at it counts for, twice as long as
// the apps wait before they look again.
const HELD_TEXT_MS = 5 * 60 * 1000;
const LOOK_MS = 60 * 1000;

// How long one upload of a queued draft waits out the server's rate limit, in all.
const PATIENCE_MS = 2 * 60 * 1000;

// A queued draft's try withdrawn, as discarded or moved onto another base,
// while its files waited out the upload limit: nothing more of it is sent.
class TryWithdrawn extends Error {}

// A read for what shows the queue: one that fails for now counts as none.
const orNone = <T>(read: Promise<T | null>): Promise<T | null> =>
  read.catch((error: unknown) => {
    if (error instanceof QueueReadFailed) return null;
    throw error;
  });

/** The server's refusal, as the person reads it. */
const refused = (error: unknown): QueueFailure => ({
  kind: 'refused',
  message: error instanceof Error ? error.message : String(error),
});

// Why a move or publish made offline stopped, beyond what the server said.
const MOVES_ACROSS: QueueFailure = {
  kind: 'refused',
  message:
    'Moving it there now changes who can read it, so it moves online only. Move it there again once you’re back online.',
};
// Why a folder's delete stopped, as what a refused move was to take out of it is still in it (#1535).
const STILL_INSIDE: Extract<QueueFailure, { kind: 'refused' }> = {
  kind: 'refused',
  message:
    'This folder wasn’t deleted: something you moved out of it is still inside, as that move didn’t go. Move it out again, then try again, or delete the folder again to delete it with what is inside.',
};
// Why one stopped as the person dismissed such a move before the folder was looked at (#1535).
const MAY_BE_INSIDE: Extract<QueueFailure, { kind: 'refused' }> = {
  kind: 'refused',
  message:
    'This folder wasn’t deleted: something you moved offline didn’t go, and may still be inside. Look inside first: Try again deletes the folder with what is inside.',
};
// Why one stopped as a change that couldn't be read for good was given up, which may have been such a move (#1613).
const MAY_HOLD_LOST: Extract<QueueFailure, { kind: 'refused' }> = {
  kind: 'refused',
  message:
    'This folder wasn’t deleted: a change made offline on this device couldn’t be read, and it may have moved something out of this folder. Look inside first: Try again deletes the folder with what is inside.',
};
// Why a folder made offline that is inside itself stopped (#1547).
const IN_LOOP: QueueFailure = {
  kind: 'refused',
  message:
    'This folder and one in it were moved into each other on this device, so neither can be sent. Move this one to another folder.',
};
// Why a change brought back waits (`bringBackWiped`, #1720).
const broughtBack = (entry: QueueEntry): QueueFailure => ({
  kind: 'refused',
  message:
    entry.kind === 'move'
      ? 'It was moved on this device some time ago, and that was held up until now. Move it again if you still want it there.'
      : entry.kind === 'order'
        ? 'It was put in order on this device some time ago, and that was held up until now. Put it in order again if you still want to.'
        : entry.kind === 'delete'
          ? 'It was deleted on this device some time ago, but that never went through. Discard keeps it, with what it holds now. Try again moves it to the trash.'
          : entry.kind === 'folder' && entry.tried
            ? 'This folder was made on this device some time ago, and may be saved already. If its name or look was changed since, Try again asks you which to keep. Discard leaves it as it is now.'
            : 'This change was made on this device some time ago, and was held up until now. Look at what is there now before you try it again.',
});
const isRegionMismatch = (error: unknown) =>
  (error instanceof ApiError || error instanceof CryptoError) && error.code === 'region-mismatch';
const MOVED_BEFORE_FILES: QueueFailure = {
  kind: 'refused',
  message:
    'This change wasn’t saved: the page was moved into or out of a shared folder while its files waited to be sent. Take the files out and try again to save the rest where the page is now, or move the page back and try again. Versions saved before the move may hold them already.',
};
const NOWHERE_FOR_FILES: Extract<QueueFailure, { kind: 'refused' }> = {
  kind: 'refused',
  message:
    'This change wasn’t saved: the app can’t tell which folder the page was first saved in, so its files weren’t sent, in case it was moved into or out of a shared folder since. Take the files out and try again to save the rest.',
};
const PUBLISH_CHANGED: QueueFailure = {
  kind: 'refused',
  message: 'The page changed after you pressed Publish. Look it over, then publish it again.',
};
const TICKED_ON_CHANGED: QueueFailure = {
  kind: 'refused',
  message:
    'It was published or unpublished meanwhile, so your change went into the draft only. Look it over, then publish it from there.',
};
const LINKED: QueueFailure = {
  kind: 'refused',
  message:
    'It has a public link now, so it’s published online only, where you can check its public copy.',
};

/**
 * Whether `publish` goes before `change`, its page's draft waiting here:
 * when the draft it publishes is on the server already, or when what was
 * typed after Publish waits in the change, not on its way yet. Then the
 * publish sends its own draft first, and the change goes on top of it.
 */
const publishesFirst = (publish: QueuedPublish | undefined, change: QueuedPage): boolean =>
  publish !== undefined &&
  publish.failure === null &&
  (publish.draft === null || typedAfter(publish, change));

/**
 * Whether `change` holds what was typed after `publish` was pressed, not on
 * its way yet, so the publish's own draft as it stood goes before it.
 */
const typedAfter = (publish: QueuedPublish, change: QueuedPage): boolean =>
  publish.draft !== null && publish.draft.version < change.version && change.sending === null;

/**
 * Whether `publish`'s own request may be on its way to readers, or have
 * landed, its answer lost: it holds a try, with no draft left to save first,
 * or took the place of one that did (`orOn`).
 */
const publishUnderWay = (publish: QueuedPublish): boolean =>
  publish.failure === null &&
  ((publish.draft === null && publish.sending !== null) || !!publish.orOn?.length);

/**
 * Whether `publish`, stopped, may go if the person tries it again: its
 * draft as it stood still to save first, and stopped for what may pass, as
 * the server refusing it for now. Not one stopped as its page changed after
 * Publish was pressed (`PUBLISH_CHANGED`), as by a conflict, or a move
 * across a share's edge before its files went (#1133): tried again, it
 * stops so again, and the person publishes the page anew (#1117).
 */
export const mayGoIfTriedAgain = (publish: QueuedPublish): boolean =>
  publish.draft !== null &&
  publish.failure !== null &&
  !(publish.failure.kind === 'refused' && publish.failure.message === PUBLISH_CHANGED.message);

/**
 * Whether `change` waits behind `publish`: while the publish goes first, and
 * while it is stopped but may go if tried again (`mayGoIfTriedAgain`), for
 * the person to try it again or dismiss it. Sent meanwhile, what was typed
 * after would go on the draft's base, so trying the publish again would
 * meet it as the page changed after Publish was pressed (#1117).
 */
const waitsForPublish = (publish: QueuedPublish | undefined, change: QueuedPage): boolean =>
  publish !== undefined && (publishesFirst(publish, change) || heldBehind(publish, change));

/**
 * Whether `change`, what was typed after `publish` was pressed, not on its
 * way yet, waits behind it, stopped, for the person to try it again: the
 * choice the app offers then (Try again), so both decide alike (#1117).
 */
export const heldBehind = (publish: QueuedPublish, change: QueuedPage): boolean =>
  mayGoIfTriedAgain(publish) && typedAfter(publish, change);

/**
 * Whether `entry` is a page's change made from a live session's document
 * that stopped as a conflict, which only **Merge…** settles, never Try
 * again (`OfflineQueue.retry`, #1200), so both decide alike.
 */
export const liveConflict = (entry: QueueEntry): boolean =>
  entry.kind === 'page' && entry.failure?.kind === 'conflict' && entry.live != null;

/**
 * Whether `entries`, what waits for a page, still hold `revisionId`, a try
 * the queue recorded for it, as the page's own: a change or a publish sent
 * under it, or waiting on it, as one moved onto it once it landed. Or
 * nothing waits for the page, as once its try landed and went. One
 * discarded, made again, or sent under another try meanwhile is held no
 * more: a draft session that heard it recorded meets its landing as anyone
 * else's save (#1155).
 */
export function holdsTry(entries: readonly QueueEntry[], revisionId: RevisionId): boolean {
  let waiting = false;
  for (const entry of entries) {
    if (entry.kind === 'page') {
      waiting = true;
      if (entry.sending?.revisionId === revisionId || entry.basedOn === revisionId) return true;
    } else if (entry.kind === 'publish') {
      waiting = true;
      if (entry.sending?.revisionId === revisionId || entry.draftHead === revisionId) return true;
    }
  }
  return !waiting;
}

/**
 * Whether `current`, a page's entry as it is now, is still `entry`, the one
 * read before sending it, with `revisionId` its try: not one made again
 * since (another `at`), nor one whose try went, or is another, as one a
 * window recorded meanwhile or one put on top of theirs (#1091).
 */
const sentFor = (
  current: QueueEntry | null,
  entry: QueueEntry,
  revisionId: RevisionId,
): current is QueuedPage =>
  current?.kind === 'page' && current.at === entry.at && current.sending?.revisionId === revisionId;

/** Where a page or folder made offline goes. */
const parentOf = (entry: QueuedFolder | QueuedPage): FolderId | null =>
  entry.kind === 'folder' ? entry.parentId : (entry.newPage?.parentId ?? null);

/**
 * The folder `entry` waits on, as `#sendAll` lists it: where an item made
 * offline is made, or where a move or reorder goes. None for other kinds.
 */
export const listedIn = (entry: QueueEntry): FolderId | null | undefined =>
  madeOffline(entry)
    ? parentOf(entry)
    : entry.kind === 'move' || entry.kind === 'order'
      ? entry.parentId
      : undefined;

// `id` and each folder it is in, by `parents`, each once: a loop ends it.
function foldersFrom(id: string, parents: ReadonlyMap<string, string | null>): Set<string> {
  const path = new Set<string>();
  for (let at: string | null = id; at !== null && !path.has(at); at = parents.get(at) ?? null) {
    path.add(at);
  }
  return path;
}

/** Whether `entry` is a folder made offline that stopped as it is inside itself, for the person to move out (#1547). */
export const stoppedInLoop = (entry: QueueEntry): boolean =>
  entry.kind === 'folder' &&
  entry.failure?.kind === 'refused' &&
  entry.failure.message === IN_LOOP.message;

/** The first of `folders`, all made offline, that is inside itself, where none of that loop stopped for it yet. */
function inLoop(folders: ReadonlyMap<FolderId, QueuedFolder>): QueuedFolder | undefined {
  const parents = new Map([...folders].map(([id, folder]) => [id, folder.parentId]));
  return [...folders.values()].find((folder) => {
    if (folder.failure || folder.parentId === null) return false;
    const path = foldersFrom(folder.parentId, parents);
    return (
      path.has(folder.id) && ![...folders.values()].some((f) => path.has(f.id) && stoppedInLoop(f))
    );
  });
}

/**
 * For a folder's delete that stopped for what a refused move left in it
 * (#1535): whether that is still inside (`STILL_INSIDE`), or may be
 * (`MAY_BE_INSIDE`), or that a change that couldn't be read may have been
 * such a move (`MAY_HOLD_LOST`, #1613). Null for any other change.
 */
export function stoppedForMove(
  entry: QueueEntry,
): 'stillInside' | 'mayBeInside' | 'mayHoldLost' | null {
  if (entry.kind !== 'delete' || entry.failure?.kind !== 'refused') return null;
  const { message } = entry.failure;
  if (message === STILL_INSIDE.message) return 'stillInside';
  if (message === MAY_HOLD_LOST.message) return 'mayHoldLost';
  return message === MAY_BE_INSIDE.message ? 'mayBeInside' : null;
}

/**
 * Whether `entry`, a delete, waits for `other`: its item's own text or
 * rename, however late it was typed, as on one shown again since its delete
 * stopped, and its own move. A folder's waits for every move on its way in
 * its space too, as one made again goes in its new order, and may take its
 * item out of what is deleted. A page's holds nothing, so not for as long
 * as another page is held back.
 */
const deleteWaitsFor = (entry: QueuedDelete, other: QueueEntry): boolean =>
  other.failure === null &&
  (other.kind === 'move'
    ? other.id === entry.id || (entry.node === 'folder' && other.spaceId === entry.spaceId)
    : other.id === entry.id && (other.kind === 'page' || other.kind === 'rename'));

/**
 * The moves that may keep `entry`, a folder's delete, from going: those in
 * its space that stopped after it was made, so the person last saw their
 * items out of the folder. A delete pressed since, or pressed again, was
 * pressed with them seen where the server has them, and takes them along.
 */
const mayKeep = (entry: QueuedDelete, entries: readonly QueueEntry[]): QueuedMove[] =>
  entries.filter(
    (other): other is QueuedMove =>
      other.kind === 'move' &&
      other.failure !== null &&
      other.spaceId === entry.spaceId &&
      other.at > entry.at &&
      // Its own move took nothing out of it.
      other.id !== entry.id &&
      entry.node === 'folder',
  );

/**
 * The folders' deletes that `moves`, about to be let go of, may keep from
 * going (`mayKeep`), as those that stopped: nothing else says what may still
 * be in the folder, so each stops too, for the person to look first, or, had
 * it stopped already, says so in place of why it did. Not one of what is gone.
 */
const keptOnlyBy = (moves: readonly QueuedMove[], entries: readonly QueueEntry[]): QueuedDelete[] =>
  entries.filter(
    (entry): entry is QueuedDelete =>
      entry.kind === 'delete' && entry.failure?.kind !== 'gone' && mayKeep(entry, moves).length > 0,
  );
const lookFirst = (was: QueuedDelete): Step => ({
  write: { ...was, failure: MAY_BE_INSIDE },
  was,
});

/**
 * The pages changed or made in the space of `entry`, a folder's delete, after
 * it was made, which may be in it, or published after it, with text typed
 * since behind that: a change typed into again keeps its time.
 */
function typedSince(entry: QueuedDelete, entries: readonly QueueEntry[]): QueuedPage[] {
  const since = entries.filter((other) => other.failure === null && other.at > entry.at);
  const ids = new Set(
    since.flatMap(({ kind, id }) => (kind === 'page' || kind === 'publish' ? [id] : [])),
  );
  return textIn(entry, entries).filter((page) => ids.has(page.id));
}

/** The pages changed or made in the space of `entry`, a folder's delete, which may be in it; none that stopped. */
const textIn = (entry: QueuedDelete, entries: readonly QueueEntry[]): QueuedPage[] =>
  entries.filter(
    (other): other is QueuedPage =>
      other.kind === 'page' &&
      other.failure === null &&
      other.spaceId === entry.spaceId &&
      entry.node === 'folder',
  );

/**
 * What is in folder `id`: by where the server has each item, or for one only
 * here, where it is made. `lost`: in something neither lists.
 */
function insideOf(
  id: string,
  served: ReadonlyMap<string, string | null>,
  entries: readonly QueueEntry[],
) {
  const made = entries.flatMap((entry) =>
    madeOffline(entry) ? [[entry.id, parentOf(entry)] as const] : [],
  );
  const parents = new Map<string, string | null>([...made, ...served]);
  const path = (at: string) => {
    const all = [...foldersFrom(at, parents)];
    const end = all.indexOf(id);
    return end < 0 ? all : all.slice(0, end);
  };
  return {
    inside: (at: string | null) => at !== null && foldersFrom(at, parents).has(id),
    path,
    lost: (at: string) => [...foldersFrom(at, parents)].some((each) => !parents.has(each)),
  };
}

/** `later` on top of `earlier`, as saving one rename after the other would leave the folder. */
function mergeChanges(earlier: FolderChanges, later: FolderChanges): FolderChanges {
  const extensions = { ...earlier.extensions, ...later.extensions };
  return { ...earlier, ...later, ...(Object.keys(extensions).length > 0 && { extensions }) };
}

/** Whether `metadata` reads as `changes` ask already. */
function reads(metadata: NodeMetadata, changes: FolderChanges): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return (
    (changes.name === undefined || metadata.name === changes.name) &&
    (changes.emoji === undefined || same(metadata.emoji, changes.emoji)) &&
    (changes.tint === undefined || metadata.tint === changes.tint) &&
    Object.entries(changes.extensions ?? {}).every(([key, value]) =>
      same(metadata.extensions[key], value),
    )
  );
}

/** `changes` without what `metadata` reads as already. */
function differing(metadata: NodeMetadata, changes: FolderChanges): FolderChanges {
  const { name, emoji, tint } = changes;
  const extensions = Object.fromEntries(
    Object.entries(changes.extensions ?? {}).filter(
      ([key, value]) => !reads(metadata, { extensions: { [key]: value } }),
    ),
  );
  return {
    ...(name !== undefined && !reads(metadata, { name }) && { name }),
    ...(emoji !== undefined && !reads(metadata, { emoji }) && { emoji }),
    ...(tint !== undefined && !reads(metadata, { tint }) && { tint }),
    ...(Object.keys(extensions).length > 0 && { extensions }),
  };
}

/**
 * The rename that takes the place of `now`, a folder made offline that is
 * on the server already as `served` (`#madeBefore`), or null if nothing is
 * left to send. `rename` is one waiting for it already, as an app killed
 * between the two writes leaves it: `now` is as new or newer, and goes on it.
 */
function renameOwed({
  served: { current, made },
  now,
  rename,
  goes,
}: {
  served: { current: LoadedMetadata; made: boolean };
  now: QueuedFolder;
  rename: QueuedRename | null;
  /** Whether the folder goes to the trash next. */
  goes: boolean;
}): QueuedRename | null {
  const { name, emoji = null, tint, extensions } = now.metadata;
  const here: FolderChanges = { name, emoji, ...(tint !== undefined && { tint }), extensions };
  if (rename) return { ...rename, changes: mergeChanges(rename.changes, here) };
  if (current.opened.kind !== 'current') return null;
  const { metadata } = current.opened;
  const changes = differing(metadata, here);
  if (Object.keys(changes).length === 0 || (!made && goes)) return null;
  return {
    kind: 'rename',
    id: now.id,
    spaceId: now.spaceId,
    base: { head: current.head, metadata, region: current.region },
    changes,
    sending: null,
    failure: made ? null : { kind: 'conflict' },
    // Where the folder was in the queue: before what was done to it since.
    at: now.at,
  };
}

/** What a folder renamed offline is called and looks like now, on this device. */
export const renamedMetadata = (entry: QueuedRename): NodeMetadata =>
  reviseMetadata({ kind: 'current', metadata: entry.base.metadata }, entry.changes);

type Tree = Awaited<ReturnType<typeof loadTree>>;

/**
 * `tree`, a space's as loaded, with the changes queued for it (decision 7):
 * folders and pages made offline under their parents, marked by their
 * queue entries, pages with a draft saved on this device labelled from
 * it, as their draft is that entry while it waits, folders renamed with
 * their new name and look, pages and folders moved in their new place,
 * unless that is inside them by now, and without what was deleted, nor what
 * is in it, but for a delete that stopped.
 */
export function withQueued(tree: Tree, spaceId: SpaceId, entries: readonly QueueEntry[]): Tree {
  const here = entries.filter((entry) => entry.spaceId === spaceId);
  if (here.length === 0) return tree;
  const listed = new Set<string>([...tree.folders, ...tree.pages].map((node) => node.id));
  const parents = new Map<string, string | null>(
    [...tree.folders, ...tree.pages].map((node) => [node.id, node.parentId]),
  );
  // One the server has already, as when the answer that made it was lost, is
  // listed where the server has it.
  for (const entry of here) {
    if (madeOffline(entry) && !listed.has(entry.id)) parents.set(entry.id, parentOf(entry));
  }
  // Where each is before the moves: where the server has it, or it is made.
  const before = new Map(parents);
  // Only one on its way, into a place the tree has: a stopped one shows
  // where it was before. One made here moves so where it may be on the
  // server, out of where it was made too (#1962).
  const moved = new Map<string, QueuedMove>();
  for (const entry of here) {
    const { id } = entry;
    if (entry.kind !== 'move' || entry.failure !== null || !before.has(id)) continue;
    if (entry.parentId !== null && !parents.has(entry.parentId)) continue;
    moved.set(id, entry);
    parents.set(id, entry.parentId);
  }
  // The folders `id` is in, each once, and whether they end at the top: not
  // where they go round, in a loop.
  const above = (id: string) => {
    const folders = new Set<string>();
    let node = parents.get(id);
    while (node != null && !folders.has(node)) {
      folders.add(node);
      node = parents.get(node);
    }
    return { folders, ends: node == null };
  };
  // A move whose destination is inside its item by now, as another device
  // moved it there meanwhile, makes a loop (#1307). Every move into one, or
  // part of one, is taken back to where its item was before, then made
  // again, the first made first, where that leaves none: what others took
  // back made room for one at times. The rest stay where they were.
  const back = [...moved.values()].filter((entry) => !above(entry.id).ends);
  for (const { id } of back) {
    moved.delete(id);
    parents.set(id, before.get(id) ?? null);
  }
  const fits = ({ id, parentId }: QueuedMove) => {
    if (parentId === null) return true;
    const { folders, ends } = above(parentId);
    return ends && parentId !== id && !folders.has(id);
  };
  for (;;) {
    const at = back.findIndex(fits);
    const [entry] = at < 0 ? [] : back.splice(at, 1);
    if (!entry) break;
    moved.set(entry.id, entry);
    parents.set(entry.id, entry.parentId);
  }
  // Loops left hold no move: folders made here that two tabs moved into each
  // other, one of which stops for the person to move out (`IN_LOOP`, #1547),
  // or a server's own (A2). What was made in one isn't listed (below).
  // In its new place, and where it goes there: where the person put it, or
  // where the server will, at the end of a folder with an order of its own.
  // Folders put in order here: their positions, by node, by folder (null: the top).
  const orders = new Map<FolderId | null, QueuedOrder>();
  for (const entry of here) {
    if (entry.kind === 'order' && entry.failure === null) orders.set(entry.parentId, entry);
  }
  const placed = <N extends { id: string; parentId: FolderId | null; position: Position | null }>(
    node: N,
  ): N => {
    const move = moved.get(node.id);
    const parentId = move ? move.parentId : node.parentId;
    const order = orders.get(parentId);
    // A move with a place, made after, says where it is now.
    const newer = move?.position !== undefined && move.at > (order?.at ?? -Infinity);
    if (order && node.id in order.positions && !newer) {
      return { ...node, parentId, position: order.positions[node.id] ?? null };
    }
    if (!move) return node;
    // Moved in with no place given: the server puts it last there as it
    // moves it, a key only it can tell, its trash's counting. Shown with
    // none, it lists after what has one, and a reorder there writes its key.
    const position =
      move.position !== undefined
        ? move.position
        : move.parentId === node.parentId
          ? node.position
          : null;
    return { ...node, parentId: move.parentId, position };
  };
  const regionUnder = (parentId: string | null): Region | null => {
    try {
      return regionInTree({
        subject: parentId === null ? { kind: 'space' } : { kind: 'node', nodeId: parentId },
        parentOf: (id) => parents.get(id),
        shares: tree.shares,
      });
    } catch {
      return null;
    }
  };
  const folders: Tree['folders'] = [];
  const pages: Tree['pages'] = [];
  for (const entry of here) {
    if (listed.has(entry.id) || !madeOffline(entry) || !above(entry.id).ends) continue;
    // Made here: by name until the server places it (`placeAtEnd`), unless moved to a place.
    const made = { id: entry.id, parentId: parentOf(entry), position: null };
    const { parentId, position } = moved.has(entry.id) ? placed(made) : made;
    if (entry.kind === 'folder') {
      const region = regionUnder(parentId);
      if (!region) continue;
      folders.push({
        id: entry.id,
        parentId,
        permissionVersion: 0,
        position,
        metadata: {
          head: entry.head,
          opened: { kind: 'current', metadata: entry.metadata },
          region,
        },
      });
    } else if (entry.newPage) {
      pages.push({
        id: entry.id,
        parentId,
        permissionVersion: 0,
        draftHead: entry.newPage.revisionId,
        publishedHead: null,
        draftChanges: true,
        position,
        title: entry.payload.title,
        ...labelCover(entry.payload, 'draft'),
        region: regionUnder(parentId) ?? OWNER_REGION,
      });
    }
  }
  const drafts = new Map(
    here.flatMap((entry) => (entry.kind === 'page' && !entry.newPage ? [[entry.id, entry]] : [])),
  );
  // Only one on its way: a stopped one waits for the person, and the tree
  // shows what the server has, as theirs in a conflict.
  const renames = new Map(
    here.flatMap((entry) =>
      entry.kind === 'rename' && entry.failure === null ? [[entry.id, entry.changes]] : [],
    ),
  );
  // Only one on its way: a stopped one shows, as the server has it still (#1535).
  const deleted = new Set<string>(
    here.flatMap((entry) => (entry.kind === 'delete' && entry.failure === null ? [entry.id] : [])),
  );
  const kept = (id: string): boolean =>
    !deleted.has(id) && ![...above(id).folders].some((folder) => deleted.has(folder));
  return {
    ...tree,
    folders: [
      ...tree.folders.map(placed).map((folder) => {
        const changes = renames.get(folder.id);
        const opened = folder.metadata?.opened;
        if (!changes || !folder.metadata || opened?.kind !== 'current') return folder;
        const metadata = reviseMetadata(opened, changes);
        return {
          ...folder,
          metadata: { ...folder.metadata, opened: { kind: 'current' as const, metadata } },
        };
      }),
      ...folders,
    ].filter((folder) => kept(folder.id)),
    pages: [
      ...tree.pages.map(placed).map((page) => {
        const entry = drafts.get(page.id);
        if (!entry || page.draftHead === null || page.region === null) return page;
        return {
          ...page,
          title: entry.payload.title,
          ...labelCover(entry.payload, 'draft'),
          draftChanges: true,
          // Changed here since, whatever the server last said of it (#978).
          ...(page.draftRestored !== undefined && { draftRestored: false }),
        };
      }),
      ...pages,
    ].filter((page) => kept(page.id)),
  };
}

/**
 * What opening a page made offline says of it, until it is made: its
 * maker edits it, and its first draft is the one it will be made with.
 * Null for a page made already.
 */
export function queuedPageInfo(entry: QueuedPage): z.output<typeof pageRoutes.PageInfo> | null {
  if (!entry.newPage) return null;
  return {
    pageId: entry.id,
    spaceId: entry.spaceId,
    parentId: entry.newPage.parentId,
    permissionVersion: 0,
    role: 'editor',
    canPublish: false,
    heads: {
      draftHead: entry.newPage.revisionId,
      publishedHead: null,
      publishedCount: 0,
      draftChanges: true,
    },
    agentEdit: null,
    readerHistoryFrom: null,
  };
}

/** The Markdown to copy for a change, as Copy text gives it: its title as a heading, then its text. */
export const changeText = (payload: PagePayload): string =>
  `# ${payload.title}\n\n${payload.markdown}`;
