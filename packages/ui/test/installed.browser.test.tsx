import type { AppHost } from '@wikistow/plugin-sdk';
import { act } from 'react';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it } from 'vite-plus/test';
import { vaultStore } from '../src/vault/store.ts';
import '../src/styles/app.css';
import {
  approvalOf,
  catalogOf,
  CTX,
  drawInstalled,
  hashOf,
  inLibrary,
  said,
  versionOf,
} from './installed-view.tsx';
import { openVault } from './page-view.ts';

// Settings → Installed (#793): a plain list of what is installed, with
// notices above it for what needs the person, and a pane for each plugin
// that holds the rest. Every case a row of the old Plugins page handled
// shows in one of the two.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

// The stand-in vault can't be locked again once open: the locked tests go
// first, and the rest share the one unlock.
let opened = false;
const draw = async (given: Parameters<typeof drawInstalled>[0], { open = true } = {}) => {
  if (open && !opened) {
    openVault(CTX);
    opened = true;
  }
  const drawn = await drawInstalled(given);
  unmounts.push(drawn.unmount);
  return drawn;
};

const list = (box: HTMLElement) => box.querySelector('ul[aria-label="Installed plugins"]');
const rows = (box: HTMLElement) => [...(list(box)?.querySelectorAll(':scope > li') ?? [])];
const row = (box: HTMLElement, name: string) =>
  rows(box).find((item) => item.getAttribute('aria-label') === name) ?? null;
const notices = (box: HTMLElement) =>
  [...box.querySelectorAll('ul[aria-label="Plugin notices"] > li')].map(said);
const button = (box: ParentNode, label: string) =>
  [...box.querySelectorAll<HTMLElement>('button, a')].find((item) => said(item) === label) ?? null;
const toggle = (box: ParentNode, label: string) =>
  box.querySelector<HTMLElement>(`[role=switch][aria-label="${label}"]`);
const card = (box: ParentNode, title: string) =>
  [...box.querySelectorAll('section')].find(
    (section) => said(section.querySelector(':scope > div > h3')) === title,
  ) ?? null;
const heading = (box: ParentNode) => said(box.querySelector('h2'));
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');
const click = (element: Element | null) => act(() => userEvent.click(element!));

const HOLLIS = { login: 'hollis', name: 'Hollis Aren' };
const fromCatalog = (id: string) => ({ id, author: HOLLIS, repo: `hollis/${id}`, versions: [] });

it('lists a computer’s folder installs while the vault is locked, and says why the rest is missing', async () => {
  const folders = { pick: async () => null, reload: async () => null, files: async () => [] };
  const { container, router } = await draw(
    { plugins: [{ id: 'folder-one', library: false }], folders },
    { open: false },
  );
  expect(vaultStore.get().status).not.toBe('unlocked');
  expect(rows(container).map((item) => item.getAttribute('aria-label'))).toEqual(['folder-one']);
  expect(said(container)).toContain(
    'Unlock your vault to see the plugins you installed from the library. Which ones you installed is encrypted.',
  );
  // A library plugin's pane says the same of itself.
  await act(() =>
    router.navigate({ to: '/settings/installed/$pluginId', params: { pluginId: 'calc' } }),
  );
  expect(heading(container)).toBe('Vault locked');
  expect(said(container)).toContain('Unlock your vault to see this plugin.');
});

it('says a browser’s plugins need the vault open', async () => {
  // Not this tab's development folder either, whatever the runtime still lists.
  const { container } = await draw(
    { plugins: [{ id: 'standup', library: false, development: 'standup-helper' }] },
    { open: false },
  );
  expect(list(container)).toBeNull();
  expect(said(container)).toContain(
    'Unlock your vault to see your plugins. Which ones you installed is encrypted.',
  );
});

it('says library plugins wait while the contacts kept here are out of date (#1560)', async () => {
  const waits = 'Plugins from the library wait until this app has reached the server again.';
  Object.assign(CTX.trust, { byOwnOnly: true });
  try {
    // As the store gives them then: this computer's own, and no approvals. The library hasn't answered.
    const { container } = await draw({ plugins: [{ id: 'mine', library: false }] });
    expect(rows(container)).toHaveLength(1);
    expect(said(container)).toContain(waits);
    const none = await draw({});
    expect(said(none.container)).toContain(waits);
    expect(said(none.container)).not.toContain('No plugins are installed.');
    const pane = await draw({ at: '/settings/installed/tally' });
    expect(heading(pane.container)).toBe('tally');
    expect(said(pane.container)).toContain(waits);
    // Nor is one offered to install, as it may be already.
    const server = await draw({
      at: '/settings/this-server',
      library: [inLibrary('tally', [versionOf('tally', 'a')])],
    });
    expect(said(server.container)).toContain(waits);
    expect(said(server.container)).not.toContain('tally');
  } finally {
    Object.assign(CTX.trust, { byOwnOnly: false });
  }
});

