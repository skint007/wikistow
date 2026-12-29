import type { pluginRoutes } from '@wikistow/contracts';
import { act } from 'react';
import { page, userEvent } from 'vite-plus/test/browser/context';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vite-plus/test';
import { catalogEntries } from '../src/plugins/catalog-model.ts';
import {
  catalogQuery,
  LIBRARY_KEY,
  readUpload,
  type LibraryPlugin,
} from '../src/plugins/library.ts';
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

// Settings' This server section (#795): only the plugins people on this
// server uploaded, each in a row that opens the plugin dialog. Every case
// the old Plugins page's Library tab handled for an upload has its home
// here: the catalog's answer late or missing, a server with no uploads, a
// phone, a locked vault, an administrator, and a plugin that is the
// person's own and Only me.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => page.viewport(1280, 900));
afterAll(() => page.viewport(414, 896));

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
});

const DAY = 24 * 60 * 60_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** A theme people here uploaded, `days` ago. */
const uploaded = (
  id: string,
  name: string,
  {
    days = 3,
    digit = '1',
    owner = 'Mara',
    mine = false,
    more = {},
  }: {
    days?: number;
    digit?: string;
    owner?: string;
    mine?: boolean;
    more?: Partial<pluginRoutes.LibraryVersion['manifest']>;
  } = {},
): LibraryPlugin =>
  inLibrary(
    id,
    [
      {
        ...versionOf(id, digit, { name, description: `What ${name} does.`, ...more }),
        uploadedAt: ago(days),
      },
    ],
    { owner: { name: owner }, mine },
  );

const DUSK = uploaded('dusk', 'Dusk', { owner: 'Wren', mine: true, days: 9, digit: 'd' });
const GLOSSARY = uploaded('team-glossary', 'Team glossary', {
  days: 14,
  digit: 'e',
  more: { script: 'script.js', access: 'read' },
});
/** One the public plugin catalog lists, which never shows in this section. */
const KANBAN = inLibrary('kanban-boards', [versionOf('kanban-boards', 'c', { name: 'Kanban' })]);
const LISTED = catalogOf([{ id: 'kanban-boards', author: null, repo: null, versions: [] }]);

// The stand-in vault can't be locked again once open: the locked test goes
// first, and the rest share the one unlock.
let opened = false;

type Given = NonNullable<Parameters<typeof drawInstalled>[0]> & {
  /** What the catalog route answers: 'unknown' where it can't, 'never' where no answer comes. */
  answers?: pluginRoutes.CatalogInfo | 'unknown' | 'never';
};

/**
 * Draw This server over a stand-in for the server's plugin routes, which
 * keeps the library, who sees each plugin and what the catalog lists.
 */
