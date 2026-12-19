import type { pluginRoutes } from '@wikistow/contracts';
import { Manifest } from '@wikistow/plugin-sdk/manifest';
import { describe, expect, it } from 'vite-plus/test';
import type { PluginApproval } from '../src/plugin-approvals.ts';
import {
  ago,
  catalogEntries,
  catalogPlaces,
  deviceTags,
  devicesSaid,
  entryFor,
  installedEntries,
  installedOf,
  libraryRequest,
  readmeOf,
  removable,
  removalKind,
  SAME_ASKING_MS,
  serverUploads,
  shownEntries,
  standingOf,
  updateChanges,
  type CatalogInfo,
  type LibraryPlugin,
} from '../src/plugin-manage.ts';

// What managing plugins goes by, for the web's Settings and the phone's You
// tab alike (#1271): the one "needs attention" rule, the Catalog's and This
// server's lists, and what an update or a removal says.

const hash = (digit: string) => digit.repeat(64);

const manifest = (id: string, more: Partial<Manifest> = {}) =>
  Manifest.parse({ id, name: id.toUpperCase(), version: '1.0.0', api: 1, ...more });

const version = (
  id: string,
  digit: string,
  more: Partial<Manifest> = {},
  uploadedAt = '2026-12-01T00:00:00.000Z',
): pluginRoutes.LibraryVersion => ({
  hash: hash(digit),
  manifest: manifest(id, more),
  files: ['manifest.json'],
  size: 10,
  uploadedAt,
});

const plugin = (
  id: string,
  versions: pluginRoutes.LibraryVersion[],
  { mine = false, owner = 'Mara' } = {},
): LibraryPlugin => ({ id, owner: { name: owner }, mine, versions });

const approval = (id: string, digit: string, enabled = true): PluginApproval => ({
  id,
  hash: hash(digit),
  enabled,
  access: [],
  ownParts: [],
  settings: {},
});

const catalog = (
  ids: string[],
  pulled: CatalogInfo['pulled'] = [],
  following = true,
): CatalogInfo => ({
  following,
  fetchedAt: null,
  plugins: ids.map((id) => ({
    id,
    author: { login: `${id}-author`, name: `Author of ${id}` },
    repo: `someone/${id}`,
    versions: [],
  })),
  pulled,
  conflicts: [],
});

const said = () => 'gone from the library';

const entries = (
  approvals: PluginApproval[],
  library: LibraryPlugin[] | undefined,
  known: { catalog?: CatalogInfo; unavailable?: Record<string, 'gone'> } = {},
) =>
  installedEntries({
    running: [],
    approvals,
    library,
    catalog: known.catalog,
    onlyMe: undefined,
    unavailable: known.unavailable ?? {},
    unavailableText: said,
    offHere: [],
  });

describe('installed entries', () => {
  const dusk = plugin('dusk', [version('dusk', 'b'), version('dusk', 'a')]);

  it('lists nothing approved until the library says what it is', () => {
    expect(entries([approval('dusk', 'a')], undefined)).toEqual([]);
  });

  it('shows the library version approved, with the account’s on/off, and the newer one waiting', () => {
    const [entry] = entries([approval('dusk', 'a', false)], [dusk]);
    expect(entry?.plugin?.enabled).toBe(false);
    expect(entry?.plugin?.key).toBe(hash('a'));
    expect(entry?.update?.hash).toBe(hash('b'));
    expect(standingOf(entry!)).toBe('update');
  });

  it('needs attention where the approved version left the library, offering the newest', () => {
    const [entry] = entries([approval('dusk', 'c')], [dusk], { unavailable: { dusk: 'gone' } });
    expect(entry?.plugin).toBeNull();
    expect(entry?.update?.hash).toBe(hash('b'));
    expect(standingOf(entry!)).toBe('attention');
  });

  it('says why a plugin can’t load, and needs attention for it', () => {
    const [entry] = entries([approval('dusk', 'b')], [dusk], { unavailable: { dusk: 'gone' } });
    expect(entry?.problem).toBe('gone from the library');
    expect(standingOf(entry!)).toBe('attention');
  });

  it('needs attention where the catalog pulled the version installed, even with no update', () => {
    const [entry] = entries([approval('dusk', 'b')], [dusk], {
      catalog: catalog(['dusk'], [{ id: 'dusk', hash: hash('b'), reason: 'broken' }]),
    });
    expect(entry?.pulled).toBe('broken');
    expect(entry?.from.kind).toBe('catalog');
    expect(standingOf(entry!)).toBe('attention');
  });

  it('is plainly installed on the newest version, with nothing wrong', () => {
    const [entry] = entries([approval('dusk', 'b')], [dusk]);
    expect(standingOf(entry!)).toBe('installed');
  });

  it('keeps an ID named like an object’s own property apart from what can’t load', () => {
    const odd = plugin('constructor', [version('constructor', 'a')]);
    const [entry] = entries([approval('constructor', 'a')], [odd]);
    expect(entry?.problem).toBeNull();
  });

  it('finds one plugin as the Installed list shows it, or none where it isn’t approved', () => {
    const known = {
      running: [],
      approvals: [approval('dusk', 'b')],
      catalog: undefined,
      unavailable: {},
      unavailableText: said,
    };
    expect(installedOf(dusk, known)?.key).toBe('library:dusk');
    expect(installedOf(plugin('other', [version('other', 'a')]), known)).toBeNull();
    const list = entries(known.approvals, [dusk]);
    expect(entryFor(list, 'dusk').entry?.key).toBe('library:dusk');
    expect(entryFor(list, 'other').entry).toBeNull();
  });

  it('calls a plugin an upload only once the server has said which are the catalog’s, but the person’s own at once', () => {
    const theirs = plugin('theirs', [version('theirs', 'a')]);
    const own = plugin('own', [version('own', 'a')], { mine: true });
    const before = entries([approval('theirs', 'a'), approval('own', 'a')], [theirs, own]);
    expect(before.map((entry) => [entry.ref.id, entry.from.kind])).toEqual([
      ['own', 'server'],
      ['theirs', 'library'],
    ]);
    const after = entries([approval('theirs', 'a')], [theirs], { catalog: catalog([]) });
    expect(after[0]?.from).toEqual({ kind: 'server', owner: 'Mara', mine: false, onlyMe: false });
  });
});

