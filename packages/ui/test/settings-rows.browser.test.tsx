import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { AvatarSettings } from '../src/account/avatar-settings.tsx';
import { api, meQuery } from '../src/api.ts';
import { askBeforeMoves } from '../src/page/ask-before-moves.ts';
import { ChangeName, ListedToOthers } from '../src/settings/account.tsx';
import { AskBeforeMoves } from '../src/settings/pages.tsx';
import { OneOpen, SettingsCard } from '../src/settings/rows.tsx';
import '../src/styles/app.css';

// Rows of Settings' sections as they draw themselves (#791), moved down from
// the e2e spec (#844): what a row says as it changes, and what its form says.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  askBeforeMoves.set(false);
  vi.restoreAllMocks();
});

/** A 1×1 PNG, as a picture chosen for the avatar. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/** Draw `rows` in a section's card, under a router, with an account that has no picture. */
async function draw(rows: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(meQuery.queryKey, {
    account: { name: 'Ada Lovelace', email: 'ada@example.test', avatar: null, role: 'member' },
  } as never);
  const root = createRootRoute({
    component: () => (
      <OneOpen>
        <SettingsCard>{rows}</SettingsCard>
      </OneOpen>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/' })]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
  await expect.poll(() => container.querySelector('[data-setting]')).not.toBeNull();
  return container;
}

/** What a row's name is described by: the line under it. */
const state = (id: string) => {
  const name = document.querySelector(`[data-setting="${id}"] h3`)!;
  return document.getElementById(name.getAttribute('aria-describedby')!)?.textContent;
};
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent) === name,
  )!;
const field = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

// One at a time, and the focus on its first field, is `settings-shell.browser.test.tsx`'s.
it('opens a form under its row that says what the setting is for', async () => {
  const container = await draw(<ChangeName />);
  await userEvent.click(button('Change name'));
  expect(document.activeElement).toBe(container.querySelector('#new-name'));
  const explanation = [...container.querySelectorAll('p')].find((each) =>
    each.textContent.includes('Nobody else on this server can use the same name.'),
  );
  expect(explanation?.checkVisibility()).toBe(true);
});

it('says who can see a picture about to be saved, in the row itself, until it is dropped', async () => {
  await draw(<AvatarSettings />);
  expect(state('avatar')).toBe('Your initial on a colour');
  const input = field('Avatar image') as HTMLInputElement;
  await userEvent.upload(input, new File([PNG], 'me.png', { type: 'image/png' }));
  await expect.poll(() => state('avatar')).toMatch(/anyone with its link can see it/);
  expect(button('Save avatar').checkVisibility()).toBe(true);
  await userEvent.click(button('Cancel'));
  expect(state('avatar')).toBe('Your initial on a colour');
  expect(button('Save avatar')).toBeUndefined();
});

it('says what a drop does as Ask before moving switches', async () => {
  await draw(<AskBeforeMoves />);
  const ask = document.querySelector<HTMLElement>(
    '[role="switch"][aria-label="Ask before moving"]',
  )!;
  expect(ask.getAttribute('aria-checked')).toBe('false');
  expect(state('ask-before-moving')).toMatch(/moves it at once, with Undo/);
  await userEvent.click(ask);
  expect(ask.getAttribute('aria-checked')).toBe('true');
  expect(state('ask-before-moving')).toMatch(/opens Move to…/);
  await userEvent.click(ask);
  expect(ask.getAttribute('aria-checked')).toBe('false');
});

it('hides someone from the list of people, and says so only once it is saved', async () => {
  const account = { name: 'Ada Lovelace', email: 'ada@example.test', avatar: null, listed: true };
  let refuse = true;
  const sent: unknown[] = [];
  vi.spyOn(api, 'call').mockImplementation((async (
    route: { path: string },
    input?: { body: { listed: boolean } },
  ) => {
    if (route.path !== '/api/me/listed') return { account };
    sent.push(input?.body);
    if (refuse) throw new Error('No answer');
    account.listed = input!.body.listed;
    return input!.body;
  }) as never);
  const container = await draw(<ListedToOthers />);
  const list = document.querySelector<HTMLElement>(
    '[role="switch"][aria-label="Show me in the list of people"]',
  )!;
  expect(list.getAttribute('aria-checked')).toBe('true');
  expect(state('listed')).toMatch(/^Everyone on this server can see/);

  // Refused, it goes back to what the server has, and says why.
  await userEvent.click(list);
  await expect.poll(() => container.querySelector('[role="alert"]')).not.toBeNull();
  expect(list.getAttribute('aria-checked')).toBe('true');

  refuse = false;
  await userEvent.click(list);
  await expect.poll(() => state('listed')).toMatch(/only by typing your full name or email/);
  await expect.poll(() => list.getAttribute('aria-checked')).toBe('false');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(sent).toEqual([{ listed: false }, { listed: false }]);
});
