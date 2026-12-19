import { describe, expect, it } from 'vite-plus/test';
import { ApiError } from '../src/api/client.ts';
import {
  accessChange,
  liveShares,
  ownedGroups,
  shareCovering,
  shareTarget,
  standingFrom,
  type Access,
} from '../src/sharing-model.ts';

describe('access', () => {
  it('changes keys only as the protocol says', () => {
    const table: [Access, Access, string][] = [
      ['reader', 'reader', 'none'],
      ['reader', 'editor', 'promote'],
      ['reader', 'publisher', 'promote'],
      ['editor', 'publisher', 'publish'],
      ['publisher', 'editor', 'publish'],
      // Losing drafts takes new keys.
      ['editor', 'reader', 'demote'],
      ['publisher', 'reader', 'demote'],
    ];
    for (const [from, to, kind] of table)
      expect(accessChange(from, to).kind, `${from}→${to}`).toBe(kind);
    expect(accessChange('reader', 'publisher')).toEqual({ kind: 'promote', canPublish: true });
  });
});

describe('where a folder stands for sharing', () => {
  // top ─ a ─ b, and c beside a; a loop x ⇄ y the server should never send.
  const folders = [
    { id: 'a', parentId: null },
    { id: 'b', parentId: 'a' },
    { id: 'c', parentId: null },
    { id: 'x', parentId: 'y' },
    { id: 'y', parentId: 'x' },
  ];
  it('points inside a share, holding one, or new, as shares never nest', () => {
    const shares = [{ rootId: 'a' }];
    expect(shareTarget({ shares, folders }, 'a').kind).toBe('shared');
    expect(shareTarget({ shares, folders }, 'b').kind).toBe('inside');
    expect(shareTarget({ shares, folders }, 'c').kind).toBe('new');
    expect(shareTarget({ shares, folders }, null).kind).toBe('holds');
    expect(shareTarget({ shares: [], folders }, null).kind).toBe('new');
    expect(shareTarget({ shares: [{ rootId: null }], folders }, 'b').kind).toBe('inside');
    expect(shareTarget({ shares: [{ rootId: 'b' }], folders }, 'a').kind).toBe('holds');
    // A loop ends the walk rather than running for ever.
    expect(shareTarget({ shares, folders }, 'x').kind).toBe('new');
  });
  it('finds the nearest share above a node', () => {
    const shares = [{ rootId: null }, { rootId: 'a' }];
    expect(shareCovering({ shares, folders }, 'b')).toEqual({ rootId: 'a' });
    expect(shareCovering({ shares, folders }, 'c')).toEqual({ rootId: null });
    expect(shareCovering({ shares: [], folders }, 'b')).toBeNull();
  });
  it('leaves out a share rooted in the trash', () => {
    expect(liveShares([{ rootId: null }, { rootId: 'a' }, { rootId: 'gone' }], folders)).toEqual([
      { rootId: null },
      { rootId: 'a' },
    ]);
  });
});

describe('owner standing', () => {
  it('treats a failed check as unconfirmed, never as an owner', () => {
    expect(standingFrom({ status: 'error', data: undefined, error: new Error('refused') })).toBe(
      'unconfirmed',
    );
    // A refetch that fails after an earlier clear answer doesn't keep it.
    expect(standingFrom({ status: 'error', data: null, error: new Error('refused') })).toBe(
      'unconfirmed',
    );
    // No answer, as offline, is still being checked.
    expect(
      standingFrom({ status: 'error', data: null, error: new ApiError(0, 'network', 'offline') }),
    ).toBe('checking');
    expect(standingFrom({ status: 'success', data: null, error: null })).toBe('owner');
    expect(standingFrom({ status: 'success', data: { id: 'adder' }, error: null })).toBe(
      'unconfirmed',
    );
  });
});

describe('owned spaces, by what replacing keys does there', () => {
  const space = (
    id: string,
    fields: Partial<Record<'checked' | 'alone' | 'earlierKey' | 'sharing', boolean>>,
  ) => ({
    id,
    checked: true,
    alone: true,
    earlierKey: true,
    sharing: true,
    ...fields,
  });
  const ids = (spaces: readonly { id: string }[]) => spaces.map((s) => s.id);

  it('names each space once, by whether others own it, and leaves out one nobody else is in', () => {
    const groups = ownedGroups([
      space('alone', {}),
      space('nobody', { sharing: false }),
      space('shared', { alone: false }),
      space('unchecked', { checked: false, alone: false }),
    ]);
    expect(ids(groups.alone)).toEqual(['alone']);
    expect(ids(groups.shared)).toEqual(['shared']);
    expect(ids(groups.unchecked)).toEqual(['unchecked']);
  });

  it('offers a copy only of a space owned alone at an earlier key', () => {
    const groups = ownedGroups([space('before', {}), space('since', { earlierKey: false })]);
    expect(ids(groups.alone)).toEqual(['before', 'since']);
    expect(ids(groups.toCopy)).toEqual(['before']);
  });
});
