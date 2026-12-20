import { describe, expect, it } from 'vite-plus/test';
import { withoutNarrowed, writesKept } from '../src/plugins/narrowed';

const entry = (id: string, key: string, folders: (string | null)[]) => ({
  plugin: { manifest: { id }, key },
  access: folders.map((folderId) => ({ spaceId: 's', folderId, access: 'read' as const })),
});

describe('a plugin whose page access narrows (#1470)', () => {
  it('is set without it first, so it starts afresh', () => {
    const current = { runtime: 'r', plugins: [entry('a', '1', [null]), entry('b', '1', [null])] };
    const next = { runtime: 'r', plugins: [entry('a', '1', ['f']), entry('b', '1', [null])] };
    expect(withoutNarrowed(current, next)).toEqual({
      runtime: 'r',
      plugins: [entry('b', '1', [null])],
    });
  });

  it('is set without it first when the app says it narrowed in between, the access the same', () => {
    const current = { runtime: 'r', plugins: [entry('a', '1', ['f'])] };
    const next = { runtime: 'r', plugins: [{ ...entry('a', '1', ['f']), restart: 1 }] };
    expect(withoutNarrowed(current, next)).toEqual({ runtime: 'r', plugins: [] });
    expect(withoutNarrowed(next, next)).toBeNull();
  });

  it('needs nothing first for wider access, a new version, a plugin new here, or none set', () => {
    const current = { runtime: 'r', plugins: [entry('a', '1', ['f'])] };
    expect(
      withoutNarrowed(current, { runtime: 'r', plugins: [entry('a', '1', [null])] }),
    ).toBeNull();
    // A new version starts afresh anyway.
    expect(withoutNarrowed(current, { runtime: 'r', plugins: [entry('a', '2', [])] })).toBeNull();
    expect(withoutNarrowed(current, { runtime: 'r', plugins: [entry('c', '1', [])] })).toBeNull();
    expect(withoutNarrowed(null, current)).toBeNull();
    expect(withoutNarrowed(current, null)).toBeNull();
  });
});

describe('a plugin’s writes this minute across its restarts (#1470)', () => {
  it('count on one counter for each version', () => {
    let made = 0;
    const write = writesKept(() => {
      made += 1;
      const mine = made;
      return () => void counted.push(mine);
    });
    const counted: number[] = [];
    const plugin = (key: string) => ({ manifest: { id: 'a' }, key });
    // The first activation, one started afresh, and an update.
    write(plugin('1'))();
    write(plugin('1'))();
    write(plugin('2'))();
    expect(counted).toEqual([1, 1, 2]);
  });
});
