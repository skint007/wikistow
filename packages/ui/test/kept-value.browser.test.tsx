// Values kept on the device (#873): one helper reads and writes them, keeps
// the stored formats older apps wrote, and hears another tab's changes.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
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

/** Write `value` (or remove for null) in the other tab, and wait for this one to hear it. */
async function elsewhere(key: string, value: string | null) {
  const heard = new Promise<void>((resolve) => {
    const listener = (event: StorageEvent) => {
      if (event.key !== key) return;
      window.removeEventListener('storage', listener);
      resolve();
    };
    window.addEventListener('storage', listener);
  });
  if (value === null) other.removeItem(key);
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
