import {
  agentOperations,
  checkedNow,
  checkedUnder,
  groupOperations,
  keptOperations,
  movedOperations,
  ownerOperations,
  pageOperations,
  publicationOperations,
  publicLinkOperations,
  queueOperations,
  searchOperations,
  sharingOperations,
  spaceKeys,
  spaceOperations,
  trashOperations,
  type ClientContext,
  type PageId,
  type RevisionId,
  type SpaceId,
} from '@wikistow/client';
import {
  hashKey,
  isCancelledError,
  queryOptions,
  type Query,
  type FetchQueryOptions,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { PLAIN } from '../vault/store';
import { readIndexLinks } from '../page/page-reader';
import { connection, noAnswer } from './connection';
import { searchIndexFile } from './index-file';
import { createIndexTracker, type IndexChange, type IndexTracker } from './index-tracker';
import { keepChanged } from './keeper';

// Everything here is decrypted or describes encrypted content, so every key
// starts with PLAIN and locking the vault drops it all.

/**
 * `queryClient.fetchQuery`, where a load it joined that a refetch replaced
 * (as invalidating the query does while it loads) gives way to the load
 * that replaced it. `fetchQuery` alone fails then: it joins a load already
 * running, and a refetch cancels that load. A query built on another one
 * would then fail because the other was told to load again (#841). A load
 * cancelled with nothing replacing it, as when locking drops the query,
 * still fails.
 */
export async function fetchLatest<T, K extends QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<T, Error, T, K>,
): Promise<T> {
  // A few times at most: each refetch starts a load of its own.
  for (let tries = 1; ; tries++) {
    try {
      return await queryClient.fetchQuery(options);
    } catch (error) {
      // Cancelled silently, and still cached: a refetch replaced the load,
      // running or done. Locking drops the query first; `cancelQueries` isn't silent.
      const replaced =
        isCancelledError(error) &&
        (error as { silent?: boolean }).silent === true &&
        queryClient.getQueryCache().find({ queryKey: options.queryKey, exact: true }) !== undefined;
      if (!replaced || tries >= 5) throw error;
    }
  }
}

/**
 * Invalidate the queries under `queryKey`, each starting a load of its own.
 * An invalidation alone cancels a running load only when the query has data
 * to show meanwhile; a first load it joins, and keeps that load's answer,
 * worked out before what the caller just changed (#854).
 */
export async function invalidateAfresh(queryClient: QueryClient, queryKey: QueryKey) {
  // Back to what it was before that load, so the invalidation starts another.
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey });
}

/**
 * Once `running` ends, a load of the queries under `queryKey` that may have
 * read before a change, mark them out of date again: its answer cleared the
 * mark the change made. Shown by then, they load again, once for all the
 * changes that follow the same load; else as they are next shown, or at
 * once too with `refetchType` `all`.
 */
export async function followLoad(
  queryClient: QueryClient,
  queryKey: QueryKey,
  running: Promise<unknown>,
  refetchType: 'all' | 'active' = 'active',
) {
  await running.catch(() => {});
  await queryClient.invalidateQueries({ queryKey, refetchType }, { cancelRefetch: false });
}

/**
 * Load the queries under `queryKey` again for a change any load running may
 * have read before. One on screen, shown already, starts over. Any other
 * load running, a first one (#1592) or one off screen (#1657), goes on, as
 * cancelling it (`invalidateAfresh`) would fail whoever awaits it, as a copy
 * does (`fetchQuery`), and is followed (`followLoad`). Resolves once those
 * followed are done.
 */
export async function invalidateFollowing(queryClient: QueryClient, queryKey: QueryKey) {
  const followed = followRunning(
    queryClient,
    queryKey,
    (query) => query.state.data === undefined || !query.isActive(),
  );
  void queryClient.invalidateQueries({ queryKey });
  await followed;
}

/**
 * Follow (`followLoad`) each load of the queries under `queryKey` running
 * as this is called, or those `which` picks, and start none now. Resolves
 * once they are done.
 */
