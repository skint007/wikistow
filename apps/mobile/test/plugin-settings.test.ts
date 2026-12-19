import { ApiError } from '@wikistow/client/api';
import { libraryRequest, type CatalogInfo, type Manifest } from '@wikistow/client/plugin-manage';
import { pluginRoutes } from '@wikistow/contracts';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  agoText,
  byline,
  catalogNote,
  deviceTagLine,
  deviceTagTexts,
  devicesSentence,
  enable,
  forOtherDevices,
  fromLine,
  install,
  pluginMessage,
  PluginSaid,
  PluginWork,
  readCatalog,
  removeFromLibrary,
  sizeText,
  uninstall,
  updateText,
} from '../src/plugin-settings.ts';
import { wordsFor } from '../src/words.ts';

// Managing plugins under You (#1271): what the screens send, through the
// client library as the web's store does, and how they say what the
// client library's rules decide.

const written = vi.hoisted(() => [] as unknown[]);

vi.mock('@wikistow/client', async (original) => {
  const real = await original<typeof import('@wikistow/client')>();
  return {
    ...real,
    pluginOperations: {
      ...real.pluginOperations,
      installLibraryPlugin: async (_ctx: unknown, version: unknown) => {
        written.push(['install', version]);
      },
      setPluginEnabled: async (_ctx: unknown, id: string, on: boolean) => {
        written.push(['enable', id, on]);
      },
      removePlugin: async (_ctx: unknown, id: string) => {
        written.push(['remove', id]);
      },
    },
  };
});

const words = wordsFor('en');
const w = words.plugins;
const HASH = 'a'.repeat(64);

const manifest = (more: Partial<Manifest> = {}): Manifest => ({
  id: 'tally',
  name: 'Tally',
  version: '2.0.0',
  api: 1,
  styles: [],
  themes: [],
  access: 'none',
  blocks: [],
  ...more,
});

/** A session whose server answers `answer` for each route it is asked. */
const ctxAnswering = (answer: (route: unknown, request: unknown) => unknown) => {
  const asked: unknown[] = [];
  const ctx = {
    api: {
      call: async (route: unknown, request: unknown) => {
        asked.push([route, request]);
        return answer(route, request);
      },
    },
  };
  return { ctx: ctx as never, asked };
};

describe('changes', () => {
  beforeEach(() => {
    written.length = 0;
  });

  it('installs, turns on and off, and removes through the client library', async () => {
    const { ctx } = ctxAnswering(() => null);
    await install(ctx, libraryRequest({ manifest: manifest(), hash: HASH }));
    await enable(ctx, 'tally', false);
    await uninstall(ctx, 'tally');
    expect(written).toEqual([
      ['install', { id: 'tally', hash: HASH }],
      ['enable', 'tally', false],
      ['remove', 'tally'],
    ]);
  });

  it('removes a whole plugin, or one version, from the library', async () => {
    const { ctx, asked } = ctxAnswering(() => ({ ok: true }));
    await removeFromLibrary(ctx, 'tally', null);
    await removeFromLibrary(ctx, 'tally', HASH);
    expect(asked).toEqual([
      [pluginRoutes.removePlugin, { params: { pluginId: 'tally' } }],
      [pluginRoutes.removeVersion, { params: { pluginId: 'tally', hash: HASH } }],
    ]);
  });

  it('reads no catalog from a server from before it, and fails on any other refusal', async () => {
    const before = ctxAnswering(() => {
      throw new ApiError(404, 'not-found', 'No such route');
    });
    expect(await readCatalog(before.ctx)).toMatchObject({ following: false, plugins: [] });
    const failing = ctxAnswering(() => {
      throw new ApiError(500, 'internal', 'Down');
    });
    await expect(readCatalog(failing.ctx)).rejects.toThrow('Down');
  });
});

