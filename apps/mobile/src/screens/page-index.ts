// The phone's search index, one for the signed-in session: what Search
// finds, and what a page's query tables and references to other pages read,
// as the web's `usePageIndex` serves every caller from one index. Moved
// here from the Search tab, which built it alone.
import { useFocusEffect } from '@react-navigation/native';
import type { QueryClient } from '@tanstack/react-query';
import type { queueOperations, searchOperations } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { READ_AGAIN_MS } from '@wikistow/client/unread-changes';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { useCallback, useSyncExternalStore } from 'react';
import { accessOfPage, tick } from '../access';
import { noWord } from '../connection';
import { onWithdrawn, takenAway } from '../withdrawals';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/** How long after the first of a run of changes the index is built again, while it's wanted. */
const REBUILD_MS = 1_000;

type PageIndex = searchOperations.PageIndex;

/** What the index is: being built, built, or failed with why. */
export type Indexing =
  | { state: 'building' }
  | {
      state: 'ready';
      /** As the tree shows its pages with the changes waiting on this phone (`asQueued`): what is read. */
      index: PageIndex;
      /** As built, which the changes waiting move nothing in. */
      built: PageIndex;
      builtAt: number;
      /** When its build began, by the clock, and the spaces kept then: what's kept after holds against it. */
      startedAt: number;
      keptThen: ReadonlySet<string>;
      /**
       * Built from what the phone keeps, not the server: it may lack pages
       * that are there, as for **Pages I open**, so search by meaning lets
       * go of nothing for it (`MeaningIndexer.indexChanged`'s `partial`).
       */
      fromKept: boolean;
    }
  | { state: 'failed'; why: string };

/**
 * The index as shown, how many keeper passes there have been, and how many
 * times headings' names were read for it since it was built
 * (`PageIndex.readHeadings`): a new object at each change.
 */
export type IndexShown = { indexing: Indexing | null; keptRuns: number; named: number };

/** A page as the index holds it, as far as what's allowed reads it. */
export type Indexed = {
  spaceId: SpaceId;
  pageId: PageId;
  revisionId: string;
  draft: boolean;
  unpublished: boolean;
};

/**
 * The session's index. Built when something first wants it (`want`), and
 * again after what it holds changed: the pages kept (the keeper's runs), a
 * space's tree loaded again, the changes waiting on this phone, what the
 * server took away, or the connection. While something wants it, a moment
 * after the first of a run of changes; otherwise when next wanted. A
 * running build finishes, and one more follows if anything changed
 * meanwhile, so a run of changes never keeps it from being built.
 */
export class PhoneIndex {
  #shown: IndexShown = { indexing: null, keptRuns: 0, named: 0 };
  readonly #listeners = new Set<() => void>();
  // Whether the pages changed since the index was built: built again when wanted.
  #stale = true;
  #building: AbortController | null = null;
  // Reading the headings' names of the index shown, after its build (#1355).
  #naming: AbortController | null = null;
  // The index last built, whose pages the next build takes again (`keptPages`).
  #last: PageIndex | null = null;
  // The changes waiting on this phone, as last read, and which read that was.
  #entries: readonly queueOperations.QueueEntry[] = [];
  #entriesRead = 0;
  #reads = 0;
  // Reading them again, after a read that failed (#1671).
  #readAgain: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #again = false;
  #wanted = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Every space kept in this session, as each pass and build saw: one gone
   * since finds nothing, from whatever index is shown.
   */
  readonly #seen = new Set<string>();
  #stops: (() => void)[] | null = null;
  #ended = false;
  /** What waits for the latest index (`latest`), told as a build ends and as the session does. */
  readonly #latestWaiting = new Set<() => void>();
  /** How many changes it has heard of (`#changed`, `reset`), which a build covers from its start. */
  #changes = 0;
  /** The changes the index shown covers: those heard of before its build began. */
  #covers = -1;