export async function followRunning(
  queryClient: QueryClient,
  queryKey: QueryKey,
  which: (query: Query) => boolean = () => true,
) {
  const running = queryClient
    .getQueryCache()
    .findAll({ queryKey, fetchStatus: 'fetching' })
    .filter(which);
  await Promise.all(
    running.map((query) =>
      followLoad(queryClient, query.queryKey, query.promise ?? Promise.resolve()),
    ),
  );
}

/**
 * `online`'s answer, or when the server doesn't answer, `kept`'s, read from
 * what this device keeps (ADR 0009, decision 4). Offline, the server isn't
 * tried, and with nothing kept, `kept` throws `NotKept`; when it was tried
 * and nothing is kept, its failure stands.
 */
async function orKept<T>(online: () => Promise<T>, kept: () => T | Promise<T>): Promise<T> {
  if (!connection.get().online) return kept();
  try {
    return await online();
  } catch (error) {
    if (!noAnswer(error)) throw error;
    try {
      return await kept();
    } catch (failure) {
      throw failure instanceof keptOperations.NotKept ? error : failure;
    }
  }
}

export const spacesQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'spaces'],
    queryFn: () =>
      orKept(
        () => spaceOperations.loadSpaces(ctx),
        () => keptOperations.keptSpaceList(ctx).spaces,
      ),
  });

/** The home space and saved order, under the spaces' key so refreshing those refreshes it. */
export const spaceOrderQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'spaces', 'order'],
    queryFn: () =>
      orKept(
        () => spaceOperations.loadSpaceOrder(ctx),
        () => keptOperations.keptSpaceList(ctx).order,
      ),
  });

/**
 * This session's queue of changes made offline (ADR 0009, decision 7),
 * where the device keeps one, for what only reads it. Writes go through
 * the page writer (`pageWriter`).
 */
export const queueOf = (ctx: ClientContext): queueOperations.QueueReader | null =>
  ctx.keptContent?.queue ?? null;

/** The changes waiting on this device, none where it keeps no queue, or null where it can't be listed for now. */
export const queued = async (ctx: ClientContext): Promise<queueOperations.QueueEntry[] | null> => {
  const queue = queueOf(ctx);
  return queue ? queue.entriesOrFail().catch(() => null) : [];
};

/**
 * A space's tree as the app shows it. `changesUnread`: without the changes
 * waiting on this device, which couldn't be listed as it loaded. They are
 * laid over it once they can (`followUnreadTrees`, #1625).
 */
export type SpaceTree = Awaited<ReturnType<typeof spaceOperations.loadTree>> & {
  changesUnread?: boolean;
};

/**
 * A space's tree; offline, its kept pages only (`keptTree`). With the
 * changes waiting on this device: folders and pages made offline, and
 * pages labelled from a draft saved here (`withQueued`).
 */
export const treeQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    queryKey: [PLAIN, 'tree', spaceId],
    queryFn: async (): Promise<SpaceTree> => {
      const [tree, entries] = await Promise.all([
        orKept(
          () => spaceOperations.loadTree(ctx, spaceId),
          () => keptOperations.keptTree(ctx, spaceId),
        ),
        queued(ctx),
      ]);
      const shown = (await ctx.heldChanges?.shown(tree)) ?? tree;
      return entries
        ? queueOperations.withQueued(shown, spaceId, entries)
        : { ...shown, changesUnread: true };
    },
  });

/**
 * Where the page or folder of an old address went, when a move took it into
 * another space and this person can open it there (`movedTo`); else null.
 * Offline it isn't asked, as nothing is kept of it: it fails, so it is asked
 * again once the connection is back.
 */
export const movedQuery = (ctx: ClientContext, old: { spaceId: SpaceId; nodeId: string }) =>
  queryOptions({
    queryKey: [PLAIN, 'moved', old.spaceId, old.nodeId],
    queryFn: () => {
      if (!connection.get().online) throw new keptOperations.NotKept();
      return movedOperations.movedTo(ctx, old);
    },
  });

/**
 * What opening a page says of it; offline, worked out from its kept space
 * (`keptPageNow`), and for a page made offline, from its change until it
 * is made (`queuedPageInfo`).
 */
