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
  let seed: { email: string; password: string; passphrase: string };
  try {
    seed = (await (await fetch(`${ORIGIN}/__seed`)).json()) as typeof seed;
  } catch (error) {
    report(`server not running, skipped: ${said(error)}`);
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
    const opened = await client.pageOperations.openRevisionOf(
      ctx,
      { spaceId: kitchen.id, pageId: page.id },
      heads.draftHead ? 'draft' : 'published',
      head,
    );
    if (opened.opened.kind !== 'current') throw new Error('The page is in a newer format');
    report(`page Markdown: ${JSON.stringify(opened.opened.payload.markdown)}`);

    // The stream, over the engine's own `fetch` and then Expo's. The server
    // makes a page in the space each time the log says "listening", which is
    // said only once the stream has answered. Then the stream is given up,
    // and must end without waiting for its next line.
    const probe = await send(`${ORIGIN}/api/installation`);
    report(`fetch body is ${probe.body ? 'a stream' : 'not a stream'}`);
    const within = <T>(ms: number, promise: Promise<T>): Promise<T | 'late'> =>
      Promise.race([
        promise,
        new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), ms)),
      ]);
    const listen = async (label: string, sender: typeof send) => {
      const stop = new AbortController();
      const [open, opened] = settled();
      const [change, changed] = settled();
      const watching = client.watchTreeChanges({
        baseUrl: ORIGIN,
        fetch: async (url, init) => {
          const response = await sender(url, init);
          if (response.ok) opened();
          return response;
        },
        signal: stop.signal,
        onChange: (spaceIds) => {
          if (spaceIds.includes(kitchen.id)) changed();
        },
        onMissed: () => report(`tree stream (${label}) opened again`),
      });
      try {
        // On iOS the answer reaches the app only with the stream's first
        // bytes, which may be the blank line the server sends every 15 s.
        const asked = Date.now();
        if ((await within(25_000, open)) === 'late') {
          report(`tree stream (${label}): FAILED, no answer in 25 s`);
          return;
        }
        report(`tree stream (${label}) answered after ${Date.now() - asked} ms`);
        const began = Date.now();
        report(`listening for tree changes (${label})`);
        const heard = await within(20_000, change);
        report(
          heard === 'late'
            ? `tree stream (${label}): FAILED, nothing heard in 20 s`
            : `tree stream (${label}): heard the space change after ${Date.now() - began} ms`,
        );
      } finally {
        const gaveUp = Date.now();
        stop.abort();
        const ended = await within(5_000, watching);
        report(
          ended === 'late'
            ? `tree stream (${label}): FAILED, still open 5 s after it was given up`
            : `tree stream (${label}) ended ${Date.now() - gaveUp} ms after it was given up`,
        );
      }
    };
    await listen('engine fetch', send);
    const { fetch: expoFetch } = await import('expo/fetch');
    await listen('expo/fetch', (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', ORIGIN);
      return expoFetch(url, {
        ...(init as object),
        headers,
        credentials: 'include',
      }) as unknown as Promise<Response>;
    });
    const again = await client.spaceOperations.loadTree(ctx, kitchen.id);
    report(`pages now: ${again.pages.map((each) => each.title ?? '?').join(', ')}`);
    if (again.pages.length <= tree.pages.length) {
      report('pages FAILED: the tree holds no more pages than before the changes');
    }
  } catch (error) {
    report(`server FAILED: ${said(error)}`);
  }
}
