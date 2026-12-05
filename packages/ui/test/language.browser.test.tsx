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

/** Draw the provider for a signed-in account whose language is `system`. */
async function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(meQuery.queryKey, {
    account: {
      name: 'Ada',
      email: 'ada@example.test',
      avatar: null,
      role: 'user',
      language: 'system',
    },
  } as never);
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

/** Answer each `PUT /api/me/language` by `answer`, recording the languages as they arrive. */
function server(answer: (language: string) => Promise<Response>) {
  const arrived: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
    if (url.pathname !== '/api/me/language')
      return Response.json({ error: 'not-found' }, { status: 404 });
    const { language } = JSON.parse(init?.body as string) as { language: string };
    arrived.push(language);
    return answer(language);
  });
  return arrived;
}

const pick = (choice: Choice) =>
  act(async () => {
    held.setLanguage(choice);
    await Promise.resolve();
  });

it('saves quick changes one at a time, so the last choice is the account’s', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  const arrived = server(async (language) => {
    // The first save is slow; were the second sent beside it, it would land first.
    if (language === 'nb') await slow;
    return Response.json({ language });
  });
  const client = await draw();
  await pick('nb');
  await pick('de');
  expect(arrived).toEqual(['nb']);
  release();
  await expect.poll(() => arrived).toEqual(['nb', 'de']);
  await expect.poll(() => accountLanguage(client)).toBe('de');
  expect(held.choice).toBe('de');
  expect(held.unsaved).toBe(false);
});

it('says when a choice couldn’t be saved, until a later save is', async () => {
  let fail = true;
  server(async (language) =>
    fail ? Response.json({ error: 'internal' }, { status: 500 }) : Response.json({ language }),
  );
  const client = await draw();
  await pick('nb');
  await expect.poll(() => held.unsaved).toBe(true);
  expect(held.choice).toBe('nb');
  expect(accountLanguage(client)).toBe('system');
  fail = false;
  await pick('nb');
  await expect.poll(() => held.unsaved).toBe(false);
  await expect.poll(() => accountLanguage(client)).toBe('nb');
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
