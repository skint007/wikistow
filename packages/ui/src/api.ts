import type { MeAnswer, UnlockedVault } from '@wikistow/client';
import { ApiError, createApiClient } from '@wikistow/client/api';
import {
  accountRoutes,
  ANSWER_WAIT_HEADER,
  ApiErrorBody,
  contactsRoutes,
  pageRoutes,
  peopleRoutes,
  systemRoutes,
  vaultRoutes,
} from '@wikistow/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { sessionTurn } from './auth/session-turn';
import { fetchWithin, sendWatched, type Wait } from './data/answer-deadline';
import { connection, noAnswer } from './data/connection';
import { fileCame, followFiles, unfollowFiles } from './data/files-coming';
import { changeKeptMe, keptMe, meKeeper } from './data/kept-store';
import { overHttp2 } from './data/over-http2';
import { desktop } from './desktop';
import { signedInAs } from './vault/account-switch';
import { unlocksKept, vaultStore } from './vault/store';

// How long a read waits for the answer's headers, and then for each part of
// its body, before it counts as no answer (ADR 0009, decision 4): a home
// server that's down often drops packets, and the system then waits a minute
// or more, and one that sent its headers can stall too. A large answer on a
// slow link takes as long as it needs while its parts keep coming. The reads
// before the vault opens, and the probe, wait less. Writes, and downloads of
// attachments, keep no deadline here, but for those below. Over HTTP/1.1 a
// read waits on while files come (`heldBack`).
const READ_MS = 10_000;
// A file of the keeper's or of the queue's (`turnApi`) holds the tab's turn at
// keeping pages or at sending changes, so one that stops moving is given up
// (#1700), however long it takes while it moves. An upload waits longer: its
// last bytes may still be in the system's buffers, or a proxy's, which tells
// the browser nothing. So does any other change the queue sends (#1747), whose
// answer is all that tells of it: the largest, a page of `MAX_PAYLOAD_BYTES`,
// is sent well within this at a few KB a second.
const DOWNLOAD_MS = 60_000;
const WRITE_MS = 5 * 60_000;
const BEFORE_VAULT_MS = 5_000;
const BEFORE_VAULT = new Set<string>([
  accountRoutes.me.path,
  accountRoutes.inspectInvitation.path,
  vaultRoutes.getVault.path,
  systemRoutes.installation.path,
  contactsRoutes.getContacts.path,
]);
// The keys check before an unlock (section 4.6), by prefix: its path names the person.
const BEFORE_VAULT_PREFIX = '/api/identities/';
const BLOBS = pageRoutes.BLOB_DOWNLOAD_PATH.replace(':hash', '');
// Reads a person asks for as they act, sent as POST so that what they carry
// (an invitation's token, an email) stays out of the address: they wait as
// reads do, but while offline ask the server first, as a write does.
const ASKED_READS = new Set<string>([
  accountRoutes.inspectInvitation.path,
  peopleRoutes.lookupPerson.path,
]);
// Reads sent as POST: the batch reads, for the many versions they ask for,
// and the ones above.
const POST_READS = new Set<string>([
  pageRoutes.fetchRevisions.path,
  pageRoutes.trashRevisions.path,
  ...ASKED_READS,
]);

/** Whether a request only reads: a GET, or one of the reads sent as POST. */
const reads = (path: string, init: RequestInit) =>
  (init.method ?? 'GET') === 'GET' || POST_READS.has(path);

// Writes waiting for their answer, which going offline gives up, as lost answers.
const writes = new Set<AbortController>();
connection.subscribe(() => {
  if (connection.get().online) return;
  for (const write of writes) write.abort();
  writes.clear();
});

// The files and changes of `turnApi` on their way, given up as the vault locks,
// or another session takes the open one's place, as when the person's keys are
// replaced.
let turns = new AbortController();
let session: unknown = null;
vaultStore.subscribe(() => {
  const vault = vaultStore.get();
  const before = session;
  session = vault.status === 'unlocked' ? vault.ctx : null;
  if (session !== null && session === before) return;
  turns.abort(new DOMException('The vault locked', 'AbortError'));
  turns = new AbortController();
});

