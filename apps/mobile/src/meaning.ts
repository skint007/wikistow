// Search by meaning on the phone (#1269, ADR 0016): the web's background
// queue (the client library's `MeaningIndexer`), run for the open session
// while it is on here, following the session's index (`PhoneIndex`), with
// the model in its hidden page (`MeaningHost`) and the vectors kept, sealed,
// beside what the phone keeps for offline use. Stopped, as at a lock, the
// vectors and the page go from memory; turned off, they go from the phone
// too, with the model's files.
import type { QueryClient } from '@tanstack/react-query';
import type {
  MeaningFile,
  MeaningIndexer,
  MeaningSource,
  MeaningStatus,
} from '@wikistow/client/meaning-search';
import { MEANING_MODEL_HASH } from '@wikistow/client/meaning-worker';
import { File, type Directory } from 'expo-file-system';
import { fromServer, ModelFiles } from './meaning-files';
import type { MeaningHost } from './meaning-host';
import { runAfter } from '../modules/wikistow-page';
import { settleBeforeLeaving } from './unsaved';
import type { PagesTools } from './screens/PagesTab';

/**
 * Where an account's vectors are kept: in the `folder` of what it keeps for
 * offline use (`device.ts`), so a sign-out deletes them with it. Sealed for
 * this person and installation (`sealMeaningIndex`), as a browser keeps them
 * beside its search index.
 */
export function meaningIndexFile(folder: Directory): MeaningFile & { drop(): void } {
  const file = new File(folder, 'meaning-index');
  return {
    read: async () => (file.exists ? file.bytes() : null),
    // At once, so nothing a lock or sign-out deletes lands after it.
    write: async (sealed) => {
      if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
      const next = new File(folder, 'meaning-index.next');
      next.writeSync(sealed);
      if (file.exists) file.delete();
      next.moveSync(file);
    },
    drop: () => {
      for (const name of ['meaning-index', 'meaning-index.next']) {
        const each = new File(folder, name);
        if (each.exists) each.delete();
      }
    },
  };
}

/** A moment the app has free, or a second at most. */
const idle = () =>
  new Promise<void>((resolve) => {
    if (typeof requestIdleCallback === 'function')
      requestIdleCallback(() => resolve(), { timeout: 1_000 });
    else setTimeout(resolve, 0);
  });

/**
 * How long a lock or sign-out waits for the vectors to be kept, as the
 * web's (`LOCK_FLUSH_AT_MOST_MS`): some milliseconds for a thousand pages,
 * so this only bounds a write that hangs.
 */
export const LOCK_FLUSH_AT_MOST_MS = 3_000;

/** The keys are still there: a lock zeroes them before the tabs, and this, hear of it. */
const unlocked = (ctx: PagesTools['ctx']) => ctx.identity.signSecretKey.some((byte) => byte !== 0);

/** What search by meaning uses of the account open (`AccountStores`). */
export type MeaningAccount = {
  meaningIndex: MeaningFile & { drop(): void };
  /** This account has it off: the model's files go, if no account here has it on. */
  modelNotNeeded(): void;
};

type Running = { indexer: MeaningIndexer; source: MeaningSource; stop(): void };

/** The client library's search by meaning, loaded once it first runs. */
export type MeaningLibrary = typeof import('@wikistow/client/meaning-search');

/**
 * The session's search by meaning: on (`set`) while the switch is on here
 * and every page is kept, it runs the queue, which Search asks (`source`)
 * and the setting shows the progress of (`status`).
 */
export class PhoneMeaning {
  readonly #tools: () => PagesTools;
  readonly #queries: QueryClient;
  readonly #host: MeaningHost;
  readonly #account: MeaningAccount;
  readonly #listeners = new Set<() => void>();
  #running: Running | null = null;
  /** Each start, so one that finishes after a stop or another start is let go. */
  #starts = 0;
  #on = false;
  #ended = false;
  #library: MeaningLibrary | null = null;

