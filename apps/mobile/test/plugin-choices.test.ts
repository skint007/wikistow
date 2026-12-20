import type { InstalledPlugin } from '@wikistow/contracts';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  enterText,
  placesOf,
  scopeLine,
  SettingsSaves,
  spaceIdsOf,
} from '../src/plugin-choices.ts';
import { PluginsOffHere, offHereKey } from '../src/plugins-off-here.ts';
import { wordsFor } from '../src/words.ts';

// A plugin's choices under You → Installed (#1383): the places it can be
// given in the phone's words, settings changes one after another, and the
// plugins off on this phone.

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  written: [] as unknown[],
  /** Each write as it is sent, before the record has it. */
  sent: 0,
  /** What each write waits for before the record has it. */
  hold: null as Promise<void> | null,
}));

vi.mock('../src/plugin-settings.ts', async (original) => ({
  ...(await original<typeof import('../src/plugin-settings.ts')>()),
  approvalsOf: () => [{ id: 'tally', settings: state.settings }],
}));

vi.mock('@wikistow/client', async (original) => {
  const real = await original<typeof import('@wikistow/client')>();
  return {
    ...real,
    pluginOperations: {
      ...real.pluginOperations,
      setPluginSettings: async (_ctx: unknown, id: string, value: Record<string, unknown>) => {
        state.sent += 1;
        await state.hold;
        state.written.push([id, value]);
        state.settings = value;
      },
    },
  };
});

const w = wordsFor('en').pluginChoices;
const named = (name: string) => ({ opened: { kind: 'current', metadata: { name } } }) as never;

describe('the places a plugin can be given on the phone', () => {
  it('lists the person’s spaces, then the shared ones, each once, by path', () => {
    const ids = spaceIdsOf(
      [{ id: 's1' }],
      [{ share: { spaceId: 's2' } }, { share: { spaceId: 's1' } }],
    );
    expect(ids).toEqual(['s1', 's2']);
    const places = placesOf(w, 'Unreadable folder', [
      {
        spaceId: 's1',
        space: { metadata: named('Home') },
        folders: [
          { id: 'f1', parentId: null, metadata: named('Notes') },
          { id: 'f2', parentId: 'f1', metadata: null },
        ],
      },
      { spaceId: 's2', space: { metadata: null }, folders: [] },
    ]);
    expect(places.map(({ label }) => label)).toEqual([
      'Home (whole space)',
      'Home / Notes',
      'Home / Notes / Unreadable folder',
      'Unnamed space (whole space)',
    ]);
    expect(scopeLine(w, 'Home / Notes', 'write')).toBe('Home / Notes: read and write');
  });

  it('says what a number field takes', () => {
    const field = { key: 'n', label: 'N', type: 'number' as const };
    expect(enterText(w, { ...field, min: 1, max: 9 })).toBe('Enter a number from 1 to 9.');
    expect(enterText(w, { ...field, max: 9 })).toBe('Enter a number to 9.');
    expect(enterText(w, field)).toBe('Enter a number.');
  });
});

describe('settings changes', () => {
  const plugin = {
    manifest: {
      id: 'tally',
      settings: [
        { key: 'size', label: 'Size', type: 'number', min: 1, max: 10 },
        { key: 'on', label: 'On', type: 'boolean' },
      ],
    },
  } as unknown as InstalledPlugin;
  const ctx = {} as never;

  it('builds each on what the one before it kept, and keeps none a field refuses', async () => {
    state.settings = { size: 99, kept: 'yes' };
    let release!: () => void;
    state.hold = new Promise((resolve) => (release = resolve));
    const saves = new SettingsSaves();
    const first = saves.save(ctx, plugin, { size: 4 });
    const second = saves.save(ctx, plugin, { on: true });
    const wrong = saves.save(ctx, plugin, { size: 11 });
    release();
    await Promise.all([first, second]);
    await expect(wrong).rejects.toMatchObject({ code: 'invalid' });
    expect(state.written).toEqual([
      // The size its field no longer took went; what no field names stays.
      ['tally', { kept: 'yes', size: 4 }],
      ['tally', { kept: 'yes', size: 4, on: true }],
    ]);
    state.hold = null;
  });
});

