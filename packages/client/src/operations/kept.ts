// Pages kept on the device for offline use (ADR 0009, decisions 1 to 3):
// what is kept, how it is read back, and the keeper that keeps it current.
import {
  FolderId,
  MetadataRevisionId,
  PageId,
  Position,
  PublicIdentity,
  RevisionId,
  RevisionRecord,
  RevisionRecordV2,
  Share,
  SpaceId,
  pageRoutes,
  sharingRoutes,
  structureRoutes,
  type Audience,
} from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, utf8 } from '../encoding.ts';
import { CryptoError } from '../errors.ts';
import { parseMetadata } from '../metadata.ts';
import { Format, parsePayload, type PagePayload } from '../payload.ts';
import { RegionJson } from '../regions.ts';
import {
  keptSealer,
  listOrFail,
  wipedSealer,
  type KeptSealer,
  type KeptStore,
} from '../kept-store.ts';
import { requireKeys } from '../device-seal.ts';
import { foundAgain, noteLost } from '../kept-lost.ts';
import { QUEUED_CHANGE } from '../queued-names.ts';
import { keptUnlock } from '../kept-unlock.ts';
import { UnreadCount } from '../kept-unread.ts';
import type { PrivateIdentity } from '../identity.ts';
import type { InstallationId } from '../ids.ts';
import { fetchRevisions, pageLabels, type PageRef, type Wanted } from './pages.ts';
import {
  bringBackWiped,
  LISTING,
  OfflineQueue,
  parsedEntry,
  readListed,
  readOrFail,
  sealQueueAgain,
  type KnownNode,
  type QueueEntry,
} from './queue.ts';
import { sharedWithMe, type SharedItem } from './sharing.ts';
import type { LoadedMetadata, OpenedRevision } from './records.ts';
import { LANDED_PREFIX, landedItem, LandedDrafts } from './landed-drafts.ts';
import { unreachable } from './search.ts';
import type { ClientContext } from './session.ts';
import { loadSpaceOrder, loadSpaces, loadStructure, type loadTree } from './spaces.ts';

/** A space's tree as last listed: its folders' names and looks, and its pages' heads, no titles. */
export type KeptTree = Awaited<ReturnType<typeof loadStructure>>;

/** The spaces this person holds, with their names, their order, and Shared with me, as last listed. */
export type KeptSpaceList = {
  spaces: Awaited<ReturnType<typeof loadSpaces>>;
  order: Awaited<ReturnType<typeof loadSpaceOrder>>;
  shared: SharedItem[];
};

/**
 * A kept version of a page: which, the blob hashes of every attachment it
 * lists (`files`) and of its images (`images`), and those whose blobs are
 * kept (`blobs`): its images, once downloaded, and other files once opened
 * on the device.
 */
export type KeptVersion = { id: RevisionId; files: string[]; images: string[]; blobs: string[] };

/**
 * A page kept on the device: whether it was opened here (what **Pages I
 * open** keeps), and its kept versions, the published one and, for an
 * editor, the draft.
 */
export type KeptPage = { pageId: PageId; opened: boolean; versions: KeptVersion[] };

/** What the device keeps of one space: its tree, when it was listed, and its kept pages. */
export type KeptSpace = {
  listedAt: string;
  tree: KeptTree;
  pages: ReadonlyMap<PageId, KeptPage>;
};

/** Which pages are kept: every page this person can see, or those opened on the device. */
export type KeepScope = 'every' | 'opened';

export type KeepProgress = { pages: number; total: number };

// The formats items are kept in, read back as checked here. Sealed by this
// person's key, so a bad item is one damaged or from an older format, and is
// read as nothing kept.

const KeptRegion = RegionJson;

const KeptMetadata = z
  .strictObject({
    head: MetadataRevisionId,
    opened: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('current'), metadata: z.unknown() }),
      z.strictObject({ kind: z.literal('newer-format'), format: Format }),
    ]),
    region: KeptRegion,
  })
  .transform(({ head, opened, region }): LoadedMetadata => ({
    head,
    // Throws on a shape it doesn't know, which reads the item as nothing kept.
    opened: opened.kind === 'current' ? parseMetadata(opened.metadata) : opened,
    region,
  }));

const KeptTreeJson = z.strictObject({
  space: z
    .strictObject({
      id: SpaceId,
      role: structureRoutes.AccessRole,
      canPublish: z.boolean(),
      permissionVersion: z.number().int(),
      metadata: KeptMetadata.nullable(),
    })
    .nullable(),
  shares: z.array(structureRoutes.ShareSummary),
  // A tree kept before folders had orders of their own lists by name.
  folders: z.array(
    z.strictObject({
      id: FolderId,
      parentId: FolderId.nullable(),
      permissionVersion: z.number().int(),
      position: Position.nullable().default(null),
      metadata: KeptMetadata.nullable(),
    }),
  ),
  pages: z.array(
    structureRoutes.PageSummary.extend({ position: Position.nullable().default(null) }),
  ),
  agentActivity: structureRoutes.tree.response.shape.agentActivity,
}) satisfies z.ZodType<KeptTree, unknown>;

const KeptSpaceJson = z.strictObject({
  listedAt: z.iso.datetime(),
  tree: KeptTreeJson,
  pages: z.array(
    z.strictObject({
      pageId: PageId,
      opened: z.boolean(),
      versions: z.array(
        z.strictObject({
          id: RevisionId,
          files: z.array(z.string()),
          images: z.array(z.string()),
          blobs: z.array(z.string()),
        }),
      ),
    }),
  ),
});

const KeptSpaceListJson = z.strictObject({
  spaces: z.array(
    z.strictObject({
      id: SpaceId,
      kind: z.enum(['personal', 'shared']),
      role: structureRoutes.AccessRole,
      canPublish: z.boolean(),
      permissionVersion: z.number().int(),
      metadata: KeptMetadata.nullable(),
    }),
  ),
  order: structureRoutes.spaceOrder.response,
  shared: z.array(
    z.strictObject({
      share: Share,
      role: sharingRoutes.ShareRole,
      canPublish: z.boolean(),
      folderId: FolderId.nullable(),
      root: KeptMetadata.nullable(),
      sharedBy: z
        .strictObject({ identity: PublicIdentity, label: z.string().nullable() })
        .nullable(),
    }),
  ),
}) satisfies z.ZodType<KeptSpaceList, unknown>;

/** The index item: the spaces kept, and the list as last loaded. */
const KeptIndexJson = z.strictObject({
  spaces: z.array(SpaceId),
  list: KeptSpaceListJson.nullable(),
});

const KeptVersionJson = z.strictObject({
  record: z.union([RevisionRecord, RevisionRecordV2]),
  // A kept version is always one this app could read (`parsePayload`).
  payload: z.unknown(),
  region: KeptRegion,
  keyVersion: z.number().int().nullable(),
  // A version kept before times were has none.
  createdAt: z.iso.datetime().nullable().default(null),
  // Whose clock that is (`OpenedRevision.timeFrom`); one kept before the
  // two were told apart has no word.
  timeFrom: z.enum(['server', 'device']).optional(),
  // The author's key it was checked with (`OpenedRevision.signer`); one
  // kept before keys were noted has none.
  signer: z.string().optional(),
});

/**
 * Something kept here is there but couldn't be read for now, as when another
 * program holds its file (#1552). Nothing is let go of as if it weren't kept:
 * the read, and the keeper's run that needed it, fails instead. An item that
 * is missing, or that reads but doesn't open, as damaged, isn't this: it
 * counts as nothing kept, and the keeper keeps it afresh.
 */
export class KeptReadFailed extends Error {
  constructor(options?: ErrorOptions) {
    super('Something kept on this device couldn’t be read just now', options);
    this.name = 'KeptReadFailed';
  }
}

/** How much the reader's downloads for pages not kept yet may hold, at most. */
const RECENT_BYTES = 32 * 1024 * 1024;

const INDEX = 'index';

/**
 * Whether what this device kept for offline use is sealed under one of the
 * person's earlier keys and not the current one, as after they replaced
 * their keys (section 4.6), until `sealKeptAgain` seals it again. Where that
 * can't be told for now, as while another program holds the earlier index or
 * the listing fails, it may be, so the answer is yes: a session opened
 * meanwhile would keep nothing, and its keeper delete the pages (#1626). An
 * index under the current key that is there but can't be read for now means
 * no, as it is written last: the pages were sealed again (#1645).
 */
export async function keptUnderEarlierKeys(
  store: KeptStore,
  {
    identity,
    installationId,
    retired,
  }: {
    identity: PrivateIdentity;
    installationId: InstallationId;
    retired: readonly PrivateIdentity[];
  },
): Promise<boolean> {
  if (retired.length === 0) return false;
  const current = keptSealer({ identity, installationId });
  const index = await readIndex(store, current);
  if (index === 'opens') return false;
  const listed = await listOrFail(store.items).catch(() => null);
  if (!listed) return true;
  const names = new Set(listed.map((item) => item.name));
  if (index === 'unread' && names.has(current.name(INDEX))) return false;
  // An unlock offline may read the index, so its count starts again.
  const unknown = await UnreadCount.take(store.items, current, UNREAD_INDEX, {
    listed: names,
  }).then(
    () => false,
    () => true,
  );
  if (unknown) return true;
  // One that is damaged too: `sealKeptAgain` lets go of it only once what queued
  // changes need has moved, which the keeper of a session opened now would delete (#1851).
  return retired.some((key) =>
    names.has(keptSealer({ identity: key, installationId }).name(INDEX)),
  );
}

// The notes of an index, and of a queue, that couldn't be read or listed as
// the pages were to be sealed again (`UnreadCount`), beside the pages; not
// named by the index, they go with the first `collect` after. What the queue
// holds has its own, beside it (`sealQueueAgain`).
const UNREAD_LISTING = 'unread changes';
const UNREAD_INDEX = 'unread index';
// So the note of what an index names (#1819), whose own name starts with
// this, for a session under any key to know it by (`KeptContent`).
const UNREAD_PAGES = 'unread pages';
const UNREAD_PAGES_PREFIX = 'unread-';