export const pageQuery = (ctx: ClientContext, pageId: PageId) =>
  queryOptions({
    queryKey: [PLAIN, 'page', pageId],
    queryFn: () => loadPageInfo(ctx, pageId),
  });

/** What `pageQuery` loads, for a load whose failure the page mustn't show. */
export async function loadPageInfo(ctx: ClientContext, pageId: PageId) {
  const entry = await queueOf(ctx)
    ?.entry(pageId)
    .catch(() => null);
  const made = entry?.kind === 'page' && queueOperations.queuedPageInfo(entry);
  if (made) return made;
  return orKept(
    // With whether a discard left the draft as the publication, for the page to say (#945).
    () => pageOperations.loadPage(ctx, pageId, { restored: true }),
    () => keptOperations.keptPageNow(ctx, pageId),
  );
}

/**
 * Revision content never changes; write regions must be opened fresh. It is
 * kept per page, so another page's revision named in `?rev=` is fetched (and
 * refused) rather than shown from the cache.
 *
 * It is kept per `trustAt` too, what this app trusts as it is asked for
 * (`TrustStore.narrowed`), so once that narrows, as after **Not them?**,
 * nothing gets what was checked before: it is opened again, and one that is
 * refused, or doesn't load, has no text to show (#1554, `checkedNow`). What
 * draws a version asks with `useRevisionQuery`, which hears of it.
 */
export const revisionQuery = (
  ctx: ClientContext,
  page: pageOperations.PageRef,
  /** Which version the view expects; one from the other audience is refused. */
  audience: 'draft' | 'published',
  revisionId: RevisionId,
  trustAt: number = ctx.trust.narrowed,
) =>
  queryOptions({
    queryKey: [PLAIN, 'revision', page.spaceId, page.pageId, audience, revisionId, trustAt],
    // Kept versions open from the device, online and offline, before the
    // server is asked; offline, one that isn't kept is `NotKept`.
    queryFn: async () => {
      try {
        return await checkedNow(
          () => ctx.trust,
          () => pageOperations.openRevisionOf(ctx, page, audience, revisionId),
        );
      } catch (error) {
        if (!connection.get().online && noAnswer(error)) throw new keptOperations.NotKept();
        throw error;
      }
    },
    staleTime: Infinity,
  });

/**
 * `keepPreviousData` for a query kept per what this app trusts, the last of
 * its key (`revisionQuery`, `versionChangesQuery`): the version before stays
 * while the next opens, but not one checked before trust last narrowed.
 */
export const keepChecked =
  (trustNow: number) =>
  <T>(previous: T | undefined, query: { queryKey: QueryKey } | undefined): T | undefined =>
    query && checkedUnder(query.queryKey.at(-1) as number, trustNow) ? previous : undefined;

/**
 * The space's pages with a public link that this person can see, for the
 * markers, with the link's id only where they can publish the page (ADR
 * 0005). Loads again with the tree when the server says it changed, which
 * it does when a link is turned on or off (`useTreeChanges`).
 */
export const publicLinksQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    queryKey: [PLAIN, 'public-links', spaceId],
    queryFn: () => publicLinkOperations.list(ctx, spaceId),
  });

/** What marks a dialog's own load of the links in its key (`dialogLinksQuery`). */
const DIALOG = 'dialog';

/**
 * The space's public links as the dialog `id` asked for them itself: never
 * an answer from before it opened, nor one asked for before then, as the
 * sidebar's may have been. Under the space's links, so it loads again with
 * them, and gone once the dialog is.
 */
export const dialogLinksQuery = (ctx: ClientContext, spaceId: SpaceId, id: string) =>
  queryOptions({
    ...publicLinksQuery(ctx, spaceId),
    queryKey: [...publicLinksQuery(ctx, spaceId).queryKey, DIALOG, id],
    gcTime: 0,
  });

/**
 * Load again the public links under `queryKey`, after a change. A dialog's
 * first load, which an invalidation would join (`invalidateAfresh`), starts
 * again, as its answer may be from before the change.
 */