  constructor(
    tools: () => PagesTools,
    queries: QueryClient,
    host: MeaningHost,
    account: MeaningAccount,
  ) {
    this.#account = account;
    this.#tools = tools;
    this.#queries = queries;
    this.#host = host;
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #changed() {
    for (const listener of this.#listeners) listener();
  }

  /** How far the vectors have got, or null while it isn't running. */
  readonly status = (): MeaningStatus | null => this.#running?.indexer.status() ?? null;

  /** What Search finds pages by meaning with, or null while it isn't running. */
  readonly source = (): MeaningSource | null => this.#running?.source ?? null;

  /** The library's search by meaning, once it has run: what Search lists by meaning with. */
  readonly library = (): MeaningLibrary | null => this.#library;

  /** Run the queue, or stop it. */
  set(on: boolean) {
    if (this.#ended || on === this.#on) return;
    this.#on = on;
    if (on) void this.#start();
    else this.#stop();
  }

  async #start() {
    const start = ++this.#starts;
    const [search, client] = await Promise.all([
      import('@wikistow/client/meaning-search'),
      import('@wikistow/client'),
    ]);
    this.#library = search;
    if (start !== this.#starts || this.#ended || !this.#on) return;
    const tools = this.#tools();
    const { ctx, index } = tools;
    const files = new ModelFiles(fromServer(tools.server));
    this.#host.files = () => files;
    const embedder = new search.Embedder({ keep: true, start: this.#host.start });
    const file = this.#account.meaningIndex;
    const indexer = new search.MeaningIndexer({
      embedder,
      file: async () => file,
      seal: (kept) => {
        if (!unlocked(ctx)) throw new Error('The vault locked');
        return client.sealMeaningIndex(ctx, kept, MEANING_MODEL_HASH);
      },
      open: (sealed) => {
        if (!unlocked(ctx)) throw new Error('The vault locked');
        return client.openMeaningIndex(ctx, sealed, MEANING_MODEL_HASH);
      },
      refusing: () => client.refusing(ctx),
      // While the index is built, or a page opens, the queue waits.
      busy: () => index.building() || this.#queries.isFetching({ queryKey: ['page'] }) > 0,
      idle,
    });
    // The index, built while this runs and kept current, as Search keeps it.
    const release = index.want();
    const follow = () => {
      const { indexing } = index.get();
      if (indexing?.state === 'ready') {
        // As built: a page deleted here keeps its vectors until the server has it so.
        indexer.indexChanged(indexing.built, { partial: indexing.fromKept });
      } else if (indexing === null) indexer.indexGone();
    };
    const unfollow = index.subscribe(follow);
    follow();
    const unstatus = indexer.subscribe(() => this.#changed());
    // A save into this phone's queue keeps its base's revision ID with new
    // text: the queue hears of it as the web's hears of a save (`saved`), so
    // the draft waits out its pause rather than being embedded at each save.
    const queue = ctx.keptContent?.queue;
    const queued = new Map<string, string>();
    let first = true;
    const heardQueue = () =>
      void queue
        ?.drafts()
        .then((drafts) => {
          const seen = new Set<string>();
          for (const draft of drafts) {
            const key = `${draft.spaceId}/${draft.pageId}`;
            const text = `${draft.revisionId}\n${draft.payload.title}\n${draft.payload.markdown}`;
            seen.add(key);
            if (queued.get(key) === text) continue;
            queued.set(key, text);
            if (!first) indexer.saved(draft);
          }
          for (const key of queued.keys()) if (!seen.has(key)) queued.delete(key);
          first = false;
        })
        .catch(() => {});
    heardQueue();
    const unqueue = queue?.subscribe(heardQueue) ?? (() => {});
    // What was made since the last write is kept before a lock or sign-out,
    // while the keys still work, as far as there is time, as the web's is.
    const unsettle = settleBeforeLeaving({
      settle: async () => {
        let stop = () => {};
        await Promise.race([
          indexer.flush(),
          // In the background too, as the app is left (#1910).
          new Promise<void>((resolve) => (stop = runAfter(resolve, LOCK_FLUSH_AT_MOST_MS))),
        ]);
        stop();
      },
      unsaved: () => false,
    });
    this.#running = {
      indexer,
      source: search.queueSource(indexer),
      stop: () => {
        unsettle();
        unqueue();
        unstatus();
        unfollow();
        release();
        indexer.stop();
      },
    };
    this.#changed();
  }

  #stop() {
    this.#starts += 1;
    const running = this.#running;
    this.#running = null;
    running?.stop();
    this.#changed();
  }

  /**
   * Turned off, or every page no longer kept: the vectors kept go, and,
   * turned off, the model's files the phone downloaded, as a browser
   * forgets them (ADR 0016, decision 3), unless another account here uses them.
   */
  forget({ model }: { model: boolean }) {
    this.#account.meaningIndex.drop();
    if (model) this.#account.modelNotNeeded();
  }

  /** Ended with the session, as at a lock: stopped, and nothing starts after. */
  end() {
    this.#stop();
    this.#ended = true;
    this.#listeners.clear();
  }
}

/**
 * Delete the model's files, as turning search by meaning off or signing out
 * does. They are the phone's, one copy for every account: only once none here
 * has it on (`device.ts`).
 */
export function forgetMeaningModel() {
  try {
    // Kept by their hashes, wherever they came from.
    new ModelFiles(fromServer('')).forget();
  } catch {
    // Gone already.
  }
}