describe('approval', () => {
  it('asks to install a version, or to update one, saying what changes', () => {
    const next = version('notes', 'b', { script: 'script.js', access: 'read' });
    expect(updateChanges(libraryRequest(next))).toBeNull();
    const update = libraryRequest(next, manifest('notes'));
    expect(update.replaces?.version).toBe('1.0.0');
    expect(updateChanges(update)).toEqual({
      level: { from: 'theme', to: 'script' },
      access: { from: 'none', to: 'read' },
    });
    expect(updateChanges(libraryRequest(next, next.manifest))).toEqual({
      level: null,
      access: null,
    });
  });
});

describe('catalog', () => {
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  const library = [
    plugin('paper', [
      version('paper', 'a', { description: 'A quiet theme' }, '2026-12-10T00:00:00.000Z'),
    ]),
    plugin('tally', [
      version(
        'tally',
        'b',
        { script: 'script.js', platforms: { desktop: 'full', browser: 'full', phone: 'none' } },
        '2026-12-18T00:00:00.000Z',
      ),
    ]),
    plugin('ours', [version('ours', 'c')]),
  ];
  const info = catalog(['paper', 'tally']);

  it('lists only the catalog’s plugins, searched by name, author and description', () => {
    const all = catalogEntries(library, info);
    expect(all.map((entry) => entry.plugin.id)).toEqual(['paper', 'tally']);
    const view = { query: 'quiet', kind: 'all', here: false, sort: 'updated' } as const;
    expect(shownEntries(all, view, 'phone').shown.map((entry) => entry.plugin.id)).toEqual([
      'paper',
    ]);
    const byLogin = { ...view, query: '@tally-author' };
    expect(shownEntries(all, byLogin, 'phone').shown.map((entry) => entry.plugin.id)).toEqual([
      'tally',
    ]);
  });

  it('counts each kind by the search and the device, newest first, and narrows to what works here', () => {
    const all = catalogEntries(library, info);
    const view = { query: '', kind: 'theme', here: false, sort: 'updated' } as const;
    const { shown, counts } = shownEntries(all, view, 'phone');
    expect(shown.map((entry) => entry.plugin.id)).toEqual(['paper']);
    expect(counts).toEqual({ all: 2, theme: 1, script: 1, app: 0 });
    const newest = shownEntries(all, { ...view, kind: 'all' }, 'phone').shown;
    expect(newest.map((entry) => entry.plugin.id)).toEqual(['tally', 'paper']);
    const named = shownEntries(all, { ...view, kind: 'all', sort: 'name' }, 'phone').shown;
    expect(named.map((entry) => entry.plugin.id)).toEqual(['paper', 'tally']);
    // Not stated isn't "works here"; one that says it doesn't work on a phone isn't either.
    const here = shownEntries(all, { ...view, kind: 'all', here: true }, 'phone');
    expect(here.counts.all).toBe(0);
    expect(shownEntries(all, { ...view, kind: 'all', here: true }, 'desktop').counts.all).toBe(1);
  });

  it('says how long ago by the calendar’s days', () => {
    const day = 24 * 60 * 60_000;
    expect(ago(now + day, now)).toEqual({ unit: 'today' });
    expect(ago(now, now)).toEqual({ unit: 'today' });
    expect(ago(now - day, now)).toEqual({ unit: 'yesterday' });
    expect(ago(now - 5 * day, now)).toEqual({ unit: 'days', count: 5 });
    expect(ago(now - 21 * day, now)).toEqual({ unit: 'weeks', count: 3 });
    expect(ago(now - 90 * day, now)).toEqual({ unit: 'months', count: 3 });
    expect(ago(now - 800 * day, now)).toEqual({ unit: 'years', count: 2 });
  });

  it('tags the devices a plugin says it works on', () => {
    expect(deviceTags(undefined)).toEqual([{ kind: 'notStated' }]);
    expect(deviceTags({ desktop: 'full', browser: 'full', phone: 'full' })).toEqual([
      { kind: 'all' },
    ]);
    expect(deviceTags({ desktop: 'partial', browser: 'none', phone: 'none' })).toEqual([
      { kind: 'only', device: 'desktop', partial: true },
    ]);
    expect(deviceTags({ desktop: 'none', browser: 'none', phone: 'none' })).toEqual([
      { kind: 'none' },
    ]);
    expect(deviceTags({ desktop: 'full', browser: 'partial', phone: 'none' })).toEqual([
      { kind: 'one', device: 'desktop', partial: false },
      { kind: 'one', device: 'browser', partial: true },
    ]);
    expect(devicesSaid({ desktop: 'full', browser: 'partial', phone: 'none' })).toEqual({
      kind: 'list',
      parts: [
        { device: 'desktop', how: 'fully' },
        { device: 'browser', how: 'partly' },
        { device: 'phone', how: 'not' },
      ],
    });
  });
});