/**
 * How the index under `sealer`'s key reads: it opens, is damaged, or gave
 * nothing, as when it isn't there or, if it is listed, is held for now.
 */
const readIndex = async (
  store: KeptStore,
  sealer: KeptSealer,
): Promise<'opens' | 'damaged' | 'unread'> => {
  const name = sealer.name(INDEX);
  const sealed = await store.items.read(name).catch(() => null);
  if (!sealed) return 'unread';
  return sealer.open(name, sealed) ? 'opens' : 'damaged';
};

/**
 * Under which of the earlier keys, of the items `listed`, the pages kept
 * still are, for `sealKeptAgain` to move: the newest whose index opens, or
 * can't be read for now, which may be the one (`unread`, its name). One
 * older than that says nothing: a run that couldn't remove it left it.
 * Null if they are under none.
 */
async function pagesUnderEarlier(
  store: KeptStore,
  listed: ReadonlySet<string>,
  {
    installationId,
    retired,
  }: { installationId: InstallationId; retired: readonly PrivateIdentity[] },
): Promise<{ from: KeptSealer; index: string; unread: string | null } | null> {
  for (const key of [...retired].reverse()) {
    const from = keptSealer({ identity: key, installationId });
    const name = from.name(INDEX);
    if (!listed.has(name)) continue;
    // Listed and read as missing is a failed read too.
    const sealed = await store.items.read(name).catch(() => null);
    if (!sealed) return { from, index: name, unread: name };
    if (from.open(name, sealed)) return { from, index: name, unread: null };
  }
  return null;
}

/**
 * The pages and folders kept under `sealer`'s key, to tell what a queued
 * change that can't be read was for (`sealQueueAgain`): those that can be read.
 */
async function keptNodes(store: KeptStore, sealer: KeptSealer): Promise<KnownNode[]> {
  const read = async <T>(what: string, schema: z.ZodType<T, unknown>): Promise<T | null> => {
    const name = sealer.name(what);
    try {
      const sealed = await store.items.read(name);
      const plaintext = sealed && sealer.open(name, sealed);
      return plaintext && schema.parse(JSON.parse(decodeUtf8(plaintext, 'kept item')));
    } catch {
      return null;
    }
  };
  const nameOf = (metadata: LoadedMetadata | null) =>
    metadata?.opened.kind === 'current' ? metadata.opened.metadata.name : null;
  const nodes: KnownNode[] = [];
  const index = await read(INDEX, KeptIndexJson);
  for (const spaceId of index?.spaces ?? []) {
    const space = await read(spaceItem(spaceId), KeptSpaceJson);
    if (!space) continue;
    const versions = new Map(space.pages.map((page) => [page.pageId, page.versions]));
    nodes.push(
      {
        id: spaceId,
        node: 'space',
        spaceId,
        name: async () => nameOf(space.tree.space?.metadata ?? null),
      },
      ...space.tree.folders.map(({ id, metadata }) => ({
        id,
        node: 'folder' as const,
        spaceId,
        name: async () => nameOf(metadata),
      })),
      ...space.tree.pages.map(({ id }) => ({
        id,
        node: 'page' as const,
        spaceId,
        name: async () => {
          for (const version of versions.get(id) ?? []) {
            const json = await read(versionItem(version.id), KeptVersionJson);
            const opened = json && parsePayload(json.payload);
            if (opened?.kind === 'current') return opened.payload.title;
          }
          return null;
        },
      })),
    );
  }
  return nodes;
}

/**
 * Seal again under the person's current key what this device kept for
 * offline use under an earlier one, after they replaced their keys (section
 * 4.6, **Opening with earlier keys**): every kept page, tree, image and the
 * index, and the changes queued offline with their files, each under its
 * name worked out again under the current key; then the old items go. The
 * index is written last, so a run that stops half way runs again at the
 * next session. What a newer key kept wins over an older one's. While the
 * pages are still under an earlier key, a queued change that can't be read
 * stops the run before they move, as the keeper would let go of the version
 * it is based on (#1596), as anything of the queue that can't be read does
 * while there is a change to move. What can't be read at three unlocks over
 * at least a day (`UnreadCount`) is given up instead, and kept for the
 * person to see (`noteLost`, #1613): a part of the queue by
 * `sealQueueAgain`; the earlier index, before the queue is looked at, with
 * every older one, whose pages may have been taken away since. The pages are
 * then kept afresh, but for what queued changes need, which they name
 * themselves: with no earlier index that opens, that is looked for under
 * every earlier key, and moved and listed as below (#1851). So is a space's
 * tree, a version or a file the index names, given up last (#1819): it is
 * the server's, so nothing is said, and
 * what is left of it is taken off the lists that name it, as is one damaged
 * or gone, or the keeper would take it for kept. A run that couldn't read
 * one goes on to read all the others before it stops, so they are counted
 * together. What a queued change needs of them, the version it is based on
 * (which this device's last save may alone hold, #1975) and the files it
 * names, comes along whatever became of the index, the list
 * or the version that named it: the server may not have it any more.
 * The keys may be wiped at any step, as by a lock or leaving the unlock page.
 * No seal works from then on (`KeysWiped`), so each old item may go only
 * after its new one was sealed, or opened, later than all that was read for
 * it: one that didn't open for wiped keys then never counts as damaged (#1693).
 * A change an app from before that sealed with wiped keys is brought back,
 * for the person to look over (`bringBackWiped`, #1720). Kept pages sealed so
 * aren't: they are the server's, which this session has just reached, so the
 * keeper keeps them afresh and lets go of those.
 */
