import type { RouteDef } from '@wikistow/contracts';
import type { Fetch } from './client.ts';

/**
 * How long an answer is shared after it came, by default: opening a vault
 * over a slow link asks for the same things for several seconds (#943).
 */
export const SHARE_MS = 5_000;

/** A `fetch` whose reads of the same thing at the same time share one request (`shareReads`). */
export type SharedReads = {
  fetch: Fetch;
  /** Share nothing asked before now: what changed since must be read afresh. */
  forget: () => void;
};

// One answer, read whole, to hand each caller a Response of its own.
type Answer = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
};
type Entry = { generation: number; answer: Promise<Answer>; settledAt: number | null };

// Statuses a Response can't be made with a body for.
const EMPTY = new Set([101, 204, 205, 304]);

/**
 * `send`, where a GET of one of `routes` asked while the same one is on its
 * way, or within `ms` of its answer, gets that answer instead of a request
 * of its own (#943): opening a vault asks for the spaces, a space's tree
 * and its owners from several places at once. Each caller gets a Response
 * of its own, so each reads and parses it itself.
 *
 * An answer is shared only until something may have changed it: any
 * request that isn't a read (`reads`), as it is sent and again once it is
 * answered, and `forget`, which the app calls when it hears of a change
 * from elsewhere. A failure, or an answer that isn't a success, is shared
 * only with those that asked while it was on its way. A request given an
 * abort signal is never shared, so one caller giving up can't fail another.
 */
export function shareReads(
  send: Fetch,
  {
    routes,
    reads = (_path, init) => (init.method ?? 'GET') === 'GET',
    ms = SHARE_MS,
    now = () => Date.now(),
  }: {
    routes: readonly RouteDef[];
    /** Whether a request only reads, and so changes nothing a shared answer says. */
    reads?: (path: string, init: RequestInit) => boolean;
    ms?: number;
    now?: () => number;
  },
): SharedReads {
  const shared = routes
    .filter((route) => route.method === 'GET')
    .map((route) => pattern(route.path));
  const entries = new Map<string, Entry>();
  let generation = 0;

  const forget = () => {
    generation += 1;
    entries.clear();
  };

  const current = (entry: Entry | undefined): entry is Entry =>
    entry !== undefined &&
    entry.generation === generation &&
    (entry.settledAt === null || now() - entry.settledAt < ms);

  async function fetch(url: string, init: RequestInit): Promise<Response> {
    const path = new URL(url, 'http://app').pathname;
    if (!reads(path, init)) {
      forget();
      try {
        return await send(url, init);
      } finally {
        forget();
      }
    }
    if ((init.method ?? 'GET') !== 'GET' || init.signal || !shared.some((p) => p.test(path))) {
      return send(url, init);
    }
    let entry = entries.get(url);
    if (!current(entry)) {
      for (const [key, old] of entries) if (!current(old)) entries.delete(key);
      const made: Entry = { generation, answer: send(url, init).then(read), settledAt: null };
      made.answer.then(
        (answer) => {
          made.settledAt = now();
          if (!ok(answer.status) && entries.get(url) === made) entries.delete(url);
        },
        () => {
          if (entries.get(url) === made) entries.delete(url);
        },
      );
      entries.set(url, made);
      entry = made;
    }
    return replay(await entry.answer);
  }

  return { fetch, forget };
}

const ok = (status: number) => status >= 200 && status < 300;

// A route's path as a pattern for the paths it serves: each `:param` one segment.
function pattern(path: string): RegExp {
  const escaped = path
    .split(/:[A-Za-z0-9_]+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]+');
  return new RegExp(`^${escaped}$`);
}

async function read(response: Response): Promise<Answer> {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    body: await response.arrayBuffer(),
  };
}

function replay({ status, statusText, headers, body }: Answer): Response {
  return new Response(EMPTY.has(status) ? null : body.slice(0), { status, statusText, headers });
}