it('lists each plugin as one row: name, kind, where it came from and its switch', async () => {
  const { container, store } = await draw({
    plugins: [
      { id: 'calc', key: hashOf('a'), activate: () => {}, access: 'read' },
      { id: 'dusk', key: hashOf('b') },
      { id: 'mine', key: hashOf('c') },
      { id: 'standup', library: false, development: 'standup-helper' },
    ],
    approvals: [approvalOf('calc', 'a'), approvalOf('dusk', 'b'), approvalOf('mine', 'c')],
    library: [
      inLibrary('calc', [versionOf('calc', 'a')]),
      inLibrary('dusk', [versionOf('dusk', 'b')]),
      inLibrary('mine', [versionOf('mine', 'c')], { mine: true }),
    ],
    catalog: catalogOf([fromCatalog('calc')]),
    onlyMe: ['mine'],
  });
  expect(rows(container).map(said)).toEqual([
    'calcAppCatalog · by Hollis Aren',
    'duskThemeThis server',
    'mineThemeThis server, only you',
    'standupThemeDevelopment folder, this tab',
  ]);
  expect(said(container.querySelector('h2')?.parentElement)).toContain(
    '4 plugins, 4 on. Click one for its pages, shortcuts and settings.',
  );
  // The row's link is the plugin's name, and says the rest after it.
  const link = row(container, 'calc')!.querySelector('a')!;
  expect(link.getAttribute('href')).toBe('/settings/installed/calc');
  expect(
    link
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => said(document.getElementById(id)))
      .join(', '),
  ).toBe('App, Catalog · by Hollis Aren');
  // Nothing of its pages, shortcuts or parts until it is opened.
  for (const hidden of ['Page access', 'Shortcuts', 'Takes over', 'Runs on'])
    expect(said(container)).not.toContain(hidden);
  expect(notices(container)).toEqual([]);

  // The switch is its on/off, and leaves the row where it is.
  await click(toggle(container, 'calc enabled'));
  await expect
    .poll(() => toggle(container, 'calc enabled')?.getAttribute('aria-checked'))
    .toBe('false');
  expect((await store.list()).plugins?.find((each) => each.manifest.id === 'calc')?.enabled).toBe(
    false,
  );
  expect(said(container)).toContain('4 plugins, 3 on.');
  expect(heading(container)).toBe('Installed');
});

it('filters the list by name and description', async () => {
  const { container } = await draw({
    plugins: [
      { id: 'calc', key: hashOf('a') },
      { id: 'dusk', key: hashOf('b') },
    ],
    approvals: [approvalOf('calc', 'a'), approvalOf('dusk', 'b')],
    library: [
      inLibrary('calc', [versionOf('calc', 'a', { description: 'Adds up the numbers' })]),
      inLibrary('dusk', [versionOf('dusk', 'b')]),
    ],
  });
  const filter = container.querySelector<HTMLInputElement>('input[aria-label="Filter installed"]')!;
  await act(() => userEvent.fill(filter, 'DUSK'));
  expect(rows(container).map((item) => item.getAttribute('aria-label'))).toEqual(['dusk']);
  await act(() => userEvent.fill(filter, 'nothing like it'));
  expect(list(container)).toBeNull();
  expect(said(container)).toContain('No installed plugin matches.');
});

it('says nothing is installed, once it knows', async () => {
  const { container } = await draw({ library: [] });
  expect(said(container)).toContain('No plugins are installed.');
  expect(container.querySelector('input[aria-label="Filter installed"]')).toBeNull();
});

