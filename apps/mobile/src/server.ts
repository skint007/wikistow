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

    // The stream, over the engine's own `fetch` and then Expo's: the server
    // makes a page each time the log says "listening".
    const probe = await send(`${ORIGIN}/api/installation`);
    report(`fetch body is ${probe.body ? 'a stream' : 'not a stream'}`);
    const listen = async (label: string, sender: typeof send) => {
      const stop = new AbortController();
      const began = Date.now();
      const heard = new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve('FAILED, nothing heard in 20 s'), 20_000);
        void client.watchTreeChanges({
          baseUrl: ORIGIN,
          fetch: sender,
          signal: stop.signal,
          onChange: (spaceIds) => {
            clearTimeout(timer);
            resolve(`heard a change in ${spaceIds.length} space after ${Date.now() - began} ms`);
          },
          onMissed: () => report(`tree stream (${label}) opened again`),
        });
      });
      report(`listening for tree changes (${label})`);
      report(`tree stream (${label}): ${await heard}`);
      stop.abort();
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
  } catch (error) {
    report(`server FAILED: ${said(error)}`);
  }
}