async function draw(
  { answers, ...given }: Given = {},
  { open = true, at = '/settings/this-server' } = {},
) {
  if (open && !opened) {
    openVault(CTX);
    opened = true;
  }
  let library = [...(given.library ?? [])];
  const onlyMe = new Set(given.onlyMe);
  let catalog = answers ?? given.catalog ?? LISTED;
  const calls: string[] = [];
  /** Who sees it, as each upload sent it. */
  const seen: (string | undefined)[] = [];
  /** What an upload answers with, set by the test that uploads. */
  const uploads: { answer: pluginRoutes.LibraryVersion | null } = { answer: null };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    calls.push(`${method} ${url.pathname}`);
    if (url.pathname === '/api/plugins/catalog') {
      if (catalog === 'never') return new Promise<Response>(() => {});
      return catalog === 'unknown'
        ? Response.json({ error: 'internal' }, { status: 500 })
        : Response.json(catalog);
    }
    if (url.pathname === '/api/plugins/private') return Response.json({ ids: [...onlyMe] });
    if (url.pathname === '/api/plugins' && method === 'GET')
      return Response.json({ plugins: library });
    if (url.pathname === '/api/plugins' && method === 'POST' && uploads.answer) {
      const version = uploads.answer;
      const { visibility } = JSON.parse(init?.body as string) as { visibility?: string };
      seen.push(visibility);
      if (visibility === 'private') onlyMe.add(version.manifest.id);
      if (visibility === 'shared') onlyMe.delete(version.manifest.id);
      library = [
        ...library.filter(({ id }) => id !== version.manifest.id),
        inLibrary(version.manifest.id, [version], { owner: { name: 'Wren' }, mine: true }),
      ];
      return Response.json({ pluginId: version.manifest.id, version }, { status: 201 });
    }
    const [, , , id, what] = url.pathname.split('/');
    if (method === 'PUT' && what === 'visibility' && id) {
      const sent = typeof init?.body === 'string' ? init.body : '{}';
      const { visibility } = JSON.parse(sent) as { visibility?: string };
      if (visibility === 'private') onlyMe.add(id);
      else onlyMe.delete(id);
      return Response.json({ ok: true });
    }
    if (method === 'DELETE') {
      library = library.filter((plugin) => plugin.id !== id);
      return Response.json({ ok: true });
    }
    return Response.json({});
  });
  const drawn = await drawInstalled({
    at,
    ...given,
    // Left to the route, where the test says what it answers.
    catalog: answers ? null : (given.catalog ?? LISTED),
  });
  unmounts.push(drawn.unmount);
  await expect.poll(() => drawn.container.querySelector('h2')).not.toBeNull();
  return {
    ...drawn,
    calls,
    uploads,
    seen,
    /** Another device set who sees `id`, which nothing here hears of. */
    setElsewhere: (id: string, visibility: 'shared' | 'private') => {
      if (visibility === 'private') onlyMe.add(id);
      else onlyMe.delete(id);
    },
    /** From now on the catalog route answers `next`, or with 'unknown' can't. */
    catalogAnswers: (next: pluginRoutes.CatalogInfo | 'unknown' | 'never') => {
      catalog = next;
    },
    /** From now on the library route lists `next`. */
    libraryLists: (next: LibraryPlugin[]) => {
      library = next;
    },
  };
}

const list = (box: HTMLElement) => box.querySelector('ul[aria-label="Plugins on this server"]');
const rows = (box: HTMLElement) => [...(list(box)?.querySelectorAll(':scope > li') ?? [])];
const row = (box: HTMLElement, name: string) => {
  const found = rows(box).find((item) => item.getAttribute('aria-label') === name);
  if (!found) throw new Error(`No row named ${name}`);
  return found as HTMLElement;
};
const button = (box: ParentNode, name: string | RegExp) =>
  [...box.querySelectorAll<HTMLElement>('button, a')].find((each) => {
    const label = each.getAttribute('aria-label') ?? said(each);
    return typeof name === 'string' ? label === name : name.test(label);
  }) ?? null;
const click = (element: Element | null) => act(async () => userEvent.click(element!));
/** The dialog open over the others. */
const top = () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1) ?? null;
/** The dialog that describes a plugin, once it is open. */
const about = () =>
  [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].find(
    (dialog) => dialog.querySelector('dl') !== null,
  ) ?? null;

