import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { i18n } from '../src/i18n';
import { LanguageProvider, useLanguage, type Choice } from '../src/i18n/language.tsx';

// The language provider (#918): the choice made last wins whatever order
// saves and reads arrive in, a save that fails, and a quick change of mind
// while a language loads.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
  window.localStorage.removeItem('wikistow.language');
  window.localStorage.removeItem('wikistow.languageChosenAt');
  await i18n.changeLanguage('en');
});

/** What the provider holds, and its `setLanguage`, as the last draw had them. */
let held: ReturnType<typeof useLanguage>;
function Probe() {
  held = useLanguage();
  return null;
}

/** The `/api/me` answer for `name`'s account, whose language is `language`. */
const IDS = {
  ada: '00000000-0000-4000-8000-00000000000a',
  bea: '00000000-0000-4000-8000-00000000000b',
};
const account = (name: 'ada' | 'bea', language: string, languageChosenAt: string | null = null) =>
  ({
    account: {
      id: IDS[name],
      name,
      email: `${name}@example.test`,
      avatar: null,
      role: 'user',
      theme: 'system',
      language,
      languageChosenAt,
    },
  }) as never;

/** Draw the provider for a signed-in account whose language is `system`. */
async function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(meQuery.queryKey, account('ada', 'system'));
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <Probe />
        </LanguageProvider>
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
  return client;
}

const accountLanguage = (client: QueryClient) =>
  (client.getQueryData(meQuery.queryKey) as { account: { language: string } }).account.language;

/**
 * A server that keeps the choice made last, as the real one does, answering
 * each `PUT /api/me/language` once `hold(language)` settles, and recording
 * the languages as they arrive.
 */
function server(hold: (language: string) => Promise<'ok' | 'fail' | 'lost'> = async () => 'ok') {
  const arrived: string[] = [];
  sentFor.length = 0;
  let saved = { language: 'system', chosenAt: null as string | null };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
    if (url.pathname === '/api/me')
      return Response.json({
        ...(account('ada', saved.language, saved.chosenAt) as object),
        session: { createdAt: new Date().toISOString() },
        identity: null,
      });
    if (url.pathname !== '/api/me/language')
      return Response.json({ error: 'not-found' }, { status: 404 });
    const body = JSON.parse(init?.body as string) as {
      language: string;
      chosenAt: string;
      accountId: string;
    };
    arrived.push(body.language);
    sentFor.push(body.accountId);
    const held = await hold(body.language);
    if (body.accountId !== IDS.ada)
      return Response.json({ error: 'binding-mismatch' }, { status: 400 });
    if (held === 'fail' || held === 'lost') {
      // Lost: the account takes it, but the answer never comes.
      if (held === 'lost' && (saved.chosenAt === null || saved.chosenAt < body.chosenAt))
        saved = { language: body.language, chosenAt: body.chosenAt };
      return Response.json({ error: 'internal' }, { status: 500 });
    }
    if (saved.chosenAt === null || saved.chosenAt < body.chosenAt)
      saved = { language: body.language, chosenAt: body.chosenAt };
    return Response.json(saved);
  });
  return arrived;
}

/** The account each save named, in order. */
const sentFor: string[] = [];