describe('one change at a time', () => {
  it('runs one change in the session, whichever screen asks, and tells each of them', async () => {
    const work = new PluginWork();
    const told = vi.fn();
    work.subscribe(told);
    let finish = () => {};
    const first = work.run('removeLibrary', () => new Promise<void>((done) => (finish = done)));
    expect(work.busy()).toBe('removeLibrary');
    // Another screen's change meanwhile doesn't run.
    const second = vi.fn(async () => {});
    expect(await work.run('install', second)).toBe(false);
    expect(second).not.toHaveBeenCalled();
    finish();
    expect(await first).toBe(true);
    expect(work.busy()).toBeNull();
    expect(told).toHaveBeenCalledTimes(2);
    // A change that fails lets the next run.
    await expect(
      work.run('enable', async () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(await work.run('install', second)).toBe(true);
  });

  it('says a change’s own words as they are', () => {
    expect(pluginMessage(words, new PluginSaid(w.removalCatalogUnknown))).toBe(
      w.removalCatalogUnknown,
    );
  });
});

describe('words', () => {
  it('says how long ago, a year as one', () => {
    const now = Date.parse('2026-12-19T12:00:00Z');
    const day = 24 * 60 * 60_000;
    expect(agoText(w, now, now)).toBe('today');
    expect(agoText(w, now - day, now)).toBe('yesterday');
    expect(agoText(w, now - 3 * day, now)).toBe('3 days ago');
    expect(agoText(w, now - 400 * day, now)).toBe('1 year ago');
    expect(agoText(w, now - 800 * day, now)).toBe('2 years ago');
  });

  it('tags devices, and names the others where it says it doesn’t work on a phone', () => {
    const desktopOnly = { desktop: 'full', browser: 'none', phone: 'none' } as const;
    expect(deviceTagTexts(w, undefined)).toEqual(['Devices not stated']);
    expect(deviceTagLine(w, desktopOnly)).toBe('Desktop app only');
    expect(forOtherDevices(w, manifest({ platforms: desktopOnly }))).toBe('Desktop app only');
    expect(forOtherDevices(w, manifest())).toBeNull();
    expect(devicesSentence(w, { desktop: 'full', browser: 'full', phone: 'full' })).toBe(
      'It says it works fully on every device.',
    );
    expect(devicesSentence(w, desktopOnly)).toContain('not on a phone');
    // Joined as the language shown joins a list, not the phone's.
    const es = wordsFor('es').plugins;
    expect(
      devicesSentence(es, { desktop: 'full', browser: 'partial', phone: 'full' }, 'es'),
    ).toMatch(/ y /);
  });

  it('says where an installed plugin came from', () => {
    const listed = {
      id: 'tally',
      author: { login: 'juno', name: 'Juno' },
      repo: 'juno/tally',
      versions: [{ hash: HASH, signedBy: { login: 'juno', name: 'Juno' } }],
    };
    expect(fromLine(w, { from: { kind: 'catalog', listed } })).toBe('Catalog · by Juno');
    expect(
      fromLine(w, { from: { kind: 'server', owner: 'Mara', mine: false, onlyMe: true } }),
    ).toBe('This server, only you');
    expect(fromLine(w, { from: { kind: 'library' } })).toBe('Library');
    expect(byline(w, { kind: 'server', owner: 'Mara', mine: true, onlyMe: false })).toBe(
      'Uploaded by Mara (you)',
    );
    const note = catalogNote(w, listed, HASH);
    expect(note).toContain('by Juno (@juno)');
    expect(note).toContain('Juno (@juno) signed this version');
    expect(note).toContain('juno/tally');
    const unknown: CatalogInfo['plugins'][number] = { ...listed, author: null, repo: null };
    expect(catalogNote(w, unknown)).toBe(`${w.noteNoAuthor} ${w.noSource}`);
  });

  it('says what an update changes', () => {
    const next = { manifest: manifest({ script: 'script.js', access: 'read' }), hash: HASH };
    expect(updateText(w, libraryRequest(next))).toBeNull();
    expect(updateText(w, libraryRequest(next, manifest({ version: '1.0.0' })))).toBe(
      'It replaces version 1.0.0. Its trust level changes from Theme to Script. It asked for no pages, and now asks for reading the pages you choose.',
    );
    expect(updateText(w, libraryRequest(next, next.manifest))).toBe(
      'It replaces version 2.0.0. Its trust level and page access stay the same.',
    );
  });

  it('writes sizes, and says why a change didn’t go through', () => {
    expect(sizeText(512)).toBe('512 B');
    expect(sizeText(2048)).toBe('2.0 KB');
    expect(pluginMessage(words, new ApiError(403, 'forbidden', 'No'))).toBe(w.forbidden);
    expect(pluginMessage(words, new ApiError(404, 'not-found', 'Gone'))).toBe(w.notFound);
    expect(pluginMessage(words, new ApiError(0, 'network', 'Offline'))).toBe(
      words.authErrors.network,
    );
    expect(pluginMessage(words, new Error('What'))).toBe(words.authErrors.generic);
  });

  it('has every language’s words for plugins, with English for any missing', () => {
    for (const language of ['de', 'ja', 'ru', 'zh-Hans']) {
      const theirs = wordsFor(language).plugins;
      expect(Object.keys(theirs).sort()).toEqual(Object.keys(w).sort());
      expect(theirs.installed).not.toBe(w.installed);
    }
  });
});
