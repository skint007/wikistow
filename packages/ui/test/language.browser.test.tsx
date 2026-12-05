import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { i18n } from '../src/i18n';
import { LanguageProvider, useLanguage, type Choice } from '../src/i18n/language.tsx';

// The language provider (#918): the order the account's saves land in, a
// save that fails, and a quick change of mind while a language loads.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
  window.localStorage.removeItem('wikistow.language');
  await i18n.changeLanguage('en');
});

/** What the provider holds, and its `setLanguage`, as the last draw had them. */
let held: ReturnType<typeof useLanguage>;
function Probe() {
  held = useLanguage();
  return null;
}

/** The `/api/me` answer for `name`'s account, whose language is `language`. */
const IDS: Record<string, string> = {
  ada: '00000000-0000-4000-8000-00000000000a',
  bea: '00000000-0000-4000-8000-00000000000b',
};
const account = (name: 'ada' | 'bea', language: string) =>
  ({
    account: {
      id: IDS[name],
      name,
      email: `${name}@example.test`,
      avatar: null,
      role: 'user',
      theme: 'system',
      language,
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
 * Answer each `PUT /api/me/language` by `answer`, recording the languages
 * as they arrive, and `GET /api/me` with the language last saved.
 */
function server(answer: (language: string) => Promise<Response>) {
  const arrived: string[] = [];
  let saved = 'system';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
    if (url.pathname === '/api/me')
      return Response.json({
        ...(account('ada', saved) as object),
        session: { createdAt: new Date().toISOString() },
        identity: null,
      });
    if (url.pathname !== '/api/me/language')
      return Response.json({ error: 'not-found' }, { status: 404 });
    const { language } = JSON.parse(init?.body as string) as { language: string };
    arrived.push(language);
    const response = await answer(language);
    if (response.ok) saved = language;
    return response;
  });
  return arrived;
}

const pick = (choice: Choice) =>
  act(async () => {
    held.setLanguage(choice);
    await Promise.resolve();
  });

it('saves one choice at a time, sending only the latest of those that waited', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  const arrived = server(async (language) => {
    // The first save is slow; were the others sent beside it, one could land after.
    if (language === 'nb') await slow;
    return Response.json({ language });
  });
  const client = await draw();
  await pick('nb');
  await pick('de');
  await pick('fr');
  expect(arrived).toEqual(['nb']);
  release();
  await expect.poll(() => accountLanguage(client)).toBe('fr');
  expect(arrived).toEqual(['nb', 'fr']);
  expect(held.choice).toBe('fr');
  expect(held.unsaved).toBeNull();
});

it('says when a choice couldn’t be saved, keeps it over the account’s, and tries it again', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  let fail = true;
  const arrived = server(async (language) => {
    if (language === 'de') {
      await slow;
      return Response.json({ language });
    }
    return fail
      ? Response.json({ error: 'internal' }, { status: 500 })
      : Response.json({ language });
  });
  const client = await draw();
  await pick('de');
  await pick('fr');
  release();
  await expect.poll(() => held.unsaved).toBe('fr');
  // The account answers with German, which it took: French still shows here.
  await act(async () => {
    client.setQueryData(meQuery.queryKey, account('ada', 'de'));
  });
  expect(held.choice).toBe('fr');
  fail = false;
  await act(async () => {
    held.setLanguage(held.unsaved!);
  });
  await expect.poll(() => accountLanguage(client)).toBe('fr');
  expect(arrived).toEqual(['de', 'fr', 'fr']);
  expect(held.unsaved).toBeNull();
});

it('never sends a choice made for an account once another has signed in', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  const arrived = server(async (language) => {
    if (language === 'nb') await slow;
    return Response.json({ language });
  });
  const client = await draw();
  await pick('nb');
  await pick('de');
  await act(async () => {
    client.setQueryData(meQuery.queryKey, account('bea', 'system'));
  });
  release();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(arrived).toEqual(['nb']);
  expect(accountLanguage(client)).toBe('system');
  // Bea's own language shows, not the choice made for Ada.
  expect(held.choice).toBe('system');
});

it('shows the latest choice when it changes back while another language loads', async () => {
  server(async (language) => Response.json({ language }));
  await draw();
  await pick('ja');
  await pick('en');
  await expect.poll(() => document.documentElement.lang).toBe('en');
  // Japanese has loaded by now, and must not have taken over.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(i18n.language).toBe('en');
  expect(document.documentElement.lang).toBe('en');
});