describe('what a field shows while its changes are on their way', () => {
  const plugin = {
    manifest: { id: 'tally', settings: [{ key: 'size', label: 'Size', type: 'number' }] },
  } as unknown as InstalledPlugin;
  const ctx = {} as never;

  it('is the last change queued, on any screen, until it settles', async () => {
    state.settings = { size: 1 };
    state.written = [];
    let release!: () => void;
    state.hold = new Promise((resolve) => (release = resolve));
    const saves = new SettingsSaves();
    const told = vi.fn();
    saves.subscribe(told);
    const two = saves.save(ctx, plugin, { size: 2 });
    const three = saves.save(ctx, plugin, { size: 3 });
    // A screen opened again now shows 3, so typing 2 is a change to send.
    expect(saves.queued('tally')).toEqual({ size: 3 });
    expect(saves.queued('other')).toEqual({});
    const againTwo = saves.save(ctx, plugin, { size: 2 });
    release();
    await Promise.all([two, three, againTwo]);
    expect(state.settings).toEqual({ size: 2 });
    expect(saves.queued('tally')).toEqual({});
    expect(told).toHaveBeenCalled();
    state.hold = null;
  });

  it('sends none of a removed plugin’s changes not sent yet', async () => {
    state.settings = {};
    state.written = [];
    let release!: () => void;
    state.hold = new Promise((resolve) => (release = resolve));
    const saves = new SettingsSaves();
    const sentBefore = state.sent;
    const first = saves.save(ctx, plugin, { size: 2 });
    const second = saves.save(ctx, plugin, { size: 3 });
    await vi.waitFor(() => expect(state.sent).toBe(sentBefore + 1));
    // Removed while the first is on its way; installed again after.
    saves.forget('tally');
    expect(saves.queued('tally')).toEqual({});
    release();
    await Promise.all([first, second]);
    expect(state.written).toEqual([['tally', { size: 2 }]]);
    // A change made after is sent.
    await saves.save(ctx, plugin, { size: 4 });
    expect(state.written.at(-1)).toEqual(['tally', { size: 4 }]);
    state.hold = null;
  });

  it('is the record’s again once its last change was refused', async () => {
    state.settings = { size: 1 };
    const saves = new SettingsSaves();
    const bad = {
      ...plugin,
      manifest: {
        ...plugin.manifest,
        settings: [{ key: 'size', label: 'Size', type: 'number', max: 5 }],
      },
    } as never;
    await expect(saves.save(ctx, bad, { size: 9 })).rejects.toMatchObject({ code: 'invalid' });
    expect(saves.queued('tally')).toEqual({});
  });
});

describe('the plugins off on this phone', () => {
  const note = () => {
    let text: string | null = null;
    return {
      read: () => text,
      write: (next: string) => void (text = next),
      clear: () => void (text = null),
      text: () => text,
    };
  };
  const person = (id: string) =>
    ({ installationId: 'install', identity: { public: { id } } }) as never;

  it('keeps each person’s apart, across a restart of the app', () => {
    const file = note();
    const off = new PluginsOffHere(file);
    off.of(person('ann')).set(['tally', 'tally']);
    off.of(person('bo')).set(['other']);
    const again = new PluginsOffHere(file);
    expect(again.of(person('ann')).get()).toEqual(['tally']);
    expect(again.get(offHereKey(person('bo')))).toEqual(['other']);
    again.of(person('ann')).set([]);
    again.of(person('bo')).set([]);
    expect(file.text()).toBeNull();
  });

  it('reads none from a note it can’t read, and drops what isn’t an ID', () => {
    const file = note();
    file.write('{"install/ann": ["a", 3], "install/bo": "x"}');
    const off = new PluginsOffHere(file);
    expect(off.of(person('ann')).get()).toEqual(['a']);
    expect(off.of(person('bo')).get()).toEqual([]);
    file.write('not json');
    expect(new PluginsOffHere(file).of(person('ann')).get()).toEqual([]);
  });
});