export async function publicLinksChanged(queryClient: QueryClient, queryKey: QueryKey) {
  await queryClient.cancelQueries({ queryKey, predicate: dialogsFirst });
  await queryClient.invalidateQueries({ queryKey });
}

const dialogsFirst = (query: Query) =>
  query.queryKey[3] === DIALOG && query.state.data === undefined;

/**
 * Start a dialog's load of its links again, if one is under way, as the tab
 * is back in view: it heard of no change while hidden (`useTreeChanges`),
 * and the load on focus, which refreshes the rest, joins it (#1587).
 */
export async function dialogLinksAfresh(queryClient: QueryClient) {
  const loading = {
    queryKey: [PLAIN, 'public-links'],
    predicate: (query: Query) =>
      dialogsFirst(query) ||
      (query.queryKey[3] === DIALOG && query.state.fetchStatus === 'fetching'),
  };
  await queryClient.cancelQueries({ ...loading, predicate: dialogsFirst });
  await queryClient.invalidateQueries(loading);
}

/**
 * Whether `page` has a public link, as the server lists them now. The
 * links load again whenever the space's tree changes, as a save just made
 * changes it, so the load this joins may be replaced (`fetchLatest`).
 */
export const hasPublicLink = async (
  queryClient: QueryClient,
  ctx: ClientContext,
  page: { spaceId: SpaceId; pageId: PageId },
): Promise<boolean> =>
  (await fetchLatest(queryClient, { ...publicLinksQuery(ctx, page.spaceId), staleTime: 0 })).some(
    (link) => link.pageId === page.pageId,
  );

/** A copy of a page in another space that has a version: one the page lists. */
export type ListedCopy = publicationOperations.PublishedCopy & {
  copy: { state: 'live' | 'blocked' };
};

/**
 * Where a page is published in other spaces, for someone who can publish
 * it. An opening that never got a version is left out: nobody sees it, and
 * publishing there again picks it up or replaces it. It opens every
 * destination's tree, so it loads again when the page or a dialog showing
 * it opens, or this person publishes the page elsewhere or ends a copy,
 * not whenever the window is focused.
 */
export const publishedCopiesQuery = (ctx: ClientContext, page: pageOperations.PageRef) =>
  queryOptions({
    queryKey: [PLAIN, 'published-copies', page.pageId],
    queryFn: async () =>
      (await publicationOperations.publishedCopies(ctx, page)).filter(
        (published): published is ListedCopy => published.copy.state !== 'pending',
      ),
    refetchOnWindowFocus: false,
  });

export const historyQuery = (ctx: ClientContext, page: pageOperations.PageRef) =>
  queryOptions({
    queryKey: [PLAIN, 'history', page.pageId],
    queryFn: () => pageOperations.loadHistory(ctx, page),
  });

/**
 * What each of the page's published versions `ids` changed while reading
 * (ADR 0008). The versions never change, so neither does this, but for
 * whose are trusted: kept per `trustAt`, as `revisionQuery` is.
 */
export const versionChangesQuery = (
  ctx: ClientContext,
  page: pageOperations.PageRef,
  ids: readonly RevisionId[],
  trustAt: number = ctx.trust.narrowed,
) =>
  queryOptions({
    queryKey: [PLAIN, 'version-changes', page.pageId, ids, trustAt],
    queryFn: () =>
      checkedNow(
        () => ctx.trust,
        () => pageOperations.versionChanges(ctx, page, ids),
      ),
    staleTime: Infinity,
  });

/** A space's shares and their members, for its owners. */
export const sharesQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    queryKey: [PLAIN, 'shares', spaceId],
    queryFn: () => sharingOperations.listShares(ctx, spaceId),
  });

/**
 * A space's groups, with their decrypted names, members and shares, the
 * direct grants and who waits for keys there, for its owners. Every group
 * change is planned afresh from the server, so this is for showing only.
 */
export const groupsQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    queryKey: [PLAIN, 'groups', spaceId],
    queryFn: () => groupOperations.loadGroups(ctx, spaceId),
  });