/** Choose `files` in the hidden folder input, each under the folder `dist`. */
async function chooseFolder(box: HTMLElement, files: Record<string, string>) {
  const input = box.querySelector<HTMLInputElement>('input[aria-label="Plugin folder"]')!;
  const chosen = new DataTransfer();
  for (const [path, text] of Object.entries(files)) {
    const file = new File([text], path.split('/').at(-1)!);
    Object.defineProperty(file, 'webkitRelativePath', { value: `dist/${path}` });
    chosen.items.add(file);
  }
  await act(async () => {
    input.files = chosen.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('asks for the vault before it lists anything', async () => {
  const { container } = await draw({ library: [DUSK] }, { open: false });
  expect(said(container)).toContain(
    'Unlock your vault to see the plugins on this server. Which ones you installed is encrypted.',
  );
  expect(list(container)).toBeNull();
  expect(button(container, 'Upload a plugin folder…')).toBeNull();
});

it('lists what people here uploaded, by name, and nothing of the catalog’s', async () => {
  const library = [GLOSSARY, KANBAN, DUSK];
  const { container } = await draw({
    library,
    approvals: [approvalOf('dusk', 'd')],
    onlyMe: ['dusk'],
  });
  expect(rows(container).map((item) => item.getAttribute('aria-label'))).toEqual([
    'Dusk',
    'Team glossary',
  ]);
  // Every library plugin is in exactly one of the Catalog and this section.
  const inCatalog = catalogEntries(library, LISTED).map((entry) => entry.plugin.id);
  expect(inCatalog).toEqual(['kanban-boards']);
  expect(said(container)).not.toContain('Kanban');

  // The person's own, installed and Only me: its badge and Who sees it, and no Install….
  const dusk = row(container, 'Dusk');
  const name = dusk.querySelector('button')!;
  expect(said(name)).toBe('Dusk');
  expect(name.getAttribute('aria-haspopup')).toBe('dialog');
  const described = name
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => said(document.getElementById(id)));
  expect(described).toEqual([
    'ThemeInstalled',
    'Uploaded by Wren (you) · Updated 9 days ago · What Dusk does.',
  ]);
  expect(button(dusk, 'Who sees it: Only me')).not.toBeNull();
  expect(button(dusk, 'Install…')).toBeNull();

  // Someone else's, not installed: Install…, and no Who sees it.
  const glossary = row(container, 'Team glossary');
  expect(said(glossary)).toContain('Script');
  expect(said(glossary)).toContain(
    'Uploaded by Mara · Updated 2 weeks ago · What Team glossary does.',
  );
  expect(said(glossary)).not.toContain('Installed');
  expect(button(glossary, /^Who sees it/)).toBeNull();
  // Read with the plugin it installs.
  const install = button(glossary, 'Install…')!;
  expect(said(document.getElementById(install.getAttribute('aria-describedby')!))).toBe(
    'Team glossary',
  );
  expect(
    said(
      document.getElementById(
        button(dusk, 'Who sees it: Only me')!.getAttribute('aria-describedby')!,
      ),
    ),
  ).toBe('Dusk');
  // On a computer's browser, a folder is uploaded from here.
  expect(button(container, 'Upload a plugin folder…')).not.toBeNull();
});

it('marks an installed plugin with an update waiting, or that needs attention', async () => {
  const newer = inLibrary(
    'dusk',
    [
      versionOf('dusk', 'f', { name: 'Dusk', version: '1.1.0' }),
      versionOf('dusk', 'd', { name: 'Dusk' }),
    ],
    { owner: { name: 'Mara' } },
  );
  const { container } = await draw({
    library: [newer, GLOSSARY],
    // What was approved of the glossary has left the library.
    approvals: [approvalOf('dusk', 'd'), approvalOf('team-glossary', '9')],
  });
  expect(said(row(container, 'Dusk'))).toContain('Update');
  expect(said(row(container, 'Team glossary'))).toContain('Needs attention');
  expect(button(row(container, 'Team glossary'), 'Install…')).toBeNull();
});

it('names the devices a plugin is for where it says it doesn’t work on this one', async () => {
  const { container } = await draw({
    library: [
      uploaded('tray', 'Tray', {
        more: { platforms: { desktop: 'full', browser: 'none', phone: 'none' } },
      }),
    ],
  });
  expect(said(row(container, 'Tray'))).toContain('· Desktop app only · What Tray does.');
});

it('opens the plugin dialog from a row, which says who uploaded it and removes it for its owner', async () => {
  const { container, calls } = await draw({ library: [DUSK, GLOSSARY], onlyMe: ['dusk'] });
  const opener = row(container, 'Team glossary').querySelector('button')!;
  await click(opener);
  await expect.poll(() => about()).not.toBeNull();
  let dialog = about()!;
  expect(said(dialog.querySelector('h2'))).toBe('Team glossary');
  expect(said(dialog)).toContain('Uploaded by Mara · Updated 2 weeks ago · Version 1.0.0');
  const from = [...dialog.querySelectorAll('dl > div')].find(
    (fact) => said(fact.querySelector('dt')) === 'From',
  )!;
  expect(said(from.querySelector('dd'))).toBe('This server');
  await click(button(from, 'About where it’s from'));
  expect(said(from)).toContain(
    'This server’s library, not the public plugin catalog. Uploaded by Mara.',
  );
  // Somebody else's: not theirs to remove.
  expect(button(dialog, 'Remove from library')).toBeNull();
  await act(async () => userEvent.keyboard('{Escape}'));
  await expect.poll(() => about()).toBeNull();
  expect(document.activeElement).toBe(opener);

  // Their own: who sees it is said, and it is theirs to remove, for everyone.
  await click(row(container, 'Dusk').querySelector('button'));
  await expect.poll(() => about()).not.toBeNull();
  dialog = about()!;
  await click(button(dialog, 'About where it’s from'));
  expect(said(dialog)).toContain('Uploaded by Wren (you). Only you see it in the library.');
  await click(button(dialog, 'Remove from library'));
  await expect.poll(() => said(top()?.querySelector('h2'))).toBe('Remove Dusk from the library?');
  await click(button(top()!, 'Remove'));
  await expect.poll(() => calls).toContain('DELETE /api/plugins/dusk');
  await expect
    .poll(() => rows(container).map((item) => item.getAttribute('aria-label')))
    .toEqual(['Team glossary']);
  await expect.poll(() => document.querySelector('dialog[open]')).toBeNull();
});

it('lets an administrator remove someone else’s upload, and tells them of the catalog IDs it keeps', async () => {
  const kept = { ...LISTED, conflicts: ['team-glossary'] };
  const member = await draw({ library: [GLOSSARY], catalog: kept });
  expect(said(member.container)).not.toContain('The public plugin catalog also lists');
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();

  const { container, calls } = await draw({ library: [GLOSSARY], catalog: kept, admin: true });
  expect(said(container)).toContain(
    'The public plugin catalog also lists team-glossary. This server’s own plugin of that ID was here first, so the catalog’s isn’t followed here.',
  );
  await click(row(container, 'Team glossary').querySelector('button'));
  await expect.poll(() => about()).not.toBeNull();
  await click(button(about()!, 'Remove from library'));
  await expect
    .poll(() => said(top()?.querySelector('h2')))
    .toBe('Remove Team glossary from the library?');
  await click(button(top()!, 'Remove'));
  await expect.poll(() => calls).toContain('DELETE /api/plugins/team-glossary');
  // Gone for everyone: its dialog closes, and the section says nothing is left.
  await expect.poll(() => document.querySelector('dialog[open]')).toBeNull();
  await expect
    .poll(() => said(container))
    .toContain('Nobody on this server has uploaded a plugin yet.');
});

it('changes who sees the person’s own plugin from its row', async () => {
  const { container, calls } = await draw({ library: [DUSK] });
  const picker = () => button(row(container, 'Dusk'), /^Who sees it/)!;
  expect(picker().getAttribute('aria-label')).toBe('Who sees it: Shared');
  await click(picker());
  await click(
    [...document.querySelectorAll('[role=menuitemradio]')].find(
      (each) => said(each) === 'Only me',
    )!,
  );
  await expect.poll(() => calls).toContain('PUT /api/plugins/dusk/visibility');
  await expect.poll(() => picker().getAttribute('aria-label')).toBe('Who sees it: Only me');
  // The picker doesn't open the dialog under it.
  expect(about()).toBeNull();
});

it('installs from a row through the approval dialog, and leaves the focus on the row', async () => {
  // A theme: the test's runtime has no code to run for it once installed.
  const house = uploaded('house', 'House', { digit: '7' });
  const { container, requests } = await draw({ library: [house] });
  const install = button(row(container, 'House'), 'Install…')!;
  await click(install);
  await expect.poll(() => top()).not.toBeNull();
  expect(said(top()!.querySelector('h2'))).toBe('Install House 1.0.0?');
  // Its full trust text shows before the person confirms.
  expect(said(top()!)).toContain('It runs no code.');
  expect(about()).toBeNull();
  // Cancelled, the button that asked has the focus again.
  await click(button(top()!, 'Cancel'));
  await expect.poll(() => top()).toBeNull();
  await expect.poll(() => document.activeElement).toBe(install);

  await click(install);
  await expect.poll(() => top()).not.toBeNull();
  await click(button(top()!, 'Install'));
  await expect
    .poll(() => requests.map(({ id, hash }) => [id, hash]))
    .toEqual([['house', hashOf('7')]]);
  await expect.poll(() => said(row(container, 'House'))).toContain('Installed');
  expect(button(row(container, 'House'), 'Install…')).toBeNull();
  // Install… went with the installing: the plugin's row has the focus.
  await expect
    .poll(() => document.activeElement)
    .toBe(row(container, 'House').querySelector('button'));
});

it('uploads a built folder, which installs it, and says so', async () => {
  const manifest = JSON.stringify({
    id: 'house-style',
    name: 'House style',
    version: '0.3.0',
    api: 1,
    description: 'Our colours and type.',
  });
  const { container, calls, requests, uploads } = await draw({ library: [GLOSSARY] });
  // What the server will answer: the version it made of the same files.
  const read = await readUpload([
    { path: 'wikistow-plugin.json', data: new TextEncoder().encode(manifest) },
  ]);
  uploads.answer = {
    hash: read.hash,
    manifest: read.manifest,
    files: ['wikistow-plugin.json'],
    size: manifest.length,
    uploadedAt: new Date().toISOString(),
  };
  await chooseFolder(container, { 'wikistow-plugin.json': manifest });
  await expect.poll(() => top()).not.toBeNull();
  const confirm = top()!;
  expect(said(confirm.querySelector('h2'))).toBe('Upload House style 0.3.0?');
  expect(button(confirm, 'Who sees it: Shared')).not.toBeNull();
  expect(said(confirm)).toContain('This installs it for you, on all your devices.');
  await click(button(confirm, 'Upload'));
  await expect.poll(() => said(container)).toContain('Uploaded and installed House style 0.3.0.');
  expect(calls).toContain('POST /api/plugins');
  expect(requests.map(({ id, hash }) => [id, hash])).toEqual([['house-style', read.hash]]);
  // Listed at once, as the person's own and installed.
  await expect
    .poll(() => rows(container).map((item) => item.getAttribute('aria-label')))
    .toEqual(['House style', 'Team glossary']);
  expect(said(row(container, 'House style'))).toContain('Installed');
  expect(said(row(container, 'House style'))).toContain('Uploaded by Wren (you) · Updated today');
});

it('uploads nothing when who sees the plugin changed elsewhere, then sends what the person chooses (#1444)', async () => {
  const manifest = JSON.stringify({
    id: 'dusk',
    name: 'Dusk',
    version: '0.4.0',
    api: 1,
    description: 'What Dusk does.',
  });
  const { container, calls, uploads, seen, setElsewhere } = await draw({
    library: [DUSK],
    onlyMe: ['dusk'],
  });
  const read = await readUpload([
    { path: 'wikistow-plugin.json', data: new TextEncoder().encode(manifest) },
  ]);
  uploads.answer = {
    hash: read.hash,
    manifest: read.manifest,
    files: ['wikistow-plugin.json'],
    size: manifest.length,
    uploadedAt: new Date().toISOString(),
  };
  const asked = () => calls.filter((call) => call === 'GET /api/plugins/private').length;
  const choose = async () => {
    await chooseFolder(container, { 'wikistow-plugin.json': manifest });
    await expect.poll(() => top()).not.toBeNull();
    return top()!;
  };
  const before = asked();
  const first = await choose();
  await expect.poll(() => button(first, 'Who sees it: Only me')).not.toBeNull();
  // Changed once the dialog's own reading is in: uploading as shown would leave it listed to everyone.
  await expect.poll(asked).toBeGreaterThan(before);
  setElsewhere('dusk', 'shared');
  await click(button(first, 'Upload'));
  await expect
    .poll(() => said(container))
    .toContain('On the server, this plugin is set to “Shared”');
  expect(calls).not.toContain('POST /api/plugins');
  // Again, by what the server has now, and choosing who sees it.
  const pick = async (dialog: HTMLElement, from: string, to: string) => {
    await expect.poll(() => button(dialog, `Who sees it: ${from}`)).not.toBeNull();
    await click(button(dialog, `Who sees it: ${from}`));
    await click(
      [...document.querySelectorAll('[role=menuitemradio]')].find((each) => said(each) === to)!,
    );
  };
  const second = await choose();
  await pick(second, 'Shared', 'Only me');
  await click(button(second, 'Upload'));
  await expect.poll(() => said(container)).toContain('Uploaded and installed Dusk 0.4.0.');
  expect(seen).toEqual(['private']);
  // Choosing the one shown, out of date again, is a choice too.
  const count = asked();
  const third = await choose();
  await expect.poll(asked).toBeGreaterThan(count);
  setElsewhere('dusk', 'shared');
  await pick(third, 'Only me', 'Only me');
  await click(button(third, 'Upload'));
  await expect.poll(() => seen).toEqual(['private', 'private']);
});

it('names a folder that is no plugin, before anything is sent', async () => {
  const { container, calls } = await draw({ library: [] });
  await chooseFolder(container, { 'notes.txt': 'Not a plugin.' });
  await expect.poll(() => container.querySelector('[role=alert]')).not.toBeNull();
  expect(said(container.querySelector('[role=alert]'))).toContain('wikistow-plugin.json');
  expect(top()).toBeNull();
  expect(calls).not.toContain('POST /api/plugins');
});

it('says nobody has uploaded a plugin where the server has none of its own', async () => {
  const { container } = await draw({ library: [KANBAN] });
  expect(said(container)).toContain('Nobody on this server has uploaded a plugin yet.');
  expect(list(container)).toBeNull();
  // Nothing to filter.
  expect(container.querySelector('input[type=search]')).toBeNull();
});

it('filters by name, description and who uploaded it, and keeps the filter while Settings stays open', async () => {
  const { container, router } = await draw({ library: [DUSK, GLOSSARY] });
  const filter = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Filter this server"]')!;
  const names = () => rows(container).map((item) => item.getAttribute('aria-label'));
  await act(async () => userEvent.fill(filter(), 'mara'));
  expect(names()).toEqual(['Team glossary']);
  await act(async () => userEvent.fill(filter(), 'DUSK does'));
  expect(names()).toEqual(['Dusk']);
  await act(async () => userEvent.fill(filter(), 'zzz'));
  expect(said(container)).toContain('No plugin on this server matches.');
  await act(() => router.navigate({ to: '/settings/appearance' }));
  await act(() => router.navigate({ to: '/settings/this-server' }));
  await expect.poll(() => filter()?.value).toBe('zzz');
});

it('lists only the person’s own uploads, and says why, until the server says which plugins are the catalog’s', async () => {
  const library = [DUSK, GLOSSARY, KANBAN];
  // The answer never comes.
  const late = await draw({ library, answers: 'never' });
  expect(rows(late.container).map((item) => item.getAttribute('aria-label'))).toEqual(['Dusk']);
  expect(said(late.container)).toContain(
    'Asking this server which plugins come from the public plugin catalog. Until it answers, only the plugins you uploaded are listed here.',
  );
  expect(button(late.container, 'Try again')).toBeNull();
  // Their own is theirs whatever the catalog holds: it keeps Who sees it.
  expect(button(row(late.container, 'Dusk'), /^Who sees it/)).not.toBeNull();
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();

  // The server can't say.
  const { container, catalogAnswers } = await draw({ library, answers: 'unknown' });
  await expect
    .poll(() => said(container))
    .toContain(
      'This server couldn’t say which plugins come from the public plugin catalog, so only the plugins you uploaded are listed here.',
    );
  expect(rows(container).map((item) => item.getAttribute('aria-label'))).toEqual(['Dusk']);
  expect(said(container)).not.toContain('Kanban');
  // Asked again, it answers: everyone's uploads show, and still nothing of the catalog's.
  catalogAnswers(LISTED);
  await click(button(container, 'Try again'));
  await expect
    .poll(() => rows(container).map((item) => item.getAttribute('aria-label')))
    .toEqual(['Dusk', 'Team glossary']);
  expect(said(container)).not.toContain('couldn’t say');
});

it('lists no plugin the library gained since the catalog last answered, until the server places it', async () => {
  const { container, client, router, catalogAnswers, libraryLists } = await draw({
    library: [DUSK, GLOSSARY],
  });
  const names = () => rows(container).map((item) => item.getAttribute('aria-label'));
  const COULDNT =
    'This server couldn’t say just now which plugins come from the public plugin catalog, so some that people uploaded may be missing here.';
  expect(names()).toEqual(['Dusk', 'Team glossary']);
  // The server takes Whiteboard from the catalog and someone uploads Tray,
  // and then it can't say which is which.
  const whiteboard = uploaded('whiteboard', 'Whiteboard', { owner: 'Catalog' });
  const tray = uploaded('tray', 'Tray', { owner: 'Ines' });
  libraryLists([DUSK, GLOSSARY, whiteboard, tray]);
  catalogAnswers('unknown');
  await act(async () => client.invalidateQueries({ queryKey: LIBRARY_KEY }));
  await expect.poll(() => said(container)).toContain(COULDNT);
  // What it placed before stays; neither newcomer is called an upload.
  expect(names()).toEqual(['Dusk', 'Team glossary']);

  // The same on the way back from another section: nothing was placed meanwhile.
  await act(() => router.navigate({ to: '/settings/appearance' }));
  await act(() => router.navigate({ to: '/settings/this-server' }));
  await expect.poll(() => said(container)).toContain(COULDNT);
  expect(names()).toEqual(['Dusk', 'Team glossary']);

  // Asked again, it answers: the upload shows, and the catalog's own never does.
  catalogAnswers({
    ...LISTED,
    plugins: [...LISTED.plugins, { id: 'whiteboard', author: null, repo: null, versions: [] }],
  });
  const again = button(container, 'Try again')!;
  again.focus();
  await click(again);
  await expect.poll(() => names()).toEqual(['Dusk', 'Team glossary', 'Tray']);
  expect(said(container)).not.toContain('couldn’t say');
  expect(said(container)).not.toContain('Whiteboard');
});

it('trusts no catalog answer older than the listing it opens with, and never says nobody uploaded meanwhile', async () => {
  // Opened with a listing newer than what is kept of the catalog, as after
  // an install elsewhere in Settings: the answer that places it isn't in yet.
  const { container, client, router, calls, catalogAnswers } = await draw(
    { library: [GLOSSARY, KANBAN] },
    { at: '/settings/appearance' },
  );
  client.setQueryData(catalogQuery.queryKey, LISTED, { updatedAt: Date.now() - 120_000 });
  catalogAnswers('never');
  calls.length = 0;
  await act(() => router.navigate({ to: '/settings/this-server' }));
  await expect.poll(() => container.querySelector('h2')?.textContent).toBe('This server');
  // Nothing else was asking: the section asks for the answer that places it.
  await expect.poll(() => calls).toEqual(['GET /api/plugins/catalog']);
  // Somebody else's upload waits, and the section asks, by itself, and says so.
  await expect
    .poll(() => said(container))
    .toContain(
      'Asking this server which of its newer plugins come from the public plugin catalog. Until it answers, some that people uploaded may be missing here.',
    );
  expect(rows(container)).toEqual([]);
  expect(said(container)).not.toContain('Nobody on this server has uploaded');
  // The answer comes: it is an upload.
  catalogAnswers(LISTED);
  await act(async () => client.refetchQueries({ queryKey: catalogQuery.queryKey }));
  await expect
    .poll(() => rows(container).map((item) => item.getAttribute('aria-label')))
    .toEqual(['Team glossary']);
  expect(said(container)).not.toContain('Asking this server');
});

it('says a phone can’t upload, in place of the button', async () => {
  // A phone has no fine pointer, so no folder to choose.
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === '(any-pointer: fine)' ? real('not all') : real(query),
  );
  await page.viewport(390, 800);
  try {
    const { container } = await draw({
      library: [
        DUSK,
        uploaded('long', `Longname${'w'.repeat(60)}`, {
          owner: `Owner${'m'.repeat(60)}`,
          more: { description: `https://example.com/${'b'.repeat(120)}` },
        }),
      ],
    });
    expect(said(container)).toContain('Uploading a plugin needs a computer.');
    expect(button(container, 'Upload a plugin folder…')).toBeNull();
    expect(container.querySelector('input[aria-label="Plugin folder"]')).toBeNull();
    // Installing needs no folder: the rows are all there, and nothing is wider than the screen.
    expect(rows(container)).toHaveLength(2);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  } finally {
    await page.viewport(1280, 900);
  }
});

it('says to share an installed plugin where plugins are installed from folders, as in the desktop app', async () => {
  const { container } = await draw({
    library: [DUSK],
    folders: { pick: async () => null, reload: async () => null, files: async () => [] },
  });
  expect(said(container)).toContain(
    'To add one from this computer, open a plugin you installed from a folder under Installed and choose Share to library…',
  );
  expect(button(container, 'Installed')?.getAttribute('href')).toBe('/settings/installed');
  expect(button(container, 'Upload a plugin folder…')).toBeNull();
  // The person's own keep Who sees it there too.
  expect(button(row(container, 'Dusk'), /^Who sees it/)).not.toBeNull();
});
