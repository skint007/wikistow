import { pluginRoutes, structureRoutes } from '@wikistow/contracts';
import type { TrashPorts } from '@wikistow/client/plugin-host';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { draftOpened } from '../src/plugin-drafts.ts';
import { takenAway } from '../src/withdrawals.ts';
import {
  commandsOf,
  FILE_LIMIT,
  LISTED_MS,
  panelsOf,
  PhonePlugins,
  PluginRefusal,
  refusalOf,
  replacerOf,
  RETRY_FIRST_MS,
  runsCode,
  runsOnPhone,
  type PluginPagesTools,
} from '../src/plugins.ts';

// The record's approvals and what the client library reads and writes, as
// the account would have them: only what `PhonePlugins` asks of it.
const state = vi.hoisted(() => ({
  approvals: [] as {
    id: string;
    hash: string;
    enabled: boolean;
    access: unknown[];
    ownParts: string[];
    settings: object;
  }[],
  read: [] as unknown[],
  shown: [] as unknown[],
  spaces: [] as { id: string; metadata: null }[],
  /** Done as the spaces are read, as a write meanwhile on another device. */
  onSpaces: null as (() => void) | null,
  enabled: [] as unknown[],
}));

vi.mock('@wikistow/client', async (original) => {
  const real = await original<typeof import('@wikistow/client')>();
  return {
    ...real,
    pluginOperations: {
      ...real.pluginOperations,
      // A record the phone was shown (`observe`) holds its own approvals.
      listPluginApprovals: (ctx: { contacts?: { book?: { approvals?: unknown } } }) =>
        ctx.contacts?.book?.approvals ?? state.approvals,
      setPluginEnabled: async (_ctx: unknown, id: string, on: boolean) => {
        state.enabled.push([id, on]);
      },
      setPluginSettings: async () => {},
    },
    spaceOperations: {
      ...real.spaceOperations,
      loadSpaces: async () => {
        state.onSpaces?.();
        return state.spaces;
      },
    },
  };
});

// How a plugin reads a page, which every app's page operations call
// (`@wikistow/client/plugin-host`): the version named, as plain data.
vi.mock('../../../packages/client/src/plugin-pages.ts', async (original) => {
  const real = await original<typeof import('../../../packages/client/src/plugin-pages.ts')>();
  return {
    ...real,
    readPluginPage: async (pluginId: string, _ctx: unknown, ref: unknown) => {
      state.read.push([pluginId, ref]);
      return { version: { title: 'Read', pluginId } };
    },
    readShownPage: async (pluginId: string, _ctx: unknown, ref: unknown, shown: unknown) => {
      state.shown.push([pluginId, ref, shown]);
      return { title: 'Shown', pluginId, ...(shown as object) };
    },
  };
});

const HASH = 'a'.repeat(64);

/** A call from `pluginId`'s frames at `version`; the page's own names neither. */
const as = (pluginId: string, version = HASH) => ({
  pluginId,
  version: pluginId === '' ? '' : version,
});
const SPACE = 'space-1';
const OTHER = 'space-2';

const manifest = (id: string, more: object = {}) => ({
  id,
  name: id,
  version: '1.0.0',
  api: 1,
  description: '',
  ui: 'ui.js',
  styles: ['look.css'],
  access: 'read',
  blocks: ['counter'],
  inline: ['stamp'],
  themes: [],
  ...more,
});

/** The space's tree as the Pages tab shows it: a folder with a page in it, and a page at the top. */
const TREE = {
  space: null,
  shares: [],
  folders: [
    {
      id: 'folder-1',
      parentId: null,
      metadata: { opened: { kind: 'current', metadata: { name: 'Notes' } } },
    },
  ],
  pages: [
    { id: 'page-in', parentId: 'folder-1', title: 'Inside' },
    { id: 'page-top', parentId: null, title: 'Top' },
  ],
  agentActivity: null,
};

/** The phone's part of the page operations, each call heard. */
function phonePages({
  ask,
  ...more
}: Partial<PluginPagesTools['trash']> & { ask?: TrashPorts['ask'] } = {}) {
  const heard = {
    changed: [] as string[],
    asked: [] as unknown[],
    removed: [] as unknown[],
    after: [] as unknown[],
  };
  const pages: PluginPagesTools = {
    tree: async () => TREE as never,
    index: async () => ({ list: () => [], linksTo: () => [] }) as never,
    labels: {
      folder: (folder) =>
        folder.metadata?.opened.kind === 'current' ? folder.metadata.opened.metadata.name : '?',
      page: (page) => page.title ?? 'Untitled',
    },
    changed: (spaceId) => void heard.changed.push(spaceId),
    trash: {
      spaces: async () => [{ id: SPACE, role: 'owner' }],
      adder: async () => 'owner',
      asking: () => ({
        tree: async () => TREE as never,
        ask:
          ask ??
          (async (asked) => {
            heard.asked.push(asked);
            return true;
          }),
      }),
      remove: async (_ctx, page) => {
        heard.removed.push(page.pageId);
        return 'trashed';
      },
      after: (plugin, done) => void heard.after.push([plugin, done]),
      ...more,
    },
  };
  return { pages, heard };
}

/** A session whose server lists `library` and the space's tree, and serves each file as its path. */
function session(
  library: { id: string; versions: { hash: string; manifest: object }[] }[],
  pages = phonePages().pages,
  /** What each listing waits for before it answers, with what the library holds then. */
  listed: () => Promise<unknown> = async () => {},
  /** The plugins off on this phone only. */
  offHere?: { get(): readonly string[]; set(ids: readonly string[]): void },
  /** What each file waits for before it is served, by its address. */
  filed: (url: string) => Promise<unknown> = async () => {},
  /** The frame's runtime, which a listing reads after the approvals. */
  runtime: () => Promise<string> = async () => 'runtime',
) {
  const asked: string[] = [];
  const ctx = {
    trust: { narrowed: 0, byOwnOnly: false },
    contacts: { book: { mark: { version: 1, contactsHash: 'h1' } } },
    api: {
      call: async (route: unknown) => {
        if (route === pluginRoutes.listPlugins) {
          const now = [...library];
          await listed();
          return { plugins: now };
        }
        if (route === structureRoutes.tree)
          return {
            folders: [{ id: 'folder-1', parentId: null }],
            pages: [
              { id: 'page-in', parentId: 'folder-1' },
              { id: 'page-top', parentId: null },
            ],
          };
        throw new Error('not asked of the server here');
      },
    },
  };
  const send = (async (url: string) => {
    asked.push(url);
    // One `filed` answers itself is served as it says.
    const given = await filed(url);
    if (given instanceof Response) return given;
    return new Response(`/* ${url.split('/').at(-1)} */`);
  }) as unknown as typeof fetch;
  const plugins = new PhonePlugins(
    () => ({
      ctx: ctx as never,
      server: 'https://wiki.example',
      fetch: send,
      pages,
      ...(offHere && { offHere }),
    }),
    runtime,
  );
  return { plugins, asked, ctx };
}

/** A library with a theme plugin, `dusk`, and a plugin with code and a theme, `off`. */
function themed() {
  const theme = (id: string) => ({
    id,
    name: `Theme ${id}`,
    base: 'dark',
    stylesheet: `${id}.css`,
  });
  return [
    {
      id: 'dusk',
      versions: [
        {
          hash: HASH,
          manifest: manifest('dusk', {
            ui: undefined,
            styles: [],
            blocks: [],
            inline: [],
            themes: [theme('dusk')],
          }),
        },
      ],
    },
    {
      id: 'off',
      versions: [{ hash: HASH, manifest: manifest('off', { themes: [theme('off')] }) }],
    },
  ];
}

const place = {
  page: { spaceId: SPACE, pageId: 'page-in' },
  read: async () => 'shown version',
  open: vi.fn(),
};

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return refusalOf(error).code;
  }
  return 'answered';
};

