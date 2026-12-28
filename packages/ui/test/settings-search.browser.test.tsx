import type { ClientContext } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from '@tanstack/react-router';
import { act, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { installationQuery } from '../src/api.ts';
import { PluginsContext } from '../src/plugins/runtime.ts';
import { FormRow, OneOpen, SettingRow, SettingsCard } from '../src/settings/rows.tsx';
import { isSectionList, sectionAt, type SettingId } from '../src/settings/sections.ts';
import { SettingsNav } from '../src/settings/settings-nav.tsx';
import '../src/styles/app.css';
import { openVault } from './page-view.ts';
import { testRuntime } from './plugin-runtime.ts';

// Settings' search (#792): typing in the sidebar's box lists the settings
// it finds in place of the sections, and a result opens its section with
// the row in view, marked for a moment.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
});

const ctx = {
  contacts: { book: { payloads: { private: { extensions: {} } } } },
  trust: { byOwnOnly: false },
} as unknown as ClientContext;
let opened = false;

/** Draws the late row, once its section is on the page. */
let arrive: (() => void) | null = null;

/** A row that asks the server first, as AI provider does: there only once the test says so. */
function Late({ children }: { children: ReactNode }) {
  const [there, setThere] = useState(false);
  useEffect(() => {
    arrive = () => setThere(true);
    return () => {
      arrive = null;
    };
  }, []);
  return there ? children : null;
}
/** The AI section is open, with its row still to come. */
const waitingForRow = async (router: { state: { location: { pathname: string } } }) => {
  await expect.poll(() => router.state.location.pathname).toBe('/settings/ai');
  await expect.poll(() => arrive).not.toBeNull();
  expect(row('ai-provider')).toBeNull();
};

/** Each section's rows, as far as these tests go into them. */
const ROWS: Record<string, ReactNode> = {
  'sign-in': (
    <>
      <FormRow id="password" state="Changing it signs you out everywhere else">
        <input aria-label="Current password" />
      </FormRow>
      <SettingRow id="passkeys" state="None yet" action={<button>Add a passkey</button>} />
    </>
  ),
  vault: (
    <>
      <SettingRow id="lock-when-idle" state="Locks your vault" />
      <SettingRow
        id="remember-unlock"
        state="Skips the passphrase on later visits"
        action={<button role="switch" aria-checked="false" aria-label="Remember unlock" />}
      />
    </>
  ),
  ai: (
    <Late>
      <SettingRow id="ai-provider" state="None set up" />
    </Late>
  ),
};

/**
 * Settings as its layout draws it: the sidebar, and beside it a pane that
 * scrolls, with the section's rows far enough down to need scrolling to.
 * With `phone`, a section shows alone, as on a phone, and the sidebar goes.
 */
function Shell({ phone = false }: { phone?: boolean }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const alone = phone && !isSectionList(pathname);
  const section = sectionAt(pathname);
  return (
    <OneOpen>
      <div style={{ display: 'grid', gridTemplateColumns: '244px 1fr', height: 420 }}>
        {!alone && <SettingsNav current={section} />}
        <div data-settings-pane tabIndex={-1} style={{ overflowY: 'auto', height: 420 }}>
          <div style={{ height: 900 }}>{section}</div>
          <SettingsCard>{section && ROWS[section]}</SettingsCard>
          <div style={{ height: 900 }} />
        </div>
      </div>
    </OneOpen>
  );
}

