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
import { Directory, File, Paths } from 'expo-file-system';
import { fromServer, ModelFiles } from './meaning-files';
import type { MeaningHost } from './meaning-host';
import type { PagesTools } from './screens/PagesTab';

/**
 * Where the vectors are kept: in the folder of what the phone keeps for
 * offline use (`device.ts`), so a sign-out, or a sign-in to another
 * account, deletes them with it. Sealed for this person and installation
 * (`sealMeaningIndex`), as a browser keeps them beside its search index.
 */
export function meaningIndexFile(
  folder: Directory = new Directory(Paths.document, 'kept'),
): MeaningFile & { drop(): void } {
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

/** The keys are still there: a lock zeroes them before the tabs, and this, hear of it. */
const unlocked = (ctx: PagesTools['ctx']) => ctx.identity.signSecretKey.some((byte) => byte !== 0);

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
  readonly #listeners = new Set<() => void>();
  #running: Running | null = null;
  /** Each start, so one that finishes after a stop or another start is let go. */
  #starts = 0;
  #on = false;
  #ended = false;
  #library: MeaningLibrary | null = null;

  constructor(tools: () => PagesTools, queries: QueryClient, host: MeaningHost) {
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
    const file = meaningIndexFile();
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
      // While the index is built, or a page opens, the queue waits.
      busy: () =>
        index.get().indexing?.state === 'building' ||
        this.#queries.isFetching({ queryKey: ['page'] }) > 0,
      idle,
    });
    // The index, built while this runs and kept current, as Search keeps it.
    const release = index.want();
    const follow = () => {
      const { indexing } = index.get();
      if (indexing?.state === 'ready') {
        indexer.indexChanged(indexing.index, { partial: indexing.fromKept });
      } else if (indexing === null) indexer.indexGone();
    };
    const unfollow = index.subscribe(follow);
    follow();
    const unstatus = indexer.subscribe(() => this.#changed());
    this.#running = {
      indexer,
      source: search.queueSource(indexer),
      stop: () => {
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
   * forgets them (ADR 0016, decision 3).
   */
  forget({ model }: { model: boolean }) {
    meaningIndexFile().drop();
    if (model) forgetMeaningModel();
  }

  /** Ended with the session, as at a lock: stopped, and nothing starts after. */
  end() {
    this.#stop();
    this.#ended = true;
    this.#listeners.clear();
  }
}

/** Delete the model's files, as turning search by meaning off or signing out does. */
export function forgetMeaningModel() {
  try {
    // Kept by their hashes, wherever they came from.
    new ModelFiles(fromServer('')).forget();
  } catch {
    // Gone already.
  }
}