/**
 * Who has access to a space, for deleting it: its owners and permission
 * version first, then its shares and groups, so any change after the
 * version was read is one the server refuses (`permission-version`). Not
 * kept once the dialog closes, so each opening loads it afresh.
 */
export const spaceAccessQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    queryKey: [PLAIN, 'space-access', spaceId],
    queryFn: async () => {
      const keys = await spaceKeys(ctx, spaceId, { refresh: true });
      const [shares, groups] = await Promise.all([
        sharingOperations.listShares(ctx, spaceId),
        groupOperations.loadGroups(ctx, spaceId),
      ]);
      return { keys, shares, groups };
    },
    gcTime: 0,
  });

/** The space as this app sees it: the owners it accepts, and what the server lists. */
export const spaceKeysQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    queryKey: [PLAIN, 'space-keys', spaceId],
    queryFn: () => spaceKeys(ctx, spaceId, { refresh: true }),
  });

/** What is in the trash of the spaces this person owns (protocol section 10). */
export const trashQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'trash'],
    queryFn: () => trashOperations.loadTrash(ctx),
  });

/** Shares this person is a member of, with their root's name and who shared them; offline, as last kept. */
export const sharedWithMeQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'shared-with-me'],
    queryFn: () =>
      orKept(
        () => sharingOperations.sharedWithMe(ctx),
        () => keptOperations.keptSpaceList(ctx).shared,
      ),
  });

/**
 * The owner to confirm before acting as an owner of the space, or null
 * (protocol section 6.5), as `adder`, with the space's `keys` it is worked
 * out from: the same read as `spaceKeysQuery`, under its key, so the check
 * and what shows the space's owners read once (#943). `select` gives the
 * pair to `useQuery` only: `fetchQuery` gives the keys, so a check that
 * must ask the server asks `ownerOperations.ownerToConfirm` itself.
 */
export const ownerToConfirmQuery = (ctx: ClientContext, spaceId: SpaceId) =>
  queryOptions({
    ...spaceKeysQuery(ctx, spaceId),
    select: (keys) => ({ keys, adder: ownerOperations.adderToConfirm(ctx, keys) }),
  });

/** This person's agents as the server lists them, revoked ones too, with their picks. */
export const agentsQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'agents'],
    queryFn: () => agentOperations.listAgents(ctx),
  });

/** The groups this person's agents are in, to confirm or leave (protocol section 9.4). */
export const agentGroupsQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'agent-groups'],
    queryFn: () => agentOperations.listAgentGroups(ctx),
  });

/** How far the search index being built has got, kept beside it so a reopened dialog sees it too. */
export const searchProgressKey = [PLAIN, 'search-progress'] as const;

/** The search index (`usePageIndex`), one for the whole app. */
export const searchIndexKey = [PLAIN, 'search-index'] as const;

// The running build's version, set by the web app's Vite config. Only read
// where the index is kept (`searchIndexFile`), so tests without the define never do.
declare const __APP_VERSION__: string;

/**
 * Every page this person can read, indexed for search on this device. The
 * first time, built from the trees, opening only the pages whose version
 * changed since the index this device kept, sealed for this person and
 * build (`sealKept`, `searchIndexFile`). After that, each change this
 * person makes or the server tells of (`contentChanged`), and anything
 * missed meanwhile (`searchIndexChanged`), updates the one in memory
 * (`updateIndex`): only the spaces named are listed again, and every one
 * if none are, as when it is shown again a minute old. Only pages whose
 * version changed, or held without its time, are opened and indexed again, and an update that finds
 * nothing changed leaves the same index. Locking drops it with everything
 * else, and `refreshAccess` builds it afresh, so nothing outlives a lost
 * grant. Where it is kept, it is kept once this person's saves pause, and at
 * once after any other change it lets a version go for (`keepLater`).
 *
 * Offline (ADR 0009, decision 9), it is built from the pages kept on this
 * device alone, taking what the index shown read of them, so with **Pages
 * I open** it holds only those. It isn't kept. While offline it takes in
 * only drafts saved here and pages it lacks that can be read again, and
 * what else changed waits until the server answers: back online,
 * an update lists every space (`useTreeChanges`).
 *
 * Not built again when the window is focused: coming back into view tells
 * it what it may have missed (`useTreeChanges`), and one update follows.
 */
