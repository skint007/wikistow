import { ApiError } from '@wikistow/client/api';
import type { RevisionId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  listedVersion,
  openVersion,
  versionActions,
  type InfoFound,
  type VersionInfo,
  type VersionSteps,
} from '../src/version.ts';

const SPACE = 'space-1' as SpaceId;
const rev = (id: string) => id as RevisionId;
const history = [
  { revisionId: rev('v3'), publishedSeq: 3 },
  { revisionId: rev('v2'), publishedSeq: 2 },
  { revisionId: rev('v1'), publishedSeq: 1 },
];
const heads = (over: Partial<VersionInfo['heads']> = {}): VersionInfo['heads'] => ({
  draftHead: 'd1',
  publishedHead: 'v3',
  publishedCount: 3,
  draftChanges: false,
  ...over,
});
const editor: VersionInfo = { role: 'editor', canPublish: true, heads: heads() };
const reader: VersionInfo = {
  role: 'reader',
  canPublish: false,
  heads: heads({ draftHead: null }),
};

class Offline extends Error {
  override name = 'NotKept';
}

function steps(over: Partial<VersionSteps<string>> = {}) {
  const info: InfoFound = {
    kind: 'info',
    info: { ...editor, spaceId: SPACE },
    served: true,
    asked: 7,
  };
  return {
    live: () => true,
    info: vi.fn(async () => info),
    history: vi.fn(async () => history),
    body: vi.fn(async () => 'version 2'),
    offline: () => new Offline(),
    // The server's refusal, as the screen tells it (`refusal`).
    refused: (error: unknown) =>
      error instanceof ApiError && [403, 404, 410].includes(error.status),
    ...over,
  } satisfies VersionSteps<string>;
}

const at = { spaceId: SPACE, revisionId: 'v2' as RevisionId };

describe('where History lists a version', () => {
  it('says its number', () => {
    expect(listedVersion(history, 'v2')).toEqual({ seq: 2 });
    expect(listedVersion(history, 'v3')).toEqual({ seq: 3 });
  });

  it('finds none it doesn’t list, as one before readers’ history starts', () => {
    expect(listedVersion(history, 'v0')).toBeNull();
    expect(listedVersion([], 'v2')).toBeNull();
  });
});

describe('what the version’s screen offers', () => {
  it('Latest version where the page shows a publication', () => {
    expect(versionActions(reader).latest).toBe(true);
    expect(versionActions(editor).latest).toBe(true);
    // Unpublished: the page shows its draft, not a latest version.
    expect(versionActions({ ...editor, heads: heads({ publishedHead: null }) }).latest).toBe(false);
    // A copy unpublished here shows its last publication to its editors.
    const copy = {
      ...editor,
      heads: heads({ draftHead: null, publishedHead: null, publishedCount: 3 }),
    };
    expect(versionActions(copy).latest).toBe(true);
  });
});