// Reads waiting for their headers, each starting its wait again as a part of
// a file comes: over HTTP/1.1 a browser has six connections to a server, and
// a page's images may hold them all, but it doesn't say that it holds a read
// back meanwhile (#1750). Files that come say the server answers, and once
// they stop, a read waits no longer than ever.
const heldBack = new Set<() => void>();
const waitAgain = () => {
  for (const again of heldBack) again();
};
// The browser's other tabs take of the same six (#1849). One that went
// offline comes back as another's file does, since its own checks of the
// server may be held back too.
vaultStore.subscribe(() => {
  if (vaultStore.get().status !== 'unlocked') return unfollowFiles();
  followFiles(() => {
    connection.heard();
    waitAgain();
  });
});
const besideFiles: NonNullable<Wait['send']> = (url, init, moved) => {
  heldBack.add(moved);
  return fetch(url, init).finally(() => heldBack.delete(moved));
};

/**
 * Whether the browser may hold a read back until a file ends: not over HTTP/2,
 * nor in the desktop app, whose main process sends each at once, and gives a
 * read up a moment after its wait. Only while the vault is open, as an unlock
 * goes on from what's kept rather than wait for the files of the page left
 * open before, and online, as whoever asks for a check of the server waits for
 * that alone.
 */
const holdsBack = () =>
  !desktop && vaultStore.get().status === 'unlocked' && connection.get().online && !overHttp2();

/**
 * `fetch`, giving up on a read with no answer in time, and on a write once
 * offline. `told` hears whether the server answered (`fetchWithin`). With
 * `turn`, it gives up a file that stops moving, a write not answered in a long
 * while, and either once the vault locks, too.
 */
async function withDeadline(
  url: string,
  init: RequestInit,
  told: Pick<Wait, 'gone' | 'answered' | 'progressed'> = {},
  turn = false,
): Promise<Response> {
  const path = new URL(url, 'http://app').pathname;
  const reading = reads(path, init);
  // Bytes, as only a file's upload sends (`ApiClient.upload`).
  const uploading = turn && init.body instanceof Uint8Array;
  const blob = path.startsWith(BLOBS);
  // What holds the turn for as long as it takes: a file, or a change sent.
  const holding = turn && (blob || !reading);
  // The desktop app takes an upload whole and sends it on itself, so its page
  // can't tell whether one moves.
  const watching = uploading && !desktop;
  const ms = !reading
    ? turn && (watching || !uploading)
      ? WRITE_MS
      : null
    : BEFORE_VAULT.has(path) || path.startsWith(BEFORE_VAULT_PREFIX)
      ? BEFORE_VAULT_MS
      : blob
        ? holding
          ? DOWNLOAD_MS
          : null
        : READ_MS;
  // The desktop app sends the request on itself, and isn't told when a page
  // gives one up: this says how long the page waits.
  let sent = init;
  if (holding) {
    const { signal } = turns;
    sent = { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal };
  }
  if (reading && ms !== null) {
    const headers = new Headers(init.headers);
    headers.set(ANSWER_WAIT_HEADER, `${ms}`);
    sent = { ...sent, headers };
  }
  const stop = new AbortController();
  // A write is given up offline until all of its answer came, body too.
  if (!reading) writes.add(stop);
  let ok = false;
  const response = await fetchWithin(url, sent, {
    ms,
    stop,
    // Other requests may well be answered: one of these alone doesn't take the app offline.
    quiet: holding,
    ...(watching && { send: sendWatched }),
    ...(reading && !blob && holdsBack() && { send: besideFiles }),
    ...told,
    progressed: () => {
      told.progressed?.();
      if (!blob) return;
      waitAgain();
      // A proxy's error page isn't a file.
      if (ok) fileCame();
    },
    settled: () => writes.delete(stop),
  });
  // Before any part of its body is read.
  ok = response.ok;
  return response;
}