export async function sealKeptAgain(
  store: KeptStore,
  {
    identity,
    installationId,
    retired,
    now = null,
  }: {
    identity: PrivateIdentity;
    installationId: InstallationId;
    retired: readonly PrivateIdentity[];
    /** The server's time (`UnreadCount`), or null if it doesn't say: nothing is given up then. */
    now?: number | null;
  },
): Promise<void> {
  if (retired.length === 0) return;
  const to = keptSealer({ identity, installationId });
  await store.exclusive(async () => {
    // Before anything moves, for the keeper of a window still open on the old keys: it
    // can't read what has moved, and would delete it, or what it needs (#1967). One that
    // can't be kept holds up nothing.
    const unlock = keptUnlock(store);
    const before = await unlock.sealedFor();
    if (before?.id !== identity.public.id || before.keyVersion < identity.public.keyVersion) {
      await unlock.keepSealedFor(identity.public).catch(() => {});
    }
    const index = await readIndex(store, to);
    // One listing for all that moves the pages, so what it leaves out never
    // moves. One that fails stops the run: read as empty, as the desktop app's
    // `list` answers, the session would open with nothing kept, and its keeper
    // would delete every page still under the earlier key.
    const listed = new Set(
      index === 'opens' ? [] : (await listOrFail(store.items)).map((item) => item.name),
    );
    // One that is there but can't be read for now, as while another program
    // holds it, was written last too: an earlier index written over it would
    // let go of what was kept since (#1645).
    const sealedAgain = index === 'opens' || (index === 'unread' && listed.has(to.name(INDEX)));
    // Wiped at any step before a check, what was read by then may be wrong.
    const requireAll = () => [identity, ...retired].forEach(requireKeys);
    let pages: Awaited<ReturnType<typeof pagesUnderEarlier>> = null;
    // The earlier indexes there, where none of them opens: damaged, or given up now.
    let useless: string[] = [];
    if (!sealedAgain) {
      // The index first, its count settled before anything of the queue is read or moved.
      const count = await UnreadCount.take(store.items, to, UNREAD_INDEX, { listed });
      pages = await pagesUnderEarlier(store, listed, { installationId, retired });
      requireAll();
      const unread = pages?.unread;
      // Worked out while the keys are whole.
      const indexes = retired.map((key) =>
        keptSealer({ identity: key, installationId }).name(INDEX),
      );
      requireAll();
      if (!pages || unread) useless = indexes.filter((name) => listed.has(name));
      if (unread) {
        const reads = (name: string) => readListed(store.items, name);
        if (!(await count.raise([unread], { now, reads })) || now === null) {
          throw new KeptReadFailed();
        }
        const lost = { item: unread, at: now, what: { kind: 'pages' as const } };
        await store.queueExclusive(() => noteLost(store, to, [lost]));
        // Oldest first: none is left that could take the place of a newer one. The one given up
        // is written over, not removed: as a damaged one, it says until the end of a run that
        // what queued changes need has still to move (#1851).
        for (const name of indexes) {
          if (!listed.has(name)) continue;
          if (name === unread) await store.items.write(name, utf8('given up'));
          else {
            listed.delete(name);
            await store.items.remove([name]);
          }
        }
        await count.forget();
        pages = null;
      } else if (pages) {
        // One an earlier run gave up, cut short before it went, is there after all.
        const { index } = pages;
        await store
          .queueExclusive(async () => {
            const queued = new Set((await store.queue.list()).map((item) => item.name));
            await foundAgain(store, to, [index], queued);
          })
          .catch(() => {});
      }
    }
    requireAll();
    // With no index that opens too: a change that can't be read doesn't say what it needs (#1851).
    const strict = pages !== null || useless.length > 0;
    // Taken before anything the index names is read, and not by a run the
    // queue stops first, which reads none of it and so counts neither way.
    let taken: UnreadCount | null = null;
    const countPages = async () =>
      (taken ??= await UnreadCount.take(store.items, to, UNREAD_PAGES, {
        listed,
        prefix: UNREAD_PAGES_PREFIX,
      }));
    // The changes sealed with wiped keys the queue holds.
    const wiped = wipedSealer({ identity, installationId });
    const found = new Set<string>();
    const count = strict
      ? await UnreadCount.take(store.items, to, UNREAD_LISTING, { listed })
      : null;
    const earlier = [...retired]
      .reverse()
      .map((key) => keptSealer({ identity: key, installationId }));
    // Within the keeper's turn: a run still under way under the earlier key
    // reads what queued changes are based on as it writes each space, and
    // would take one sealed again for none (#1553).
    const unreadQueued = await store.queueExclusive(() =>
      sealQueueAgain(store, {
        earlier,
        to,
        strict,
        wiped,
        found,
        kept: async () => {
          if (pages) await countPages();
          return keptNodes(store, pages?.from ?? to);
        },
        now,
      }),
    );
    // Wiped meanwhile, it can't tell what it read.
    requireAll();
    if (count && unreadQueued.includes(LISTING)) {
      // Left as it is once it can't be listed for good: nothing says what it holds.
      const reads = () => listOrFail(store.queue);
      if (!(await count.raise([LISTING], { now, reads }))) throw new KeptReadFailed();
    }
    if (found.size > 0) {
      // One that fails stops nothing: what is left is found at the next unlock.
      await store
        .queueExclusive(() =>
          bringBackWiped(store, { to, earlier, wiped, found, unread: new Set(unreadQueued) }),
        )
        .catch(() => {});
    }
    if (sealedAgain) return;
    // Last, with no index that opens (null): what queued changes need is named by
    // the changes, so it is looked for under every earlier key (#1851).
    for (const from of [...earlier, null]) {
      const froms = from ? [from] : earlier;
      // The item read last, for one that can't be read to be counted by its name.
      let reading = '';
      const read = async (what: string) => {
        let found: { name: string; plaintext: Uint8Array | null } | null = null;
        for (const each of froms) {
          const name = (reading = nameOf(each, what));
          // A read that fails stops the whole run, which the next session
          // runs again, an item listed that reads as missing included; only
          // an item missing, or damaged, is left behind.
          const sealed = listed.has(name) ? await readListed(store.items, name) : null;
          found = { name, plaintext: sealed && each.open(name, sealed) };
          if (found.plaintext) break;
        }
        return found ?? { name: reading, plaintext: null };
      };
      const json = <T>(plaintext: Uint8Array | null, schema: z.ZodType<T, unknown>) => {
        if (!plaintext) return null;
        try {
          return schema.parse(JSON.parse(decodeUtf8(plaintext, 'kept item')));
        } catch {
          return null;
        }
      };
      const index = from && (await read(INDEX));
      if (from && !index?.plaintext) continue;
      const queue = new OfflineQueue(store, to, installationId);
      const queued = await queue.entriesNow().catch((error: unknown) => {
        // A queue that can't be listed for good says nothing of what it needs. Nor does one
        // with a change left unread, where no index is there to say anything was lost.
        if (unreadQueued.includes(LISTING) || !strict) return [];
        throw error;
      });
      const needs = queued.flatMap((entry) => needOf(entry, queued));
      requireAll();
      const count = await countPages();
      const unread: string[] = [];
      // As `read`, or 'unread' for one that can't be read now, noted to be counted.
      const readOrNote = async (what: string) => {
        try {
          return await read(what);
        } catch {
          unread.push(reading);
          return 'unread' as const;
        }
      };
      const old: string[] = index ? [index.name] : useless.filter((name) => listed.has(name));
      const move = async (what: string, { name, plaintext }: Awaited<ReturnType<typeof read>>) => {
        // Damaged, or gone: left behind, and off the lists below.
        if (!plaintext) return;
        const renamed = nameOf(to, what);
        await store.items.write(renamed, to.seal(renamed, plaintext));
        old.push(name);
        moved.add(what);
      };
      const moved = new Set<string>();
      // An index this app can't read is sealed again as it is, with nothing it names.
      const kept = index && json(index.plaintext, KeptIndexJson);
      const spaces: { what: string; name: string; plaintext: Uint8Array }[] = [];
      // Without an index, every space a change waits in.
      const lost = index
        ? []
        : [...new Set(needs.flatMap(({ page }) => (page ? [page.spaceId] : [])))];
      const items = new Set<string>();
      for (const spaceId of kept?.spaces ?? []) {
        const what = spaceItem(spaceId);
        const space = await readOrNote(what);
        if (space === 'unread' || !space.plaintext) {
          lost.push(spaceId);
          continue;
        }
        spaces.push({ what, name: space.name, plaintext: space.plaintext });
        for (const page of json(space.plaintext, KeptSpaceJson)?.pages ?? []) {
          for (const version of page.versions) {
            items.add(versionItem(version.id));
            for (const blobHash of version.blobs) items.add(blobItem(blobHash));
          }
        }
      }
      for (const { page, basedOn, files } of needs) {
        if (basedOn) items.add(versionItem(basedOn));
        // The base may be kept only as this device's last save, which also tells the drafts
        // before it (#1975).
        if (page) items.add(landedItem(page.pageId));
        for (const blobHash of files) items.add(blobItem(blobHash));
      }
      const later: string[] = [];
      for (const what of items) {
        const item = await readOrNote(what);
        if (item === 'unread') continue;
        // Once one can't be read this run most likely stops: the rest is only
        // read, to be counted, and not written again at every unlock till then.
        if (unread.length > 0) later.push(what);
        else await move(what, item);
      }
      if (unread.length > 0) {
        // Wiped meanwhile, it can't tell what it read.
        requireAll();
        const reads = (name: string) => readListed(store.items, name);
        if (!(await count.raise(unread, { now, reads }))) throw new KeptReadFailed();
        for (const what of later) await move(what, await read(what));
      }
      // What didn't open for keys wiped by then isn't damaged.
      requireAll();
      // Each version kept, with the files kept of it.
      const holds = new Map<RevisionId, readonly string[]>();
      for (const { what, name, plaintext } of spaces) {
        const left = withOnly(moved, plaintext);
        for (const { id, blobs } of left.versions) holds.set(id, blobs);
        await move(what, { name, plaintext: left.plaintext });
      }
      // A space whose list is lost keeps the versions changes are based on,
      // listed nowhere else, as one let go of does (`letGoOf`).
      const listedAgain: SpaceId[] = [];
      for (const spaceId of lost) {
        const pages: KeptPage[] = [];
        for (const { page, basedOn } of needs) {
          if (page?.spaceId !== spaceId || !basedOn || !moved.has(versionItem(basedOn))) continue;
          const version = json((await read(versionItem(basedOn))).plaintext, KeptVersionJson);
          const files = version && filesIn(version.payload);
          if (!files) continue;
          const blobs = files.files.filter((blobHash) => moved.has(blobItem(blobHash)));
          holds.set(basedOn, blobs);
          // Opened on this device, as it was typed in there.
          const versions = [{ id: basedOn, ...files, blobs }];
          pages.push({ pageId: page.pageId, opened: true, versions });
        }
        if (pages.length === 0) continue;
        listedAgain.push(spaceId);
        const space = { listedAt: new Date().toISOString(), tree: noTree(), pages };
        const renamed = to.name(spaceItem(spaceId));
        await store.items.write(renamed, to.seal(renamed, utf8(JSON.stringify(space))));
      }
      // Files a change names that its base doesn't hold now: beside the change, until it is
      // resolved. Any other version holding one may go before then.
      const beside = needs.flatMap(({ basedOn, files }) => {
        const held = basedOn ? holds.get(basedOn) : undefined;
        return files.filter((blobHash) => !held?.includes(blobHash));
      });
      for (const blobHash of new Set(beside)) {
        if (!moved.has(blobItem(blobHash))) continue;
        const { plaintext } = await read(blobItem(blobHash));
        if (plaintext) await store.queueExclusive(() => queue.keepFile(blobHash, plaintext));
      }
      // Without one, a new index names what was found. It is there before the damaged ones go,
      // also with nothing found, so one that can't be removed holds up no later session, and a
      // run whose keys were wiped as it read removes nothing.
      const plaintext =
        index?.plaintext ??
        (old.length > 0 || listedAgain.length > 0
          ? utf8(JSON.stringify({ spaces: listedAgain, list: null }))
          : null);
      if (plaintext) {
        const renamed = to.name(INDEX);
        await store.items.write(renamed, to.seal(renamed, plaintext));
      }
      // What was left behind is named by nothing now, and goes with the next `collect`.
      if (old.length > 0) await store.items.remove(old);
      await count.forget();
      return;
    }
  });
}

/** What a queued change needs of what is kept: the version it is based on, and the files it names. */
type Need = { page: PageRef | null; basedOn: RevisionId | null; files: string[] };
function needOf(entry: QueueEntry, queued: readonly QueueEntry[]): Need[] {
  if (entry.kind === 'page') {
    const { spaceId, id: pageId, basedOn, payload, sending } = entry;
    const files = [payload, ...(sending ? [sending.payload] : [])].flatMap(
      (each) => filesOf(each).files,
    );
    return [{ page: { spaceId, pageId }, basedOn, files }];
  }
  if (entry.kind !== 'publish' || !entry.draft) return [];
  // Sent only while its page's own change waits, whose base is held as long.
  const change = queued.find((each) => each.kind === 'page' && each.id === entry.id);
  const basedOn = change?.kind === 'page' ? change.basedOn : null;
  return [{ page: null, basedOn, files: filesOf(entry.draft.payload).files }];
}

// The files a kept version lists, or null where this app can't read it.
function filesIn(payload: unknown) {
  try {
    const opened = parsePayload(payload);
    return opened.kind === 'current' ? filesOf(opened.payload) : null;
  } catch {
    return null;
  }
}

/** The tree of a space kept only for the changes queued in it. */
const noTree = (): KeptTree => ({
  space: null,
  shares: [],
  folders: [],
  pages: [],
  agentActivity: null,
});

/**
 * A kept space's item with only the versions and files among `moved`: one
 * listed but not there would count as kept, and never be kept again. As it
 * is where all are, or where this app can't read it. With the versions it lists then.
 */
function withOnly(
  moved: ReadonlySet<string>,
  plaintext: Uint8Array,
): { plaintext: Uint8Array; versions: KeptVersion[] } {
  const json: unknown = (() => {
    try {
      return JSON.parse(decodeUtf8(plaintext, 'kept item'));
    } catch {
      return null;
    }
  })();
  const space = KeptSpaceJson.safeParse(json);
  if (!space.success) return { plaintext, versions: [] };
  let left = false;
  const has = (what: string) => {
    if (!moved.has(what)) left = true;
    return moved.has(what);
  };
  const pages = space.data.pages.map((page) => ({
    ...page,
    versions: page.versions
      .filter((version) => has(versionItem(version.id)))
      .map((version) => ({ ...version, blobs: version.blobs.filter((b) => has(blobItem(b))) })),
  }));
  const versions = pages.flatMap((page) => page.versions);
  if (!left) return { plaintext, versions };
  return { plaintext: utf8(JSON.stringify({ ...(json as object), pages })), versions };
}