describe('this server', () => {
  const mine = plugin('mine', [version('mine', 'a')], { mine: true });
  const theirs = plugin('theirs', [version('theirs', 'b')]);
  const listed = plugin('listed', [version('listed', 'c')]);
  const library = [theirs, listed, mine];

  it('lists only the person’s own until the server says which are the catalog’s', () => {
    const { uploads, withheld } = serverUploads(library, undefined, () => true);
    expect(uploads.map((each) => each.id)).toEqual(['mine']);
    expect(withheld).toBe(false);
  });

  it('lists what the catalog doesn’t, once its answer places them, sorted by name', () => {
    const placed = serverUploads(library, catalog(['listed']), () => true);
    expect(placed.uploads.map((each) => each.id)).toEqual(['mine', 'theirs']);
    const waiting = serverUploads(library, catalog(['listed']), () => false);
    expect(waiting.uploads.map((each) => each.id)).toEqual(['mine']);
    expect(waiting.withheld).toBe(true);
  });

  it('takes the catalog’s answer as placing the listing only if it is no older than that', () => {
    const listedAt = 100_000;
    const fresh = { listedAt, listedBefore: false, catalogFailed: false };
    expect(catalogPlaces({ ...fresh, catalogAt: null })).toBe(false);
    expect(catalogPlaces({ ...fresh, catalogAt: listedAt - SAME_ASKING_MS })).toBe(true);
    expect(catalogPlaces({ ...fresh, catalogAt: listedAt - SAME_ASKING_MS - 1 })).toBe(false);
    expect(catalogPlaces({ ...fresh, catalogAt: listedAt - 1, catalogFailed: true })).toBe(false);
    expect(catalogPlaces({ ...fresh, catalogAt: listedAt + 1, listedBefore: true })).toBe(false);
  });
});

describe('removal', () => {
  it('is offered for the person’s own, or to an administrator, once where it is from is known', () => {
    const theirs = plugin('theirs', [version('theirs', 'a')]);
    const own = plugin('own', [version('own', 'a')], { mine: true });
    const server = { kind: 'server', owner: 'Mara', mine: false, onlyMe: false } as const;
    expect(removable(own, { kind: 'library' }, false)).toBe(false);
    expect(removable(own, server, false)).toBe(true);
    expect(removable(theirs, server, false)).toBe(false);
    expect(removable(theirs, server, true)).toBe(true);
  });

  it('names a version, a catalog plugin removed from this server, or one from the library', () => {
    const one = version('xy', 'a');
    expect(removalKind({ version: one, catalog: true })).toBe('version');
    expect(removalKind({ version: null, catalog: true })).toBe('fromServer');
    expect(removalKind({ version: null, catalog: false })).toBe('fromLibrary');
  });

  it('finds a version’s README at its top or in its source', () => {
    expect(readmeOf({ files: ['manifest.json', 'source/README.md'] })).toBe('source/README.md');
    expect(readmeOf({ files: ['README.md', 'source/README.md'] })).toBe('README.md');
    expect(readmeOf({ files: ['manifest.json'] })).toBeNull();
  });
});
