import { expect, it } from 'vite-plus/test';
import { paletteRows, type PaletteEntry } from '../src/commands/palette.ts';

const entry = (id: string, title: string, english?: string): PaletteEntry => ({
  command: { id, requires: [] },
  satisfies: () => true,
  title,
  ...(english === undefined ? {} : { english }),
  run: () => {},
});

it('finds a command by its English title as well as the one shown', () => {
  const entries = [
    entry('vault.lock', 'Tresor sperren', 'Lock vault'),
    entry('theme.set', 'Design ändern…', 'Change theme…'),
  ];
  // By the English name: listed, nothing marked in the German title it shows.
  expect(paletteRows(entries, 'lock', [])).toEqual([
    { entry: entries[0], title: { text: 'Tresor sperren', highlights: [] } },
  ]);
  // By the name shown, marked there.
  const [design] = paletteRows(entries, 'design', []);
  expect(design?.entry.command.id).toBe('theme.set');
  expect(design?.title.highlights).toEqual([{ start: 0, end: 6 }]);
});

it('marks the title shown when it matches as well as the English one', () => {
  const entries = [entry('vault.lock', 'Lock the vault', 'Lock vault')];
  expect(paletteRows(entries, 'lock', [])[0]?.title.highlights).toEqual([{ start: 0, end: 4 }]);
});

it('keeps the marks in the title shown when the English one scores higher', () => {
  const entries = [entry('space.export', 'Exporter l’espace…', 'Export space…')];
  const [row] = paletteRows(entries, 'space', []);
  expect(row?.entry.command.id).toBe('space.export');
  expect(row?.title.highlights.length).toBeGreaterThan(0);
});
