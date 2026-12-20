import { describe, expect, it } from 'vite-plus/test';
import { withoutNarrowed } from '../src/plugins/narrowed';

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
