import { pluginRoutes, structureRoutes } from '@wikistow/contracts';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { claimsAny, PhonePlugins, PluginRefusal, refusalOf, runsOnPhone } from '../src/plugins.ts';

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
  enabled: [] as unknown[],
  offline: false,
}));

vi.mock('@wikistow/client', async (original) => {
  const real = await original<typeof import('@wikistow/client')>();
  return {
    ...real,
    pluginOperations: {
      ...real.pluginOperations,
      listPluginApprovals: () => state.approvals,
      setPluginEnabled: async (_ctx: unknown, id: string, on: boolean) => {
        state.enabled.push([id, on]);
      },
    },
    readPluginPage: async (pluginId: string, _ctx: unknown, ref: unknown) => {
      state.read.push([pluginId, ref]);
      return { version: { title: 'Read', pluginId } };
    },
  };
});

const HASH = 'a'.repeat(64);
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

/** A session whose server lists `library` and the space's tree, and serves each file as its path. */
function session(library: { id: string; versions: { hash: string; manifest: object }[] }[]) {
  const asked: string[] = [];
  const ctx = {
    api: {
      call: async (route: unknown) => {
        if (route === pluginRoutes.listPlugins) {
          if (state.offline) throw new TypeError('Network request failed');
          return { plugins: library };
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
    return new Response(`/* ${url.split('/').at(-1)} */`);
  }) as unknown as typeof fetch;
  const plugins = new PhonePlugins(
    () => ({ ctx: ctx as never, server: 'https://wiki.example', fetch: send }),
    async () => 'runtime',
  );
  return { plugins, asked };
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
    state.offline = false;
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

  it('runs no plugin removed from the library from the listing kept for when the server is away', async () => {
    const OTHER_HASH = 'b'.repeat(64);
    state.approvals = [
      { id: 'gone', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
      { id: 'kept', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'gone', versions: [{ hash: HASH, manifest: manifest('gone') }] },
      {
        id: 'kept',
        versions: [
          { hash: OTHER_HASH, manifest: manifest('kept') },
          { hash: HASH, manifest: manifest('kept') },
        ],
      },
    ]);
    expect((await plugins.set()).plugins).toHaveLength(2);
    plugins.removedFromLibrary('gone', null);
    plugins.removedFromLibrary('kept', OTHER_HASH);
    plugins.changed();
    state.offline = true;
    const ids = (await plugins.set()).plugins.map(({ plugin }) => plugin.manifest.id);
    expect(ids).toEqual(['kept']);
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
      plugins.answer('reader', 'pages.read', [{ spaceId, pageId }], place);
    expect(await read('page-in')).toEqual({ title: 'Read', pluginId: 'reader' });
    // Outside the folder it may read, in a space it has none of, or no such page.
    expect(await refusal(read('page-top'))).toBe('not-granted');
    expect(await refusal(read('page-in', OTHER))).toBe('not-granted');
    expect(await refusal(read('page-nowhere'))).toBe('not-found');
    expect(await refusal(plugins.answer('reader', 'pages.read', [{ pageId: 1 }], place))).toBe(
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
    expect(await refusal(plugins.answer('other', 'pages.read', [], place))).toBe('unloaded');
    expect(await refusal(plugins.answer('one', 'pages.saveDraft', [], place))).toBe('unsupported');
    expect(
      await refusal(plugins.answer('one', 'app.navigate', [{ kind: 'settings' }], place)),
    ).toBe('unsupported');
  });

  it('reads the page shown only through its own handle, and opens a page it navigates to', async () => {
    state.approvals = [
      { id: 'one', hash: HASH, enabled: true, access: [], ownParts: [], settings: {} },
    ];
    const { plugins } = session([
      { id: 'one', versions: [{ hash: HASH, manifest: manifest('one') }] },
    ]);
    expect(await plugins.answer('one', 'handle.read', [place.page], place)).toBe('shown version');
    expect(
      await refusal(
        plugins.answer('one', 'handle.read', [{ spaceId: SPACE, pageId: 'page-top' }], place),
      ),
    ).toBe('invalid');
    await plugins.answer(
      'one',
      'app.navigate',
      [{ kind: 'page', spaceId: SPACE, pageId: 'page-top' }],
      place,
    );
    expect(place.open).toHaveBeenCalledWith({ spaceId: SPACE, pageId: 'page-top' });
    // In the version it names; a page named wrongly is invalid, as the SDK says.
    await plugins.answer(
      'one',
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
          'one',
          'app.navigate',
          [{ kind: 'page', spaceId: 'agent-x', pageId: 'p' }],
          place,
        ),
      ),
    ).toBe('invalid');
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
    await plugins.answer('one', 'enable', [false], place);
    expect(state.enabled).toEqual([['one', false]]);
    expect(told).toHaveBeenCalledOnce();
    expect(await refusal(plugins.answer('one', 'enable', ['no'], place))).toBe('invalid');
  });

  it('answers nothing once the session ended', async () => {
    const { plugins } = session([]);
    plugins.end();
    await expect(plugins.answer('one', 'pages.read', [], place)).rejects.toBeInstanceOf(
      PluginRefusal,
    );
  });

  it('gives the reader its plugins only for a page where one claims a block or a span', () => {
    const set = {
      runtime: '',
      plugins: [
        {
          plugin: {
            manifest: manifest('dice', { fences: { chart: 'counter', table: 'counter' } }),
            ownParts: ['fence:table'],
          },
        },
      ],
    } as never;
    const parts = (blocks: string[], spans: string[] = []) => ({
      blocks: blocks.map((language) => ({ id: 'b', language, source: '' })),
      spans: spans.map((code) => ({ id: 's', code })),
    });
    expect(claimsAny(set, parts(['js']))).toBe(false);
    expect(claimsAny(set, parts(['plugin:dice/counter']))).toBe(true);
    expect(claimsAny(set, parts(['plugin:dice/other']))).toBe(false);
    expect(claimsAny(set, parts(['chart']))).toBe(true);
    // Given back to the app's own.
    expect(claimsAny(set, parts(['table']))).toBe(false);
    expect(claimsAny(set, parts([], ['plugin:dice/stamp 3 stars']))).toBe(true);
    expect(claimsAny(set, parts([], ['plugin:dice/roll 2d6']))).toBe(false);
  });
});
