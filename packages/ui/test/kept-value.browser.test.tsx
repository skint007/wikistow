// Values kept on the device (#873): one helper reads and writes them, keeps
// the stored formats older apps wrote, and hears another tab's changes.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import { recentCommands } from '../src/commands/palette.ts';
import { pluginShortcuts } from '../src/plugins/shortcuts.ts';
import { deviceSwitch } from '../src/shell/device-switch.ts';
import { keptValue } from '../src/shell/kept-value.ts';
import { pluginTheme } from '../src/theme/plugin-theme.ts';
import { idleLockDelay } from '../src/vault/idle-lock.ts';

// Another tab: a frame of this origin shares the storage, and its writes
// reach this window as `storage` events, as another tab's do.
let other: Storage;
let frame: HTMLIFrameElement;
beforeAll(() => {
  frame = document.createElement('iframe');
  document.body.append(frame);
  other = frame.contentWindow!.localStorage;
});
afterAll(() => frame.remove());
beforeEach(() => localStorage.clear());

/**
 * Write `value` (or remove for null) in the other tab, or with a null key
 * clear its storage, and wait for this one to hear it.
 */
async function elsewhere(key: string | null, value: string | null = null) {
  const heard = new Promise<void>((resolve) => {
    const listener = (event: StorageEvent) => {
      if (event.key !== key) return;
      window.removeEventListener('storage', listener);
      resolve();
    };
    window.addEventListener('storage', listener);
  });
  if (key === null) other.clear();
  else if (value === null) other.removeItem(key);
  else other.setItem(key, value);
  await heard;
}

it('hears a change made in another tab', async () => {
  const kept = keptValue('test.kept.heard', z.number(), 0);
  expect(kept.get()).toBe(0);
  let told = 0;
  const stop = kept.subscribe(() => (told += 1));
  await elsewhere('test.kept.heard', '7');
  expect(kept.get()).toBe(7);
  expect(told).toBe(1);
  // Unreadable there reads as the fallback here.
  await elsewhere('test.kept.heard', '"seven"');
  expect(kept.get()).toBe(0);
  await elsewhere('test.kept.heard', null);
  expect(kept.get()).toBe(0);
  expect(told).toBe(3);
  stop();
});

it('hears another tab clear the storage', async () => {
  const kept = keptValue('test.kept.cleared', z.string(), 'none');
  kept.set('some');
  await elsewhere(null);
  expect(kept.get()).toBe('none');
});

it('reads nothing kept as the fallback, whatever the schema reads', async () => {
  const kept = keptValue('test.kept.missing', z.number().nullable(), 5);
  kept.set(null);
  await elsewhere('test.kept.missing', null);
  expect(kept.get()).toBe(5);
  expect(keptValue('test.kept.missing', z.number().nullable(), 5).get()).toBe(5);
});

it('keeps values storage refused for this run, until another tab changes them', async () => {
  const kept = keptValue('test.kept.refused', z.array(z.string()), []);
  expect(kept.get()).toEqual([]);
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Full', 'QuotaExceededError');
  });
  try {
    kept.update((now) => [...now, 'a']);
    kept.update((now) => [...now, 'b']);
  } finally {
    full.mockRestore();
  }
  expect(kept.get()).toEqual(['a', 'b']);
  await elsewhere('test.kept.refused', '["theirs"]');
  expect(kept.get()).toEqual(['theirs']);
});

it('reads afresh what another tab kept before this one hears it', () => {
  const kept = keptValue('test.kept.fresh', z.array(z.string()), []);
  expect(kept.get()).toEqual([]);
  let told = 0;
  const stop = kept.subscribe(() => (told += 1));
  localStorage.setItem('test.kept.fresh', '["off"]');
  expect(kept.fresh()).toEqual(['off']);
  // Its storage event will find nothing new, so whoever shows it hears now.
  expect(told).toBe(1);
  stop();
});

it('keeps the fallback as nothing, and the rest as JSON', () => {
  const kept = keptValue('test.kept.stored', z.array(z.string()), []);
  kept.set(['a']);
  expect(localStorage.getItem('test.kept.stored')).toBe('["a"]');
  kept.set([]);
  expect(localStorage.getItem('test.kept.stored')).toBeNull();
});

