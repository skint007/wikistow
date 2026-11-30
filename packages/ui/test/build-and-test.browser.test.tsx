import type { PluginCandidate } from '@wikistow/contracts';
import { act } from 'react';
import { page, userEvent } from 'vite-plus/test/browser/context';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vite-plus/test';
import type { DevelopmentFolders, FolderInstalls } from '../src/plugins/store.ts';
import '../src/styles/app.css';
import { CTX, drawInstalled, manifestOf, said } from './installed-view.tsx';
import { openVault } from './page-view.ts';

// Settings' Build and test section (#795): the workshop, installing and
// loading a plugin from a folder, the development folders loaded, and safe
// mode, which were the old Plugins page's header buttons and the line of
// grey text under its title.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => page.viewport(1280, 900));
afterAll(() => page.viewport(414, 896));

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
});

// The stand-in vault can't be locked again once open: the locked test goes
// first, and the rest share the one unlock.
let opened = false;
const draw = async (given: Parameters<typeof drawInstalled>[0] = {}, { open = true } = {}) => {
  if (open && !opened) {
    openVault(CTX);
    opened = true;
  }
  const drawn = await drawInstalled({ at: '/settings/build-and-test', ...given });
  unmounts.push(drawn.unmount);
  return drawn;
};

/** A theme read from a folder, for approval: one to install, or with `development` one to load. */
const candidate = (
  id: string,
  name: string,
  more: Partial<PluginCandidate> = {},
): PluginCandidate => ({
  token: `token-${id}`,
  manifest: manifestOf(id, { name }),
  level: 'theme',
  development: null,
  hash: null,
  replaces: null,
  ...more,
});

/** A browser's development folders: `load` and `reload` answer what the test gives. */
const developmentOf = (
  more: Partial<DevelopmentFolders> = {},
): DevelopmentFolders & { loaded: unknown[]; reloaded: string[] } => {
  const loaded: unknown[] = [];
  const reloaded: string[] = [];
  return {
    keepsFolder: false,
    load: async (folder) => {
      loaded.push(folder);
      return candidate('standup', 'Standup helper', { development: 'standup-helper' });
    },
    reload: async (pluginId) => {
      reloaded.push(pluginId);
      return null;
    },
    loaded,
    reloaded,
    ...more,
  };
};

/** Every row's name, in order. */
const settings = (box: HTMLElement) => [...box.querySelectorAll('h3')].map(said);
/** The line under a row's name. */
const state = (box: HTMLElement, name: string) => {
  const heading = [...box.querySelectorAll('h3')].find((each) => said(each) === name);
  return said(document.getElementById(heading?.getAttribute('aria-describedby') ?? ''));
};
const button = (box: ParentNode, name: string) =>
  [...box.querySelectorAll<HTMLElement>('button, a')].find(
    (each) => (each.getAttribute('aria-label') ?? said(each)) === name,
  ) ?? null;
const click = (element: Element | null) => act(async () => userEvent.click(element!));
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');
const heading = (box: HTMLElement) => said(box.querySelector('h2'));
/** The headings over the cards that have one. */
const groups = (box: HTMLElement) => [...box.querySelectorAll('[role=group] > p')].map(said);
const loaded = (box: HTMLElement) => [
  ...box.querySelectorAll<HTMLElement>('ul[aria-label="Development folders"] > li'),
];

it('says a locked vault loads no development folder, and still opens without plugins', async () => {
  const { container } = await draw({ development: developmentOf(), ai: true }, { open: false });
  expect(heading(container)).toBe('Build and test');
  expect(state(container, 'Load a development folder')).toBe('Unlock your vault to load one.');
  expect(button(container, 'Choose folder to load…')).toBeNull();
  expect(container.querySelector('input[type=file]')).toBeNull();
  // A browser installs only from the library.
  expect(settings(container)).not.toContain('Install a plugin from a folder');
  expect(state(container, 'Open without plugins')).toBe(
    'Ctrl+Shift+Alt+P, or ?safe-mode in the address, opens this tab without plugins',
  );
  expect(button(container, 'Reload without plugins')).not.toBeNull();
});