/**
 * `withDeadline`, telling `connection` whether the server answered. While
 * offline no read is sent: reads come from what's kept, without trying the
 * server for each, and the probe finds out when it is back. A write, which
 * the person just asked for (Try again on a save, say), asks the server
 * first, so one that answers again after a moment's outage takes it; so
 * do the reads a person asks for as they act.
 */
async function connected(url: string, init: RequestInit, turn = false): Promise<Response> {
  const path = new URL(url, 'http://app').pathname;
  if (!connection.get().online && (!reads(path, init) || ASKED_READS.has(path))) {
    // Its caller may give it up meanwhile, as a restore's deadline does (#975).
    await givenUpOr(connection.check(), init.signal);
  }
  if (init.signal?.aborted) throw new TypeError('Given up');
  if (!connection.get().online) throw new TypeError('Offline');
  // A 5xx that isn't WikiStow's JSON is a proxy's: the server behind it is
  // down, as its headers say, whatever becomes of its body.
  const proxy = (answer: Response) =>
    answer.status >= 500 &&
    !(answer.headers.get('content-type')?.includes('application/json') ?? false);
  // How often the app had come back online when this one's last part came
  // (its headers, or a part of its body), if any did; and whether it is a
  // proxy's error.
  let before: number | null = null;
  let proxied = false;
  const told: Parameters<typeof withDeadline>[2] = {
    // Offline once the server doesn't answer, but never for a request its
    // caller gave up, as a query does when the page changes: that says
    // nothing of the server, and going offline would give up the writes on
    // their way. Nor for a body that fails after the app went offline and
    // came back since its last part came: the server answers again, and
    // that body's silence is from before. A proxy's error counted already,
    // at its headers.
    gone: () => {
      if (proxied) return;
      if (before === null || connection.returns() === before) connection.lost();
    },
    // Heard only once the whole answer came: one that stalls after its
    // headers mustn't bring the app back online meanwhile.
    answered: (answer) => {
      if (!proxy(answer)) connection.heard();
    },
    progressed: () => {
      before = connection.returns();
    },
  };
  const response = await withDeadline(url, init, told, turn);
  before = connection.returns();
  proxied = proxy(response);
  if (proxied) connection.lost();
  return response;
}

/** `waiting`, or no longer once `signal` aborts. */
function givenUpOr(waiting: Promise<void>, signal: AbortSignal | null | undefined): Promise<void> {
  if (!signal) return waiting;
  if (signal.aborted) return Promise.resolve();
  let given: () => void = () => {};
  const givenUp = new Promise<void>((resolve) => {
    given = resolve;
    signal.addEventListener('abort', given, { once: true });
  });
  return Promise.race([waiting, givenUp]).finally(() => signal.removeEventListener('abort', given));
}

/**
 * `send`, but a read of who is signed in goes in the session turn
 * (`session-turn.ts`), whichever client sends it, until its headers and
 * cookie have come, as it renews the session (#1182). It waits for the turn
 * no longer than it would for an answer: past that, it counts as none, and
 * the app goes on from what's kept, as with no answer.
 */
function inMeTurn(send: (url: string, init: RequestInit) => Promise<Response>) {
  return (url: string, init: RequestInit): Promise<Response> => {
    const path = new URL(url, 'http://app').pathname;
    if (path !== accountRoutes.me.path || (init.method ?? 'GET') !== 'GET') return send(url, init);
    const late = AbortSignal.timeout(BEFORE_VAULT_MS);
    const waiting = init.signal ? AbortSignal.any([init.signal, late]) : late;
    let turned = false;
    const inTurn = () => {
      turned = true;
      return send(url, init);
    };
    return sessionTurn(inTurn, waiting).catch((error: unknown) => {
      if (!turned && late.aborted) throw new TypeError('No turn in time');
      throw error;
    });
  };
}