it('puts an update waiting above the list, and in the plugin’s pane, with Update…', async () => {
  const { container, requests } = await draw({
    plugins: [{ id: 'tables', key: hashOf('a') }],
    approvals: [approvalOf('tables', 'a')],
    library: [
      inLibrary('tables', [
        versionOf('tables', 'b', { version: '2.0.0' }),
        versionOf('tables', 'a'),
      ]),
    ],
    catalog: catalogOf([fromCatalog('tables')]),
  });
  expect(notices(container)).toEqual(['tables 2.0.0 is in the catalog.Update…']);
  expect(said(row(container, 'tables'))).toBe('tablesThemeUpdateCatalog · by Hollis Aren');
  // Its button is read with what it updates.
  const update = button(container, 'Update…')!;
  expect(said(document.getElementById(update.getAttribute('aria-describedby')!))).toBe(
    'tables 2.0.0 is in the catalog.',
  );

  await click(row(container, 'tables')!.querySelector('a'));
  expect(heading(container)).toBe('tables');
  expect(said(container)).toContain('Version 2.0.0 is in the catalog.');
  await click(button(container, 'Update…'));
  expect(said(dialog())).toContain('Update tables 2.0.0?');
  expect(said(dialog())).toContain('It replaces version 1.0.0.');
  // Where it comes from, as the library says it of a catalog plugin.
  expect(said(dialog())).toContain('From the public plugin catalog, by Hollis Aren (@hollis).');
  await click(button(dialog()!, 'Update'));
  await expect.poll(() => requests.map(({ hash }) => hash)).toEqual([hashOf('b')]);
  await expect.poll(() => said(container)).not.toContain('is in the catalog');
});

it('says a plugin whose version left the library doesn’t load, with the newest to install and Remove', async () => {
  const { container, requests } = await draw({
    approvals: [approvalOf('timeline', 'c'), approvalOf('lost', 'd')],
    library: [inLibrary('timeline', [versionOf('timeline', 'e', { version: '1.4.1' })])],
    catalog: catalogOf(
      [fromCatalog('timeline')],
      [{ id: 'timeline', hash: hashOf('c'), reason: 'crashes on pages with tables' }],
    ),
  });
  expect(notices(container)).toEqual([
    // Gone from the library altogether: nothing to install in its place.
    'lost doesn’t load. The version you installed is no longer in the library.RemoveDetails',
    'timeline doesn’t load. The plugin catalog pulled the version you installed: crashes on pages with tables' +
      'Install 1.4.1…RemoveDetails',
  ]);
  // It can't run, so it has no switch.
  expect(said(row(container, 'timeline'))).toBe('timelineNeeds attentionCatalog · by Hollis Aren');
  expect(toggle(container, 'timeline enabled')).toBeNull();

  await click(
    button(container.querySelector('ul[aria-label="Plugin notices"] > li:last-child')!, 'Details'),
  );
  expect(heading(container)).toBe('timeline');
  expect(said(container)).toContain(
    'The version you installed is no longer in the library, so it doesn’t load. Pages keep its blocks. The plugin catalog pulled it: crashes on pages with tables',
  );
  expect(card(container, 'Runs on')).toBeNull();
  await click(button(container, 'Install 1.4.1…'));
  expect(said(dialog())).toContain('Install timeline 1.4.1?');
  await click(button(dialog()!, 'Install'));
  await expect.poll(() => requests.map(({ hash }) => hash)).toEqual([hashOf('e')]);

  // The other, with nothing to install in its place, is removed from its notice.
  await click(button(container, 'Installed'));
  const lost = [...container.querySelectorAll('ul[aria-label="Plugin notices"] > li')].find(
    (item) => said(item).startsWith('lost '),
  )!;
  await click(button(lost, 'Remove'));
  await expect.poll(() => row(container, 'lost')).toBeNull();
  expect(notices(container).some((notice) => notice.startsWith('lost '))).toBe(false);
});

it('removes a plugin from its pane, and goes back to the list', async () => {
  const { container, router } = await draw({
    at: '/settings/installed/lost',
    approvals: [approvalOf('lost', 'd'), approvalOf('kept', 'a')],
    library: [inLibrary('kept', [versionOf('kept', 'a')])],
  });
  expect(heading(container)).toBe('lost');
  const remove = container.querySelector<HTMLElement>('button[aria-label="Remove lost"]')!;
  remove.focus();
  await act(() => userEvent.keyboard('{Enter}'));
  await expect.poll(() => router.state.location.pathname).toBe('/settings/installed');
  expect(rows(container).map((item) => item.getAttribute('aria-label'))).toEqual(['kept']);
  // Its row is gone with it: the focus goes to the pane, not nowhere.
  expect(document.activeElement).toBe(container.querySelector('[data-settings-pane]'));
});