it('lists the workshop, loading a folder and safe mode, each with one line and its button', async () => {
  const { container, router } = await draw({ development: developmentOf(), ai: true });
  expect(settings(container)).toEqual([
    'Build one with the assistant',
    'Load a development folder',
    'Open without plugins',
  ]);
  expect(groups(container)).toEqual(['If something breaks']);
  expect(state(container, 'Build one with the assistant')).toBe(
    'Describe a plugin, and the assistant writes it in the workshop',
  );
  expect(state(container, 'Load a development folder')).toBe(
    'Runs a plugin from a folder on this computer, in this tab only',
  );
  const workshop = button(container, 'Open the workshop')!;
  expect(workshop.getAttribute('href')).toBe('/workshop');
  await click(workshop);
  await expect.poll(() => router.state.location.pathname).toBe('/workshop');
});

it('leaves the workshop out where there is none: no AI on the server, or safe mode', async () => {
  const none = await draw({ development: developmentOf(), ai: false });
  expect(settings(none.container)).toEqual(['Load a development folder', 'Open without plugins']);
  for (const unmount of unmounts.splice(0)) unmount();

  const { container } = await draw({ development: developmentOf(), ai: true, safeMode: true });
  expect(settings(container)).toEqual(['Load a development folder', 'Open without plugins']);
});

it('turns safe mode on from its row, and back off with the same button', async () => {
  const { container, runtime } = await draw({ development: developmentOf(), ai: true });
  const restart = button(container, 'Reload without plugins')!;
  restart.focus();
  await click(restart);
  await expect.poll(() => runtime.get().safeMode).toBe(true);
  await expect
    .poll(() => state(container, 'Open without plugins'))
    .toBe('Safe mode is on in this tab: no plugins are running.');
  const back = button(container, 'Turn plugins back on')!;
  // The one button: the focus stayed on it.
  expect(back).toBe(restart);
  expect(document.activeElement).toBe(back);
  expect(settings(container)).not.toContain('Build one with the assistant');
  await click(back);
  await expect.poll(() => runtime.get().safeMode).toBe(false);
  await expect
    .poll(() => state(container, 'Open without plugins'))
    .toContain('opens this tab without plugins');
  expect(settings(container)).toContain('Build one with the assistant');
});

it('loads a development folder after approval, and opens it as the installed plugin it is', async () => {
  const development = developmentOf();
  const { container, candidates } = await draw({ development });
  // Without the folder picker (Firefox, Safari), a folder input is chosen from.
  const choose = button(container, 'Choose folder to load…')!;
  expect(said(choose)).toBe('Choose folder…');
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Development folder"]',
  )!;
  const chosen = new DataTransfer();
  chosen.items.add(new File(['{}'], 'wikistow-plugin.json'));
  await act(async () => {
    input.files = chosen.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect.poll(() => dialog()).not.toBeNull();
  expect(development.loaded).toHaveLength(1);
  expect(said(dialog()!.querySelector('h2'))).toBe('Load Standup helper 1.0.0?');
  expect(said(dialog()!)).toContain('you choose standup-helper again at each Reload');
  // Nothing is loaded until the person says so.
  expect(candidates).toEqual([]);
  await click(button(dialog()!, 'Load'));
  await expect.poll(() => heading(container)).toBe('Standup helper');
  expect(candidates.map(({ token }) => token)).toEqual(['token-standup']);
});

it('loads through the folder picker where the browser has one', async () => {
  const handle = { name: 'standup-helper' } as FileSystemDirectoryHandle;
  Object.assign(window, { showDirectoryPicker: async () => handle });
  try {
    const development = developmentOf({ keepsFolder: true });
    const { container } = await draw({ development });
    await click(button(container, 'Choose folder to load…'));
    await expect.poll(() => dialog()).not.toBeNull();
    expect(development.loaded).toEqual([{ handle }]);
    expect(said(dialog()!)).toContain('its code is read from standup-helper again at each Reload');
    // Cancelled: nothing is loaded, and the section stays.
    await click(button(dialog()!, 'Cancel'));
    await expect.poll(() => dialog()).toBeNull();
    expect(heading(container)).toBe('Build and test');
  } finally {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  }
});

it('says why a folder couldn’t be read', async () => {
  Object.assign(window, { showDirectoryPicker: async () => ({}) });
  try {
    const { container } = await draw({
      development: developmentOf({
        keepsFolder: true,
        load: async () => {
          throw new Error('wikistow-plugin.json is missing.');
        },
      }),
    });
    await click(button(container, 'Choose folder to load…'));
    await expect
      .poll(() => said(container.querySelector('[role=alert]')))
      .toBe('wikistow-plugin.json is missing.');
    expect(dialog()).toBeNull();
  } finally {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  }
});

it('lists the development folders loaded, each with Reload, and opens one as an installed plugin', async () => {
  const development = developmentOf({ keepsFolder: true });
  const { container } = await draw({
    development,
    plugins: [
      { id: 'standup', library: false, development: 'standup-helper' },
      // Neither a folder install nor a library plugin is a development folder.
      { id: 'installed-one', library: false },
      { id: 'from-library' },
    ],
  });
  expect(groups(container)).toEqual(['Loaded in this tab', 'If something breaks']);
  expect(loaded(container).map((item) => item.getAttribute('aria-label'))).toEqual(['standup']);
  const [row] = loaded(container);
  expect(said(row)).toContain('Read from standup-helper again at each Reload');
  const link = row!.querySelector('a')!;
  expect(link.getAttribute('href')).toBe('/settings/installed/standup');
  expect(
    link
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => said(document.getElementById(id))),
  ).toEqual(['Theme', 'Read from standup-helper again at each Reload']);
  // Reload is read with the plugin it reloads, reads the folder again, and doesn't open the plugin under it.
  expect(button(row!, 'Reload')!.getAttribute('aria-describedby')).toBe(link.id);
  await click(button(row!, 'Reload'));
  await expect.poll(() => development.reloaded).toEqual(['standup']);
  expect(heading(container)).toBe('Build and test');
  await click(link);
  await expect.poll(() => heading(container)).toBe('standup');
});