/** The typed API client. The browser sends the session cookie itself. */
export const api = createApiClient({ fetch: inMeTurn(connected) });

/**
 * The same, for work that holds a turn the browser's other tabs wait for, as
 * the keeper and the queue's sending do: a file that stops moving is given
 * up, and so is a change never answered (#1747), and any of either as the vault
 * locks (#1700). A change given up may have landed: the queue takes it for one
 * whose answer was lost, and sends it again under the IDs it recorded. Not for
 * what a person asked for, which goes on as long as it takes, and may be held
 * back a while, as a page's many images are by a browser with six connections
 * to a server.
 */
export const turnApi = createApiClient({
  fetch: inMeTurn((url, init) => connected(url, init, true)),
});

/**
 * The same for reading alone, for a session on keys this device replaced
 * (`onReplacedKeys`): a write is refused as if no answer came.
 */
export const readingApi = createApiClient({
  fetch: inMeTurn((url, init) =>
    ['GET', 'HEAD'].includes(init.method ?? 'GET')
      ? connected(url, init)
      : Promise.reject(new TypeError('These keys were replaced')),
  ),
});

/**
 * The same, but telling `connection` nothing, for reads whose failure says
 * nothing of the server as a whole, as the keys check before an unlock:
 * its timing out mustn't send the unlock that follows to what's kept.
 */
export const quietApi = createApiClient({ fetch: inMeTurn(withDeadline) });

// Offline, the app asks the installation's public facts to learn when the server is back.
const probing = createApiClient({ fetch: withDeadline });
connection.setProbe(() =>
  probing.call(systemRoutes.installation).then(
    () => true,
    (error: unknown) => !noAnswer(error),
  ),
);

/**
 * Why a request to the server failed, when it's the server's doing (#257):
 * no answer at all, an answer that isn't WikiStow's (a proxy's 404 for a
 * server that moved, or a page that isn't the API's JSON), or a server
 * failing for now (5xx). Null for anything else.
 */
export type ServerTrouble = 'unreachable' | 'not-wikistow' | 'failing';

export function serverTrouble(error: unknown): ServerTrouble | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'network') return 'unreachable';
  if (error.status >= 500) return 'failing';
  // A proxy's 404 page is unreadable too; WikiStow's own 404 names a code.
  if (error.code === 'unreadable-response') return 'not-wikistow';
  return null;
}

// How many times who is signed in was asked. An answer to any but the last is
// from before what asked again, such as someone else signing in (#1709).
let asked = 0;

/**
 * The signed-in account, or null when there is no usable session (signed
 * out, suspended, or email unverified). With no answer from the server, the
 * answer this device kept, so the app goes on offline (ADR 0009, decision
 * 5). Any other failure, or no answer and none kept, throws, which `/_app`
 * shows as `SessionError`. Read in the session turn (`inMeTurn`), as it
 * renews the session: so it goes with the newest cookie, never the one a
 * request replacing the session is ending (#1143, #1182). Someone else's
 * than the last locks the vault before anything takes it (`signedInAs`).
 */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async (): Promise<MeAnswer | null> => {
    // Before the read, so a sign-out while it's under way refuses its answer
    // (#929, #951).
    const asking = ++asked;
    const last = () => asking === asked;
    const [keep, forgetUnlocks] = await Promise.all([meKeeper(), unlocksKept()]);
    try {
      const me = await api.call(accountRoutes.me);
      if (!last()) return me;
      signedInAs(me.account.id);
      return await keep(me);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        // The session ended while nobody was here (revoked from another
        // device, say): the kept unlock goes with it.
        if (last()) await Promise.all([keep(null), forgetUnlocks()]);
        return null;
      }
      const kept = noAnswer(error) ? await keptMe() : null;
      if (!kept) throw error;
      if (last()) signedInAs(kept.account.id);
      return kept;
    }
  },
  staleTime: 30_000,
});