/** A promise and what settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

const pick = (choice: Choice) =>
  act(async () => {
    held.setLanguage(choice);
    await Promise.resolve();
  });

it('keeps the choice made last when an earlier save arrives after it', async () => {
  const norwegian = gate();
  const arrived = server(async (language) => {
    if (language === 'nb') await norwegian.opened;
    return 'ok';
  });
  const client = await draw();
  await pick('nb');
  await pick('de');
  await expect.poll(() => accountLanguage(client)).toBe('de');
  norwegian.open();
  await expect.poll(() => arrived).toEqual(['nb', 'de']);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(accountLanguage(client)).toBe('de');
  expect(held.choice).toBe('de');
});

it('takes the account’s choice only when it was made after this device’s', async () => {
  server();
  const client = await draw();
  await pick('fr');
  const mine = Date.parse(window.localStorage.getItem('wikistow.languageChosenAt')!);
  // An answer read before the choice, or kept for offline, says System.
  await act(async () => {
    client.setQueryData(
      meQuery.queryKey,
      account('ada', 'system', new Date(mine - 1000).toISOString()),
    );
  });
  expect(held.choice).toBe('fr');
  // Another device chose German later.
  await act(async () => {
    client.setQueryData(
      meQuery.queryKey,
      account('ada', 'de', new Date(mine + 1000).toISOString()),
    );
  });
  expect(held.choice).toBe('de');
});

it('says when a choice couldn’t be saved, and tries it again', async () => {
  let fail = true;
  const arrived = server(async () => (fail ? 'fail' : 'ok'));
  const client = await draw();
  await pick('nb');
  await expect.poll(() => held.unsaved).toBe('nb');
  expect(held.choice).toBe('nb');
  expect(accountLanguage(client)).toBe('system');
  fail = false;
  await act(async () => {
    held.setLanguage(held.unsaved!);
  });
  await expect.poll(() => accountLanguage(client)).toBe('nb');
  expect(arrived).toEqual(['nb', 'nb']);
  expect(held.unsaved).toBeNull();
});

it('clears the notice when the account turns out to have taken the choice', async () => {
  server(async () => 'lost');
  const client = await draw();
  await pick('nb');
  await expect.poll(() => held.unsaved).toBe('nb');
  // Read again once back online: the account holds this very choice.
  await act(async () => {
    await client.refetchQueries({ queryKey: meQuery.queryKey });
  });
  await expect.poll(() => held.unsaved).toBeNull();
  expect(held.choice).toBe('nb');
});

it('shows the account that signs in its own choice, not the last account’s', async () => {
  const arrived = server();
  const client = await draw();
  await pick('fr');
  // Bea chose German before Ada chose French, on another device.
  await act(async () => {
    client.setQueryData(
      meQuery.queryKey,
      account('bea', 'de', new Date(Date.now() - 60_000).toISOString()),
    );
  });
  expect(held.choice).toBe('de');
  // A choice Bea makes is sent for Bea.
  await pick('it');
  await expect.poll(() => arrived).toEqual(['fr', 'it']);
  expect(sentFor).toEqual([IDS.ada, IDS.bea]);
});

it('shows an account that never chose a language System, not the last account’s choice', async () => {
  server();
  const client = await draw();
  await pick('fr');
  await act(async () => {
    client.setQueryData(meQuery.queryKey, account('bea', 'system'));
  });
  expect(held.choice).toBe('system');
});

it('sends this device’s choice again when the account signs back in without it', async () => {
  let fail = true;
  const arrived = server(async () => (fail ? 'fail' : 'ok'));
  const client = await draw();
  await pick('fr');
  await expect.poll(() => held.unsaved).toBe('fr');
  // Signed out, then back in as Ada, whose account still says System.
  await act(async () => {
    client.setQueryData(meQuery.queryKey, null as never);
  });
  fail = false;
  await act(async () => {
    client.setQueryData(meQuery.queryKey, account('ada', 'system'));
  });
  await expect.poll(() => accountLanguage(client)).toBe('fr');
  expect(arrived).toEqual(['fr', 'fr']);
  expect(held.choice).toBe('fr');
  await expect.poll(() => held.unsaved).toBeNull();
});

it('shows no notice for a save the account took before its answer failed', async () => {
  const answer = gate();
  server(async () => {
    await answer.opened;
    return 'lost';
  });
  const client = await draw();
  await pick('nb');
  // A read while the answer is on its way finds the account holds it.
  const at = window.localStorage.getItem('wikistow.languageChosenAt');
  await act(async () => {
    client.setQueryData(meQuery.queryKey, account('ada', 'nb', at));
  });
  answer.open();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(held.unsaved).toBeNull();
});

it('shows the latest choice when it changes back while another language loads', async () => {
  server();
  await draw();
  await pick('ja');
  await pick('en');
  await expect.poll(() => document.documentElement.lang).toBe('en');
  // Japanese has loaded by now, and must not have taken over.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(i18n.language).toBe('en');
  expect(document.documentElement.lang).toBe('en');
});