it('asks again where a folder read again asks for more, and stays in the section', async () => {
  const development = developmentOf({
    keepsFolder: true,
    reload: async () =>
      candidate('standup', 'standup', {
        development: 'standup-helper',
        replaces: { version: '1.0.0', level: 'theme', access: 'none' },
      }),
  });
  const { container, candidates } = await draw({
    development,
    plugins: [{ id: 'standup', library: false, development: 'standup-helper' }],
  });
  await click(button(loaded(container)[0]!, 'Reload'));
  await expect.poll(() => dialog()).not.toBeNull();
  expect(said(dialog()!)).toContain('It replaces version 1.0.0.');
  await click(button(dialog()!, 'Update'));
  await expect.poll(() => candidates).toHaveLength(1);
  await expect.poll(() => dialog()).toBeNull();
  expect(heading(container)).toBe('Build and test');
});

it('installs, loads and reloads from a folder where plugins are installed from folders, as in the desktop app', async () => {
  const picked: string[] = [];
  const reloaded: string[] = [];
  const folders: FolderInstalls = {
    pick: async (kind) => {
      picked.push(kind);
      return kind === 'install'
        ? candidate('probe', 'Probe', { hash: 'a'.repeat(64) })
        : candidate('standup', 'Standup helper', { development: '/home/wren/standup' });
    },
    reload: async (pluginId) => {
      reloaded.push(pluginId);
      return null;
    },
    files: async () => [],
  };
  const { container, candidates, router } = await draw({
    folders,
    plugins: [{ id: 'standup-two', library: false, development: '/home/wren/two' }],
  });
  expect(settings(container)).toEqual([
    'Install a plugin from a folder',
    'Load a development folder',
    'Open without plugins',
  ]);
  expect(groups(container)).toEqual(['Loaded on this computer', 'If something breaks']);
  expect(state(container, 'Load a development folder')).toBe(
    'Runs a plugin from a folder on this computer, read again at each Reload',
  );
  // Two buttons choose a folder: each is named for what it does.
  const install = button(container, 'Choose folder to install…')!;
  expect(said(install)).toBe('Choose folder…');
  expect(button(container, 'Choose folder to load…')).not.toBeNull();

  // The folder loaded already is read again from its row, by the app itself.
  expect(said(loaded(container)[0])).toContain('Read from /home/wren/two again at each Reload');
  await click(button(loaded(container)[0]!, 'Reload'));
  await expect.poll(() => reloaded).toEqual(['standup-two']);

  // Cancelled, a folder chosen to load is not loaded.
  await click(button(container, 'Choose folder to load…'));
  await expect.poll(() => dialog()).not.toBeNull();
  expect(said(dialog()!.querySelector('h2'))).toBe('Load Standup helper 1.0.0?');
  await click(button(dialog()!, 'Cancel'));
  await expect.poll(() => dialog()).toBeNull();
  expect(candidates).toEqual([]);

  await click(install);
  await expect.poll(() => dialog()).not.toBeNull();
  expect(picked).toEqual(['development', 'install']);
  expect(said(dialog()!.querySelector('h2'))).toBe('Install Probe 1.0.0?');
  await click(button(dialog()!, 'Install'));
  // Installed, it opens under Installed, where its pages are chosen.
  await expect.poll(() => heading(container)).toBe('Probe');
  expect(candidates.map(({ token }) => token)).toEqual(['token-probe']);

  // Loaded for development, it opens there too, and is listed with the other on the way back.
  await act(() => router.navigate({ to: '/settings/build-and-test' }));
  await expect.poll(() => heading(container)).toBe('Build and test');
  await click(button(container, 'Choose folder to load…'));
  await expect.poll(() => dialog()).not.toBeNull();
  await click(button(dialog()!, 'Load'));
  await expect.poll(() => heading(container)).toBe('Standup helper');
  expect(candidates.map(({ token }) => token)).toEqual(['token-probe', 'token-standup']);
  await act(() => router.navigate({ to: '/settings/build-and-test' }));
  await expect
    .poll(() => loaded(container).map((item) => item.getAttribute('aria-label')))
    .toEqual(['Standup helper', 'standup-two']);
});

