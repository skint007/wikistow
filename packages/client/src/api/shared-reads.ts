import type { Fetch } from './client.ts';

/**
 * How long an answer is shared after it came, by default: opening a vault
 * over a slow link asks for the same things for several seconds (#943).
 */
export const SHARE_MS = 5_000;

/** A `fetch`, and one whose reads of the same thing at the same time share one request (`shareReads`). */
export type SharedReads = {
  /** Every request sent, as `send` would; any that isn't a read forgets what is shared. */
  fetch: Fetch;
  /** A GET that takes an answer shared from the same GET at the same time, or asks. */
  shared: Fetch;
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
 * `send`, and beside it `shared`: a GET sent through `shared` while the
 * same one is on its way through it, or within `ms` of its answer, gets
 * that answer instead of a request of its own (#943). Opening a vault asks
 * for the spaces, a space's tree and its owners from several places at
 * once. Only reads that show things go through `shared`; what acts on an
 * answer asks through `fetch`, which always asks the server. Each caller
 * gets a Response of its own, so each reads and parses it itself.
 *
 * An answer is shared only until something may have changed it: any
 * request through either that isn't a read (`reads`), as it is sent and
 * again once it is answered, and `forget`, which the app calls when it
 * hears of a change from elsewhere. A failure, or an answer that isn't a
 * success in JSON, is shared only with those that asked while it was on
 * its way.
 * A request given an abort signal is never shared, so one caller giving
 * up can't fail another.
 *
 * A GET through `fetch` of something shared is shared from then on in
 * place of what was: a shared read never gets an answer asked for before a
 * read from the server that was asked for before it.
 */
export function shareReads(
  send: Fetch,
  {
    reads = (_path, init) => (init.method ?? 'GET') === 'GET',
    ms = SHARE_MS,
    now = () => Date.now(),
  }: {
    /** Whether a request only reads, and so changes nothing a shared answer says. */
    reads?: (path: string, init: RequestInit) => boolean;
    ms?: number;
    now?: () => number;
  } = {},
): SharedReads {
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

  // Sends `url`, its answer the one shared from now on.
  function ask(url: string, init: RequestInit): Entry {
    for (const [key, old] of entries) if (!current(old)) entries.delete(key);
    const made: Entry = { generation, answer: send(url, init).then(read), settledAt: null };
    made.answer.then(
      (answer) => {
        made.settledAt = now();
        if (!kept(answer) && entries.get(url) === made) entries.delete(url);
      },
      () => {
        if (entries.get(url) === made) entries.delete(url);
      },
    );
    entries.set(url, made);
    return made;
  }

  async function fetch(url: string, init: RequestInit): Promise<Response> {
    if (reads(new URL(url, 'http://app').pathname, init)) {
      // A GET of something shared: what the server answers now is newer
      // than what is shared of it, and a shared read asked for after this
      // one must get no older answer, as when the app shows a space's
      // owners while owner work reads them (#943). Given a signal, it
      // can't be shared, so the next shared read asks again.
      if ((init.method ?? 'GET') !== 'GET' || !entries.has(url)) return send(url, init);
      if (init.signal) {
        entries.delete(url);
        return send(url, init);
      }
      return replay(await ask(url, init).answer);
    }
    forget();
    try {
      return await send(url, init);
    } finally {
      forget();
    }
  }

  async function shared(url: string, init: RequestInit): Promise<Response> {
    if ((init.method ?? 'GET') !== 'GET' || init.signal) return fetch(url, init);
    const entry = entries.get(url);
    return replay(await (current(entry) ? entry : ask(url, init)).answer);
  }

  return { fetch, shared, forget };
}

// A success in JSON, as the API answers: not a proxy's page, which the
// next caller may find gone.
const kept = ({ status, headers }: Answer) =>
  status >= 200 &&
  status < 300 &&
  headers.some(([name, value]) => name === 'content-type' && value.includes('application/json'));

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