describe('the phone’s plugins', () => {
  beforeEach(() => {
    state.approvals = [];
    state.read = [];
    state.enabled = [];
    place.open.mockClear();
  });

  it('runs what the person approved and turned on, that says it works on a phone, with its files read', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: { a: 1 } },
      { id: 'off', hash: HASH, enabled: false, access: [], ownParts: [], settings: {} },
      { id: 'desk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
      { id: 'gone', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const none = { browser: 'full', desktop: 'full', phone: 'none' };
    const { plugins, asked } = session([
      { id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] },
      { id: 'off', versions: [{ hash: HASH, manifest: manifest('off') }] },
      { id: 'desk', versions: [{ hash: HASH, manifest: manifest('desk', { platforms: none }) }] },
    ]);
    const set = await plugins.set();
    expect(set.runtime).toBe('runtime');
    expect(set.plugins.map(({ plugin }) => plugin.manifest.id)).toEqual(['on']);
    expect(set.plugins[0]).toMatchObject({
      ui: '/* ui.js */',
      script: null,
      styles: ['/* look.css */'],
      settings: { a: 1 },
    });
    expect(asked).toEqual([
      'https://wiki.example/plugins/on/' + HASH + '/ui.js',
      'https://wiki.example/plugins/on/' + HASH + '/look.css',
    ]);
    // Asked again within the minute: the same listing, nothing fetched again.
    await plugins.set();
    expect(asked).toHaveLength(2);
  });

  it('offers the themes the plugins it runs have, from its listing, each with its stylesheet read', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
      { id: 'off', hash: HASH, enabled: false, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session(themed());
    // Nothing listed yet: none.
    expect(plugins.themesNow()).toEqual([]);
    await plugins.set();
    const dusk = {
      pluginId: 'dusk',
      pluginName: 'dusk',
      id: 'dusk',
      name: 'Theme dusk',
      base: 'dark',
      css: '/* dusk.css */',
    };
    // Its stylesheet is read once the listing ended.
    await vi.waitFor(() => expect(plugins.themesNow()).toEqual([dusk]));
    // The same list while nothing changed, as what draws them keeps it.
    expect(plugins.themesNow()).toBe(plugins.themesNow());
    // Turned off on another device: gone at once, before any listing.
    state.approvals = [{ ...state.approvals[0]!, enabled: false }, state.approvals[1]!];
    expect(plugins.themesNow()).toEqual([]);
  });

  it('gives a theme anew when a new version names or bases it otherwise, with the same stylesheet', async () => {
    const OTHER = 'b'.repeat(64);
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const library = themed();
    const { plugins } = session(library);
    await plugins.set();
    await vi.waitFor(() =>
      expect(plugins.themesNow().map(({ name, base }) => [name, base])).toEqual([
        ['Theme dusk', 'dark'],
      ]),
    );
    // Updated: version OTHER calls the same stylesheet Moon, on Light.
    const version = library[0]!.versions[0]!;
    const manifest = version.manifest as { themes: { name: string; base: string }[] };
    library[0]!.versions.push({
      hash: OTHER,
      manifest: {
        ...manifest,
        themes: [{ ...manifest.themes[0]!, name: 'Moon', base: 'light' }],
      } as never,
    });
    state.approvals = [{ ...state.approvals[0]!, hash: OTHER }];
    plugins.changed();
    await plugins.set();
    await vi.waitFor(() =>
      expect(plugins.themesNow().map(({ name, base }) => [name, base])).toEqual([
        ['Moon', 'light'],
      ]),
    );
  });

  it('tells the places when a listing changes what runs, not when one told of first ends', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] },
    ]);
    const told = vi.fn();
    plugins.subscribe(told);
    // The first: all that asked wait for it.
    await plugins.set();
    await Promise.resolve();
    expect(told).not.toHaveBeenCalled();
    // Changed under You: told at once, and not again as the next ends.
    plugins.changed();
    expect(told).toHaveBeenCalledTimes(1);
    await plugins.set();
    await Promise.resolve();
    expect(told).toHaveBeenCalledTimes(1);
    // A minute on, listed again with its access changed: told as it ends.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + LISTED_MS);
      state.approvals = [{ ...state.approvals[0]!, access: [{ spaceId: SPACE }] }];
      await plugins.set();
      await Promise.resolve();
      expect(told).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hears the record change on another device, and tells only when its plugins changed', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] },
    ]);
    expect((await plugins.set()).plugins).toHaveLength(1);
    const told = vi.fn();
    plugins.subscribe(told);
    // A newer record that changed nothing of its plugins, as a pin: nothing.
    plugins.recordChanged();
    await vi.waitFor(() => Promise.resolve());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(told).not.toHaveBeenCalled();
    // Its page access narrowed on another device: told, and listed again by it.
    state.approvals = [{ ...state.approvals[0]!, access: [{ spaceId: SPACE }] }];
    plugins.recordChanged();
    await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    expect((await plugins.set()).plugins[0]?.access).toEqual([{ spaceId: SPACE }]);
    // Turned off there: told again, and it runs nowhere.
    state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    plugins.recordChanged();
    await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(2));
    expect((await plugins.set()).plugins).toEqual([]);
  });

  it('lists a plugin as the record has it once every file is read, its themes too', async () => {
    state.approvals = [
      { id: 'off', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    // Turned off on another device while its files are read.
    let read = 0;
    const { plugins } = session(themed(), undefined, undefined, undefined, async () => {
      read += 1;
      state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    });
    expect((await plugins.set()).plugins).toEqual([]);
    expect(plugins.themesNow()).toEqual([]);
    // Its ui file and its stylesheet: no theme's stylesheet is read for it.
    expect(read).toBe(2);
  });

  it('shows no theme whose plugin was turned off while its stylesheet was read', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let read = false;
    const { plugins } = session(themed(), undefined, undefined, undefined, async () => {
      state.approvals = [{ ...state.approvals[0]!, enabled: false }];
      read = true;
    });
    expect((await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id)).toEqual(['dusk']);
    await vi.waitFor(() => expect(read).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(plugins.themesNow()).toEqual([]);
  });

  it('holds up no page on a slow theme stylesheet, and tells the themes as it comes (#1474)', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
      { id: 'off', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let sheet!: () => void;
    const slow = new Promise<void>((resolve) => (sheet = resolve));
    const { plugins } = session(themed(), undefined, undefined, undefined, async (url) => {
      if (url.endsWith('/dusk.css')) await slow;
    });
    const themes = vi.fn();
    const told = vi.fn();
    plugins.subscribeThemes(themes);
    plugins.subscribe(told);
    const ids = async () => (await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id);
    expect(await ids()).toEqual(['dusk', 'off']);
    // The other plugin's theme is in; dusk's waits on its stylesheet.
    await vi.waitFor(() => expect(plugins.themesNow().map(({ id }) => id)).toEqual(['off']));
    // Turned off under You while dusk's stylesheet is still read: listed at once.
    state.approvals = [state.approvals[0]!, { ...state.approvals[1]!, enabled: false }];
    plugins.changed();
    expect(await ids()).toEqual(['dusk']);
    expect(plugins.themesNow()).toEqual([]);
    // The stylesheet comes: the themes hear, the pages don't.
    const toldBefore = told.mock.calls.length;
    themes.mockClear();
    sheet();
    await vi.waitFor(() => expect(plugins.themesNow().map(({ id }) => id)).toEqual(['dusk']));
    expect(themes).toHaveBeenCalled();
    expect(told).toHaveBeenCalledTimes(toldBefore);
    plugins.end();
  });

  it('goes by a newer record heard of from another device, until the session holds one as new', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] },
    ]);
    expect((await plugins.set()).plugins).toHaveLength(1);
    const told = vi.fn();
    plugins.subscribe(told);
    // Version 2, read from the server: turned off there.
    const newer = (version: number, enabled: boolean) =>
      ({
        mark: { version, contactsHash: `h${version}` },
        approvals: [{ ...state.approvals[0]!, enabled }],
      }) as never;
    plugins.observe(newer(2, false));
    await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    expect((await plugins.set()).plugins).toEqual([]);
    // An older one heard late changes nothing.
    plugins.observe(newer(1, true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('runs none by a record out of date, though the server answers, till the session is confirmed (#1560)', async () => {
    const approval = { hash: HASH, enabled: true, access: [], ownParts: [], settings: {} };
    state.approvals = [
      { id: 'on', ...approval },
      { id: 'tally', ...approval },
    ];
    // Off here, and installed since the record kept here, which doesn't name it.
    let kept: readonly string[] = ['shelf'];
    const offHere = { get: () => kept, set: (ids: readonly string[]) => void (kept = ids) };
    const version = (id: string) => ({ id, versions: [{ hash: HASH, manifest: manifest(id) }] });
    const { plugins, asked, ctx } = session(
      ['on', 'tally', 'shelf'].map(version),
      undefined,
      undefined,
      offHere,
    );
    ctx.trust = { ...ctx.trust, byOwnOnly: true };
    // Online already, but not confirmed.
    expect((await plugins.set()).plugins).toEqual([]);
    expect(
      await refusal(plugins.answer({ pluginId: 'on', version: HASH }, 'pages.read', [], place)),
    ).toBe('unloaded');
    expect(asked).toEqual([]);
    // Confirmed, by a record that turned one off elsewhere.
    ctx.trust = { ...ctx.trust, byOwnOnly: false };
    state.approvals = [
      { id: 'on', ...approval },
      { id: 'tally', ...approval, enabled: false },
      { id: 'shelf', ...approval },
    ];
    const told = vi.fn();
    plugins.subscribe(told);
    plugins.reachable(true);
    await vi.waitFor(() => expect(told).toHaveBeenCalled());
    expect((await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id)).toEqual(['on']);
    expect(kept).toEqual(['shelf']);
  });

  it('lists them again though the session was confirmed as the first listing ran, by the same record (#1560)', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    // Confirmed once the listing read the approvals, as it waits for the frame's runtime.
    const { plugins, ctx } = session(
      [{ id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] }],
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        ctx.trust = { ...ctx.trust, byOwnOnly: false };
        plugins.reachable(true);
        return 'runtime';
      },
    );
    ctx.trust = { ...ctx.trust, byOwnOnly: true };
    vi.useFakeTimers();
    try {
      expect((await plugins.set()).plugins).toEqual([]);
      // Nothing else asks, well within the minute a listing stands.
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await plugins.set()).plugins).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a choice off on this phone while its removal is seen only in a newer record', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let kept: readonly string[] = ['on'];
    const offHere = { get: () => kept, set: (ids: readonly string[]) => void (kept = ids) };
    const { plugins } = session(
      [{ id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] }],
      undefined,
      undefined,
      offHere,
    );
    expect((await plugins.set()).plugins).toEqual([]);
    // Removed on another device, heard of: it doesn't run, and the choice stays kept.
    plugins.observe({ mark: { version: 2, contactsHash: 'h2' }, approvals: [] } as never);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await plugins.set()).plugins).toEqual([]);
    expect(kept).toEqual(['on']);
    // The session's own record drops it too (a write of its own merged the
    // removal), while a newer unrelated version is heard of: forgotten.
    state.approvals = [];
    plugins.observe({ mark: { version: 3, contactsHash: 'h3' }, approvals: [] } as never);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await plugins.set();
    expect(kept).toEqual([]);
  });

  it('runs a plugin reinstalled elsewhere once the session’s record forgets it was off here', async () => {
    const dusk = { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} };
    state.approvals = [dusk];
    let kept: readonly string[] = ['on'];
    const offHere = { get: () => kept, set: (ids: readonly string[]) => void (kept = ids) };
    const { plugins } = session(
      [{ id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] }],
      undefined,
      undefined,
      offHere,
    );
    expect((await plugins.set()).plugins).toEqual([]);
    const told = vi.fn();
    plugins.subscribe(told);
    // Removed on another device, then reinstalled there (version 4), heard
    // of while this phone's own write, which merges the removal, is still
    // on its way: the session's record still approves it, so it stays off here.
    plugins.observe({ mark: { version: 4, contactsHash: 'h4' }, approvals: [dusk] } as never);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await plugins.set()).plugins).toEqual([]);
    // The write lands (version 3, without it): the choice is forgotten, the
    // places are told, and the reinstalled plugin runs.
    state.approvals = [];
    const before = told.mock.calls.length;
    plugins.recordChanged();
    await vi.waitFor(() => expect(told.mock.calls.length).toBeGreaterThan(before));
    expect(kept).toEqual([]);
    expect((await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id)).toEqual(['on']);
  });

  it('lists a plugin left out again while a theme’s stylesheet is still read', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
      { id: 'off', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let sheet!: () => void;
    const slow = new Promise<void>((resolve) => (sheet = resolve));
    let missing = true;
    const listings = vi.fn(async () => {});
    vi.useFakeTimers();
    try {
      const { plugins } = session(themed(), undefined, listings, undefined, async (url) => {
        if (url.endsWith('/dusk.css')) await slow;
        if (url.endsWith('/off/' + HASH + '/ui.js') && missing)
          return new Response('gone for now', { status: 503 });
      });
      plugins.reachable(true);
      const ids = async () => (await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id);
      expect(await ids()).toEqual(['dusk']);
      missing = false;
      const told = vi.fn();
      plugins.subscribe(told);
      // Not before its pause.
      await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS - 1);
      expect(listings).toHaveBeenCalledTimes(1);
      // Then asked again, while dusk's stylesheet is still held.
      await vi.advanceTimersByTimeAsync(1);
      expect(listings).toHaveBeenCalledTimes(2);
      expect(told).toHaveBeenCalledTimes(1);
      expect(await ids()).toEqual(['dusk', 'off']);
      sheet();
      plugins.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists again while the server can be reached, after a listing that left a file out', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    // The connection goes as the theme's stylesheet is read, once.
    let failing = true;
    const { plugins } = session(themed(), undefined, undefined, undefined, async () => {
      if (failing) throw new Error('offline');
    });
    const told = vi.fn();
    plugins.subscribeThemes(told);
    // The plugin runs; its theme is left out.
    expect((await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id)).toEqual(['dusk']);
    expect(plugins.themesNow()).toEqual([]);
    // Not reachable yet: nothing more is asked.
    await new Promise((resolve) => setTimeout(resolve, 10));
    failing = false;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(told).not.toHaveBeenCalled();
    // Reachable: listed again at once, told, and the theme is there.
    plugins.reachable(true);
    await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    expect(plugins.themesNow().map(({ id }) => id)).toEqual(['dusk']);
    plugins.end();
  });

  it('never lists again for a file too large to use, nor reads it again', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let reads = 0;
    const listings = vi.fn(async () => {});
    vi.useFakeTimers();
    try {
      const { plugins } = session(themed(), undefined, listings, undefined, async () => {
        reads += 1;
        return new Response('x'.repeat(FILE_LIMIT + 1));
      });
      plugins.reachable(true);
      await plugins.set();
      await vi.advanceTimersByTimeAsync(LISTED_MS * 3);
      expect(reads).toBe(1);
      expect(listings).toHaveBeenCalledTimes(1);
      expect(plugins.themesNow()).toEqual([]);
      plugins.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tries again after a pause while each listing still leaves something out', async () => {
    state.approvals = [
      { id: 'dusk', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let tries = 0;
    vi.useFakeTimers();
    try {
      const { plugins } = session(themed(), undefined, undefined, undefined, async () => {
        tries += 1;
        if (tries < 3) throw new Error('offline');
      });
      plugins.reachable(true);
      await plugins.set().catch(() => null);
      await vi.advanceTimersByTimeAsync(0);
      expect(tries).toBe(1);
      // A pause, then again; a longer one, then again, which works.
      await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
      expect(tries).toBe(2);
      await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
      expect(tries).toBe(2);
      await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
      expect(tries).toBe(3);
      expect(plugins.themesNow().map(({ id }) => id)).toEqual(['dusk']);
      // Complete: nothing more.
      await vi.advanceTimersByTimeAsync(LISTED_MS * 2);
      expect(tries).toBe(3);
      // Unreachable, nothing is tried; once it can be reached again, only if short.
      plugins.reachable(false);
      plugins.reachable(true);
      await vi.advanceTimersByTimeAsync(LISTED_MS);
      expect(tries).toBe(3);
      plugins.end();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists afresh and tells the pages when the person changes their plugins under You', async () => {
    state.approvals = [
      { id: 'on', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'on', versions: [{ hash: HASH, manifest: manifest('on') }] },
    ]);
    expect((await plugins.set()).plugins).toHaveLength(1);
    const told = vi.fn();
    plugins.subscribe(told);
    // Turned off under You: the record says so, and the pages ask again.
    state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    plugins.changed();
    expect(told).toHaveBeenCalledTimes(1);
    expect(plugins.changes()).toBe(1);
    expect((await plugins.set()).plugins).toEqual([]);
    // Once the session ends, nothing is told.
    plugins.end();
    plugins.changed();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('says a plugin that doesn’t state its devices runs on a phone, as the web runs it', () => {
    const plugin = (platforms?: object) => ({ manifest: { platforms } }) as never;
    expect(runsOnPhone(plugin(undefined))).toBe(true);
    expect(runsOnPhone(plugin({ phone: 'partial' }))).toBe(true);
    expect(runsOnPhone(plugin({ phone: 'none' }))).toBe(false);
  });

  it('reads a page only where its page access reaches, as the person set it now', async () => {
    state.approvals = [
      {
        id: 'reader',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: 'folder-1', access: 'read' }],
        ownParts: [],
        settings: {},
      },
    ];
    const { plugins } = session([
      { id: 'reader', versions: [{ hash: HASH, manifest: manifest('reader') }] },
    ]);
    const read = (pageId: string, spaceId = SPACE) =>
      plugins.answer(as('reader'), 'pages.read', [{ spaceId, pageId }], place);
    expect(await read('page-in')).toEqual({ title: 'Read', pluginId: 'reader' });
    // Outside the folder it may read, in a space it has none of, or no such page.
    expect(await refusal(read('page-top'))).toBe('not-granted');
    expect(await refusal(read('page-in', OTHER))).toBe('not-granted');
    expect(await refusal(read('page-nowhere'))).toBe('not-found');
    expect(await refusal(plugins.answer(as('reader'), 'pages.read', [{ pageId: 1 }], place))).toBe(
      'invalid',
    );
    // Taken away on another device: refused at once.
    state.approvals = [{ ...state.approvals[0]!, access: [] }];
    expect(await refusal(read('page-in'))).toBe('not-granted');
    expect(state.read).toEqual([['reader', { spaceId: SPACE, pageId: 'page-in' }]]);
  });

  it('refuses a plugin it doesn’t run, and what the phone can’t do yet', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    expect(await refusal(plugins.answer(as('other'), 'pages.read', [], place))).toBe('unloaded');
    expect(await refusal(plugins.answer(as('one'), 'pages.toString', [], place))).toBe(
      'unsupported',
    );
    expect(
      await refusal(plugins.answer(as('one'), 'app.navigate', [{ kind: 'settings' }], place)),
    ).toBe('unsupported');
  });

  it('reads the page shown only through its own handle, and opens a page it navigates to', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    expect(await plugins.answer(as('one'), 'handle.read', [place.page], place)).toBe(
      'shown version',
    );
    expect(
      await refusal(
        plugins.answer(as('one'), 'handle.read', [{ spaceId: SPACE, pageId: 'page-top' }], place),
      ),
    ).toBe('invalid');
    await plugins.answer(
      as('one'),
      'app.navigate',
      [{ kind: 'page', spaceId: SPACE, pageId: 'page-top' }],
      place,
    );
    expect(place.open).toHaveBeenCalledWith({ spaceId: SPACE, pageId: 'page-top' });
    // In the version it names; a page named wrongly is invalid, as the SDK says.
    await plugins.answer(
      as('one'),
      'app.navigate',
      [{ kind: 'page', spaceId: SPACE, pageId: 'page-top', version: 'draft' }],
      place,
    );
    expect(place.open).toHaveBeenLastCalledWith({
      spaceId: SPACE,
      pageId: 'page-top',
      version: 'draft',
    });
    expect(
      await refusal(
        plugins.answer(
          as('one'),
          'app.navigate',
          [{ kind: 'page', spaceId: 'agent-x', pageId: 'p' }],
          place,
        ),
      ),
    ).toBe('invalid');
  });

  it('opens one of the plugin’s own pages it navigates to, where the place can show one', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    const openView = vi.fn(() => true);
    const here = { ...place, openView };
    // As the page's runtime names it: the plugin whose page it is.
    const to = (more: object) => [{ kind: 'plugin', pluginId: 'one', viewId: 'home', ...more }];
    expect(await plugins.answer(as(''), 'app.navigate', to({}), here)).toBeNull();
    // Said without why: neither a tap nor its start, for the place to weigh.
    expect(openView).toHaveBeenCalledWith(
      { pluginId: 'one', viewId: 'home' },
      { activated: false, starting: false, home: false },
    );
    expect(await refusal(plugins.answer(as(''), 'app.navigate', to({ viewId: 3 }), here))).toBe(
      'invalid',
    );
    expect(
      await refusal(plugins.answer(as(''), 'app.navigate', to({ pluginId: 'gone' }), here)),
    ).toBe('unloaded');
    // A place that can't show one.
    expect(await refusal(plugins.answer(as(''), 'app.navigate', to({}), place))).toBe(
      'unsupported',
    );
    // Turned off since it was listed, as the record says now.
    state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    expect(await refusal(plugins.answer(as(''), 'app.navigate', to({}), here))).toBe('unloaded');
    // No page is shown on a plugin's own page: its handle reads nothing.
    state.approvals = [{ ...state.approvals[0]!, enabled: true }];
    expect(
      await refusal(
        plugins.answer(as('one'), 'handle.read', [{ spaceId: SPACE, pageId: 'page-in' }], {
          ...here,
          page: null,
        }),
      ),
    ).toBe('invalid');
  });

  it('opens a plugin’s page as it starts once a session, and on every tap', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    const opened: unknown[] = [];
    let front = true;
    const here = {
      ...place,
      openView: (view: unknown, why: unknown) => {
        if (!front) return false;
        opened.push([view, why]);
        return true;
      },
    };
    const go = (why: object) =>
      plugins.answer(
        as(''),
        'app.navigate',
        [{ kind: 'plugin', pluginId: 'one', viewId: 'home' }, why],
        here,
      );
    const starting = { activated: false, starting: true, home: true };
    // Not in front as it starts: nothing opened, so its start may open one later.
    front = false;
    expect(await go(starting)).toBeNull();
    front = true;
    expect(await go(starting)).toBeNull();
    // Each page starts the plugins again: their start opens nothing more,
    // answered as done, so a plugin waiting on it in `activate` starts.
    expect(await go(starting)).toBeNull();
    // The person's taps open it whenever.
    expect(await go({ activated: true, starting: false, home: false })).toBeNull();
    expect(await go({ activated: true, starting: false, home: false })).toBeNull();
    expect(opened).toHaveLength(3);
  });

  it('turns a plugin off for the account, and tells the pages to list again', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    const told = vi.fn();
    plugins.subscribe(told);
    await plugins.answer(as('one'), 'enable', [false], place);
    expect(state.enabled).toEqual([['one', false]]);
    expect(told).toHaveBeenCalledOnce();
    expect(await refusal(plugins.answer(as('one'), 'enable', ['no'], place))).toBe('invalid');
  });

  it('lists a space’s tree as the Pages tab shows it, only where its page access reaches', async () => {
    state.approvals = [
      {
        id: 'reader',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: 'folder-1', access: 'read' }],
        ownParts: [],
        settings: {},
      },
    ];
    const { plugins } = session([
      { id: 'reader', versions: [{ hash: HASH, manifest: manifest('reader') }] },
    ]);
    expect(await plugins.answer(as('reader'), 'pages.tree', [SPACE], place)).toEqual([
      { kind: 'folder', spaceId: SPACE, folderId: 'folder-1', name: 'Notes', parentId: null },
      { kind: 'page', spaceId: SPACE, pageId: 'page-in', title: 'Inside', parentId: 'folder-1' },
    ]);
    expect(await plugins.answer(as('reader'), 'pages.tree', [OTHER], place)).toEqual([]);
    expect(await plugins.answer(as('reader'), 'pages.index', [SPACE], place)).toEqual([]);
  });

  it('saves a draft open in the editor through it, as the person’s next edit', async () => {
    state.approvals = [
      {
        id: 'writer',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const { plugins } = session([
      {
        id: 'writer',
        versions: [{ hash: HASH, manifest: manifest('writer', { access: 'write' }) }],
      },
    ]);
    const revised: unknown[] = [];
    const flushed = vi.fn(async () => {});
    const closeDraft = draftOpened({
      page: { spaceId: SPACE, pageId: 'page-in' },
      flush: flushed,
      revise: async (base, changes) => {
        revised.push([base, changes]);
        if (base !== 'rev-1') throw new PluginRefusal('conflict', 'Changed');
        return 'rev-2';
      },
    });
    try {
      const page = { spaceId: SPACE, pageId: 'page-in' };
      expect(
        await plugins.answer(
          as('writer'),
          'pages.saveDraft',
          [page, { base: 'rev-1', markdown: 'New', data: { n: 1 } }],
          place,
        ),
      ).toEqual({ title: 'Shown', pluginId: 'writer', version: 'draft', revision: 'rev-2' });
      // Its data in its own namespace only, as the web's draft view takes it.
      expect(revised).toEqual([
        ['rev-1', { markdown: 'New', extensions: { 'plugin.writer': { n: 1 } } }],
      ]);
      // On a draft that changed since: the editor's refusal, as the SDK's.
      expect(
        await refusal(
          plugins.answer(
            as('writer'),
            'pages.saveDraft',
            [page, { base: 'rev-0', title: 'T' }],
            place,
          ),
        ),
      ).toBe('conflict');
    } finally {
      closeDraft();
    }
  });

  it('saves at most 30 times a minute for a plugin, as the web’s host', async () => {
    state.approvals = [
      {
        id: 'writer',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const { plugins } = session([
      {
        id: 'writer',
        versions: [{ hash: HASH, manifest: manifest('writer', { access: 'write' }) }],
      },
    ]);
    const closeDraft = draftOpened({
      page: { spaceId: SPACE, pageId: 'page-in' },
      flush: async () => {},
      revise: async () => 'rev-2',
    });
    try {
      const save = () =>
        refusal(
          plugins.answer(
            as('writer'),
            'pages.saveDraft',
            [
              { spaceId: SPACE, pageId: 'page-in' },
              { base: 'rev-1', markdown: 'x' },
            ],
            place,
          ),
        );
      for (let at = 0; at < 30; at += 1) expect(await save()).toBe('answered');
      expect(await save()).toBe('rate-limited');
    } finally {
      closeDraft();
    }
  });

  it('counts its settings with its page writes, and refuses a change the editor can’t hold', async () => {
    state.approvals = [
      {
        id: 'writer',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const { plugins } = session([
      {
        id: 'writer',
        versions: [{ hash: HASH, manifest: manifest('writer', { access: 'write' }) }],
      },
    ]);
    const revised: unknown[] = [];
    const closeDraft = draftOpened({
      page: { spaceId: SPACE, pageId: 'page-in' },
      flush: async () => {},
      revise: async (_base, changes) => {
        revised.push(changes);
        return 'rev-2';
      },
    });
    try {
      const page = { spaceId: SPACE, pageId: 'page-in' };
      // A year as a title: refused before the editor gets it.
      expect(
        await refusal(
          plugins.answer(
            as('writer'),
            'pages.saveDraft',
            [page, { base: 'rev-1', title: 2026 }],
            place,
          ),
        ),
      ).toBe('invalid');
      expect(revised).toEqual([]);
      // 29 more writes this minute (the refused save counted one), then its settings: refused.
      for (let at = 0; at < 29; at += 1)
        await plugins.answer(
          as('writer'),
          'pages.saveDraft',
          [page, { base: 'rev-1', markdown: 'x' }],
          place,
        );
      expect(await refusal(plugins.answer(as('writer'), 'settings.set', [{ a: 1 }], place))).toBe(
        'rate-limited',
      );
    } finally {
      closeDraft();
    }
  });

  it('keeps counting its writes this minute once its page access narrows (#1470)', async () => {
    const approval = {
      id: 'writer',
      hash: HASH,
      enabled: true,
      access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
      ownParts: [],
      settings: {},
    };
    state.approvals = [approval];
    const { plugins } = session([
      {
        id: 'writer',
        versions: [{ hash: HASH, manifest: manifest('writer', { access: 'write' }) }],
      },
    ]);
    for (let at = 0; at < 30; at += 1)
      await plugins.answer(as('writer'), 'settings.set', [{}], place);
    // Narrowed under You: the places are told, and what it asked before fails.
    state.approvals = [{ ...approval, access: [{ ...approval.access[0]!, folderId: 'folder-1' }] }];
    plugins.changed();
    await plugins.set();
    expect(await refusal(plugins.answer(as('writer'), 'settings.set', [{}], place))).toBe(
      'rate-limited',
    );
  });

  it('lets one start of a version a session make the writes it makes as it starts (#1469)', async () => {
    const NEWER = 'b'.repeat(64);
    const approval = {
      id: 'starter',
      hash: HASH,
      enabled: true,
      access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
      ownParts: [],
      settings: {},
    };
    state.approvals = [approval];
    const { plugins } = session([
      {
        id: 'starter',
        versions: [
          { hash: HASH, manifest: manifest('starter', { access: 'write' }) },
          { hash: NEWER, manifest: manifest('starter', { access: 'write', version: '2.0.0' }) },
        ],
      },
    ]);
    const claim = (start: unknown, version = HASH) =>
      plugins.answer(as('starter', version), 'start.writes', [start], place);
    // The first to ask makes them; it may ask again; any other page's start doesn't.
    expect(await claim('page-a-1')).toBe(true);
    expect(await claim('page-b-1')).toBe(false);
    expect(await claim('page-a-1')).toBe(true);
    for (const odd of ['', 7, null, 'x'.repeat(101)])
      expect(await refusal(claim(odd))).toBe('invalid');
    // Started again as its page access narrows: the web starts it once, so it makes none.
    state.approvals = [{ ...approval, access: [{ ...approval.access[0]!, folderId: 'folder-1' }] }];
    plugins.changed();
    await plugins.set();
    expect(await claim('page-a-2')).toBe(false);
    expect(await claim('page-a-1')).toBe(true);
    // Updated: the new version's first start makes them, as the web starts it afresh.
    state.approvals = [{ ...approval, hash: NEWER }];
    plugins.changed();
    await plugins.set();
    expect(await refusal(claim('page-a-1'))).toBe('unloaded');
    expect(await claim('page-c-1', NEWER)).toBe(true);
    expect(await claim('page-a-3', NEWER)).toBe(false);
    // Turned off and on again: started afresh, as on the web.
    await plugins.answer(as('starter', NEWER), 'enable', [false], place);
    state.approvals = [{ ...approval, hash: NEWER, enabled: false }];
    expect(await refusal(claim('page-d-1', NEWER))).toBe('unloaded');
    state.approvals = [{ ...approval, hash: NEWER }];
    plugins.changed();
    await plugins.set();
    expect(await claim('page-d-1', NEWER)).toBe(true);
    // A page's own call names no plugin, so it has no start.
    expect(await refusal(plugins.answer(as(''), 'start.writes', ['page-a-1'], place))).toBe(
      'unloaded',
    );
  });

  it('moves pages to the trash once the person agrees, and leaves a page it took', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const { pages, heard } = phonePages();
    const { plugins, ctx } = session(library, pages);
    const left = vi.fn();
    const here = { ...place, left };
    const both = [
      { spaceId: SPACE, pageId: 'page-in' },
      { spaceId: SPACE, pageId: 'page-top' },
    ];
    expect(await plugins.answer(as('tidy'), 'pages.trash', [both], here)).toBe(true);
    expect(heard.asked).toEqual([
      {
        plugin: 'tidy',
        pages: [
          { title: 'Inside', folders: ['Notes'] },
          { title: 'Top', folders: [] },
        ],
      },
    ]);
    expect(heard.removed).toEqual(['page-in', 'page-top']);
    expect(left).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'page-in' }));
    // Noted for the session, so an editor of it, open or still opening, takes it as gone (#1395).
    expect(takenAway(ctx as never, 'page-in')?.refused).toBe(true);
    expect(heard.after).toEqual([
      ['tidy', expect.objectContaining({ trashed: ['page-in', 'page-top'], waiting: 0 })],
    ]);
    // A folder's ID would take what is in it: refused before anything is asked.
    expect(
      await refusal(
        plugins.answer(as('tidy'), 'pages.trash', [[{ spaceId: SPACE, pageId: 'folder-1' }]], here),
      ),
    ).toBe('not-found');
    expect(heard.asked).toHaveLength(1);
  });

  it('saves what an open editor holds before its page goes, and moves nothing if it can’t', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const steps: string[] = [];
    let saves = true;
    const closeDraft = draftOpened({
      page: { spaceId: SPACE, pageId: 'page-in' },
      flush: async () => {
        steps.push('saved');
        if (!saves) throw new PluginRefusal('conflict', 'Someone saved this page since');
      },
      revise: async () => 'rev',
    });
    try {
      const one = [[{ spaceId: SPACE, pageId: 'page-in' }]];
      const went = phonePages({
        remove: async () => {
          steps.push('removed');
          return 'trashed';
        },
      });
      const { plugins } = session(library, went.pages);
      expect(await plugins.answer(as('tidy'), 'pages.trash', one, place)).toBe(true);
      expect(steps).toEqual(['saved', 'removed']);
      steps.length = 0;
      saves = false;
      expect(await refusal(plugins.answer(as('tidy'), 'pages.trash', one, place))).toBe('conflict');
      expect(steps).toEqual(['saved']);
    } finally {
      closeDraft();
    }
  });

  it('never starts a plugin again from a listing made before it was turned off', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const { plugins } = session(library);
    // Listed while it was on; turned off on another device since.
    await plugins.set();
    state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    expect(await refusal(plugins.answer(as('tidy'), 'pages.tree', [SPACE], place))).toBe(
      'unloaded',
    );
  });

  it('unloads a plugin turned off under You at once, with no page listing again', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    let asked = false;
    const waiting = phonePages({
      ask: (_asked, signal) =>
        new Promise<boolean>((resolve) => {
          asked = true;
          signal.addEventListener('abort', () => resolve(false), { once: true });
        }),
    });
    const { plugins } = session(library, waiting.pages);
    const trashing = plugins.answer(
      as('tidy'),
      'pages.trash',
      [[{ spaceId: SPACE, pageId: 'page-top' }]],
      place,
    );
    await vi.waitFor(() => expect(asked).toBe(true));
    state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    plugins.changed();
    expect(await refusal(trashing)).toBe('unloaded');
  });

  it('stops a batch once the record turns its plugin off, or a listing no longer has it', async () => {
    const approve = () => {
      state.approvals = [
        {
          id: 'tidy',
          hash: HASH,
          enabled: true,
          access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
          ownParts: [],
          settings: {},
        },
      ];
    };
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const both = [
      [
        { spaceId: SPACE, pageId: 'page-in' },
        { spaceId: SPACE, pageId: 'page-top' },
      ],
    ];
    // Turned off on another device, heard by a later read of the record.
    approve();
    const off = phonePages({
      remove: async (_ctx, page) => {
        off.heard.removed.push(page.pageId);
        state.approvals = [{ ...state.approvals[0]!, enabled: false }];
        return 'trashed';
      },
    });
    const first = session(library, off.pages).plugins;
    expect(await refusal(first.answer(as('tidy'), 'pages.trash', both, place))).toBe('unloaded');
    expect(off.heard.removed).toEqual(['page-in']);
    // Its version taken out of the library: the next listing doesn't list it.
    approve();
    let plugins!: PhonePlugins;
    const gone = phonePages({
      remove: async (_ctx, page) => {
        gone.heard.removed.push(page.pageId);
        library.length = 0;
        plugins.changed();
        await plugins.set();
        return 'trashed';
      },
    });
    plugins = session(library, gone.pages).plugins;
    expect(await refusal(plugins.answer(as('tidy'), 'pages.trash', both, place))).toBe('unloaded');
    expect(gone.heard.removed).toEqual(['page-in']);
  });

  it('lists one at a time, so what the last listing that ended runs holds', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const gates: (() => void)[] = [];
    const { plugins } = session(
      library,
      phonePages().pages,
      () => new Promise<void>((resolve) => gates.push(resolve)),
    );
    // A call waits on a listing that still has it.
    const call = plugins.answer(as('tidy'), 'pages.tree', [SPACE], place);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    // Its version leaves the library: the next listing waits for the first.
    library.length = 0;
    plugins.changed();
    const newer = plugins.set();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gates).toHaveLength(1);
    gates[0]!();
    expect(await refusal(call)).toBe('answered');
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]!();
    await newer;
    expect(await refusal(plugins.answer(as('tidy'), 'pages.tree', [SPACE], place))).toBe(
      'unloaded',
    );
  });

  it('stops what a plugin has under way once a call finds it turned off elsewhere', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    let asked = false;
    const waiting = phonePages({
      ask: (_asked, signal) =>
        new Promise<boolean>((resolve) => {
          asked = true;
          signal.addEventListener('abort', () => resolve(false), { once: true });
        }),
    });
    const { plugins } = session(library, waiting.pages);
    const trashing = plugins.answer(
      as('tidy'),
      'pages.trash',
      [[{ spaceId: SPACE, pageId: 'page-top' }]],
      place,
    );
    await vi.waitFor(() => expect(asked).toBe(true));
    // Turned off on another device, heard with the record; nothing told the plugins.
    state.approvals = [{ ...state.approvals[0]!, enabled: false }];
    expect(await refusal(plugins.answer(as('tidy'), 'pages.tree', [SPACE], place))).toBe(
      'unloaded',
    );
    expect(await refusal(trashing)).toBe('unloaded');
  });

  it('shows what a plugin wrote at once, and unloads one no longer installed', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const closeDraft = draftOpened({
      page: { spaceId: SPACE, pageId: 'page-in' },
      flush: async () => {},
      revise: async () => 'rev-2',
    });
    let asked: (() => void) | null = null;
    const waiting = phonePages({
      ask: (_asked, signal) =>
        new Promise<boolean>((resolve) => {
          asked = () => {};
          signal.addEventListener('abort', () => resolve(false), { once: true });
        }),
    });
    const { plugins } = session(library, waiting.pages);
    try {
      await plugins.answer(
        as('tidy'),
        'pages.saveDraft',
        [
          { spaceId: SPACE, pageId: 'page-in' },
          { base: 'rev-1', markdown: 'x' },
        ],
        place,
      );
      expect(waiting.heard.changed).toEqual([SPACE]);
      const trashing = plugins.answer(
        as('tidy'),
        'pages.trash',
        [[{ spaceId: SPACE, pageId: 'page-top' }]],
        place,
      );
      await vi.waitFor(() => expect(asked).not.toBeNull());
      // Removed under You, the only one installed: listed afresh, it is unloaded.
      state.approvals = [];
      plugins.changed();
      await plugins.set();
      expect(await refusal(trashing)).toBe('unloaded');
    } finally {
      closeDraft();
    }
  });

  it('moves nothing to the trash where the person isn’t an owner, or says no', async () => {
    state.approvals = [
      {
        id: 'tidy',
        hash: HASH,
        enabled: true,
        access: [{ spaceId: SPACE, folderId: null, access: 'write' }],
        ownParts: [],
        settings: {},
      },
    ];
    const library = [
      { id: 'tidy', versions: [{ hash: HASH, manifest: manifest('tidy', { access: 'write' }) }] },
    ];
    const one = [[{ spaceId: SPACE, pageId: 'page-in' }]];
    const member = phonePages({ spaces: async () => [{ id: SPACE, role: 'editor' }] });
    const asMember = session(library, member.pages).plugins;
    expect(await refusal(asMember.answer(as('tidy'), 'pages.trash', one, place))).toBe('forbidden');
    const no = phonePages({ ask: async () => false });
    expect(
      await session(library, no.pages).plugins.answer(as('tidy'), 'pages.trash', one, place),
    ).toBe(false);
    expect([...member.heard.removed, ...no.heard.removed]).toEqual([]);
  });

  it('answers a call as the version its page runs, refusing one an update replaced (#1394)', async () => {
    const NEWER = 'b'.repeat(64);
    const approval = {
      id: 'reader',
      hash: HASH,
      enabled: true,
      access: [{ spaceId: SPACE, folderId: null, access: 'read' }],
      ownParts: [],
      settings: {},
    };
    state.approvals = [approval];
    const { plugins } = session([
      {
        id: 'reader',
        versions: [
          { hash: HASH, manifest: manifest('reader') },
          { hash: NEWER, manifest: manifest('reader', { version: '2.0.0' }) },
        ],
      },
    ]);
    const read = (version: string) =>
      plugins.answer(as('reader', version), 'pages.read', [place.page], place);
    expect(await read(HASH)).toEqual({ title: 'Read', pluginId: 'reader' });
    // Updated under You: a page still runs the version before until it hears.
    state.approvals = [{ ...approval, hash: NEWER }];
    plugins.changed();
    expect(await refusal(read(HASH))).toBe('unloaded');
    for (const [call, args] of [
      ['handle.read', [place.page]],
      ['settings.set', [{}]],
      ['app.spaces', []],
      ['enable', [false]],
    ] as const)
      expect(await refusal(plugins.answer(as('reader', HASH), call, [...args], place))).toBe(
        'unloaded',
      );
    expect(state.enabled).toEqual([]);
    // Updated on another device, as the record says before any listing: refused too.
    const THIRD = 'c'.repeat(64);
    state.approvals = [{ ...approval, hash: THIRD }];
    expect(
      await refusal(plugins.answer(as('reader', NEWER), 'handle.read', [place.page], place)),
    ).toBe('unloaded');
    state.approvals = [{ ...approval, hash: NEWER }];
    // The page that heard runs the new version, which is answered.
    expect(await read(NEWER)).toEqual({ title: 'Read', pluginId: 'reader' });
    // A call naming no version is no plugin's.
    expect(await refusal(plugins.answer(as('reader', ''), 'pages.read', [place.page], place))).toBe(
      'unloaded',
    );
  });

  it('keeps a plugin off on this phone out of what runs, and forgets one removed', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
      { id: 'two', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let off: readonly string[] = ['two', 'removed'];
    const offHere = { get: () => off, set: (ids: readonly string[]) => void (off = ids) };
    const { plugins } = session(
      [
        { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
        { id: 'two', versions: [{ hash: HASH, manifest: manifest('two') }] },
      ],
      undefined,
      undefined,
      offHere,
    );
    const ids = async () => (await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id);
    expect(await ids()).toEqual(['one']);
    expect(off).toEqual(['two']);
    const tree = (id: string) => plugins.answer(as(id), 'pages.tree', [SPACE], place);
    expect(await refusal(tree('two'))).toBe('unloaded');
    // Turned off here while it runs: what it asks from then on is refused.
    expect(await tree('one')).toEqual([]);
    off = ['two', 'one'];
    expect(await refusal(tree('one'))).toBe('unloaded');
    off = [];
    plugins.changed();
    expect(await ids()).toEqual(['one', 'two']);
  });

  it('gives a read nothing it found once the plugin was replaced while it read', async () => {
    const approval = {
      id: 'one',
      hash: HASH,
      enabled: true,
      access: [],
      ownParts: [],
      settings: {},
    };
    state.approvals = [approval];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    let found!: (value: unknown) => void;
    const slow = { ...place, read: () => new Promise((resolve) => (found = resolve)) };
    const reading = plugins.answer(as('one'), 'handle.read', [place.page], slow);
    await vi.waitFor(() => expect(found).toBeDefined());
    // Updated under You while it reads.
    state.approvals = [{ ...approval, hash: 'b'.repeat(64) }];
    found('the version shown');
    expect(await refusal(reading)).toBe('unloaded');
  });

  it('refuses a call under way once its page access narrows, and answers one under wider access (#1470)', async () => {
    const whole = { spaceId: SPACE, folderId: null, access: 'read' };
    const approval = {
      id: 'lister',
      hash: HASH,
      enabled: true,
      access: [whole],
      ownParts: [],
      settings: {},
    };
    state.approvals = [approval];
    state.spaces = [{ id: SPACE, metadata: null }];
    let tree!: () => void;
    const slow = phonePages().pages;
    const { plugins } = session(
      [{ id: 'lister', versions: [{ hash: HASH, manifest: manifest('lister') }] }],
      {
        ...slow,
        tree: async (spaceId) => {
          await new Promise<void>((resolve) => (tree = resolve));
          return slow.tree(spaceId);
        },
      },
    );
    // A tree read under the whole space, then the space narrowed to a folder meanwhile.
    const listing = plugins.answer(as('lister'), 'pages.tree', [SPACE], place);
    await vi.waitFor(() => expect(tree).toBeDefined());
    state.approvals = [{ ...approval, access: [{ ...whole, folderId: 'folder-1' }] }];
    tree();
    expect(await refusal(listing)).toBe('unloaded');
    // The spaces, read as the access is narrowed again on another device.
    state.onSpaces = () => {
      state.approvals = [{ ...approval, access: [] }];
    };
    expect(await refusal(plugins.answer(as('lister'), 'app.spaces', [], place))).toBe('unloaded');
    // Asked afresh, it is answered under the access as it is now.
    state.onSpaces = null;
    expect(await plugins.answer(as('lister'), 'app.spaces', [], place)).toEqual([]);
    // Widened meanwhile, what it asked is answered, as the access it was asked under.
    state.onSpaces = () => {
      state.approvals = [approval];
    };
    expect(await plugins.answer(as('lister'), 'app.spaces', [], place)).toEqual([]);
    state.onSpaces = null;
    expect(await plugins.answer(as('lister'), 'app.spaces', [], place)).toEqual([
      { spaceId: SPACE, name: null, icon: null },
    ]);
  });

  describe('a plugin that read under access widened and narrowed back (#1485)', () => {
    const whole = { spaceId: SPACE, folderId: null, access: 'read' };
    const folder = { ...whole, folderId: 'folder-1' };
    const approval = {
      id: 'lister',
      hash: HASH,
      enabled: true,
      access: [folder],
      ownParts: [],
      settings: {},
    };
    const listed = (set: { plugins: { restart?: number; access: unknown }[] }) => set.plugins[0];
    const setUp = async () => {
      state.approvals = [approval];
      state.spaces = [{ id: SPACE, metadata: null }];
      const made = session([
        { id: 'lister', versions: [{ hash: HASH, manifest: manifest('lister') }] },
      ]);
      expect(listed(await made.plugins.set())).toMatchObject({ access: [folder], restart: 0 });
      const told = vi.fn();
      made.plugins.subscribe(told);
      return { ...made, told };
    };

    it('runs afresh when both looks at the record find it as before, the read between them', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        const { plugins, ctx, told } = await setUp();
        // Widened on another device, heard from the server before the session takes it.
        plugins.observe({
          mark: { version: 2, contactsHash: 'h2' },
          approvals: [{ ...approval, access: [whole] }],
        } as never);
        // It reads under the wider access before the page hears of it.
        expect(await plugins.answer(as('lister'), 'app.spaces', [], place)).toEqual([
          { spaceId: SPACE, name: null, icon: null },
        ]);
        // The session takes a newer record, narrowed back, before either look runs.
        ctx.contacts.book = {
          mark: { version: 3, contactsHash: 'h3' },
          approvals: [approval],
        } as never;
        plugins.recordChanged();
        vi.runAllTimers();
        vi.useRealTimers();
        await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
        expect(listed(await plugins.set())).toMatchObject({ access: [folder], restart: 1 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('runs afresh though it was turned off and on again between listings', async () => {
      const { plugins } = await setUp();
      state.approvals = [{ ...approval, access: [whole] }];
      await plugins.answer(as('lister'), 'app.spaces', [], place);
      // Off, which unloads its caller, then on again under the narrower access.
      state.approvals = [{ ...approval, enabled: false }];
      plugins.changed();
      await expect(refusal(plugins.answer(as('lister'), 'app.spaces', [], place))).resolves.toBe(
        'unloaded',
      );
      state.approvals = [approval];
      plugins.changed();
      expect(listed(await plugins.set())).toMatchObject({ access: [folder], restart: 1 });
      // Listed once since, it runs on as it is.
      plugins.changed();
      expect(listed(await plugins.set())).toMatchObject({ restart: 1 });
    });

    it('tells once where a write here takes the narrowed record, and its look follows', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        const { plugins, told } = await setUp();
        state.approvals = [{ ...approval, access: [whole] }];
        await plugins.answer(as('lister'), 'app.spaces', [], place);
        // A write of this phone's merged the record narrowed back: its screen tells first.
        state.approvals = [approval];
        plugins.changed();
        plugins.recordChanged();
        vi.runAllTimers();
        vi.useRealTimers();
        expect(listed(await plugins.set())).toMatchObject({ access: [folder], restart: 1 });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(told).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('runs on where nothing read under the wider access', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        const { plugins, told } = await setUp();
        state.approvals = [{ ...approval, access: [whole] }];
        state.approvals = [approval];
        plugins.recordChanged();
        vi.runAllTimers();
        vi.useRealTimers();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(told).not.toHaveBeenCalled();
        plugins.changed();
        expect(listed(await plugins.set())).toMatchObject({ access: [folder], restart: 0 });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('gives what runs as the record and this phone are once its files are read', async () => {
    const NEWER = 'b'.repeat(64);
    const approval = (id: string) => ({
      id,
      hash: HASH,
      enabled: true,
      access: [],
      ownParts: [],
      settings: { size: 1 },
    });
    state.approvals = [approval('one'), approval('two'), approval('three'), approval('four')];
    let off: readonly string[] = [];
    const offHere = { get: () => off, set: (ids: readonly string[]) => void (off = ids) };
    let serve!: () => void;
    const served = new Promise<void>((resolve) => (serve = resolve));
    let asked = 0;
    const library = ['one', 'two', 'three', 'four'].map((id) => ({
      id,
      versions: [
        { hash: HASH, manifest: manifest(id) },
        { hash: NEWER, manifest: manifest(id, { version: '2.0.0' }) },
      ],
    }));
    const { plugins } = session(library, undefined, undefined, offHere, () => {
      asked += 1;
      return served;
    });
    const listing = plugins.set();
    await vi.waitFor(() => expect(asked).toBeGreaterThan(0));
    // While its files are read: one turned off here, one off for the
    // account, one replaced, and one's settings changed.
    off = ['one'];
    state.approvals = [
      approval('one'),
      { ...approval('two'), enabled: false },
      { ...approval('three'), hash: NEWER },
      { ...approval('four'), settings: { size: 2 } },
    ];
    serve();
    const listed = (await listing).plugins;
    expect(listed.map(({ plugin, settings }) => [plugin.manifest.id, settings])).toEqual([
      ['four', { size: 2 }],
    ]);
  });

  it('keeps off here a plugin installed while a listing was on its way', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    let off: readonly string[] = [];
    const offHere = { get: () => off, set: (ids: readonly string[]) => void (off = ids) };
    let answer!: () => void;
    const { plugins } = session(
      [{ id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] }],
      undefined,
      () => new Promise<void>((resolve) => (answer = resolve)),
      offHere,
    );
    const listing = plugins.set();
    await vi.waitFor(() => expect(answer).toBeDefined());
    // Installed and turned off here before the listing answers.
    state.approvals = [
      ...state.approvals,
      { id: 'two', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    off = ['two'];
    answer();
    await listing;
    expect(off).toEqual(['two']);
  });

  it('refuses settings its version’s fields don’t take, as the web’s runtime does', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const fields = [{ key: 'size', label: 'Size', type: 'number', min: 1, max: 10 }];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one', { settings: fields }) }] },
    ]);
    const set = (value: unknown) => plugins.answer(as('one'), 'settings.set', [value], place);
    expect(await set({ size: 4, other: 'kept' })).toBeNull();
    expect(await refusal(set({ size: 40 }))).toBe('invalid');
    expect(await refusal(set('not an object'))).toBe('invalid');
  });

  it('answers nothing once the session ended', async () => {
    const { plugins } = session([]);
    plugins.end();
    await expect(plugins.answer(as('one'), 'pages.read', [], place)).rejects.toBeInstanceOf(
      PluginRefusal,
    );
  });

  it('gives the reader its plugins wherever a running plugin has code', () => {
    const set = (plugins: object[]) => ({ runtime: '', plugins }) as never;
    expect(runsCode(set([]))).toBe(false);
    expect(runsCode(set([{ ui: null, script: null }]))).toBe(false);
    expect(runsCode(set([{ ui: 'export default {}', script: null }]))).toBe(true);
    expect(runsCode(set([{ ui: null, script: 'register()' }]))).toBe(true);
  });

  it('finds the plugin replacing a region, unless the person keeps the app’s own there', () => {
    const plugin = (id: string, replaces: string[] | undefined, ownParts: string[] = []) => ({
      plugin: { manifest: { id, ...(replaces && { replaces }) }, ownParts },
    });
    const set = (plugins: object[]) => ({ runtime: '', plugins }) as never;
    expect(replacerOf(set([plugin('a', undefined)]), 'search.results')).toBeNull();
    expect(
      replacerOf(
        set([plugin('a', ['space.home']), plugin('b', ['search.results'])]),
        'search.results',
      )?.manifest.id,
    ).toBe('b');
    expect(
      replacerOf(set([plugin('b', ['search.results'], ['search.results'])]), 'search.results'),
    ).toBeNull();
  });

  it('gives a plugin replacing the search results them only where it can read every one, as set now', async () => {
    const finder = (access: unknown[], ownParts: string[] = []) => ({
      id: 'finder',
      hash: HASH,
      enabled: true,
      access,
      ownParts,
      settings: {},
    });
    const inFolder = [{ spaceId: SPACE, folderId: 'folder-1', access: 'read' }];
    state.spaces = [{ id: SPACE, metadata: null }];
    state.approvals = [finder(inFolder)];
    const { plugins } = session([
      {
        id: 'finder',
        versions: [{ hash: HASH, manifest: manifest('finder', { replaces: ['search.results'] }) }],
      },
      { id: 'other', versions: [{ hash: HASH, manifest: manifest('other') }] },
    ]);
    const result = (pageId: string) => ({ spaceId: SPACE, pageId, title: pageId, draft: false });
    const inside = { query: 'soup', results: [result('page-in')] };
    expect(await plugins.searchResultsFor('finder', inside)).toEqual({
      props: inside,
      binding: JSON.stringify([HASH, inFolder]),
    });
    // One result it can't read: nothing, so none goes missing.
    expect(
      await plugins.searchResultsFor('finder', {
        query: 'soup',
        results: [result('page-in'), result('page-top')],
      }),
    ).toBeNull();
    // Turned off on another device, the listing not renewed yet: nothing,
    // with no results to read too.
    state.approvals = [{ ...finder(inFolder), enabled: false }];
    expect(await plugins.searchResultsFor('finder', { query: 'none', results: [] })).toBeNull();
    state.approvals = [finder(inFolder)];
    expect(await plugins.searchResultsFor('finder', { query: 'none', results: [] })).toMatchObject({
      props: { query: 'none', results: [] },
    });
    // Turned off while its results were checked: nothing.
    state.onSpaces = () => {
      state.approvals = [{ ...finder(inFolder), enabled: false }];
    };
    expect(await plugins.searchResultsFor('finder', inside)).toBeNull();
    state.onSpaces = null;
    state.approvals = [finder(inFolder)];
    // Its access changed on another device, the listing older: nothing,
    // and every place told once, so the listing is renewed; then bound to it.
    const whole = [{ spaceId: SPACE, folderId: null, access: 'read' }];
    const told = vi.fn();
    const stop = plugins.subscribe(told);
    state.approvals = [finder(whole)];
    expect(await plugins.searchResultsFor('finder', inside)).toBeNull();
    expect(told).toHaveBeenCalledTimes(1);
    expect(await plugins.searchResultsFor('finder', inside)).toEqual({
      props: inside,
      binding: JSON.stringify([HASH, whole]),
    });
    stop();
    // Its access taken away since: nothing, at once.
    state.approvals = [finder([])];
    expect(await plugins.searchResultsFor('finder', inside)).toBeNull();
    // The person keeps the app's own results there, or it doesn't replace them.
    state.approvals = [finder(inFolder, ['search.results'])];
    plugins.changed();
    expect(await plugins.searchResultsFor('finder', inside)).toBeNull();
    expect(await plugins.searchResultsFor('other', inside)).toBeNull();
  });

  it('takes the commands a page says its plugins registered only when well formed', () => {
    expect(commandsOf([{ pluginId: 'p', id: 'c', title: 'Do it', name: 'Tidy' }])).toEqual([
      { pluginId: 'p', id: 'c', title: 'Do it', name: 'Tidy' },
    ]);
    expect(commandsOf([{ pluginId: 'p', id: 'c', title: 'Do it' }])).toBeNull();
    expect(commandsOf([])).toEqual([]);
    expect(commandsOf('nope')).toBeNull();
    expect(commandsOf([{ pluginId: 'p', id: 1, title: 'x' }])).toBeNull();
  });

  it('takes the panels a page says its plugins registered only when well formed', () => {
    expect(panelsOf([{ pluginId: 'p', id: 'n', title: 'Notes', name: 'Tidy' }])).toEqual([
      { pluginId: 'p', id: 'n', title: 'Notes', name: 'Tidy' },
    ]);
    expect(panelsOf([{ pluginId: 'p', id: 'n', title: 3, name: 'Tidy' }])).toBeNull();
    expect(panelsOf(null)).toBeNull();
  });
});