it('says the catalog pulled a version that still runs here, as the Catalog’s card does', async () => {
  const { container } = await draw({
    plugins: [{ id: 'tables', key: hashOf('a') }],
    approvals: [approvalOf('tables', 'a')],
    library: [
      inLibrary('tables', [
        versionOf('tables', 'b', { version: '2.0.0' }),
        versionOf('tables', 'a'),
      ]),
    ],
    catalog: catalogOf(
      [fromCatalog('tables')],
      [{ id: 'tables', hash: hashOf('a'), reason: 'its author asked' }],
    ),
  });
  // One notice, which names the version its Update… installs.
  expect(notices(container)).toEqual([
    'tables needs attention. The plugin catalog pulled the version you installed: its author asked Version 2.0.0 is in the catalog.' +
      'Update…RemoveDetails',
  ]);
  expect(said(row(container, 'tables'))).toBe('tablesThemeNeeds attentionCatalog · by Hollis Aren');
  await click(button(container, 'Details'));
  expect(said(container)).toContain('The plugin catalog pulled this version: its author asked');
});

it('says a plugin is installed, and why it can’t be shown, where the library didn’t answer', async () => {
  // No library given: the request for it fails here, as with the server away.
  const { container } = await draw({
    at: '/settings/installed/calc',
    approvals: [approvalOf('calc', 'a')],
  });
  await expect.poll(() => heading(container)).toBe('calc');
  expect(said(container)).toContain(
    'You installed this plugin, but the server didn’t say what it is, so it can’t be shown now.',
  );
  expect(said(container)).not.toContain('is installed.');
  expect(container.querySelector('[role=alert]')).not.toBeNull();
});

it('turns a library plugin off for the account, or on this device only, in its pane', async () => {
  const { container, store, router } = await draw({
    at: '/settings/installed/calc',
    plugins: [{ id: 'calc', key: hashOf('a'), activate: () => {} }],
    approvals: [approvalOf('calc', 'a')],
    library: [inLibrary('calc', [versionOf('calc', 'a', { ui: 'ui.js' })])],
  });
  const runs = () => card(container, 'Runs on')!;
  expect(said(runs())).toBe(
    'Runs onYour accountEvery device you sign in onThis browserOff here leaves your other devices alone',
  );
  expect(said(container.querySelector('h2')?.parentElement?.parentElement)).toContain(
    'Uploaded by Ada Lovelace · Updated',
  );

  await click(toggle(container, 'calc on this browser'));
  await expect
    .poll(() => said(runs()))
    .toContain('Off in this browser. Your other devices still run it.');
  expect((await store.list()).offHere).toEqual(['calc']);
  // Still on for the account.
  expect(toggle(container, 'calc enabled')?.getAttribute('aria-checked')).toBe('true');
  // The list says so in its row.
  await click(button(container, 'Installed'));
  expect(said(row(container, 'calc'))).toBe('calcAppThis server · off in this browser');
  expect(said(container)).toContain('1 plugin, 0 on.');

  await act(async () => router.history.back());
  await expect.poll(() => heading(container)).toBe('calc');
  await click(toggle(container, 'calc enabled'));
  // Off for the account: this device's own switch has nothing to say.
  await expect.poll(() => toggle(container, 'calc on this browser')).toBeNull();
  expect(said(runs())).toBe('Runs onYour accountEvery device you sign in on');
});

it('shows a development folder as this tab’s, with Reload', async () => {
  const { container } = await draw({
    at: '/settings/installed/standup',
    plugins: [{ id: 'standup', library: false, development: 'standup-helper', access: 'write' }],
    library: [],
  });
  expect(said(card(container, 'Runs on'))).toBe(
    'Runs onThis tab onlyRead from standup-helper again at each ReloadReload',
  );
  expect(toggle(container, 'standup enabled')?.getAttribute('aria-checked')).toBe('true');
  expect(said(container)).toContain('A development folder · Version 1.0.0');
  // Its pages, as it asks for some.
  expect(said(card(container, 'Page access'))).toContain('No pages yet.');
});