/** Draw Settings at `at`, under the router as the app sets it up: each page's pane starts at its top. */
async function draw({ at = '/settings/account', phone = false } = {}) {
  if (!opened) openVault(ctx);
  opened = true;
  const made = await testRuntime([]);
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  // A server that lets people replace their keys, so the row shows.
  client.setQueryData(installationQuery.queryKey, { identityRotation: true } as never);
  const root = createRootRoute({ component: Outlet });
  const settings = createRoute({
    getParentRoute: () => root,
    path: '/settings/$',
    component: () => <Shell phone={phone} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([settings]),
    history: createMemoryHistory({ initialEntries: [at] }),
    scrollRestoration: true,
    scrollToTopSelectors: ['[data-settings-pane]'],
  });
  const container = document.createElement('div');
  document.body.prepend(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <PluginsContext value={made.runtime}>
          <RouterProvider router={router} />
        </PluginsContext>
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
  await expect.poll(() => container.querySelector('[data-settings-pane]')).not.toBeNull();
  return { router, container };
}

const box = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
/** Each result as it reads: its name, then what is under it. */
const listed = () =>
  options().map((option) => [...option.children].map((part) => part.textContent).join(' / '));
const active = () => document.getElementById(box().getAttribute('aria-activedescendant') ?? '');
const status = () => document.querySelector('nav [role="status"]')!;
const sectionLinks = () => document.querySelectorAll('nav a[data-section]').length;
const row = (id: SettingId) => document.querySelector<HTMLElement>(`[data-setting="${id}"]`);
const pane = () => document.querySelector<HTMLElement>('[data-settings-pane]')!;
/** Whether all of a row is inside the pane's own box, not scrolled out of it. */
const inView = (id: SettingId) => {
  const at = row(id)?.getBoundingClientRect();
  const within = pane().getBoundingClientRect();
  return !!at && at.top >= within.top && at.bottom <= within.bottom;
};
const type = async (text: string) => {
  await userEvent.click(box());
  await userEvent.fill(box(), text);
};

it('lists what it finds in place of the sections, and says how many', async () => {
  await draw();
  expect(box().getAttribute('aria-label')).toBe('Search settings');
  expect(box().placeholder).toBe('Search settings');
  // Between the title and the list.
  const nav = document.querySelector('nav')!;
  expect(nav.querySelector('h1')!.compareDocumentPosition(box())).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(box().compareDocumentPosition(nav.querySelector('a[data-section]')!)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(sectionLinks()).toBe(11);
  expect(box().getAttribute('aria-expanded')).toBe('false');
  expect(status().textContent).toBe('');

  await type('pass');
  expect(listed()).toEqual([
    'Password / Sign-in',
    'Passkeys / Sign-in',
    'Passphrase / Vault and keys',
    'Remember unlock / Vault and keys',
    'Replace my keys / Vault and keys',
  ]);
  expect(sectionLinks()).toBe(0);
  expect(status().textContent).toBe('5 results');
  // The box says which list is its own, and which result the keys are on: the first.
  expect(box().getAttribute('aria-expanded')).toBe('true');
  const list = document.getElementById(box().getAttribute('aria-controls')!)!;
  expect(list.getAttribute('role')).toBe('listbox');
  expect(active()).toBe(options()[0]);
  expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual([
    'true',
    'false',
    'false',
    'false',
    'false',
  ]);

  await type('remember');
  expect(listed()).toEqual(['Remember unlock / Vault and keys']);
  expect(status().textContent).toBe('1 result');
});

it('says so when nothing matches, and never lists what this device doesn’t show', async () => {
  await draw();
  // Browser clipping is the desktop app's.
  await type('clipping');
  expect(options()).toEqual([]);
  expect(status().textContent).toBe('Nothing in Settings matches.');
  expect(status().getBoundingClientRect().height).toBeGreaterThan(10);
  expect(box().getAttribute('aria-expanded')).toBe('false');
  expect(box().hasAttribute('aria-activedescendant')).toBe(false);
  expect(sectionLinks()).toBe(0);
  // Enter with nothing found opens nothing.
  await userEvent.keyboard('{Enter}');
  expect(box().value).toBe('clipping');
});

it('brings the sections back when the box is cleared, by Escape or its button', async () => {
  await draw();
  await type('pass');
  expect(sectionLinks()).toBe(0);
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(active()?.textContent).toContain('Remember unlock');
  await userEvent.keyboard('{Escape}');
  expect(box().value).toBe('');
  expect(sectionLinks()).toBe(11);
  expect(status().textContent).toBe('');
  expect(document.activeElement).toBe(box());
  // Typed again, the same search starts from its first result.
  await type('pass');
  expect(active()?.textContent).toContain('Password');
  await userEvent.keyboard('{Escape}');

  expect(document.querySelector('[aria-label="Clear search"]')).toBeNull();
  await type('pass');
  await userEvent.click(document.querySelector('[aria-label="Clear search"]')!);
  expect(box().value).toBe('');
  expect(sectionLinks()).toBe(11);
  expect(document.activeElement).toBe(box());

  // Escape from the Clear button too.
  await type('pass');
  act(() => document.querySelector<HTMLElement>('[aria-label="Clear search"]')!.focus());
  await userEvent.keyboard('{Escape}');
  expect(box().value).toBe('');
  expect(sectionLinks()).toBe(11);
  expect(document.activeElement).toBe(box());

  // Spaces alone search for nothing.
  await type('   ');
  expect(sectionLinks()).toBe(11);
  expect(status().textContent).toBe('');
});

it('brings the box back into view when a long list of results is cleared', async () => {
  await draw();
  const nav = document.querySelector<HTMLElement>('nav')!;
  nav.style.height = '200px';
  nav.style.overflowY = 'auto';
  await type('a');
  expect(options().length).toBeGreaterThan(10);
  await userEvent.keyboard('{End}');
  for (let i = 0; i < options().length; i++) await userEvent.keyboard('{ArrowDown}');
  expect(active()).toBe(options().at(-1));
  expect(nav.scrollTop).toBeGreaterThan(100);
  await userEvent.keyboard('{Escape}');
  expect(sectionLinks()).toBe(11);
  // All of it, to within the pixel a scroll rounds to.
  const at = box().getBoundingClientRect();
  const within = nav.getBoundingClientRect();
  expect(at.top).toBeGreaterThanOrEqual(within.top - 1);
  expect(at.bottom).toBeLessThanOrEqual(within.bottom + 1);
});

it('moves through the results with the arrow keys, and opens one with Enter: its section, its row in view, marked', async () => {
  const { router } = await draw({ at: '/settings/sign-in' });
  // Scrolled, as the section was left: the next one starts at its top.
  pane().scrollTop = 300;
  await type('pass');
  await userEvent.keyboard('{ArrowUp}');
  expect(active()?.textContent).toContain('Password');
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(active()?.textContent).toContain('Remember unlock');
  expect(active()?.getAttribute('aria-selected')).toBe('true');
  // The focus never leaves the box, and it stops at the last one.
  expect(document.activeElement).toBe(box());
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(active()?.textContent).toContain('Replace my keys');
  await userEvent.keyboard('{ArrowUp}');
  expect(active()?.textContent).toContain('Remember unlock');

  await userEvent.keyboard('{Enter}');
  await expect.poll(() => router.state.location.pathname).toBe('/settings/vault');
  // The box is clear, and the sections are back.
  expect(box().value).toBe('');
  expect(sectionLinks()).toBe(11);
  // The row is in view, after the router put the pane at its top, and marked.
  await expect.poll(() => row('remember-unlock')?.hasAttribute('data-found')).toBe(true);
  expect(inView('remember-unlock')).toBe(true);
  expect(pane().scrollTop).toBeGreaterThan(0);
  expect(getComputedStyle(row('remember-unlock')!).animationName).toBe('setting-found');
  expect(row('lock-when-idle')!.hasAttribute('data-found')).toBe(false);
  // Its name holds the focus, shown as a control's is, and Tab goes on to its control.
  const name = row('remember-unlock')!.querySelector('h3')!;
  expect(document.activeElement).toBe(name);
  expect(getComputedStyle(name).outlineStyle).toBe('solid');
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement?.getAttribute('role')).toBe('switch');
  expect(name.hasAttribute('tabindex')).toBe(false);
  expect(name.hasAttribute('data-keys')).toBe(false);
  // The row stays where it was put, and the mark goes by itself.
  expect(inView('remember-unlock')).toBe(true);
  await expect.poll(() => row('remember-unlock')!.hasAttribute('data-found')).toBe(false);
  expect(inView('remember-unlock')).toBe(true);
});

it('opens a result that is clicked, with its form left closed', async () => {
  const { router } = await draw();
  await type('pass');
  await userEvent.hover(options()[1]!);
  expect(active()?.textContent).toContain('Passkeys');
  await userEvent.click(options()[0]!);
  await expect.poll(() => router.state.location.pathname).toBe('/settings/sign-in');
  expect(router.state.location.hash).toBe('');
  await expect.poll(() => row('password')?.hasAttribute('data-found')).toBe(true);
  expect(inView('password')).toBe(true);
  expect(document.querySelector('[aria-label="Current password"]')).toBeNull();
  expect(box().value).toBe('');
  // Its name holds the focus, without showing it: the pointer opened it.
  const name = row('password')!.querySelector('h3')!;
  expect(document.activeElement).toBe(name);
  expect(getComputedStyle(name).outlineStyle).toBe('none');
});

it('takes the second click of a double click on a result for that result, not for the section under it', async () => {
  const { router } = await draw();
  await type('pass');
  // Where the sections' links are once the list is back.
  const at = options()[1]!.getBoundingClientRect();
  await userEvent.dblClick(options()[1]!);
  await expect.poll(() => router.state.location.pathname).toBe('/settings/sign-in');
  await expect.poll(() => row('passkeys')?.hasAttribute('data-found')).toBe(true);
  const under = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
  expect(under?.closest('a[data-section]')).not.toBeNull();
  // A wait, as a navigation that must not come has no signal.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(router.state.location.pathname).toBe('/settings/sign-in');
  // The second press took no focus either: the row's name has it, as after one click.
  expect(document.activeElement).toBe(row('passkeys')!.querySelector('h3'));
  // A click on a section later is a click on it. Real time: the browser
  // counts clicks within its double-click interval, and the app ignores a
  // second one within `DOUBLE_CLICK` of the first.
  await new Promise((resolve) => setTimeout(resolve, 900));
  await userEvent.click(document.querySelector('nav a[data-section="pages"]')!);
  await expect.poll(() => router.state.location.pathname).toBe('/settings/pages');
});

it('leaves a key that ends composing text to the text', async () => {
  await draw();
  await type('pass');
  // As an input method sends it: Safari's with key code 229 and `isComposing` false.
  for (const composed of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ['Enter', 'ArrowDown', 'Escape'])
      act(() => {
        box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...composed }));
      });
    expect(box().value).toBe('pass');
    expect(active()?.textContent).toContain('Password');
    expect(sectionLinks()).toBe(0);
  }
});