it('leaves a newer approval open when an older one finishes after it was dismissed', async () => {
  // The first folder's approval takes a while, as an upload does.
  let finish = () => {};
  const development = developmentOf({
    keepsFolder: true,
    reload: async () =>
      candidate('standup', 'standup', {
        development: 'standup-helper',
        replaces: { version: '1.0.0', level: 'theme', access: 'none' },
      }),
  });
  Object.assign(window, { showDirectoryPicker: async () => ({ name: 'other' }) });
  try {
    const { container, store } = await draw({
      development: {
        ...development,
        load: async () => candidate('other', 'Other', { development: 'other' }),
      },
      plugins: [{ id: 'standup', library: false, development: 'standup-helper' }],
    });
    const approve = store.approve.bind(store);
    let slow = true;
    store.approve = async (request) => {
      if (slow) {
        slow = false;
        await new Promise<void>((done) => {
          finish = done;
        });
      }
      await approve(request);
    };
    await click(button(container, 'Choose folder to load…'));
    await expect.poll(() => said(dialog()?.querySelector('h2'))).toBe('Load Other 1.0.0?');
    await click(button(dialog()!, 'Load'));
    // Dismissed while it loads, and another folder read again, which asks for more.
    await act(async () => userEvent.keyboard('{Escape}'));
    await expect.poll(() => dialog()).toBeNull();
    await click(button(loaded(container)[0]!, 'Reload'));
    await expect.poll(() => said(dialog()?.querySelector('h2'))).toBe('Update standup 1.0.0?');
    await act(async () => finish());
    // The first one is loaded, and the second approval is still there to answer, in this section.
    await expect
      .poll(() => loaded(container).map((item) => item.getAttribute('aria-label')))
      .toEqual(['Other', 'standup']);
    expect(said(dialog()?.querySelector('h2'))).toBe('Update standup 1.0.0?');
    expect(heading(container)).toBe('Build and test');
  } finally {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  }
});

it('says a phone can’t load a folder, and fits its screen', async () => {
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === '(any-pointer: fine)' ? real('not all') : real(query),
  );
  await page.viewport(390, 800);
  try {
    const { container } = await draw({ development: developmentOf(), ai: true });
    expect(state(container, 'Load a development folder')).toBe(
      'Loading a development folder needs a computer.',
    );
    expect(button(container, 'Choose folder to load…')).toBeNull();
    expect(container.querySelector('input[type=file]')).toBeNull();
    expect(button(container, 'Open the workshop')).not.toBeNull();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  } finally {
    await page.viewport(1280, 900);
  }
});