/**
 * Note at once that `accountId`'s vault is registered, whatever happens
 * next: in the app's last answer of who is signed in, and in the one kept
 * for going on offline. The app would lead back to setup otherwise, and a
 * second vault never registers, so its recovery key would open nothing
 * (#1686, #1710). A check under way is from before, so it is given up.
 * Another account's answers stay as they are.
 */
export async function noteVaultMade(
  queryClient: QueryClient,
  { accountId, identity }: Pick<UnlockedVault, 'accountId' | 'identity'>,
): Promise<void> {
  const noted = (me: MeAnswer): MeAnswer =>
    me.account.id === accountId && !me.identity ? { ...me, identity: identity.public } : me;
  asked += 1;
  await queryClient.cancelQueries({ queryKey: meQuery.queryKey });
  queryClient.setQueryData(meQuery.queryKey, (me) => me && noted(me));
  await changeKeptMe(accountId, noted);
}

/**
 * After a sign-in here, before anything asks who that was: it may be someone
 * else than the last, whose vault is still open where the page was never
 * loaded again. That locks, and neither the last answer nor the one kept
 * stands in for the server's if it can't be read now (#1709). The same
 * person's vault opens again by the unlock their tab keeps.
 */
export async function signedInHere(queryClient: QueryClient): Promise<void> {
  asked += 1;
  vaultStore.lock({ forget: false });
  await (
    await meKeeper()
  )(null);
  await queryClient.resetQueries({ queryKey: meQuery.queryKey });
}

/**
 * `fetch` for a change stream (`watchTreeChanges`, `watchCommentChanges`).
 * A stream WikiStow refuses for want of a session, as when another device
 * revoked this one's and the server ended the stream (#1029), or for a
 * suspended account, re-checks who is signed in, as a refused query does
 * (`createAppRouter`), which sends this tab back to sign-in. A refusal
 * that isn't WikiStow's, as a proxy's 401 page, leaves the session be.
 */
export function streamFetch(queryClient: QueryClient) {
  return async (url: string, init: RequestInit) => {
    const response = await globalThis.fetch(url, init);
    const ended = SESSION_ENDED.get(response.status);
    if (ended !== undefined && (await refusalCode(response)) === ended) {
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    }
    return response;
  };
}

// The refusals that say the session is over, by the status WikiStow sends each with.
const SESSION_ENDED = new Map<number, string>([
  [401, 'unauthenticated'],
  [403, 'account-suspended'],
]);

// WikiStow's error code in a refusal, read from a copy so the caller still
// has the body; null for an answer that isn't WikiStow's: not JSON, as a
// proxy's page, larger than a refusal is, or not all there within
// `REFUSAL_READ_MS`. A copy given up is cancelled, so the caller's cancel
// ends the request.
async function refusalCode(response: Response): Promise<string | null> {
  if (!response.headers.get('content-type')?.includes('json')) return null;
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(resolve, REFUSAL_READ_MS, LATE);
  });
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), late]);
      if (part !== LATE && part.done) break;
      if (part !== LATE) {
        bytes += part.value.byteLength;
        parts.push(part.value);
      }
      if (part === LATE || bytes > REFUSAL_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
    }
    const text = new TextDecoder().decode(await new Blob(parts as BlobPart[]).arrayBuffer());
    const body = ApiErrorBody.safeParse(JSON.parse(text));
    return body.success ? body.data.error.code : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// WikiStow's refusals are a few hundred bytes, sent at once.
const REFUSAL_READ_MS = 5_000;
const REFUSAL_BYTES = 64 * 1024;
const LATE = Symbol('late');

/** Public facts about the installation, such as whether anyone may register. */
export const installationQuery = queryOptions({
  queryKey: ['installation'],
  queryFn: () => api.call(systemRoutes.installation),
});