it('shows the name of a row taller than the pane, not its middle', async () => {
  await draw({ at: '/settings/sign-in#password' });
  await expect.poll(() => document.querySelector('[aria-label="Current password"]')).not.toBeNull();
  // A form too long for the pane, open under the row.
  document.querySelector<HTMLElement>('[aria-label="Current password"]')!.style.height = '700px';
  await type('password');
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => row('password')?.hasAttribute('data-found')).toBe(true);
  const name = row('password')!.querySelector('h3')!.getBoundingClientRect();
  const within = pane().getBoundingClientRect();
  expect(name.top).toBeGreaterThanOrEqual(within.top);
  expect(name.bottom).toBeLessThanOrEqual(within.bottom);
});

it('shows a setting of the section already open without going anywhere', async () => {
  const { router } = await draw({ at: '/settings/sign-in#password' });
  await expect.poll(() => document.querySelector('[aria-label="Current password"]')).not.toBeNull();
  const entries = router.history.length;
  pane().scrollTop = 0;
  await type('passkeys');
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => row('passkeys')?.hasAttribute('data-found')).toBe(true);
  expect(inView('passkeys')).toBe(true);
  // The same address, with the form that was open still open.
  expect(router.history.length).toBe(entries);
  expect(router.state.location.hash).toBe('password');
  expect(document.querySelector('[aria-label="Current password"]')).not.toBeNull();
  // Found again while still marked, it is marked from the start.
  const before = row('passkeys')!.getAnimations()[0];
  await type('passkeys');
  await userEvent.keyboard('{Enter}');
  expect(row('passkeys')!.hasAttribute('data-found')).toBe(true);
  expect(row('passkeys')!.getAnimations()[0]).not.toBe(before);
});