it('updates from what is kept now, before this tab hears it', () => {
  const kept = keptValue('test.kept.update', z.array(z.string()), []);
  kept.set(['mine']);
  // Written by another tab, its event not yet delivered here.
  localStorage.setItem('test.kept.update', '["theirs"]');
  kept.update((now) => [...now, 'mine']);
  expect(kept.get()).toEqual(['theirs', 'mine']);
});

it('reads an on/off switch as older apps stored it, and hears it', async () => {
  localStorage.setItem('test.switch', 'true');
  const setting = deviceSwitch('test.switch', false);
  expect(setting.get()).toBe(true);
  setting.set(false);
  expect(localStorage.getItem('test.switch')).toBeNull();
  await elsewhere('test.switch', 'true');
  expect(setting.get()).toBe(true);
});

it('hears the idle lock chosen in another tab', async () => {
  idleLockDelay.set(null);
  await elsewhere('wikistow.idleLock', '15');
  expect(idleLockDelay.get()).toBe(15);
  idleLockDelay.set(null);
  expect(localStorage.getItem('wikistow.idleLock')).toBeNull();
});

it('hears commands run from the palette in another tab', async () => {
  recentCommands.used('page.find');
  expect(localStorage.getItem('wikistow.recentCommands')).toBe('["page.find"]');
  await elsewhere('wikistow.recentCommands', '["vault.lock","page.find"]');
  expect(recentCommands.get()).toEqual(['vault.lock', 'page.find']);
});

it('hears plugin shortcuts given in another tab', async () => {
  pluginShortcuts.set({ pluginId: 'p', commandId: 'one' }, 'Mod-Alt-1');
  await elsewhere('wikistow.pluginShortcuts', '{"p/one":"Mod-Alt-1","p/two":"Mod-Alt-2"}');
  expect(pluginShortcuts.of({ pluginId: 'p', commandId: 'two' })).toBe('Mod-Alt-2');
  pluginShortcuts.set({ pluginId: 'p', commandId: 'one' }, null);
  expect(localStorage.getItem('wikistow.pluginShortcuts')).toBe('{"p/two":"Mod-Alt-2"}');
});

it('shows a plugin theme chosen in another tab, keeping a preview', async () => {
  const theme = { base: 'dark', href: '/t.css', pluginId: 'p', themeId: 't' } as const;
  pluginTheme.choose(null);
  pluginTheme.preview({ base: 'light', href: '/preview.css' });
  await elsewhere('wikistow.pluginTheme', JSON.stringify({ ...theme, shown: true }));
  expect(pluginTheme.get().chosen).toMatchObject(theme);
  expect(pluginTheme.get().preview?.href).toBe('/preview.css');
  await elsewhere('wikistow.pluginTheme', null);
  expect(pluginTheme.get().chosen).toBeNull();
});

it('lists a theme without undoing one another tab chose, before this one hears it', () => {
  const mine = { base: 'dark', href: '/mine.css', pluginId: 'p', themeId: 'mine' } as const;
  const theirs = { base: 'light', href: '/theirs.css', pluginId: 'p', themeId: 'theirs' } as const;
  pluginTheme.choose(mine);
  // Chosen in another tab, its event not yet delivered here.
  localStorage.setItem('wikistow.pluginTheme', JSON.stringify({ ...theirs, shown: true }));
  pluginTheme.listed({ base: 'dark', href: '/mine-2.css' });
  expect(JSON.parse(localStorage.getItem('wikistow.pluginTheme')!)).toMatchObject(theirs);
  expect(pluginTheme.get().chosen).toMatchObject(theirs);
  // Its own theme listed again keeps the new stylesheet for the next launch.
  pluginTheme.listed({ base: 'light', href: '/theirs-2.css' });
  expect(JSON.parse(localStorage.getItem('wikistow.pluginTheme')!)).toMatchObject({
    themeId: 'theirs',
    href: '/theirs-2.css',
    shown: true,
  });
});