it('shows what a plugin takes over in its pane, and which of two draws it above the list', async () => {
  const home = (id: string, key: string) => ({
    id,
    key,
    replaces: ['space.home'],
    activate: (host: AppHost) =>
      void host.ui.replace?.('space.home', { id: 'home', view: () => {} }),
  });
  const { container, runtime } = await draw({
    plugins: [
      home('first', hashOf('a')),
      home('second', hashOf('b')),
      { id: 'third', key: hashOf('c'), activate: () => {} },
    ],
    approvals: [approvalOf('first', 'a'), approvalOf('second', 'b'), approvalOf('third', 'c')],
    library: [
      inLibrary('first', [versionOf('first', 'a', { ui: 'ui.js', replaces: ['space.home'] })]),
      inLibrary('second', [versionOf('second', 'b', { ui: 'ui.js', replaces: ['space.home'] })]),
      inLibrary('third', [versionOf('third', 'c', { ui: 'ui.js' })]),
    ],
  });
  expect(notices(container)).toEqual([
    'first and second both replace a space’s home page. first draws it.',
  ]);
  const drawer = container.querySelector<HTMLAnchorElement>('ul[aria-label="Plugin notices"] a')!;
  expect(drawer.getAttribute('href')).toBe('/settings/installed/first');

  await click(drawer);
  expect(heading(container)).toBe('first');
  const takes = () => said(card(container, 'Takes over'));
  expect(takes()).toBe('Takes overA space’s home page: first draws it.Use the app’s ownUse second');
  await click(button(card(container, 'Takes over')!, 'Use second'));
  await expect
    .poll(takes)
    .toBe('Takes overA space’s home page: second draws it.Use the app’s ownUse first');
  const ownParts = (id: string) =>
    runtime.get().plugins.find(({ plugin }) => plugin.manifest.id === id)?.plugin.ownParts;
  expect(ownParts('first')).toEqual(['space.home']);
  await click(button(card(container, 'Takes over')!, 'Use the app’s own'));
  await expect.poll(takes).toBe('Takes overA space’s home page: the app’s own.Use firstUse second');
  expect(ownParts('second')).toEqual(['space.home']);

  // The app's own, by the person's choice: nothing to say above the list.
  await click(button(container, 'Installed'));
  expect(notices(container)).toEqual([]);
  // A plugin that takes nothing over has no such card.
  await click(row(container, 'third')!.querySelector('a'));
  expect(heading(container)).toBe('third');
  expect(card(container, 'Takes over')).toBeNull();
});

it('names the plugin whose view shows, where the first to claim a part drew nothing', async () => {
  const { container } = await draw({
    plugins: [
      // Claims the part, and registers no view for it.
      { id: 'first', key: hashOf('a'), activate: () => {}, replaces: ['space.home'] },
      {
        id: 'second',
        key: hashOf('b'),
        replaces: ['space.home'],
        activate: (host) => void host.ui.replace?.('space.home', { id: 'home', view: () => {} }),
      },
    ],
    approvals: [approvalOf('first', 'a'), approvalOf('second', 'b')],
    library: [
      inLibrary('first', [versionOf('first', 'a', { ui: 'ui.js', replaces: ['space.home'] })]),
      inLibrary('second', [versionOf('second', 'b', { ui: 'ui.js', replaces: ['space.home'] })]),
    ],
  });
  expect(notices(container)).toEqual([
    'first and second both replace a space’s home page. second draws it.',
  ]);
  expect(container.querySelector('ul[aria-label="Plugin notices"] a')?.getAttribute('href')).toBe(
    '/settings/installed/second',
  );
});

it('says nothing above the list of a part two plugins claim and neither draws', async () => {
  const { container } = await draw({
    plugins: [
      { id: 'first', key: hashOf('a'), activate: () => {}, replaces: ['space.home'] },
      { id: 'second', key: hashOf('b'), activate: () => {}, replaces: ['space.home'] },
    ],
    approvals: [approvalOf('first', 'a'), approvalOf('second', 'b')],
    library: [
      inLibrary('first', [versionOf('first', 'a', { ui: 'ui.js', replaces: ['space.home'] })]),
      inLibrary('second', [versionOf('second', 'b', { ui: 'ui.js', replaces: ['space.home'] })]),
    ],
  });
  expect(rows(container)).toHaveLength(2);
  expect(notices(container)).toEqual([]);
});