const keptSpaceOf = ({ listedAt, tree, pages }: z.output<typeof KeptSpaceJson>): KeptSpace => ({
  listedAt,
  tree,
  pages: new Map(pages.map((page) => [page.pageId, page])),
});

// The name of the item kept as `what` under `sealer`'s key.
const nameOf = (sealer: KeptSealer, what: string) =>
  (what.startsWith(landedItem('' as PageId)) ? LANDED_PREFIX : '') + sealer.name(what);

const spaceItem = (spaceId: SpaceId) => `space ${spaceId}`;
const versionItem = (revisionId: RevisionId) => `version ${revisionId}`;
const blobItem = (blobHash: string) => `blob ${blobHash}`;

/** Each attachment's blob hash that the version lists, and those of its images. */
function filesOf(payload: PagePayload) {
  return {
    files: payload.attachments.map((ref) => ref.blobHash),
    images: payload.attachments
      .filter((ref) => ref.mediaType.startsWith('image/'))
      .map((ref) => ref.blobHash),
  };
}

type CurrentRevision = OpenedRevision & { opened: { kind: 'current' } };

/** A version as an item holds it (`KeptVersionJson`). */
const versionJson = ({
  record,
  opened,
  region,
  keyVersion,
  createdAt,
  timeFrom,
  signer,
}: CurrentRevision) => ({
  record,
  payload: opened.payload,
  region,
  keyVersion,
  createdAt,
  timeFrom,
  signer,
});

/**
 * What a page's heads say with a draft saved since it was listed: whether
 * that is what is published isn't known, so it has changes, or a tick made
 * while reading would save the publication's text over it.
 */
const landedHeads = (draftHead: RevisionId) => ({
  draftHead,
  draftChanges: true,
  draftRestored: undefined,
});

/**
 * What this device keeps for offline use, for one session (`ctx.keptContent`):
 * pages' versions, the images they show, trees and the space list, each its
 * own item in `store`, sealed for this person on this server (`keptSealer`).
 * It holds the index of what's kept in memory, as last read or written, so
 * reads for something not kept never reach the store. Another tab may change
 * the store meanwhile; reading what it let go gives nothing, so the caller
 * goes to the server, and the keeper reads the index again before each run.
 * Stops writing once the session ends (`close`). Its `queue` holds the
 * changes made offline, sealed the same way.
 */
export class KeptContent {
  readonly store: KeptStore;
  readonly queue: OfflineQueue;
  readonly #identity: PrivateIdentity;
  readonly #sealer: KeptSealer;
  // The drafts this device saved last, which the keeper may not have followed yet (#1868).
  readonly #landed: LandedDrafts;
  #spaces = new Map<SpaceId, KeptSpace>();
  #list: KeptSpaceList | null = null;
  // Every kept version, by the page that keeps it, and every kept blob.
  #versions = new Map<RevisionId, { spaceId: SpaceId; pageId: PageId }>();
  #blobs = new Set<string>();
  // Every blob a kept version named since the index, or a space it names, was
  // last found lost: one no longer named was let go of, not lost (`#relist`).
  #wereKept = new Set<string>();
  // The names of those that were lost, as found while a change can't be read.
  #lostBlobs = new Set<string>();
  // Blobs the reader downloaded that no kept version names yet, for the
  // keeper to keep, so they aren't downloaded twice. Memory only.
  #recent = new Map<string, Uint8Array>();
  #recentBytes = 0;
  // Whether the index, or a space it names, couldn't be read when last tried,
  // so what's in memory may lack what the store still keeps.
  #unread = false;
  #closed = false;