it('shows a row that is drawn late once it is there', async () => {
  const { router } = await draw();
  await type('ai provider');
  expect(listed()).toEqual(['AI provider / AI assistant']);
  await userEvent.keyboard('{Enter}');
  await waitingForRow(router);
  act(() => arrive!());
  await expect.poll(() => row('ai-provider')?.hasAttribute('data-found')).toBe(true);
  expect(inView('ai-provider')).toBe(true);
  expect(document.activeElement).toBe(row('ai-provider')!.querySelector('h3'));
});

it('leaves the focus alone when a late row comes after the person has gone on', async () => {
  const { router } = await draw();
  await type('ai provider');
  await userEvent.keyboard('{Enter}');
  await waitingForRow(router);
  // Searching again: the row that comes meanwhile is nobody's any more.
  await type('pass');
  act(() => arrive!());
  expect(row('ai-provider')).not.toBeNull();
  // A wait, as a focus or scroll that must not come has no signal.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.activeElement).toBe(box());
  expect(row('ai-provider')!.hasAttribute('data-found')).toBe(false);
  expect(pane().scrollTop).toBe(0);
  await userEvent.keyboard('{ArrowDown}');
  expect(active()?.textContent).toContain('Passkeys');
});

it('marks a late row but leaves the focus where the person put it meanwhile', async () => {
  const { router } = await draw();
  await type('ai provider');
  await userEvent.keyboard('{Enter}');
  await waitingForRow(router);
  const link = document.querySelector<HTMLElement>('nav a[data-section="pages"]')!;
  act(() => link.focus());
  act(() => arrive!());
  await expect.poll(() => row('ai-provider')?.hasAttribute('data-found')).toBe(true);
  expect(inView('ai-provider')).toBe(true);
  expect(document.activeElement).toBe(link);
});

