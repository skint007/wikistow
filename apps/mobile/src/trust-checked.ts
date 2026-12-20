// What a screen shows of text others signed, against whom the phone
// trusts now (#1348). Each such load notes what the phone trusted as it
// began (`TrustStore.narrowed`); once that narrows, as after **Not them?**
// here or a decline another device merged into the contacts record, what
// it showed isn't shown again until a load checks it under the keys
// trusted now: not while that load runs, nor if it fails, whatever the
// failure. Pure but for React Query's client, so Node's tests run it;
// the Page and Version screens use it, and every title the phone shows
// from a version goes by it too (#1463).
import { replaceEqualDeep, type Query, type QueryClient } from '@tanstack/react-query';
import type { TrustStore } from '@wikistow/client';
import type { Tree } from './pages';

/** The session's trust store as it is now: confirming an offline unlock replaces it whole. */
type Trust = () => Pick<TrustStore, 'narrowed'>;

/**
 * Run `load` until it ends with the phone trusting what it did as it
 * began: one overtaken by a narrowing is run again, so what it gives was
 * checked under the keys trusted when it returns. `load` is told what the
 * phone trusted as it began, to note on what it gives (`trustAt`).
 */
export async function checkedNow<T>(
  trust: Trust,
  load: (trustAt: number) => Promise<T>,
): Promise<T> {
  for (;;) {
    const trustAt = trust().narrowed;
    const loaded = await load(trustAt);
    if (trust().narrowed === trustAt) return loaded;
  }
}

/** Whether what was checked at `trustAt` may show while the phone trusts as at `trustNow`. */
export const checkedUnder = (trustAt: number, trustNow: number): boolean => trustAt === trustNow;

/** What a query that names pages gives in place of what it had, with no title a version gave. */
export type Untitled<T> = (data: T) => T;