describe('opening a version', () => {
  const opened = {
    kind: 'version',
    seq: 2,
    actions: { latest: true },
    body: 'version 2',
  } as const;

  it('shows exactly the version History lists, with the page as it opened', async () => {
    const given = steps();
    await expect(openVersion(at, given)).resolves.toEqual(opened);
    expect(given.body).toHaveBeenCalledOnce();
  });

  it('fails offline, never asking or showing what’s kept', async () => {
    const given = steps({ live: () => false });
    await expect(openVersion(at, given)).rejects.toBeInstanceOf(Offline);
    expect(given.info).not.toHaveBeenCalled();
    expect(given.body).not.toHaveBeenCalled();
  });

  it('fails when what’s kept stood in for the server, as the connection went', async () => {
    const given = steps({
      info: async () => ({
        kind: 'info',
        info: { ...editor, spaceId: SPACE },
        served: false,
        asked: 7,
      }),
    });
    await expect(openVersion(at, given)).rejects.toBeInstanceOf(Offline);
    expect(given.body).not.toHaveBeenCalled();
  });

  it('is refused, with no other version, when History doesn’t list it for this person', async () => {
    // A reader, whose History starts after it, or one the page lost.
    const given = steps({ history: async () => history.slice(0, 1) });
    await expect(openVersion(at, given)).resolves.toMatchObject({ kind: 'refused' });
    expect(given.body).not.toHaveBeenCalled();
  });

  it('is refused when the page moved to another space, or the server refuses it', async () => {
    const moved = steps({ info: async () => ({ kind: 'moved' }) });
    await expect(openVersion(at, moved)).resolves.toMatchObject({ kind: 'refused' });
    const elsewhere = steps({
      info: async () => ({
        kind: 'info',
        info: { ...editor, spaceId: 'space-2' as SpaceId },
        served: true,
        asked: 7,
      }),
    });
    await expect(openVersion(at, elsewhere)).resolves.toMatchObject({ kind: 'refused' });
    const refusal = new ApiError(403, 'forbidden', 'No');
    const refused = steps({
      info: async () => {
        throw refusal;
      },
    });
    await expect(openVersion(at, refused)).resolves.toEqual({ kind: 'refused', error: refusal });
    expect(refused.history).not.toHaveBeenCalled();
  });

  it('fails, refusing nothing, when an answer merely didn’t come', async () => {
    const busy = new ApiError(429, 'rate-limited', 'Slow down');
    const given = steps({
      history: async () => {
        throw busy;
      },
    });
    await expect(openVersion(at, given)).rejects.toBe(busy);
  });

  it('says a version a newer app saved, rather than another', async () => {
    const given = steps({ body: async () => null });
    await expect(openVersion(at, given)).resolves.toMatchObject({ seq: 2, body: null });
  });

  it('asks again with the body it shows, which a version never changes', async () => {
    const before = await openVersion(at, steps());
    const given = steps({
      info: async () => ({
        kind: 'info',
        info: { ...reader, spaceId: SPACE },
        served: true,
        asked: 9,
      }),
    });
    await expect(openVersion(at, given, before)).resolves.toEqual(opened);
    expect(given.body).not.toHaveBeenCalled();
    // Still checked: one History no longer lists is refused, its body with it.
    const unlisted = steps({ history: async () => history.slice(0, 1) });
    await expect(openVersion(at, unlisted, before)).resolves.toMatchObject({ kind: 'refused' });
  });

  it('hides what it shows once asking again is refused, as after being removed from the space', async () => {
    const before = await openVersion(at, steps());
    const removed = new ApiError(404, 'not-found', 'No such page');
    const given = steps({
      info: async () => {
        throw removed;
      },
    });
    await expect(openVersion(at, given, before)).resolves.toEqual({
      kind: 'refused',
      error: removed,
    });
  });

  it('keeps what it shows when asking again merely fails, a refusal too', async () => {
    const busy = new ApiError(429, 'rate-limited', 'Slow down');
    const failing = steps({
      info: async () => {
        throw busy;
      },
    });
    // Thrown, so React Query keeps its data: the version, or the refusal.
    const before = await openVersion(at, steps());
    await expect(openVersion(at, failing, before)).rejects.toBe(busy);
    const refused = await openVersion(at, steps({ history: async () => [] }));
    await expect(openVersion(at, failing, refused)).rejects.toBe(busy);
  });

  it('opens a refused version afresh once History lists it again', async () => {
    const refused = await openVersion(at, steps({ history: async () => [] }));
    const given = steps();
    await expect(openVersion(at, given, refused)).resolves.toEqual(opened);
    expect(given.body).toHaveBeenCalledOnce();
  });

  it('keeps what it shows offline, where nothing can be asked: a version, or a refusal', async () => {
    const before = await openVersion(at, steps());
    const given = steps({ live: () => false });
    await expect(openVersion(at, given, before)).resolves.toBe(before);
    expect(given.info).not.toHaveBeenCalled();
    const refused = await openVersion(at, steps({ history: async () => [] }));
    await expect(openVersion(at, steps({ live: () => false }), refused)).resolves.toBe(refused);
    // Gone mid-load, what's kept standing in: as it was.
    const dropped = steps({
      info: async () => ({
        kind: 'info',
        info: { ...editor, spaceId: SPACE },
        served: false,
        asked: 9,
      }),
    });
    await expect(openVersion(at, dropped, refused)).resolves.toBe(refused);
  });
});