it('stops waiting for a row once another page shows', async () => {
  const { router } = await draw();
  await type('ai provider');
  await userEvent.keyboard('{Enter}');
  await waitingForRow(router);
  // Gone elsewhere before the row came, and back: nobody asked for it this time.
  await act(() => router.navigate({ to: '/settings/$', params: { _splat: 'vault' } }));
  await expect.poll(() => arrive).toBeNull();
  await act(() => router.navigate({ to: '/settings/$', params: { _splat: 'ai' } }));
  await waitingForRow(router);
  act(() => arrive!());
  expect(row('ai-provider')).not.toBeNull();
  // A wait, as a focus or scroll that must not come has no signal.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(row('ai-provider')!.hasAttribute('data-found')).toBe(false);
  expect(pane().scrollTop).toBe(0);
});

it('opens a section it finds as the section’s own link does, and leaves the focus on that link', async () => {
  const { router } = await draw();
  await type('upload');
  expect(listed()).toEqual(['This server / Plugins']);
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => router.state.location.pathname).toBe('/settings/this-server');
  expect(box().value).toBe('');
  const link = document.querySelector('nav a[data-section="this-server"]');
  expect(document.activeElement).toBe(link);
  await expect.poll(() => link?.getAttribute('aria-current')).toBe('page');
  expect(document.querySelector('[data-found]')).toBeNull();
});

it('on a phone opens the section alone, and still shows the row', async () => {
  const { router } = await draw({ at: '/settings', phone: true });
  await type('remember');
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => router.state.location.pathname).toBe('/settings/vault');
  // The sidebar went with the list, and the box with it.
  await expect.poll(() => document.querySelector('nav')).toBeNull();
  await expect.poll(() => row('remember-unlock')?.hasAttribute('data-found')).toBe(true);
  expect(inView('remember-unlock')).toBe(true);
  expect(document.activeElement).toBe(row('remember-unlock')!.querySelector('h3'));
});

it('takes the corners of its card for the first and last rows it marks', async () => {
  await draw({ at: '/settings/vault' });
  await type('lock when idle');
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => row('lock-when-idle')?.hasAttribute('data-found')).toBe(true);
  const first = getComputedStyle(row('lock-when-idle')!);
  expect(first.borderTopLeftRadius).toBe('18px');
  expect(first.borderTopRightRadius).toBe('18px');
  expect(first.borderBottomLeftRadius).toBe('0px');
  await type('remember unlock');
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => row('remember-unlock')?.hasAttribute('data-found')).toBe(true);
  const last = getComputedStyle(row('remember-unlock')!);
  expect(last.borderBottomLeftRadius).toBe('18px');
  expect(last.borderTopLeftRadius).toBe('0px');
});