/** What the phone trusted as each answer that names pages was read (`titled`). */
const checkedAt = new WeakMap<object, number>();

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * A query's options for a list that names pages by the titles their
 * versions gave (#1463): a space's tree, the trash, New comments. Its
 * answer is noted with what the phone trusted as the read began, carried
 * through React Query's structural sharing, so the one in the cache is
 * always the one noted. `untitled` gives it without its titles, which
 * shows in its place once the phone trusts less than it was read under
 * (`recheckOnNarrowing`).
 */
export function titled<T extends object>(
  trust: Trust,
  load: () => Promise<T>,
  untitled: Untitled<T>,
) {
  return {
    queryFn: async (): Promise<T> => {
      const trustAt = trust().narrowed;
      const data = await load();
      checkedAt.set(data, trustAt);
      return data;
    },
    structuralSharing: (before: unknown, data: unknown): unknown => {
      const shared = replaceEqualDeep(before, data);
      const trustAt = isObject(data) ? checkedAt.get(data) : undefined;
      if (isObject(shared) && trustAt !== undefined) checkedAt.set(shared, trustAt);
      return shared;
    },
    meta: { untitled: untitled as Untitled<unknown> },
  };
}

/** What the phone trusted as `data`, an answer of a list that names pages (`titled`), was read. */
export const checkedOf = (data: unknown): number | undefined =>
  isObject(data) ? checkedAt.get(data) : undefined;

/** The Page route's note of what the phone trusted as a list gave its title (`trustAt`), where it says. */
export function titleTrust(list: unknown): { trustAt?: number } {
  const trustAt = checkedOf(list);
  return trustAt === undefined ? {} : { trustAt };
}

/**
 * `read`'s answer, a list that names pages (`titled`), as checked under
 * what the phone trusts now: one read before it narrowed, as a load
 * joined that began before, is read again. For what takes a list's titles
 * into its own, as New comments takes the trees'.
 */
export async function checkedList<T extends object>(
  trust: Trust,
  read: () => Promise<T>,
): Promise<T> {
  for (;;) {
    const data = await read();
    const trustAt = checkedAt.get(data);
    if (trustAt === undefined || trustAt === trust().narrowed) return data;
  }
}

/** The titles a tree's pages have from their versions: none. Its folders, places and access stay. */
export const untitledTree: Untitled<Tree> = (tree) => ({
  ...tree,
  pages: tree.pages.map((page) => ({
    ...page,
    title: null,
    emoji: null,
    icon: null,
    symbol: null,
  })),
});

/**
 * Load the pages on screen again each time whom the phone trusts narrows:
 * every query under `['page']`, the Page and Version screens' included,
 * which the screens don't show till it is checked again. Each list that
 * names pages (`titled`) loses its titles at once, keeping the rest, so a
 * screen and what's typed in it stay, and loads again; an answer read
 * under what the phone trusted before, as one that came in as it
 * narrowed, loses them as it lands. `first` runs before, as Search's index
 * built afresh, whose values pages show in their references and tables.
 * Returns the way to stop.
 */
export function recheckOnNarrowing(
  trust: () => Pick<TrustStore, 'subscribe' | 'narrowed'>,
  queries: QueryClient,
  first: () => void = () => {},
): () => void {
  const cache = queries.getQueryCache();
  const named = (query: Query) => typeof query.meta?.['untitled'] === 'function';
  // Whether it had titles read under what the phone trusted before, which go.
  const untitle = (query: Query): boolean => {
    const untitled = query.meta?.['untitled'] as Untitled<unknown> | undefined;
    const data = query.state.data;
    if (!untitled || !isObject(data)) return false;
    const now = trust().narrowed;
    if (checkedAt.get(data) === now) return false;
    const left = untitled(data);
    if (isObject(left)) checkedAt.set(left, now);
    // In place, its status and error kept: a refusal, or a list not kept
    // offline, still hides what it had (`shownData`).
    query.setState({ data: left });
    return true;
  };
  // One that loses them as it lands, or comes back as a load given up
  // puts back what it began with, is asked again: a first load under way
  // as trust narrowed was joined, not started again, by the reload then.
  const stopLanding = cache.subscribe((event) => {
    if (event.type !== 'updated') return;
    if (untitle(event.query)) {
      void queries.invalidateQueries({ queryKey: event.query.queryKey, exact: true });
    }
  });
  const stopNarrowing = trust().subscribe(() => {
    first();
    for (const query of cache.findAll({ predicate: named })) untitle(query);
    void queries.invalidateQueries({ predicate: named });
    void queries.invalidateQueries({ queryKey: ['page'] });
  });
  return () => {
    stopLanding();
    stopNarrowing();
  };
}

/**
 * `ask`, only while the phone trusts what it did at `trustAt`, as an action
 * began: a question it would ask after a narrowing, as a Delete that read
 * the queue first, would name the page by a title checked before. Not
 * asked, it is no.
 */
export function askedUnder<Args extends unknown[]>(
  trust: Trust,
  trustAt: number,
  ask: (...args: Args) => Promise<boolean>,
): (...args: Args) => Promise<boolean> {
  return (...args) =>
    checkedUnder(trustAt, trust().narrowed) ? ask(...args) : Promise.resolve(false);
}

/**
 * What the phone trusted as the lists that name some pages (`titled`)
 * were read, for what names them after, as a plugin's trash question
 * (#1479): `read` runs a list's load and notes its count; `at` is that
 * count, or null where two lists were read under different ones.
 */
export function titlesRead(trust: Trust) {
  let at: number | null | undefined;
  return {
    read: async <T>(load: () => Promise<T>): Promise<T> => {
      const before = trust().narrowed;
      const data = await load();
      const read = checkedOf(data) ?? before;
      at = at === undefined || at === read ? read : null;
      return data;
    },
    at: (): number | null => at ?? null,
  };
}

/**
 * A signal that aborts as `signal` does, or once whom the phone trusts
 * narrows from `trustAt`, at once if it has or `trustAt` is null: for a
 * question naming pages by titles checked then, which goes unanswered
 * (#1479). `stop` stops listening.
 */
export function givenUpOnNarrowing(
  trust: () => Pick<TrustStore, 'subscribe' | 'narrowed'>,
  trustAt: number | null,
  signal: AbortSignal,
): { signal: AbortSignal; stop: () => void } {
  const gone = new AbortController();
  const stands = () => trustAt !== null && checkedUnder(trustAt, trust().narrowed);
  const abort = () => gone.abort();
  if (signal.aborted || !stands()) {
    abort();
    return { signal: gone.signal, stop: () => {} };
  }
  signal.addEventListener('abort', abort, { once: true });
  // The session's store as it is now: confirming an unlock replaces it,
  // keeping its listeners.
  const unheard = trust().subscribe(() => {
    if (!stands()) abort();
  });
  const stop = () => {
    signal.removeEventListener('abort', abort);
    unheard();
  };
  gone.signal.addEventListener('abort', stop, { once: true });
  return { signal: gone.signal, stop };
}

/**
 * What a line naming a page by a title checked at `named.trustAt` says
 * while the phone trusts as at `trustNow`: `message`, or once that narrowed,
 * `named.untitled`, which names none (#1479).
 */
export const saidUnder = (
  said: { message: string; named?: { trustAt: number; untitled: string } | undefined },
  trustNow: number,
): string =>
  said.named && !checkedUnder(said.named.trustAt, trustNow) ? said.named.untitled : said.message;