export const searchIndexQuery = (ctx: ClientContext, queryClient: QueryClient) =>
  queryOptions({
    queryKey: searchIndexKey,
    queryFn: async ({ signal }) => {
      // One by a contacts record out of date leaves others' pages out: it goes
      // by what's kept, as offline, until the session is confirmed (#1560).
      const live = () => connection.get().online && !ctx.trust.byOwnOnly;
      const shown = queryClient.getQueryData<searchOperations.PageIndex>(searchIndexKey);
      // Offline, one built from what's kept stays as it is until the server
      // answers, but for drafts saved on this device, which go in as written
      // (ADR 0009, decision 7): they need nothing from the server.
      if (shown && !live() && fromKept.has(shown)) {
        const changes = trackerOf(queryClient).take();
        const saved = changes.saved ?? [];
        const held = saved.filter(
          (save) => shown.page(save.spaceId, save.pageId)?.revisionId === save.basedOn,
        );
        trackerOf(queryClient).putBack({
          spaces: changes.spaces,
          saved: saved.filter((save) => !held.includes(save)),
        });
        // With no draft to take, the pages it lacks go in once they can be read,
        // or search would miss them until the server answers (#2017).
        if (held.length === 0) {
          const more = await searchOperations.withKeptNow(ctx, shown, {
            signal,
            readLinks: readIndexLinks,
          });
          // With the drafts waiting too, as one noted while an ask before this
          // one read, then given up, is no longer noted.
          const index = await withQueuedDrafts(ctx, more, signal);
          fromKept.add(index);
          return index;
        }
        const index = await searchOperations.updateIndex(
          ctx,
          shown,
          { spaces: [], saved: held },
          { signal, readLinks: readIndexLinks },
        );
        fromKept.add(index);
        return index;
      }
      queryClient.setQueryData(searchProgressKey, { pages: 0, total: 0 });
      const onProgress = (progress: searchOperations.IndexProgress) =>
        queryClient.setQueryData(searchProgressKey, progress);
      const file = await searchIndexFile().catch(() => null);
      const tracker = trackerOf(queryClient);
      const changes = tracker.take();
      const { generation } = ctx.revisions;
      keepWithoutRefused(queryClient, ctx);
      // One built from what's kept wasn't kept itself, and the file may hold
      // what it left out: the first whole one after it always is (#1559).
      const wasPartial = shown !== undefined && fromKept.has(shown);
      let index: searchOperations.PageIndex;
      // Built from what's kept alone, as offline: not kept again.
      let partial = false;
      try {
        if (shown && live()) {
          index = await searchOperations.updateIndex(ctx, shown, changes, {
            signal,
            onProgress,
            readLinks: readIndexLinks,
          });
          // Listed from the server again, every space as one built from
          // what's kept asks (`putBack`): whole now, if unchanged.
          fromKept.delete(index);
        } else {
          // What an index read before stands in for the versions it read: the
          // one shown, going offline, else the one this device kept.
          const sealed = shown ? null : await file?.read().catch(() => null);
          const kept = shown
            ? searchOperations.keptPages(shown)
            : sealed
              ? searchOperations.openKept(ctx, sealed, __APP_VERSION__)
              : null;
          const build = (from: 'server' | 'kept') =>
            searchOperations.indexSpaces(ctx, {
              kept,
              from,
              signal,
              onProgress,
              readLinks: readIndexLinks,
            });
          partial = !live();
          try {
            index = await build(partial ? 'kept' : 'server');
          } catch (error) {
            if (partial || !noAnswer(error)) throw error;
            partial = true;
            index = await build('kept');
          }
          // Drafts saved on this device go in as written, as saves do, and
          // as an update's listing takes them (`updateIndex`).
          index = await withQueuedDrafts(ctx, index, signal);
          // Back online, every space is listed again.
          if (partial) {
            fromKept.add(index);
            tracker.putBack({ spaces: 'all' });
          }
        }
      } catch (error) {
        // Followed by the next update instead, unless the vault locked or
        // access changed: the next index is built afresh.
        if (ctx.revisions.generation === generation) tracker.putBack(changes);
        // Given up as nothing shows it any more: no draft's text waits.
        if (!queryClient.getQueryCache().find({ queryKey: searchIndexKey })?.isActive()) {
          tracker.dropSaves();
        }
        throw error;
      }
      if (file && !partial && (index !== shown || wasPartial)) {
        // What the file held of a version let go goes at once, as from
        // memory, but for this person's own drafts saved over.
        const now = !shown || wasPartial || searchOperations.letGo(shown, index, changes.saved);
        keepLater(queryClient, ctx, now);
      }
      return index;
    },
    // Shown again within a minute, it is kept; after that it updates behind it.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

/**
 * `index` with the drafts waiting on this device for pages it holds, at the
 * draft they are based on (ADR 0009, decision 7): offline, they are the
 * page's draft, and online, the draft view shows one stopped as the page's.
 * A page made offline goes in once it is made.
 */
async function withQueuedDrafts(
  ctx: ClientContext,
  index: searchOperations.PageIndex,
  signal: AbortSignal,
): Promise<searchOperations.PageIndex> {
  const drafts =
    (await queueOf(ctx)
      ?.drafts()
      .catch(() => null)) ?? [];
  const saved = drafts.filter(
    (draft) => index.page(draft.spaceId, draft.pageId)?.revisionId === draft.basedOn,
  );
  if (saved.length === 0) return index;
  return searchOperations.updateIndex(
    ctx,
    index,
    { spaces: [], saved },
    { signal, readLinks: readIndexLinks },
  );
}

/** Indexes built from what's kept alone, offline: never kept, and updated from the server once back. */
const fromKept = new WeakSet<searchOperations.PageIndex>();

/** `index` was built offline from what's kept alone, so may lack pages still there. */
export const builtFromKept = (index: searchOperations.PageIndex): boolean => fromKept.has(index);

const searchIndexHash = hashKey(searchIndexKey);
const trackers = new WeakMap<QueryClient, IndexTracker>();

/**
 * What changed that `queryClient`'s index hasn't taken (`createIndexTracker`),
 * connected to its query: shown while something observes it, and gone, with
 * what it waited to take, when locking removes it.
 */
function trackerOf(queryClient: QueryClient): IndexTracker {
  const known = trackers.get(queryClient);
  if (known) return known;
  const query = () => queryClient.getQueryCache().find({ queryKey: searchIndexKey });
  const tracker = createIndexTracker({
    shown: () => query()?.isActive() ?? false,
    running() {
      const running = query();
      return running?.state.fetchStatus === 'fetching' ? (running.promise ?? null) : null;
    },
    stale: () =>
      void queryClient.invalidateQueries({ queryKey: searchIndexKey }, { cancelRefetch: false }),
  });
  trackers.set(queryClient, tracker);
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'removed' && event.query.queryHash === searchIndexHash) tracker.forget();
  });
  return tracker;
}