  readonly #tools: () => PagesTools;
  readonly #queries: QueryClient;

  constructor(tools: () => PagesTools, queries: QueryClient) {
    this.#tools = tools;
    this.#queries = queries;
  }

  /** What changes it, followed from when it is first wanted. */
  #follow() {
    if (this.#stops) return;
    const now = this.#tools();
    this.#stops = [
      this.#queries.getQueryCache().subscribe((event) => {
        const [kind] = event.query.queryKey as unknown[];
        // Marked changed too, as after a plugin's write: what is built after
        // it holds the change, which the tree's reload will show.
        if (
          event.type === 'updated' &&
          (event.action.type === 'success' || event.action.type === 'invalidate') &&
          kind === 'tree'
        ) {
          this.#changed();
        }
      }),
      now.onKept?.(() => {
        // Spaces kept since the build began, which a later removal holds against.
        for (const id of this.#tools().ctx.keptContent?.spaceIds() ?? []) this.#seen.add(id);
        this.#set({ ...this.#shown, keptRuns: this.#shown.keptRuns + 1 });
        this.#changed();
      }) ?? (() => {}),
      now.ctx.keptContent?.queue.subscribe(() => {
        this.#changed();
        // At once: a page just deleted here isn't found until the next build.
        void this.#place();
      }) ?? (() => {}),
      onWithdrawn(() => this.#changed()),
      // Online again, or not: built from the server, or from what's kept.
      now.connection.subscribe(() => this.#changed()),
    ];
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly get = (): IndexShown => this.#shown;

  /** Whether a build is under way, the first or one after a change: search by meaning waits for it. */
  readonly building = (): boolean => this.#running;

  #set(shown: IndexShown) {
    this.#shown = shown;
    for (const listener of this.#listeners) listener();
  }

  /** Wanted shown, until the call it gives back: built now if stale, and kept current meanwhile. */
  want(): () => void {
    if (this.#ended) return () => {};
    this.#follow();
    this.#wanted += 1;
    if (this.#stale) this.build();
    let wanted = true;
    return () => {
      if (!wanted) return;
      wanted = false;
      this.#wanted -= 1;
      if (this.#wanted > 0) return;
      // Not wanted: built when next wanted, as it is still stale.
      clearTimeout(this.#timer);
      this.#timer = undefined;
    };
  }

  /**
   * The index as up to date as the trees, as far as this person may see
   * it now, as a plugin's `index` and `query` read it (#1270): wanted until
   * an index built since every change
   * heard of now is shown, then given, whatever changed meanwhile, so a run
   * of changes never keeps it waiting. Refused if a build fails with none
   * running after it, or as the session ends.
   */
  latest(): Promise<PageIndex> {
    return new Promise((resolve, reject) => {
      if (this.#ended) return reject(new Error('The session ended'));
      const wanted = this.#changes;
      const release = this.want();
      let stop = () => {};
      const settled = () => {
        stop();
        release();
      };
      const check = () => {
        if (this.#ended) {
          settled();
          return reject(new Error('The session ended'));
        }
        const indexing = this.#shown.indexing;
        if (indexing?.state === 'ready' && this.#covers >= wanted) {
          settled();
          return resolve(this.#shownTo(indexing));
        }
        if (indexing?.state === 'failed' && !this.#running) {
          settled();
          reject(new Error(indexing.why));
        }
      };
      const unsubscribe = this.subscribe(check);
      this.#latestWaiting.add(check);
      stop = () => {
        unsubscribe();
        this.#latestWaiting.delete(check);
      };
      check();
    });
  }

  /**
   * Something changed what it holds, as a plugin's write (#1270): built
   * again, as for any change it follows, whether or not a tree showed it.
   */
  changed() {
    if (!this.#ended) this.#changed();
  }

  /**
   * `indexing`'s index as far as this person may see it now (`allowed`),
   * as Search and query tables read it: what a plugin's `index`, `query`
   * and `relink` read (#1270), which read pages through these alone.
   */
  #shownTo(indexing: Extract<Indexing, { state: 'ready' }>): PageIndex {
    const { index } = indexing;
    const allowed = this.allowed(indexing);
    const shown: Pick<PageIndex, 'list' | 'linksTo' | 'page'> = {
      list: (scope) => index.list(scope).filter(allowed),
      linksTo: (spaceId, pageId) => index.linksTo(spaceId, pageId).filter(allowed),
      page: (spaceId, pageId) => {
        const entry = index.page(spaceId, pageId);
        return entry && allowed(entry) ? entry : undefined;
      },
    };
    return shown as PageIndex;
  }

  /**
   * Read the changes waiting on this phone. The latest read holds, whichever
   * ends last. While they can't be listed, those last read stay, and they
   * are read again, and shown, until that works (#1671). Whether this read
   * is the one that holds now.
   */
  async #readEntries(): Promise<boolean> {
    const read = ++this.#reads;
    const queue = this.#tools().ctx.keptContent?.queue;
    const entries = queue ? await queue.entriesOrFail().catch(() => null) : [];
    if (this.#ended || read < this.#entriesRead) return false;
    if (entries === null) {
      this.#readAgain ??= setTimeout(() => {
        this.#readAgain = undefined;
        void this.#place();
      }, READ_AGAIN_MS);
      return false;
    }
    // Not for a read since that failed, whose changes this one may lack.
    if (read === this.#reads) {
      clearTimeout(this.#readAgain);
      this.#readAgain = undefined;
    }
    this.#entriesRead = read;
    this.#entries = entries;
    return true;
  }

  /**
   * Show the index built with its pages where the changes waiting put them
   * now (`asQueued`, #1312), without building it again.
   */
  async #place() {
    if (!(await this.#readEntries())) return;
    const { indexing } = this.#shown;
    if (this.#ended || indexing?.state !== 'ready') return;
    const index = this.#tools().library.asQueued(indexing.built, this.#entries);
    if (index !== indexing.index) this.#set({ ...this.#shown, indexing: { ...indexing, index } });
  }

  #changed() {
    this.#changes += 1;
    this.#stale = true;
    // The first of a run of changes sets when: later ones don't put it off.
    if (this.#wanted === 0 || this.#timer !== undefined || this.#ended) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.build();
    }, REBUILD_MS);
  }

  /** Build it now, as after it failed; or once more after the build running. */
  readonly build = () => {
    if (this.#ended) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    const stop = new AbortController();
    this.#building = stop;
    this.#stale = false;
    const covers = this.#changes;
    const tools = this.#tools();
    const { ctx: opened, library } = tools;
    // What the server takes away from now on holds against this index (`allowed`),
    // and what's kept after: a listing newer than the build, or a space gone since.
    const builtAt = tick();
    const startedAt = Date.now();
    const keptThen = new Set<string>(opened.keptContent?.spaceIds() ?? []);
    for (const id of keptThen) this.#seen.add(id);
    if (this.#shown.indexing?.state !== 'ready') {
      this.#set({ ...this.#shown, indexing: { state: 'building' } });
    }
    // Online and confirmed, from the server, as the web builds it, taking
    // again what the last build read; otherwise from what the phone keeps,
    // which is every page (ADR 0009), and asks the server nothing.
    const live = tools.connection.get().online && !opened.unconfirmed;
    const from = live || !opened.keptContent ? 'server' : 'kept';
    const last = this.#last ? library.keptPages(this.#last) : null;
    const kept = from === 'server' ? last : null;
    // Each page's links too, which query tables' page links and Linked from
    // read through (`IndexedEntry.links`), as the web's index keeps them.
    const readLinks = library.readWikilinksHere;
    // And its headings' names, which the editor offers after `[[Page#`
    // (#1355): read once the index is shown, and taken from the last index
    // for a version it held, offline too, so a rebuild reads only what changed.
    const readHeadings = library.indexHeadings;
    const named = last;
    let fromKept = from === 'kept';
    void (async () => {
      const built = await library
        .indexSpaces(opened, { from, kept, signal: stop.signal, readLinks, readHeadings, named })
        .catch((error: unknown) => {
          // No answer, though it seemed online: from what's kept, as the web falls back.
          if (from !== 'server' || !opened.keptContent || !noWord(error)) throw error;
          fromKept = true;
          return library.indexSpaces(opened, {
            from: 'kept',
            signal: stop.signal,
            readLinks,
            readHeadings,
            named,
          });
        });
      // The drafts waiting on this phone, at the version they're based on,
      // as the page shows them (ADR 0009, decision 7), as the web's index takes them.
      const drafts = (await opened.keptContent?.queue.drafts().catch(() => null)) ?? [];
      const saved = drafts.filter(
        (draft) => built.page(draft.spaceId, draft.pageId)?.revisionId === draft.basedOn,
      );
      const typed =
        saved.length === 0
          ? built
          : await library.updateIndex(
              opened,
              built,
              { spaces: [], saved },
              { signal: stop.signal, readLinks, readHeadings },
            );
      await this.#readEntries();
      return typed;
    })()
      .then(
        (built) => {
          if (stop.signal.aborted) return;
          this.#last = built;
          this.#covers = covers;
          this.#set({
            ...this.#shown,
            indexing: {
              state: 'ready',
              index: library.asQueued(built, this.#entries),
              built,
              builtAt,
              startedAt,
              keptThen,
              fromKept,
            },
          });
          this.#readHeadings(built);
        },
        (error: unknown) => {
          if (stop.signal.aborted) return;
          this.#stale = true;
          // The server ended the session: signed out, as anywhere in the app.
          if (error instanceof ApiError && error.code === 'unauthenticated') {
            this.#tools().signedOut();
            return;
          }
          this.#set({
            ...this.#shown,
            indexing: {
              state: 'failed',
              why: error instanceof Error ? error.message : String(error),
            },
          });
        },
      )
      .finally(() => {
        // Given up by a reset, which started over without it.
        if (this.#building !== stop) return;
        this.#building = null;
        this.#running = false;
        if (!stop.signal.aborted && this.#again) {
          this.#again = false;
          // Built again now if wanted, or when next wanted.
          this.#stale = true;
          if (this.#wanted > 0) this.build();
        }
        for (const waiting of [...this.#latestWaiting]) waiting();
      });
  };

  /**
   * The headings' names of `index`, now shown, read after its build, a
   * few pages at a time, so that neither Search nor the app waits on the
   * reader's parse of every page (#1355). Said (`named`) once read, if
   * any were; one read for an index shown before is given up.
   */
  #readHeadings(index: PageIndex) {
    this.#naming?.abort();
    const naming = new AbortController();
    this.#naming = naming;
    void index.readHeadings({ signal: naming.signal }).then((read) => {
      if (naming.signal.aborted || this.#ended || read === 0) return;
      this.#set({ ...this.#shown, named: this.#shown.named + 1 });
    });
  }

  /**
   * The page's headings' names in the index shown, read now if they are
   * still to be read, as a link asks for them (#1355): said (`named`) once
   * read, or at once if they were, as by the pass after the build, which
   * says so only once it has read them all. The editor asks only while
   * the index it has lacks them.
   */
  readHeadingsOf(spaceId: SpaceId, pageId: PageId) {
    const indexing = this.#shown.indexing;
    if (indexing?.state !== 'ready') return;
    void indexing.index.readHeadingsOf(spaceId, pageId).then((read) => {
      if (!read || this.#ended || this.#shown.indexing !== indexing) return;
      this.#set({ ...this.#shown, named: this.#shown.named + 1 });
    });
  }

  /**
   * Whether a page the index holds is this person's to see now, as built
   * at `indexing`: what the server took away isn't found, a page refused,
   * or one this person reads now, but at its publication only. As the
   * server answered (`accessOfPage`), and whatever it took away since the
   * index was built (`takenAway`), which holds after what's kept forgets
   * the answer. And the trees as kept now, which the keeper keeps current,
   * where they were listed after the index was built: a page they no
   * longer list, or list at other versions, isn't found from it. A space
   * kept then and gone now finds nothing; one not kept yet, as at first
   * unlock, or listed before the build, leaves the index as built. Read
   * again for each use: what's kept and allowed changes under it.
   */
  allowed(indexing: Extract<Indexing, { state: 'ready' }>): (doc: Indexed) => boolean {
    const { ctx } = this.#tools();
    const trees = new Map<
      string,
      Map<string, { draftHead: string | null; publishedHead: string | null }> | 'gone' | null
    >();
    const newer = (spaceId: string) => {
      if (trees.has(spaceId)) return trees.get(spaceId) ?? null;
      const space = ctx.keptContent?.space(spaceId as SpaceId);
      const found = !space
        ? indexing.keptThen.has(spaceId) || this.#seen.has(spaceId)
          ? ('gone' as const)
          : null
        : Date.parse(space.listedAt) > indexing.startedAt
          ? new Map(space.tree.pages.map((page) => [page.id, page]))
          : null;
      trees.set(spaceId, found);
      return found;
    };
    const inTree = (doc: Indexed) => {
      const tree = newer(doc.spaceId);
      if (tree === null) return true;
      if (tree === 'gone') return false;
      const page = tree.get(doc.pageId);
      if (!page) return false;
      if (doc.unpublished) return page.draftHead === null && page.publishedHead === null;
      // A draft at the draft the tree lists now; a change waiting keeps its base, which is that.
      if (doc.draft) return doc.revisionId === page.draftHead;
      return doc.revisionId === page.publishedHead || doc.revisionId === page.draftHead;
    };
    return (doc) => {
      if (!inTree(doc)) return false;
      const away = takenAway(ctx, doc.pageId);
      if (away && away.at >= indexing.builtAt && (away.refused || doc.draft)) return false;
      const held = accessOfPage(ctx, doc.pageId);
      if (!held) return true;
      if (held.refused) return false;
      return !doc.draft && doc.revisionId === held.publishedHead;
    };
  }

  /**
   * Whom the phone trusts changed, as after declining someone's new key
   * (#1332): nothing built before holds. A build under way is given up, the
   * index shown and the pages the next build would take again (`#last`)
   * go, and it is built afresh now if wanted, otherwise when next wanted,
   * as the web's `refreshAccess` resets its index.
   */
  reset() {
    if (this.#ended) return;
    this.#building?.abort();
    this.#naming?.abort();
    this.#building = null;
    this.#running = false;
    this.#again = false;
    this.#last = null;
    this.#stale = true;
    this.#changes += 1;
    this.#covers = -1;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#set({ ...this.#shown, indexing: null });
    if (this.#wanted > 0) this.build();
  }

  /** Ended with the session: a build running is given up, and nothing changes it after. */
  end() {
    this.#ended = true;
    this.#building?.abort();
    this.#naming?.abort();
    clearTimeout(this.#timer);
    clearTimeout(this.#readAgain);
    for (const stop of this.#stops ?? []) stop();
    this.#listeners.clear();
    for (const waiting of [...this.#latestWaiting]) waiting();
  }
}

/**
 * The session's index as shown (`PhoneIndex`), wanted while the screen is
 * focused and `wanted`: built then if stale, and kept current while it is.
 */
export function usePhoneIndex(index: PhoneIndex, wanted = true): IndexShown {
  useFocusEffect(useCallback(() => (wanted ? index.want() : undefined), [index, wanted]));
  return useSyncExternalStore(index.subscribe, index.get);
}
