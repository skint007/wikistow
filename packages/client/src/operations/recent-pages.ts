// The pages opened lately on this device, for one session (`kept-recent.ts`,
// #1733): shown at once, and kept sealed for the next. The server and the
// person's other devices are told nothing of them.
import { readRecent, withMoved, withOpened, writeRecent, type RecentPage } from '../kept-recent.ts';
import { keptSealer, type KeptStore } from '../kept-store.ts';
import { CryptoError } from '../errors.ts';
import type { PageId } from '../ids.ts';
import { onSessionClosed, type ClientContext } from './session.ts';

const sessions = new WeakMap<ClientContext['contacts'], SessionRecentPages>();

/**
 * The pages opened lately, for this session: the same object each time. Ask
 * for them with the session itself, not a copy of it. A person's own session only.
 */
export function recentPages(ctx: ClientContext): SessionRecentPages {
  if (ctx.agent) throw new CryptoError('malformed', 'Agents keep no pages opened');
  let recent = sessions.get(ctx.contacts);
  if (!recent) {
    recent = new SessionRecentPages(ctx);
    sessions.set(ctx.contacts, recent);
  }
  return recent;
}

type Change = (pages: readonly RecentPage[]) => readonly RecentPage[];

export class SessionRecentPages {
  // Null on a device that keeps nothing: they last as long as the session.
  readonly #store: Pick<KeptStore, 'queue' | 'queueExclusive'> | null;
  readonly #sealer: ReturnType<typeof keptSealer>;
  // As last read or written, and the changes on their way there.
  #kept: readonly RecentPage[] = [];
  #changes: readonly Change[] = [];
  #now: readonly RecentPage[] = [];
  #closed = false;
  #ready: boolean;
  readonly #listeners = new Set<() => void>();
  readonly #keptListeners = new Set<() => void>();

  constructor(ctx: ClientContext) {
    this.#store = ctx.keptContent?.store ?? null;
    this.#sealer = keptSealer(ctx);
    this.#ready = this.#store === null;
    onSessionClosed(ctx, () => {
      this.#closed = true;
      this.#listeners.clear();
      this.#keptListeners.clear();
    });
    void this.heard();
  }

  /** The pages opened, the latest first. The same array until something changes. */
  get(): readonly RecentPage[] {
    return this.#now;
  }

  /** Whether what this device kept was read, or tried: until then, no pages may only mean not yet. */
  get ready(): boolean {
    return this.#ready;
  }

  /** Call `listener` each time `get` or `ready` answers something else; returns the way to stop. */
  subscribe(listener: () => void): () => void {
    const own = () => listener();
    this.#listeners.add(own);
    return () => void this.#listeners.delete(own);
  }

  /** Hear when this session changed what is kept, for its other tabs to be told, which call `heard`. */
  onKept(listener: () => void): () => void {
    const own = () => listener();
    this.#keptListeners.add(own);
    return () => void this.#keptListeners.delete(own);
  }

  /** Another tab changed them: read them again. Those shown stay if they can't be read for now. */
  async heard(): Promise<void> {
    const store = this.#store;
    if (!store || this.#closed) return;
    await store
      .queueExclusive(async () => {
        const kept = await readRecent(store, this.#sealer);
        if (!this.#closed) this.#kept = kept;
      })
      .catch(() => {});
    const first = !this.#ready;
    this.#ready = true;
    this.#tell(first);
  }

  /** `page` was opened: it is the latest. */
  opened(page: RecentPage): Promise<void> {
    return this.#change((pages) => withOpened(pages, page));
  }

  /** `pageId` moved to another space, where it is `to` (`movedTo`), which takes its place. */
  moved(pageId: PageId, to: RecentPage): Promise<void> {
    return this.#change((pages) => withMoved(pages, pageId, to));
  }

  /** Forget them all. Fails if they couldn't be deleted: they are back once the list is next read. */
  async clear(): Promise<void> {
    await this.#change(() => [], { strict: true });
  }

  // Shown at once, then kept on top of what other tabs kept. One that can't
  // be kept still shows for this session.
  async #change(change: Change, { strict = false } = {}): Promise<void> {
    if (this.#closed) return;
    this.#changes = [...this.#changes, change];
    this.#tell();
    const store = this.#store;
    let failed: unknown = null;
    let kept = false;
    if (store) {
      try {
        kept = await store.queueExclusive(async () => {
          // Nothing to read first for one that leaves none.
          const before = strict ? null : await readRecent(store, this.#sealer);
          const after = change(before ?? []);
          if (this.#closed || after === before) return false;
          await writeRecent(store, this.#sealer, after);
          this.#kept = after;
          return true;
        });
      } catch (error) {
        failed = error;
      }
    }
    if (!kept) this.#kept = change(this.#kept);
    this.#changes = this.#changes.filter((other) => other !== change);
    this.#tell();
    if (kept) for (const listener of [...this.#keptListeners]) listener();
    if (strict && failed) throw failed;
  }

  #tell(always = false): void {
    if (this.#closed) return;
    const now = this.#changes.reduce((pages, change) => change(pages), this.#kept);
    const same = JSON.stringify(now) === JSON.stringify(this.#now);
    if (same && !always) return;
    if (!same) this.#now = now;
    for (const listener of [...this.#listeners]) listener();
  }
}