/**
 * Tell the index of a change (`contentChanged`, or `useTreeChanges` for what
 * it may have missed, as when back in view or online): the spaces it was in,
 * every one if none are named, or a draft this person saved, as written. The index
 * is updated if something shows it (`usePageIndex`), with the other changes
 * in the next `GATHER_MS`, or else when next shown, so search and what lists
 * pages find what was just written.
 */
export function searchIndexChanged(
  queryClient: QueryClient,
  change: IndexChange = { spaces: 'all' },
) {
  trackerOf(queryClient).note(change);
  if ('saved' in change) for (const listener of savesHeard(queryClient)) listener(change.saved);
}

const saveListeners = new WeakMap<
  QueryClient,
  Set<(save: searchOperations.SavedVersion) => void>
>();
const savesHeard = (queryClient: QueryClient) => {
  let listeners = saveListeners.get(queryClient);
  if (!listeners) saveListeners.set(queryClient, (listeners = new Set()));
  return listeners;
};

/**
 * Call `listener` with each draft this person saves, as the index hears of
 * it (`searchIndexChanged`), until the returned function is called: search
 * by meaning waits for a page's saves to pause before embedding it.
 */
export function onDraftSaved(
  queryClient: QueryClient,
  listener: (save: searchOperations.SavedVersion) => void,
): () => void {
  savesHeard(queryClient).add(listener);
  return () => {
    savesHeard(queryClient).delete(listener);
  };
}

