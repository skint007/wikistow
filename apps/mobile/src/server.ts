// The round trip a signed-in person makes, against a test server on this
// computer: sign in, open the vault, list the spaces and a tree, read a
// page, and hear the tree change. Nothing here is the app's real sign-in.
import type { Report } from './checks';

/** The test server, which the emulator reaches through `adb reverse`. */
const ORIGIN = 'http://localhost:3000';

const said = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === 'string' ? ` (${code})` : ''}: ${error.message}`;
};

type Named = { metadata: { opened: { kind: string; metadata?: { name: string } } } | null };

/** A space's or folder's name as it opened, or why there is none. */
const nameOf = ({ metadata }: Named): string =>
  metadata === null ? '(unreadable)' : (metadata.opened.metadata?.name ?? '(newer format)');

// A promise and what resolves it. Not `Promise.withResolvers`, which Hermes may lack.
const settled = (): [Promise<void>, () => void] => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return [promise, resolve];
};

// As a browser on the server's own pages sends: its origin, and its cookies.
const send = (url: string, init?: RequestInit): Promise<Response> => {
  const headers = new Headers(init?.headers);
  headers.set('origin', ORIGIN);
  return fetch(url, { ...init, headers, credentials: 'include' });
};

export async function server(report: Report): Promise<void> {
  // No answer at all means no test server, and the round trip is skipped. A
  // server that answers, but not with a seed, is a failure.
  let asked: Response;
  try {
    asked = await fetch(`${ORIGIN}/__seed`);
  } catch (error) {
    report(`server not running, skipped: ${said(error)}`);
    return;
  }
  let seed: { email: string; password: string; passphrase: string };
  try {
    if (!asked.ok) throw new Error(`/__seed answered ${asked.status}`);
    seed = (await asked.json()) as typeof seed;
  } catch (error) {
    report(`server FAILED: ${said(error)}`);
    return;
  }
  try {
    const client = await import('@wikistow/client');
    const signedIn = await send(`${ORIGIN}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: seed.email, password: seed.password }),
    });
    // A cookie from an earlier run would carry the rest, so a refusal stops here.
    if (!signedIn.ok) throw new Error(`Sign-in answered ${signedIn.status}`);
    report(`sign-in answered ${signedIn.status}`);

    const api = client.createApiClient({ baseUrl: ORIGIN, fetch: send });
    const started = Date.now();
    const vault = await client.openVault({
      api,
      crypto: client.inlineVaultCrypto,
      secret: { kind: 'passphrase', passphrase: seed.passphrase },
    });
    const ctx = await client.openSession(api, vault);
    report(`vault and session open in ${Date.now() - started} ms`);

    const spaces = await client.spaceOperations.loadSpaces(ctx);
    report(`spaces: ${spaces.map(nameOf).join(', ')}`);
    const kitchen = spaces.find((space) => nameOf(space) === 'Kitchen');
    if (!kitchen) throw new Error('The seeded space is missing');

    const tree = await client.spaceOperations.loadTree(ctx, kitchen.id);
    report(`folders: ${tree.folders.map(nameOf).join(', ')}`);
    report(`pages: ${tree.pages.map((page) => page.title ?? '?').join(', ')}`);

    const page = tree.pages[0];
    if (!page) throw new Error('The seeded page is missing');
    const { heads } = await client.pageOperations.loadPage(ctx, page.id);
    const head = heads.draftHead ?? heads.publishedHead;
    if (!head) throw new Error('The seeded page has no version');
    const revision = await client.pageOperations.openRevisionOf(
      ctx,
      { spaceId: kitchen.id, pageId: page.id },
      heads.draftHead ? 'draft' : 'published',
      head,
    );
    if (revision.opened.kind !== 'current') throw new Error('The page is in a newer format');
    // As plain text, its own lines and all: what the page's source is.
    report(`page Markdown:\n${revision.opened.payload.markdown}`);

    // The stream, over the app's `fetch`, which since Expo 56 is Expo's own
    // (`expo/fetch`): React Native's is not what the app uses. The server
    // makes a page in the space once the log says "listening", which is said
    // only when the stream has answered. Then the stream is given up, while
    // it is still open, and must end without waiting for its next line.
    const probe = await send(`${ORIGIN}/api/installation`);
    const { fetch: expoFetch } = await import('expo/fetch');
    const which =
      (globalThis.fetch as unknown) === expoFetch ? "Expo's" : "not Expo's own function";
    report(
      `the app's fetch is ${which}, and its body is ${probe.body ? 'a stream' : 'not a stream'}`,
    );
    const within = async <T>(ms: number, promise: Promise<T>): Promise<T | 'late'> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), ms);
      });
      try {
        return await Promise.race([promise, late]);
      } finally {
        clearTimeout(timer);
      }
    };
    const stop = new AbortController();
    const [open, opened] = settled();
    // The first change heard, and the first heard after `second` is armed.
    const [change, changed] = settled();
    const [another, changedAgain] = settled();
    let second = false;
    let requests = 0;
    const watching = client.watchTreeChanges({
      baseUrl: ORIGIN,
      fetch: async (url, init) => {
        requests += 1;
        const response = await send(url, init);
        if (response.ok) opened();
        return response;
      },
      signal: stop.signal,
      onChange: (spaceIds) => {
        if (!spaceIds.includes(kitchen.id)) return;
        changed();
        if (second) changedAgain();
      },
      onMissed: () => report('tree stream opened again'),
    });
    try {
      // On iOS the answer reaches the app only with the stream's first
      // bytes, which may be the blank line the server sends every 15 s.
      const began = Date.now();
      if ((await within(25_000, open)) === 'late') {
        report('tree stream: FAILED, no answer in 25 s');
      } else {
        report(`tree stream answered after ${Date.now() - began} ms`);
        const listening = Date.now();
        report('listening for tree changes');
        // Ten seconds, less than the 15 between the server's blank lines:
        // a change that came only with the next blank line, as a stream
        // held back until more bytes arrive would bring it, is too late.
        const heard = await within(10_000, change);
        report(
          heard === 'late'
            ? 'tree stream: FAILED, nothing heard in 10 s'
            : `tree stream: heard the space change after ${Date.now() - listening} ms`,
        );
        if (heard !== 'late') {
          // And a later line, on the same stream: the first is not the only
          // one that gets through. A second for the first page's own events
          // to pass, then the server is asked for another page.
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          second = true;
          const again = Date.now();
          report('listening for a second tree change');
          const next = await within(10_000, another);
          report(
            next === 'late'
              ? 'tree stream: FAILED, no second change heard in 10 s'
              : `tree stream: heard a second change after ${Date.now() - again} ms`,
          );
        }
      }
    } finally {
      // A stream that had ended would be asked for again a second later.
      // Two seconds on with one request made, it is still the open one.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const stillOpen = requests === 1;
      const gaveUp = Date.now();
      stop.abort();
      // Within a second: a stream that ignored this would end only at the
      // server's next line, up to 15 s away.
      const ended = await within(1_000, watching);
      if (!stillOpen) {
        report(
          `tree stream: FAILED, it was asked for ${requests} times, so it had not stayed open`,
        );
      } else if (ended === 'late') {
        report('tree stream: FAILED, still open 1 s after it was given up');
      } else {
        // What is seen from here: the app stops reading. That the connection
        // itself closes shows only on the server.
        report(`tree stream: the app stopped reading ${Date.now() - gaveUp} ms after giving it up`);
      }
    }
    const again = await client.spaceOperations.loadTree(ctx, kitchen.id);
    report(`pages now: ${again.pages.map((each) => each.title ?? '?').join(', ')}`);
    if (again.pages.length <= tree.pages.length) {
      report('pages FAILED: the tree holds no more pages than before the changes');
    }
  } catch (error) {
    report(`server FAILED: ${said(error)}`);
  }
}