it('shows an ID installed twice as two rows, and each in a pane that names the other', async () => {
  const { container } = await draw({
    plugins: [{ id: 'dup', library: false, access: 'read' }],
    approvals: [approvalOf('dup', 'a')],
    library: [inLibrary('dup', [versionOf('dup', 'a', { access: 'read' })])],
  });
  expect(rows(container).map(said)).toEqual([
    'dupThemeA folder on this computer',
    'dupThemeThis server · a development folder replaces it here',
  ]);
  expect(notices(container)).toEqual([
    'dup from the library doesn’t run here. A development folder loaded in this tab replaces it, until you remove that one.Details',
  ]);
  // One plugin, as the sidebar counts it.
  expect(said(container)).toContain('1 plugin, 1 on.');
  const links = rows(container).map((item) => item.querySelector('a')!.getAttribute('href'));
  expect(links).toEqual(['/settings/installed/dup', '/settings/installed/dup?from=library']);

  // The address alone is the one that runs here, with its pages.
  await click(rows(container)[0]!.querySelector('a'));
  expect(said(container)).toContain('A folder on this computer · Version 1.0.0');
  expect(card(container, 'Page access')).not.toBeNull();
  expect(said(container)).toContain(
    'You also installed dup from the library. This one replaces it here, until you remove this one.',
  );

  // The library's keeps its switch for the account, and nothing that runs here.
  // A link to the other install isn't this page, though its path is.
  expect(button(container, 'Open the library’s')?.getAttribute('aria-current')).toBeNull();
  await click(button(container, 'Open the library’s'));
  await expect.poll(() => said(container)).toContain('Uploaded by Ada Lovelace');
  expect(button(container, 'Open that one')?.getAttribute('aria-current')).toBeNull();
  expect(said(container)).toContain(
    'A development folder loaded in this tab replaces it here, until you remove that one.',
  );
  expect(said(card(container, 'Runs on'))).toBe('Runs onYour accountEvery device you sign in on');
  expect(card(container, 'Page access')).toBeNull();
  expect(container.querySelector('button[aria-label="Remove dup"]')).not.toBeNull();
  await click(button(container, 'Open that one'));
  await expect.poll(() => said(container)).toContain('A folder on this computer · Version 1.0.0');
});

it('never shows the folder’s install under the library’s address', async () => {
  // Never approved from the library, or no longer: only the folder's is installed.
  const { container } = await draw({
    at: '/settings/installed/dup?from=library',
    plugins: [{ id: 'dup', library: false }],
    library: [],
  });
  expect(heading(container)).toBe('Not installed');
  expect(said(container)).toContain('No plugin with the ID dup is installed from the library.');
  expect(container.querySelector('button[aria-label="Remove dup"]')).toBeNull();
  await click(button(container, 'Open the one installed from a folder'));
  await expect.poll(() => heading(container)).toBe('dup');
  expect(said(container)).toContain('A folder on this computer · Version 1.0.0');
});

it('links both ways between two installs of an ID when the library’s version is gone', async () => {
  const { container } = await draw({
    at: '/settings/installed/dup?from=library',
    plugins: [{ id: 'dup', library: false }],
    approvals: [approvalOf('dup', 'c')],
    library: [inLibrary('dup', [versionOf('dup', 'e', { version: '2.0.0' })])],
  });
  expect(said(container)).toContain('The version you installed is no longer in the library');
  expect(said(container)).toContain(
    'A development folder loaded in this tab replaces it here, until you remove that one.',
  );
  await click(button(container, 'Open that one'));
  await expect.poll(() => said(container)).toContain('A folder on this computer · Version 1.0.0');
  expect(button(container, 'Open the library’s')?.getAttribute('href')).toBe(
    '/settings/installed/dup?from=library',
  );
});

it('moves the focus to the plugin opened, and back to its row', async () => {
  const { container, router } = await draw({
    plugins: [
      { id: 'calc', key: hashOf('a') },
      { id: 'dusk', key: hashOf('b') },
    ],
    approvals: [approvalOf('calc', 'a'), approvalOf('dusk', 'b')],
    library: [
      inLibrary('calc', [versionOf('calc', 'a')]),
      inLibrary('dusk', [versionOf('dusk', 'b')]),
    ],
  });
  const link = row(container, 'dusk')!.querySelector('a')!;
  link.focus();
  await act(() => userEvent.keyboard('{Enter}'));
  await expect.poll(() => heading(container)).toBe('dusk');
  expect(document.activeElement).toBe(container.querySelector('h2'));
  const back = button(container, 'Installed')!;
  back.focus();
  await act(() => userEvent.keyboard('{Enter}'));
  await expect.poll(() => heading(container)).toBe('Installed');
  expect(document.activeElement).toBe(row(container, 'dusk')!.querySelector('a'));

  // Only straight back from the pane: by way of another section, no row takes the focus.
  await click(row(container, 'dusk')!.querySelector('a'));
  await expect.poll(() => heading(container)).toBe('dusk');
  await act(() => router.navigate({ to: '/settings/appearance' }));
  await expect.poll(() => heading(container)).toBe('Appearance');
  await act(() => router.navigate({ to: '/settings/installed' }));
  await expect.poll(() => heading(container)).toBe('Installed');
  expect(document.activeElement).toBe(document.body);
});