/**
 * Once its changes pause, this device keeps the index, sealed for this
 * person and build, where it keeps it then (`searchIndexFile`), so not after
 * a switch to **Pages I open**. With `now`, as for an index built afresh or
 * one that let go of a version other than a draft this person saved over
 * (`letGo`), at once, so the file holds nothing longer than memory does. It
 * keeps the index then shown, if `ctx` still built it: the vault locked or
 * access changed meanwhile, nothing is kept, and nothing here holds on to
 * the index till then.
 */
function keepLater(queryClient: QueryClient, ctx: ClientContext, now: boolean) {
  // Locking, or `refreshAccess`, clears the cache, which moves this on.
  const { generation } = ctx.revisions;
  trackerOf(queryClient).keep(now, async () => {
    const file = await searchIndexFile();
    const index = queryClient.getQueryData<searchOperations.PageIndex>(searchIndexKey);
    if (!file || !index || ctx.revisions.generation !== generation) return;
    // Throws if the vault locked meanwhile: nothing to keep.
    const sealed = searchOperations.sealKept(
      ctx,
      searchOperations.keptPages(searchOperations.readableIndex(ctx, index)),
      __APP_VERSION__,
    );
    await file.write(sealed);
  });
}

const keptWithoutRefused = new WeakSet<ClientContext>();

/**
 * Once whom `ctx` trusts narrows, keep the index again at once without the
 * pages it refuses now, as once another device's **Not them?** came (#1559).
 * One built from what's kept alone waits until it is whole.
 */
function keepWithoutRefused(queryClient: QueryClient, ctx: ClientContext) {
  if (keptWithoutRefused.has(ctx)) return;
  keptWithoutRefused.add(ctx);
  ctx.trust.subscribe(() => {
    const index = queryClient.getQueryData<searchOperations.PageIndex>(searchIndexKey);
    if (!index || fromKept.has(index)) return;
    if (searchOperations.readableIndex(ctx, index) !== index) keepLater(queryClient, ctx, true);
  });
}

/**
 * Refetch everything an owner action can change: who has access, the
 * spaces and trees people see, and what waits to be finished.
 */
export async function refreshAccess(queryClient: QueryClient, ctx: ClientContext) {
  ctx.revisions.clear();
  // Pages whose access was lost leave the search index now, not when it is
  // next stale, and so do the saves it hasn't taken.
  trackerOf(queryClient).forget();
  void queryClient.resetQueries({ queryKey: searchIndexKey });
  // Pages kept for offline let go of what access no longer covers.
  keepChanged(ctx);
  // An open page keeps what it shows while it reopens, so an editor on it stays
  // mounted with its own saves; the refetch cancels any opening under old access.
  queryClient.removeQueries({ queryKey: [PLAIN, 'revision'], type: 'inactive' });
  await Promise.all(
    [
      'revision',
      'shares',
      'groups',
      'space-keys',
      'shared-with-me',
      'spaces',
      'tree',
      'public-links',
      'people',
      'agents',
      'agent-groups',
      // Seals new key versions to this person's agents, as at unlock.
      'agent-work',
      // After a rotation of this person's keys: what is left to move, and
      // the spaces whose co-owners haven't added them again yet.
      'rotation-finishing',
      'owned-spaces',
    ]
      .map((kind) => queryClient.invalidateQueries({ queryKey: [PLAIN, kind] }))
      // Worked out once per unlock: a first one still running may have read
      // what changed, as when a decline lands while it follows an owner.
      .concat(invalidateAfresh(queryClient, [PLAIN, 'pending-owner-work'])),
  );
}