  private constructor(
    store: KeptStore,
    who: { identity: PrivateIdentity; installationId: InstallationId },
  ) {
    const { installationId } = who;
    const sealer = keptSealer(who);
    this.store = store;
    this.#identity = who.identity;
    this.#sealer = sealer;
    this.queue = new OfflineQueue(store, sealer, installationId);
    this.#landed = new LandedDrafts(store.items, sealer, async ({ pageId, id, version }) => {
      if (this.hasVersion(id)) return;
      const base = (await this.queue.bases([pageId])).get(pageId);
      // The queue is under newer keys then: whether a change needs it can't be told here. Asked
      // last, as this is noted before the queue moves.
      if (await this.movedOn()) throw new KeepingStopped();
      // Listed by the next `collect` (`#relist`).
      if (base !== id && base !== 'unread') return;
      await this.#writeBytes(versionItem(id), utf8(JSON.stringify(version)));
    });
  }

  /**
   * What `store` keeps for this person on this server. What can't be read for
   * now is left out, for the session to open all the same; until a `reload`
   * reads it, nothing is let go of (`collect`) and the index isn't written.
   */
  static async open(
    store: KeptStore,
    who: { identity: PrivateIdentity; installationId: InstallationId },
  ): Promise<KeptContent> {
    const kept = new KeptContent(store, who);
    await kept.#uncount();
    await kept.#landed.load();
    const { list, spaces } = await kept.#load();
    kept.#take(list, spaces);
    // Before anything is written: files no queued change names, long enough (#1049).
    await kept.queue.reclaim().catch(() => {});
    return kept;
  }

  /**
   * Read the index of what's kept again, as another tab may have changed it.
   * If it, or a space it names, can't be read for now, throws
   * `KeptReadFailed`, and what's in memory stays as it was.
   */
  async reload(): Promise<void> {
    await this.#uncount();
    await this.#landed.load();
    const { list, spaces, failures } = await this.#load();
    for (const failed of failures.values()) throw failed;
    this.#take(list, spaces);
  }

  /**
   * As `reload`, for a change to `spaceId` alone, which another space that
   * can't be read for now doesn't stop (#1552): this session keeps what it
   * had of that one. `KeptReadFailed` if the index or `spaceId` can't be.
   */
  async #reloadFor(spaceId: SpaceId): Promise<void> {
    const { list, spaces, failures } = await this.#load();
    const index = failures.get(INDEX);
    if (index) throw index;
    for (const [id, had] of this.#spaces) {
      if (failures.has(spaceItem(id))) spaces.set(id, had);
    }
    this.#take(list, spaces);
    const own = failures.get(spaceItem(spaceId));
    if (own) throw own;
  }

  // What the pages' sealing again couldn't read (`sealKeptAgain`) counts from
  // the start: this session may read any of it, now or later, as in a tab
  // still under the earlier key (#1819).
  async #uncount() {
    try {
      const notes = (await this.store.items.list())
        .map((item) => item.name)
        .filter((name) => name.startsWith(UNREAD_PAGES_PREFIX));
      if (notes.length > 0) await this.store.items.remove(notes);
    } catch {
      // It counts on at worst: what is given up is kept afresh.
    }
  }

  // The index and each space it names, as the store has them, and by item
  // each that couldn't be read for now: what was read is then only part of it.
  async #load() {
    const failures = new Map<string, KeptReadFailed>();
    const read = async <T>(what: string, schema: z.ZodType<T, unknown>) => {
      try {
        return this.#parse(await this.#readOrFail(what), schema);
      } catch (error) {
        if (!(error instanceof KeptReadFailed)) throw error;
        failures.set(what, error);
        return null;
      }
    };
    const index = await read(INDEX, KeptIndexJson);
    const spaces = new Map<SpaceId, KeptSpace>();
    let lost = !index;
    for (const spaceId of index?.spaces ?? []) {
      const json = await read(spaceItem(spaceId), KeptSpaceJson);
      if (json) spaces.set(spaceId, keptSpaceOf(json));
      else lost = true;
    }
    this.#unread = failures.size > 0;
    if (lost && !this.#unread) this.#wereKept.clear();
    return { list: index?.list ?? null, spaces, failures };
  }

  #take(list: KeptSpaceList | null, spaces: Map<SpaceId, KeptSpace>) {
    this.#list = list;
    this.#spaces = spaces;
    this.#reindex();
  }

  /** The spaces kept. */
  spaceIds(): SpaceId[] {
    return [...this.#spaces.keys()];
  }

  /** What's kept of `spaceId`: its tree as last listed, and its kept pages. */
  space(spaceId: SpaceId): KeptSpace | undefined {
    return this.#spaces.get(spaceId);
  }

  /** The space list and order as last loaded, or null. */
  spaceList(): KeptSpaceList | null {
    return this.#list;
  }

  /** The page as kept, or undefined if it isn't. */
  page(spaceId: SpaceId, pageId: PageId): KeptPage | undefined {
    return this.#spaces.get(spaceId)?.pages.get(pageId);
  }

  /** How many pages are kept, and how many bytes everything kept takes. */
  async usage(): Promise<{ pages: number; bytes: number }> {
    let pages = 0;
    for (const space of this.#spaces.values()) {
      for (const page of space.pages.values()) if (page.versions.length > 0) pages += 1;
    }
    const items = await this.store.items.list();
    return { pages, bytes: items.reduce((sum, item) => sum + item.size, 0) };
  }

  /** Whether `revisionId` is kept. */
  hasVersion(revisionId: RevisionId): boolean {
    return this.#versions.has(revisionId);
  }

  /** Whether `version` may have `revisionId`: kept, or a draft this device saved last. */
  holds(revisionId: RevisionId): boolean {
    return this.hasVersion(revisionId) || this.#landed.holds(revisionId);
  }

  /**
   * The pages of `tree` whose version this person sees is kept: what
   * offline shows of the space (ADR 0009, decision 4). The draft for an
   * editor, else the publication.
   */
  shownPages(tree: KeptTree): KeptTree['pages'] {
    return tree.pages.filter((page) => {
      const head = page.draftHead ?? page.publishedHead;
      return head !== null && this.hasVersion(head);
    });
  }

  /**
   * A kept version, opened, if it is the one wanted: of that space, page and
   * audience. Its region and key version are as it was last opened, so a
   * write still opens its base fresh. Undefined if it isn't kept.
   */
  async version(wanted: {
    spaceId: SpaceId;
    pageId: PageId;
    audience: Audience;
    revisionId: RevisionId;
  }): Promise<OpenedRevision | undefined> {
    const keeping = this.#versions.get(wanted.revisionId);
    let json: z.output<typeof KeptVersionJson> | null | undefined;
    if (keeping) {
      if (keeping.spaceId !== wanted.spaceId || keeping.pageId !== wanted.pageId) return;
      json = await this.#readJson(versionItem(wanted.revisionId), KeptVersionJson);
    } else {
      const landed = await this.#landed.of(wanted.pageId);
      if (landed?.id !== wanted.revisionId) return;
      json = KeptVersionJson.safeParse(landed.version).data;
    }
    if (!json) return;
    const { record } = json;
    if (
      record.revisionId !== wanted.revisionId ||
      record.spaceId !== wanted.spaceId ||
      record.pageId !== wanted.pageId ||
      record.audience !== wanted.audience
    )
      return;
    try {
      const opened = parsePayload(json.payload);
      if (opened.kind !== 'current') return;
      const { region, keyVersion, createdAt, timeFrom, signer } = json;
      return {
        record,
        opened,
        region,
        keyVersion,
        createdAt,
        ...(timeFrom && { timeFrom }),
        ...(signer && { signer }),
      };
    } catch {
      return;
    }
  }

  /**
   * A blob the reader downloaded that no kept version names yet. It is held
   * until one does (`keepSpace`), so a run that fails before then leaves it
   * for the next (#1552).
   */
  opened(blobHash: string): Uint8Array | undefined {
    return this.#recent.get(blobHash);
  }

  #forget(blobHash: string) {
    this.#recentBytes -= this.#recent.get(blobHash)?.length ?? 0;
    this.#recent.delete(blobHash);
  }

  #remember(blobHash: string, blob: Uint8Array) {
    if (this.#closed || this.#recent.has(blobHash) || blob.length > RECENT_BYTES) return;
    this.#recent.set(blobHash, blob);
    this.#recentBytes += blob.length;
    for (const oldest of this.#recent.keys()) {
      if (this.#recentBytes <= RECENT_BYTES) break;
      this.#forget(oldest);
    }
  }

  hasBlob(blobHash: string): boolean {
    return this.#blobs.has(blobHash);
  }

  /**
   * A kept attachment's blob, as the server served it, or one added offline
   * that waits in the queue, or null if neither holds it.
   */
  async blob(blobHash: string): Promise<Uint8Array | null> {
    if (!this.#blobs.has(blobHash)) return this.queue.blob(blobHash);
    return this.#readBytes(blobItem(blobHash));
  }

  /**
   * A kept attachment's blob, or null if none is kept: one kept that can't be
   * read for now throws (`QueueReadFailed`), for a caller about to let go of
   * what keeps it (`saveAsNewPage`, #1884).
   */
  async blobOrFail(blobHash: string): Promise<Uint8Array | null> {
    const name = this.#sealer.name(blobItem(blobHash));
    const sealed = await readOrFail(this.store.items, name);
    return sealed && this.#sealer.open(name, sealed);
  }

  /**
   * After an attachment of `page` was downloaded: keep its blob with each
   * kept version listing it (decision 1: other files are kept once opened).
   * If that fails, as when the space can't be read for now, the keeper's
   * next run over the space keeps it.
   */
  async attachmentOpened(page: PageRef, blobHash: string, blob: Uint8Array): Promise<void> {
    const lacking = (versions: readonly KeptVersion[] | undefined) =>
      versions?.some((v) => v.files.includes(blobHash) && !v.blobs.includes(blobHash));
    const before = this.page(page.spaceId, page.pageId);
    // Most reads are of a blob kept already.
    const listed = before?.versions.some((v) => v.files.includes(blobHash)) ?? false;
    if (listed && !lacking(before?.versions)) return;
    // A page, or a version, about to be kept: the keeper takes it from here (`opened`).
    if (!listed) return this.#remember(blobHash, blob);
    const keeping = this.store.exclusive(async () => {
      // As another tab may have kept more of the space meanwhile.
      await this.#reloadFor(page.spaceId);
      const space = this.#spaces.get(page.spaceId);
      const kept = space?.pages.get(page.pageId);
      if (!space || !kept) return;
      const listing = kept.versions.filter(
        (version) => version.files.includes(blobHash) && !version.blobs.includes(blobHash),
      );
      if (listing.length === 0) return;
      if (!this.#blobs.has(blobHash)) await this.#writeBytes(blobItem(blobHash), blob);
      const versions = kept.versions.map((version) =>
        listing.includes(version) ? { ...version, blobs: [...version.blobs, blobHash] } : version,
      );
      const pages = new Map(space.pages).set(page.pageId, { ...kept, versions });
      await this.keepSpace(page.spaceId, { ...space, pages });
    });
    // Held only if it couldn't be kept: memory has room for few, and one
    // held takes the place of one no kept version names yet.
    await keeping.catch((error: unknown) => {
      this.#remember(blobHash, blob);
      throw error;
    });
  }

  /**
   * Mark a kept page as opened on the device, so **Pages I open** keeps it.
   * False if it isn't kept, for the keeper to keep it.
   */
  async markOpened(page: PageRef): Promise<boolean> {
    return this.store.exclusive(async () => {
      // As another tab may have kept more of the space meanwhile.
      await this.#reloadFor(page.spaceId);
      const space = this.#spaces.get(page.spaceId);
      const kept = space?.pages.get(page.pageId);
      if (!space || !kept) return false;
      if (kept.opened) return true;
      const pages = new Map(space.pages).set(page.pageId, { ...kept, opened: true });
      await this.keepSpace(page.spaceId, { ...space, pages });
      return true;
    });
  }

  // What the keeper writes, from within `store.exclusive`.

  async keepVersion(opened: CurrentRevision): Promise<void> {
    const json = utf8(JSON.stringify(versionJson(opened)));
    await this.#writeBytes(versionItem(opened.record.revisionId), json);
  }

  /**
   * The server took `opened`, a draft of this session's, on top of
   * `basedOn`. Once this ends it is kept, if its page is, for the app to
   * show offline though the keeper hasn't followed the save (#1868).
   */
  async draftLanded(opened: CurrentRevision, basedOn: RevisionId): Promise<void> {
    const { revisionId: id, spaceId, pageId } = opened.record;
    if (!this.page(spaceId, pageId)) return;
    await this.#landed.keep({ spaceId, pageId }, { id, basedOn, version: versionJson(opened) });
  }

  /** The server named `head` as the page's draft head (`LandedDrafts.heard`). */
  headNamed(pageId: PageId, head: RevisionId, options?: { listed?: boolean }): void {
    this.#landed.heard(pageId, head, options);
  }

  /** The server was restored from a backup: a head may have gone back, so no draft is known to be newer. */
  async forgetLanded(): Promise<void> {
    this.queue.ticksSent.clear();
    await this.#landed.clear();
  }

  /**
   * The draft this device saved last of a page listed with `draftHead`, where
   * the keeper hasn't followed it (#1868); null where that head stands. That
   * is so too once a change waiting here isn't based on it, or was refused:
   * the page then shows, and tells of a conflict, as it did without it.
   */
  async landedDraft(page: PageRef, draftHead: RevisionId | null): Promise<RevisionId | null> {
    if (!draftHead) return null;
    const landed = await this.#landed.of(page.pageId);
    if (landed?.spaceId !== page.spaceId || !landed.older.includes(draftHead)) return null;
    if (!KeptVersionJson.safeParse(landed.version).success) return null;
    const waiting = await this.queue.waitingNow(page.pageId).catch(() => null);
    const goesOn = waiting?.every(
      (entry) => !entry.failure && (entry.kind !== 'page' || entry.basedOn === landed.id),
    );
    return goesOn ? landed.id : null;
  }

  /** The draft that `draft`, not kept, was saved on, where this device's last save tells (`LandedDrafts.basedOn`, #1903). */
  landedOn(page: PageRef, draft: RevisionId): Promise<RevisionId | undefined> {
    return this.#landed.basedOn(page, draft);
  }

  /** `pages` of a kept space, each with the draft this device saved last (`landedDraft`). */
  async withLanded(spaceId: SpaceId, pages: KeptTree['pages']): Promise<KeptTree['pages']> {
    return Promise.all(
      pages.map(async (page) => {
        if (!this.#landed.has(page.id)) return page;
        const head = await this.landedDraft({ spaceId, pageId: page.id }, page.draftHead);
        return head ? { ...page, ...landedHeads(head) } : page;
      }),
    );
  }

  /**
   * After a kept version was opened again from the server (`fresh`): keep
   * it with the region and key version it opened with now, as after a move
   * or share, so later sessions read those from here.
   */
  async refreshVersion(opened: OpenedRevision): Promise<void> {
    if (!this.hasVersion(opened.record.revisionId) || opened.opened.kind !== 'current') return;
    await this.keepVersion({ ...opened, opened: opened.opened });
  }

  async keepBlob(blobHash: string, blob: Uint8Array): Promise<void> {
    await this.#writeBytes(blobItem(blobHash), blob);
    this.#blobs.add(blobHash);
  }

  /**
   * Keep `space` as what's kept of `spaceId`, its versions and blobs written
   * first. Its tree is written without `draftRestored`, which only this
   * session holds (#978): a tab still on an older build reads what is kept
   * strictly, and would let it all go. A space let go of as it is written
   * stays let go of (#1608): the item goes at the next `collect`.
   */
  async keepSpace(spaceId: SpaceId, space: KeptSpace): Promise<void> {
    const written = space.tree.pages.map((listed) => {
      const { draftRestored: _restored, ...page } = listed;
      return page;
    });
    const tree = { ...space.tree, pages: written };
    const json = { listedAt: space.listedAt, tree, pages: [...space.pages.values()] };
    const known = this.#spaces.has(spaceId);
    await this.#writeBytes(spaceItem(spaceId), utf8(JSON.stringify(json)));
    if (known && !this.#spaces.has(spaceId)) return;
    this.#spaces.set(spaceId, space);
    this.#reindex();
    if (!known) await this.#writeIndex();
    for (const page of space.pages.values()) {
      for (const version of page.versions) {
        for (const blobHash of version.blobs)
          if (this.#recent.has(blobHash)) this.#forget(blobHash);
      }
    }
  }

  /**
   * Let go of a space whole: its versions and blobs go at the next `collect`.
   * At once, waiting for no write of it under way: a lock meanwhile would
   * leave the space to open offline.
   */
  async dropSpace(spaceId: SpaceId): Promise<void> {
    if (!this.#spaces.delete(spaceId)) return;
    this.#reindex();
    await this.#writeIndex();
  }

  async keepList(list: KeptSpaceList): Promise<void> {
    this.#list = list;
    await this.#writeIndex();
  }

  /**
   * Whether a later session of this person's, with newer keys, has sealed
   * what the device keeps again, or begun to (`sealKeptAgain`): this one can't
   * read what moved, so it neither keeps nor lets go of anything any more.
   */
  async movedOn(): Promise<boolean> {
    const now = await keptUnlock(this.store).sealedFor();
    const { id, keyVersion } = this.#identity.public;
    return now !== null && now.id === id && now.keyVersion > keyVersion;
  }

  /**
   * Delete every item the index no longer names: versions and blobs let go
   * of, items another run wrote and never named, a space dropped. Nothing
   * while what the store keeps couldn't be read whole (`KeptReadFailed`), as
   * what couldn't be read isn't named here. What a queued change needs is
   * listed again first, where the index that named it was lost (`#relist`).
   */
  async collect(): Promise<void> {
    if (this.#closed || this.#unread) return;
    const named = () => {
      const name = (what: string) => this.#sealer.name(what);
      const names = new Set([name(INDEX)]);
      for (const spaceId of this.#spaces.keys()) names.add(name(spaceItem(spaceId)));
      for (const revisionId of this.#versions.keys()) names.add(name(versionItem(revisionId)));
      for (const blobHash of this.#blobs) names.add(name(blobItem(blobHash)));
      return names;
    };
    const list = async () => (await listOrFail(this.store.items)).map((item) => item.name);
    let names = await list();
    // These the index never names: each goes once it stands in for nothing. First, as one a
    // change is based on leaves its version, to be listed below (#1975).
    const landed = (item: string) => item.startsWith(LANDED_PREFIX);
    if (names.some(landed)) {
      await this.#landed.collect(names.filter(landed), ({ spaceId, pageId }) => {
        const page = this.page(spaceId, pageId);
        const tree = this.#spaces.get(spaceId)?.tree;
        return page && tree?.pages.find((p) => p.id === pageId)?.draftHead;
      });
      names = await list();
    }
    if (this.#closed) return;
    const unnamedOf = (by: ReadonlySet<string>) =>
      names.filter((item) => !by.has(item) && !landed(item));
    const unnamed = unnamedOf(named());
    if (unnamed.length > 0) {
      const later = await this.#relist(new Set(unnamed));
      if (this.#closed) return;
      // What didn't open for keys wiped by then isn't damaged.
      requireKeys(this.#identity);
      const gone = unnamedOf(named()).filter((item) => !later.has(item));
      if (gone.length > 0) await this.store.items.remove(gone);
    }
  }

  /**
   * Of the items `unnamed`, which nothing kept names, list again what queued
   * changes need, as after the index or a space's item was damaged (#1967):
   * the version each is based on, with the files of it that are here, and
   * beside the change those it names that no version holds. The server may
   * have let go of both. Changes name what they need, so nothing says what was
   * lost: whatever let go of it, it is looked for before it is deleted. A
   * change that can't be read for now may be based on any draft of its page,
   * so those are listed, as the keeper keeps them (`holdingBases`), and a
   * picture stays that nothing here has named since a list was lost, so only
   * what was lost waits for that change, not all that goes after. Answers
   * which items couldn't be told, or listed, for now: each stays until the
   * next `collect`, which goes on without them.
   */
  async #relist(unnamed: ReadonlySet<string>): Promise<ReadonlySet<string>> {
    const later = new Set<string>();
    const open = async (name: string) => {
      try {
        return this.#sealer.open(name, await readListed(this.store.items, name));
      } catch {
        later.add(name);
        return null;
      }
    };
    const find = async (what: string) => {
      const name = this.#sealer.name(what);
      return unnamed.has(name) ? open(name) : null;
    };
    // Each change is read once, which says both what it needs and whether it could be read: one
    // listed that reads as missing couldn't, as some stores answer it.
    let unread = false;
    const queued: QueueEntry[] = [];
    try {
      for (const { name } of await listOrFail(this.store.queue)) {
        if (!name.startsWith(QUEUED_CHANGE)) continue;
        const sealed = await readListed(this.store.queue, name).catch(() => null);
        const plaintext = sealed && this.#sealer.open(name, sealed);
        const entry = plaintext && parsedEntry(plaintext);
        if (entry) queued.push(entry);
        unread ||= !sealed;
      }
    } catch {
      unread = true;
    }
    const needs = queued.flatMap((entry) => needOf(entry, queued));
    const bases = new Map<RevisionId, PageRef>();
    for (const { page, basedOn } of needs) if (page && basedOn) bases.set(basedOn, page);
    if (unread) {
      const drafts: { id: RevisionId; page: PageRef }[] = [];
      const letGo = new Set([...this.#wereKept].map((hash) => this.#sealer.name(blobItem(hash))));
      for (const name of unnamed) {
        // Found before: not opened again at every run.
        if (this.#lostBlobs.has(name)) {
          later.add(name);
          continue;
        }
        const plaintext = await open(name);
        const record = this.#parse(plaintext, KeptVersionJson)?.record;
        // A picture it may name, where no list says what it was of.
        if (plaintext && !record && !letGo.has(name) && !this.#parse(plaintext, KeptSpaceJson)) {
          this.#lostBlobs.add(name);
          later.add(name);
        }
        if (record?.audience !== 'draft') continue;
        const { revisionId: id, spaceId, pageId } = record;
        drafts.push({ id, page: { spaceId, pageId } });
      }
      const waiting = await this.queue.bases(new Set(drafts.map(({ page }) => page.pageId)));
      for (const { id, page } of drafts) {
        const base = waiting.get(page.pageId);
        if (base === 'unread' || base === id) bases.set(id, page);
      }
    }
    for (const [id, { spaceId, pageId }] of bases) {
      const before = this.page(spaceId, pageId)?.versions.find((version) => version.id === id);
      let version = before;
      if (!version) {
        const json = this.#parse(await find(versionItem(id)), KeptVersionJson);
        const files = json?.record.pageId === pageId ? filesIn(json.payload) : null;
        if (files) version = { id, ...files, blobs: [] };
      }
      if (!version) continue;
      const blobs = [...version.blobs];
      for (const blobHash of new Set(version.files)) {
        if (blobs.includes(blobHash)) continue;
        if (this.#blobs.has(blobHash) || (await find(blobItem(blobHash)))) blobs.push(blobHash);
      }
      if (before && blobs.length === before.blobs.length) continue;
      // As it is now: on the phone, a refused page's versions may have gone meanwhile.
      const page = this.page(spaceId, pageId);
      const space = this.#spaces.get(spaceId) ?? {
        listedAt: new Date().toISOString(),
        tree: noTree(),
        pages: new Map<PageId, KeptPage>(),
      };
      const versions = [
        ...(page?.versions.filter((each) => each.id !== id) ?? []),
        { ...version, blobs },
      ];
      // Opened on this device, as it was typed in there.
      const pages = new Map(space.pages).set(pageId, {
        pageId,
        opened: page?.opened ?? true,
        versions,
      });
      try {
        await this.keepSpace(spaceId, { ...space, pages });
      } catch {
        // As on a full device, which what goes now makes room on.
        later.add(this.#sealer.name(versionItem(id)));
        for (const blobHash of blobs) later.add(this.#sealer.name(blobItem(blobHash)));
      }
    }
    for (const blobHash of new Set(needs.flatMap(({ files }) => files))) {
      if (this.#blobs.has(blobHash)) continue;
      const file = await find(blobItem(blobHash));
      if (!file) continue;
      // One the device has no room for: what goes now may make some.
      await this.store
        .queueExclusive(() => this.queue.keepFile(blobHash, file))
        .catch(() => later.add(this.#sealer.name(blobItem(blobHash))));
    }
    return later;
  }

  /** Stop writing: the session ended. What's kept stays, sealed. */
  close(): void {
    this.#closed = true;
    this.queue.close();
    this.#landed.close();
    this.#recent.clear();
    this.#recentBytes = 0;
  }

  get closed(): boolean {
    return this.#closed;
  }

  #reindex() {
    this.#versions.clear();
    this.#blobs.clear();
    for (const [spaceId, space] of this.#spaces) {
      for (const page of space.pages.values()) {
        for (const version of page.versions) {
          this.#versions.set(version.id, { spaceId, pageId: page.pageId });
          for (const blob of version.blobs) {
            this.#blobs.add(blob);
            this.#wereKept.add(blob);
          }
        }
      }
    }
  }

  async #writeIndex() {
    // It would leave out the spaces that couldn't be read.
    if (this.#unread) throw new KeptReadFailed();
    const json = { spaces: [...this.#spaces.keys()], list: this.#list };
    await this.#writeBytes(INDEX, utf8(JSON.stringify(json)));
  }

  async #writeBytes(what: string, plaintext: Uint8Array) {
    if (this.#closed) return;
    const name = this.#sealer.name(what);
    await this.store.items.write(name, this.#sealer.seal(name, plaintext));
  }

  // An item's bytes, opened, or null if it isn't there, or is damaged. One
  // there that can't be read for now throws `KeptReadFailed`, as does one
  // listed that reads as missing, as some stores answer a failed read.
  async #readOrFail(what: string): Promise<Uint8Array | null> {
    const name = this.#sealer.name(what);
    let sealed: Uint8Array | null;
    let there = true;
    try {
      sealed = await this.store.items.read(name);
      if (!sealed) there = (await listOrFail(this.store.items)).some((item) => item.name === name);
    } catch (error) {
      throw new KeptReadFailed({ cause: error });
    }
    if (sealed) return this.#sealer.open(name, sealed);
    if (there) throw new KeptReadFailed();
    return null;
  }

  // As `#readOrFail`, for a reader that goes to the server for what it can't
  // have here: one that can't be read counts as not kept.
  async #readBytes(what: string): Promise<Uint8Array | null> {
    const name = this.#sealer.name(what);
    const sealed = await this.store.items.read(name).catch(() => null);
    return sealed && this.#sealer.open(name, sealed);
  }

  async #readJson<T>(what: string, schema: z.ZodType<T, unknown>): Promise<T | null> {
    return this.#parse(await this.#readBytes(what), schema);
  }

  // What `plaintext` holds, or null if there is none, or it isn't what
  // `schema` takes, as an item from an older format.
  #parse<T>(plaintext: Uint8Array | null, schema: z.ZodType<T, unknown>): T | null {
    if (!plaintext) return null;
    try {
      return schema.parse(JSON.parse(decodeUtf8(plaintext, 'kept item')));
    } catch {
      return null;
    }
  }
}

/** The vault locked, access or the person's keys changed, or the caller gave up while keeping. What was kept stays. */
export class KeepingStopped extends Error {
  constructor() {
    super('Keeping stopped');
    this.name = 'KeepingStopped';
  }
}

/** Where the keeper gets what it keeps: the server, through the operations (`serverSource`), or a test's fake. */
export type KeeperSource = {
  /** The space list and order, and every space this person holds or has a share in. */
  spaces(): Promise<{ list: KeptSpaceList; ids: SpaceId[] }>;
  /** A space's tree, or null when it is gone, closed to this person, or fails its checks. */
  tree(spaceId: SpaceId): Promise<KeptTree | null>;
  /** The versions `wanted`, opened, as `fetchRevisions` opens them; absent or throwing for one that doesn't open. */
  versions(
    spaceId: SpaceId,
    wanted: ReadonlyMap<RevisionId, Wanted>,
  ): Promise<Map<RevisionId, () => OpenedRevision>>;
  /** An attachment's blob, as the server serves it. */
  blob(blobHash: string): Promise<Uint8Array>;
};

/** What the keeper keeps, from the server. */
export function serverSource(ctx: ClientContext): KeeperSource {
  return {
    async spaces() {
      const [spaces, order, opened] = await Promise.all([
        loadSpaces(ctx),
        loadSpaceOrder(ctx),
        // Shared with me as its page shows it, or null if it fails.
        // With the session's space keys, not worked out afresh at every run.
        sharedWithMe(ctx, { refresh: false }).catch(() => null),
      ]);
      // One shared space failing its checks there mustn't stop the keeping:
      // the list kept before stays, and the shared spaces come from the route.
      const shared = opened ?? ctx.keptContent?.spaceList()?.shared ?? [];
      const sharedIn = opened
        ? opened.map((item) => item.share.spaceId)
        : (await ctx.api.call(sharingRoutes.sharedWithMe)).shares.map((s) => s.share.spaceId);
      const ids = new Set([...spaces.map((s) => s.id), ...sharedIn]);
      return { list: { spaces, order, shared }, ids: [...ids] };
    },
    async tree(spaceId) {
      try {
        return await loadStructure(ctx, spaceId);
      } catch (error) {
        if (error instanceof CryptoError || unreachable(error)) return null;
        throw error;
      }
    },
    // From memory first, where the index or the reader just opened them.
    versions: (spaceId, wanted) => fetchRevisions(ctx, spaceId, wanted),
    blob: (blobHash) =>
      ctx.api.download(
        pageRoutes.BLOB_DOWNLOAD_PATH.replace(':hash', encodeURIComponent(blobHash)),
      ),
  };
}

/** Versions opened at a time, as the index opens them. */
const CHUNK = 100;

/**
 * Keep what's in `scope` current on this device (ADR 0009, decision 3): list
 * `spaces` (every one for `'all'`) again, and for each page in scope, open
 * the heads it doesn't keep yet (the published version, and for an editor
 * the draft) and keep them with the images they list. **Every page** keeps
 * each page listed; **Pages I open** only those opened here, `opened` among
 * them. Then let go: a version replaced, a page out of scope or no longer
 * listed, a space gone or closed to this person, with the blobs nothing
 * kept lists. Trees and the space list are kept as listed. A page with a
 * change queued keeps the version the change is based on, with its files,
 * whatever the listing says, until the change is resolved (decision 3).
 *
 * Runs with nothing else changing what's kept (`KeptStore.exclusive`). Stops
 * with `KeepingStopped` if the vault locks, access changes (the revision
 * cache is cleared), a session with newer keys has sealed what's kept again
 * (`movedOn`) or `signal` aborts, with `KeptReadFailed` if what's kept
 * can't be read for now, and with the server's error if a request fails;
 * what it kept by then stays. Does nothing without
 * `ctx.keptContent`.
 */
export async function keep(
  ctx: ClientContext,
  {
    scope,
    spaces = 'all',
    opened = [],
    source = serverSource(ctx),
    signal,
    onProgress,
  }: {
    scope: KeepScope;
    spaces?: 'all' | readonly SpaceId[];
    opened?: readonly PageRef[];
    source?: KeeperSource;
    signal?: AbortSignal;
    onProgress?: (progress: KeepProgress) => void;
  },
): Promise<void> {
  const kept = ctx.keptContent;
  if (!kept) return;
  const generation = ctx.revisions.generation;
  const live = () => {
    if (signal?.aborted || kept.closed || ctx.revisions.generation !== generation) {
      throw new KeepingStopped();
    }
  };
  await kept.store.exclusive(async () => {
    if (await kept.movedOn()) throw new KeepingStopped();
    await kept.reload();
    live();
    // Write a space, or let go of it, with the pages of it as kept that
    // queued changes need, each with only the version its change is based on.
    // Read in the queue's own turn, held until the space is written, so a
    // change saved while the server was asked counts (#1553). Nothing in
    // `write` may ask the server: a change being saved waits for it. A page
    // whose change can't be read for now keeps every version that may be its
    // base, until a run that can read it (#1552): all but the publication last
    // listed, as a draft is based on a draft, and an old publication kept
    // would still open. What the server lists is written all the same, so
    // what it took away is hidden.
    const holdingBases = (spaceId: SpaceId, write: (needed: KeptPage[]) => Promise<void>) =>
      kept.store.queueExclusive(async () => {
        const space = kept.space(spaceId);
        const before = space?.pages ?? new Map<PageId, KeptPage>();
        const publications = new Set(space?.tree.pages.map((page) => page.publishedHead));
        const bases = await kept.queue.bases(before.keys());
        live();
        const needed = [...bases].flatMap(([pageId, base]) => {
          const page = before.get(pageId);
          const versions =
            page?.versions.filter((version) =>
              base === 'unread' ? !publications.has(version.id) : version.id === base,
            ) ?? [];
          return page && versions.length > 0 ? [{ ...page, versions }] : [];
        });
        await write(needed);
      });
    const letGo = (spaceId: SpaceId) =>
      holdingBases(spaceId, (needed) => letGoOf(kept, spaceId, needed));
    let ids: SpaceId[];
    if (spaces === 'all') {
      const listed = await source.spaces();
      live();
      await kept.keepList(listed.list);
      ids = listed.ids;
      for (const spaceId of kept.spaceIds()) {
        if (!ids.includes(spaceId)) await letGo(spaceId);
      }
    } else {
      ids = [...new Set([...spaces, ...opened.map((page) => page.spaceId)])];
    }
    const trees: { spaceId: SpaceId; tree: KeptTree; inScope: KeptTree['pages'] }[] = [];
    for (const spaceId of ids) {
      const tree = await source.tree(spaceId);
      live();
      if (!tree) {
        await letGo(spaceId);
        continue;
      }
      const openedHere = new Set(opened.filter((p) => p.spaceId === spaceId).map((p) => p.pageId));
      const inScope = tree.pages.filter(
        (page) =>
          scope === 'every' || openedHere.has(page.id) || kept.page(spaceId, page.id)?.opened,
      );
      trees.push({ spaceId, tree, inScope });
    }
    const progress = { pages: 0, total: trees.reduce((sum, t) => sum + t.inScope.length, 0) };
    onProgress?.({ ...progress });
    for (const { spaceId, tree, inScope } of trees) {
      const openedHere = new Set(opened.filter((p) => p.spaceId === spaceId).map((p) => p.pageId));
      const pages = new Map<PageId, KeptPage>();
      // What a draft waiting here is based on, where this device lost it
      // (#1819), of a page out of scope too: the server lets go of an old
      // draft in time, and a merge needs it.
      const bases = await lostBases(kept, spaceId, tree.pages);
      live();
      const scoped = new Set(inScope);
      const keeping = [
        ...inScope,
        ...tree.pages.filter((page) => !scoped.has(page) && bases.has(page.id)),
      ];
      for (let at = 0; at < keeping.length; at += CHUNK) {
        const chunk = keeping.slice(at, at + CHUNK);
        const wanted = { bases, scoped };
        for (const page of await keepPages(kept, source, spaceId, chunk, wanted, live)) {
          if (page.versions.length === 0 && !page.inScope) continue;
          const before = kept.page(spaceId, page.pageId);
          const markedOpened = openedHere.has(page.pageId) || before?.opened === true;
          const { pageId, versions } = page;
          pages.set(pageId, { pageId, versions, opened: markedOpened });
        }
        progress.pages += chunk.filter((page) => scoped.has(page)).length;
        onProgress?.({ ...progress });
      }
      await holdingBases(spaceId, async (needed) => {
        // A queued change's base stays, beside the page's heads now.
        for (const page of needed) {
          const now = pages.get(page.pageId);
          const versions = now?.versions ?? [];
          const missing = page.versions.filter((v) => !versions.some((kept) => kept.id === v.id));
          pages.set(page.pageId, { ...page, ...now, versions: [...versions, ...missing] });
        }
        await kept.keepSpace(spaceId, { listedAt: new Date().toISOString(), tree, pages });
      });
    }
    live();
    await kept.collect();
  });
}

/**
 * Let go of a space no longer listed, or closed to this person, but for
 * the pages `needed` by changes queued for them, listed nowhere, so none
 * opens as if the person still had the space.
 */
async function letGoOf(kept: KeptContent, spaceId: SpaceId, needed: KeptPage[]) {
  const space = kept.space(spaceId);
  if (!space || needed.length === 0) return kept.dropSpace(spaceId);
  const pages = new Map(needed.map((page) => [page.pageId, page]));
  await kept.keepSpace(spaceId, { listedAt: new Date().toISOString(), tree: noTree(), pages });
}

// The bases the server didn't have, by the session that asked: it isn't asked again there.
const notServed = new WeakMap<KeptContent, Set<RevisionId>>();

/**
 * The version each queued draft of `pages` is based on, where it isn't kept
 * and may be asked for, or an image of it isn't.
 */
async function lostBases(
  kept: KeptContent,
  spaceId: SpaceId,
  pages: KeptTree['pages'],
): Promise<Map<PageId, RevisionId>> {
  const lost = new Map<PageId, RevisionId>();
  for (const [pageId, base] of await kept.queue.bases(pages.map((page) => page.id))) {
    if (base === 'unread' || notServed.get(kept)?.has(base)) continue;
    const version = kept.page(spaceId, pageId)?.versions.find(({ id }) => id === base);
    if (version?.images.every((blobHash) => version.blobs.includes(blobHash))) continue;
    lost.set(pageId, base);
  }
  return lost;
}

/**
 * Each of `pages`' heads kept, those not kept yet opened and kept with their
 * images, and so its version in `bases`; that alone for a page not `scoped`.
 */
async function keepPages(
  kept: KeptContent,
  source: KeeperSource,
  spaceId: SpaceId,
  pages: KeptTree['pages'],
  { bases, scoped }: { bases: ReadonlyMap<PageId, RevisionId>; scoped: ReadonlySet<unknown> },
  live: () => void,
): Promise<(Omit<KeptPage, 'opened'> & { inScope: boolean })[]> {
  const heads = (page: KeptTree['pages'][number]) => {
    const found: [RevisionId, Audience][] = [];
    const inScope = scoped.has(page);
    if (inScope && page.publishedHead) found.push([page.publishedHead, 'published']);
    if (inScope && page.draftHead && page.draftHead !== page.publishedHead) {
      found.push([page.draftHead, 'draft']);
    }
    const base = bases.get(page.id);
    if (base && !found.some(([id]) => id === base)) found.push([base, 'draft']);
    return found;
  };
  const wanted = new Map<RevisionId, Wanted>();
  for (const page of pages) {
    for (const [head, audience] of heads(page)) {
      if (!kept.hasVersion(head)) wanted.set(head, { pageId: page.id, audience });
    }
  }
  const fetched = wanted.size > 0 ? await source.versions(spaceId, wanted) : new Map();
  live();
  const opened = new Map<RevisionId, Omit<KeptVersion, 'blobs'>>();
  for (const [revisionId, open] of fetched) {
    let version: OpenedRevision;
    try {
      version = open();
    } catch {
      continue;
    }
    // A version this app can't read isn't kept: an updated app opens it from the server.
    if (version.opened.kind !== 'current') continue;
    await kept.keepVersion({ ...version, opened: version.opened });
    opened.set(revisionId, { id: revisionId, ...filesOf(version.opened.payload) });
  }
  for (const base of bases.values()) {
    if (!wanted.has(base) || fetched.has(base)) continue;
    notServed.set(kept, (notServed.get(kept) ?? new Set()).add(base));
  }
  const keeping: (Omit<KeptPage, 'opened'> & { inScope: boolean })[] = [];
  for (const page of pages) {
    const before = kept.page(spaceId, page.id);
    const versions: KeptVersion[] = [];
    for (const [head] of heads(page)) {
      const version = opened.get(head) ?? before?.versions.find((v) => v.id === head);
      if (!version) continue;
      // Its images, those a run before failed to download too, each once.
      for (const blobHash of new Set(version.images)) {
        if (kept.closed || kept.hasBlob(blobHash)) continue;
        try {
          await kept.keepBlob(blobHash, kept.opened(blobHash) ?? (await source.blob(blobHash)));
        } catch {
          // Kept without it: the next run tries again.
        }
        live();
      }
      // With any other file of its own opened here, just now or before.
      for (const blobHash of new Set(version.files)) {
        // An image was tried above.
        if (kept.hasBlob(blobHash) || version.images.includes(blobHash)) continue;
        const opened = kept.opened(blobHash);
        // Kept without it if it can't be written, as an image is: held for the next run.
        if (opened) await kept.keepBlob(blobHash, opened).catch(() => {});
      }
      const blobs = [...new Set(version.files)].filter((blobHash) => kept.hasBlob(blobHash));
      versions.push({ ...version, blobs });
    }
    keeping.push({ pageId: page.id, versions, inScope: scoped.has(page) });
  }
  return keeping;
}

// Reading what's kept, offline (ADR 0009, decision 4): the same shapes the
// server's answers load as, from the lists, trees and versions last kept.

/**
 * What was asked for isn't kept on this device, as a page never opened here
 * with **Pages I open**, or nothing is kept at all.
 */
export class NotKept extends Error {
  constructor() {
    super('Not kept on this device');
    this.name = 'NotKept';
  }
}

/** The space list, its order and Shared with me, as last kept (`loadSpaces`, `sharedWithMe`). */
export function keptSpaceList(ctx: ClientContext): KeptSpaceList {
  const list = ctx.keptContent?.spaceList();
  if (!list) throw new NotKept();
  return list;
}

/** What the tree shows for a kept page whose version doesn't open. */
const UNLABELLED = { title: null, emoji: null, icon: null, symbol: null, region: null };

/**
 * A space's tree as last kept, in `loadTree`'s shape: its folders, and its
 * pages whose shown version is kept, each labelled from that version. The
 * other pages are left out, as this device can't name them. One whose
 * version is listed as kept but is missing, damaged or refused stays, with
 * no title, as online a page that doesn't open does (#2017): its other
 * version may open. The server is asked nothing.
 */
export async function keptTree(
  ctx: ClientContext,
  spaceId: SpaceId,
): Promise<Awaited<ReturnType<typeof loadTree>>> {
  const kept = ctx.keptContent;
  const space = kept?.space(spaceId);
  if (!kept || !space) throw new NotKept();
  const pages = await kept.withLanded(spaceId, kept.shownPages(space.tree));
  const labels = await pageLabels(ctx, spaceId, pages, { from: 'kept' });
  // Locked as they were read: what didn't open then says nothing of the pages.
  if (kept.closed) throw new NotKept();
  return {
    ...space.tree,
    pages: pages.map((page) => ({ ...page, ...(labels.get(page.id) ?? UNLABELLED) })),
  };
}

/**
 * The pages of a space this device lists but keeps no shown version of, by
 * ID: links to them read as not kept, rather than missing. Empty if the
 * space isn't kept.
 */
export function notKeptIn(ctx: ClientContext, spaceId: SpaceId): Set<PageId> {
  const kept = ctx.keptContent;
  const space = kept?.space(spaceId);
  if (!kept || !space) return new Set();
  const shown = new Set(kept.shownPages(space.tree).map((page) => page.id));
  return new Set(space.tree.pages.filter((page) => !shown.has(page.id)).map((page) => page.id));
}

/**
 * What opening a kept page says of it (`loadPage`), worked out from its
 * space's tree as kept: its heads, and this person's role there, as the
 * server works it out: the nearest share at or above the page, else the
 * space's own. What only the server knows (how many versions were
 * published, an agent's edit) is left at nothing.
 */
export function keptPageInfo(
  ctx: ClientContext,
  pageId: PageId,
): z.output<typeof pageRoutes.PageInfo> {
  const kept = ctx.keptContent;
  for (const spaceId of kept?.spaceIds() ?? []) {
    const tree = kept?.space(spaceId)?.tree;
    const page = tree && kept?.shownPages(tree).find((p) => p.id === pageId);
    if (!tree || !page) continue;
    const parents = new Map(tree.folders.map((folder) => [folder.id, folder.parentId]));
    const seen = new Set<FolderId>();
    let grant: Pick<KeptTree['shares'][number], 'role' | 'canPublish'> | undefined;
    for (let id = page.parentId; id !== null && !seen.has(id); id = parents.get(id) ?? null) {
      seen.add(id);
      grant = tree.shares.find((share) => share.rootId === id);
      if (grant) break;
    }
    grant ??= tree.shares.find((share) => share.rootId === null) ?? tree.space ?? undefined;
    if (!grant) continue;
    return {
      pageId,
      spaceId,
      parentId: page.parentId,
      permissionVersion: page.permissionVersion,
      role: grant.role,
      canPublish: grant.canPublish,
      heads: {
        draftHead: page.draftHead,
        publishedHead: page.publishedHead,
        publishedCount: 0,
        draftChanges: page.draftChanges,
        // Known only to the session that listed it, as it isn't written (`keepSpace`).
        ...(page.draftRestored !== undefined && { draftRestored: page.draftRestored }),
      },
      agentEdit: null,
      readerHistoryFrom: null,
    };
  }
  throw new NotKept();
}

/**
 * `keptPageInfo` with the draft this device saved last, where the keeper
 * hadn't followed that save yet (#1868, `KeptContent.landedDraft`).
 */
export async function keptPageNow(
  ctx: ClientContext,
  pageId: PageId,
): Promise<z.output<typeof pageRoutes.PageInfo>> {
  const info = keptPageInfo(ctx, pageId);
  const { spaceId, heads } = info;
  const head = await ctx.keptContent?.landedDraft({ spaceId, pageId }, heads.draftHead);
  if (!head) return info;
  const { draftRestored: _restored, ...listed } = heads;
  return { ...info, heads: { ...listed, draftHead: head, draftChanges: true } };
}