it('keeps About this plugin closed until asked, and then says what the plugin dialog says, the same way', async () => {
  const { container } = await draw({
    at: '/settings/installed/calc',
    // Not running: the library's version of what was approved shows.
    approvals: [approvalOf('calc', 'a')],
    library: [
      inLibrary('calc', [
        versionOf('calc', 'a', {
          script: 'script.js',
          access: 'read',
          platforms: { desktop: 'full', browser: 'full', phone: 'partial' },
        }),
        versionOf('calc', 'b', { version: '0.9.0', script: 'script.js' }),
      ]),
    ],
    catalog: catalogOf(
      [{ ...fromCatalog('calc'), versions: [{ hash: hashOf('a'), signedBy: HOLLIS }] }],
      [{ id: 'calc', hash: hashOf('b'), reason: 'It lost drafts.' }],
    ),
  });
  const about = container.querySelector('details')!;
  expect(about.open).toBe(false);
  await click(about.querySelector('summary'));
  expect(about.open).toBe(true);
  const facts = () =>
    Object.fromEntries(
      [...about.querySelectorAll('dl > div')].map((fact) => [
        said(fact.querySelector('dt')),
        said(fact.querySelector('dd')),
      ]),
    );
  // Kind and From show one short value each, with the rest behind an info button.
  expect(facts()['Kind']).toBe('Script');
  expect(facts()['Asks for']).toBe('Reading the pages you choose.');
  expect(facts()['Works on']).toBe('Desktop appBrowserPhone partial');
  expect(facts()['From']).toBe('@hollis');
  await click(about.querySelector('button[aria-label="About this kind"]'));
  expect(facts()['Kind']).toContain('Its code runs in a sandbox of its own');
  await click(about.querySelector('button[aria-label="About where it’s from"]'));
  expect(facts()['From']).toContain('From the public plugin catalog, by Hollis Aren (@hollis).');
  expect(facts()['From']).toContain('Hollis Aren (@hollis) signed this version');
  expect(facts()['ID']).toBe('calc');
  const on = new Date('2026-11-26T00:00:00.000Z').toLocaleDateString(undefined, {
    dateStyle: 'medium',
  });
  expect(facts()['Versions']).toContain(`1.0.0, ${on}, 2 KB, the one you installed`);
  // A version the catalog pulled says why, as the dialog's list does.
  expect(facts()['Versions']).toContain('The plugin catalog pulled this version: It lost drafts.');
  // Removing a version is the dialog's, not the pane's.
  expect(button(about, 'Remove version')).toBeNull();
});

it('leaves what a theme asks for out of About this plugin, as the plugin dialog does', async () => {
  const { container } = await draw({
    at: '/settings/installed/dusk',
    approvals: [approvalOf('dusk', 'a')],
    library: [inLibrary('dusk', [versionOf('dusk', 'a')], { mine: true })],
    onlyMe: ['dusk'],
  });
  const about = container.querySelector('details')!;
  await click(about.querySelector('summary'));
  const names = [...about.querySelectorAll('dl > div > dt')].map(said);
  expect(names).toEqual(['Kind', 'Works on', 'From', 'ID', 'Versions']);
  expect(said(about)).toContain('This server');
  await click(about.querySelector('button[aria-label="About where it’s from"]'));
  expect(said(about)).toContain(
    'This server’s library, not the public plugin catalog. Uploaded by Ada Lovelace (you). Only you see it in the library.',
  );
});

it('says so where no plugin of the ID is installed', async () => {
  const { container } = await draw({ at: '/settings/installed/nope', library: [] });
  expect(heading(container)).toBe('Not installed');
  expect(said(container)).toContain('No plugin with the ID nope is installed.');
  expect(button(container, 'Installed')?.getAttribute('href')).toBe('/settings/installed');
});
