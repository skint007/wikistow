import { describe, expect, it } from 'vite-plus/test';
import { replayFrom, startTarget, startWrites } from '../src/plugin-host/start-writes.ts';

// A plugin's start, made once a session for each version (#1469): the
// phone starts it again in every document and frame that shows it.

const folder = { spaceId: 's', folderId: null };
const pageA = { spaceId: 's', pageId: 'a' };
const pageB = { spaceId: 's', pageId: 'b' };

/** A write that counts how often it is made, answered with its count. */
const counter = () => {
  let made = 0;
  return {
    made: () => made,
    make: () => Promise.resolve((made += 1)),
  };
};
const asMade = async (made: unknown) => made;

describe('start writes', () => {
  it('are made once for each version, and every other start is answered as the first was', async () => {
    const starts = startWrites();
    const create = counter();
    const save = counter();
    const write = (start: string, call: string, args: unknown[], make: () => Promise<number>) =>
      starts.answer('v1', start, call, args, make, asMade);
    for (const start of ['a', 'b', 'c']) {
      expect(await write(start, 'pages.create', [folder, { title: 'One' }], create.make)).toBe(1);
      // Matched by what it writes to, not by what it writes: a time, a revision.
      expect(
        await write(start, 'pages.saveDraft', [pageA, { base: start, title: start }], save.make),
      ).toBe(1);
      expect(await write(start, 'pages.create', [folder, { title: start }], create.make)).toBe(2);
    }
    expect([create.made(), save.made()]).toEqual([2, 1]);
  });

  it('makes a write to another page or folder, which no start made yet', async () => {
    const starts = startWrites();
    const save = counter();
    await starts.answer('v1', 'a', 'pages.saveDraft', [pageA, { base: '1' }], save.make, asMade);
    // Another page's start saves the page it shows: its own write, not page A's.
    expect(
      await starts.answer('v1', 'b', 'pages.saveDraft', [pageB, { base: '1' }], save.make, asMade),
    ).toBe(2);
    expect(save.made()).toBe(2);
  });

  it('keeps a write one start made that the first didn’t, for the starts after', async () => {
    const starts = startWrites();
    const save = counter();
    const create = counter();
    await starts.answer('v1', 'a', 'pages.create', [folder, { title: 'A' }], create.make, asMade);
    for (const start of ['b', 'c', 'd']) {
      await starts.answer('v1', start, 'pages.create', [folder, {}], create.make, asMade);
      await starts.answer('v1', start, 'pages.saveDraft', [pageA, {}], save.make, asMade);
    }
    expect([create.made(), save.made()]).toEqual([1, 1]);
  });

  it('answers a start under way with the write another start is still making', async () => {
    const starts = startWrites();
    let finish: (value: string) => void = () => {};
    let made = 0;
    const slow = () => {
      made += 1;
      return new Promise<string>((resolve) => (finish = resolve));
    };
    const first = starts.answer(
      'v1',
      'a',
      'pages.move',
      [{ spaceId: 's', id: 'p' }, folder],
      slow,
      asMade,
    );
    const second = starts.answer(
      'v1',
      'b',
      'pages.move',
      [{ spaceId: 's', id: 'p' }, folder],
      slow,
      asMade,
    );
    finish('moved');
    expect([await first, await second, made]).toEqual(['moved', 'moved', 1]);
  });

  it('answers a write that answers nothing, such as a move, without making it again', async () => {
    const starts = startWrites();
    let moves = 0;
    const move = async () => {
      moves += 1;
    };
    for (const start of ['a', 'b', 'c'])
      await starts.answer(
        'v1',
        start,
        'pages.move',
        [{ spaceId: 's', id: 'p' }, folder],
        move,
        asMade,
      );
    expect(moves).toBe(1);
  });

  it('answers another start with the first’s failure too', async () => {
    const starts = startWrites();
    const refused = () => Promise.reject(new Error('not-granted'));
    await expect(
      starts.answer('v1', 'a', 'pages.create', [folder, {}], refused, asMade),
    ).rejects.toThrow('not-granted');
    let made = false;
    const make = () => {
      made = true;
      return Promise.resolve(null);
    };
    await expect(
      starts.answer('v1', 'b', 'pages.create', [folder, {}], make, asMade),
    ).rejects.toThrow('not-granted');
    expect(made).toBe(false);
  });

  it('keeps each version to itself, and makes its writes again once forgotten', async () => {
    const starts = startWrites();
    const create = counter();
    const write = (version: string, start: string) =>
      starts.answer(version, start, 'pages.create', [folder, {}], create.make, asMade);
    await write('v1', 'a');
    expect(await write('v2', 'b')).toBe(2);
    starts.forget('v1');
    expect(await write('v1', 'c')).toBe(3);
    expect(await write('v1', 'd')).toBe(3);
  });

  it('makes a write whose arguments name nothing plainly, matched to none', async () => {
    const starts = startWrites();
    const create = counter();
    await starts.answer('v1', 'a', 'pages.create', [null, {}], create.make, asMade);
    await starts.answer('v1', 'b', 'pages.create', [null, {}], create.make, asMade);
    expect(create.made()).toBe(2);
    expect(startTarget('pages.saveDrafts', [[{ page: pageA }, { page: 'x' }]])).toBeNull();
    expect(startTarget('pages.trash', [[pageA, pageB]])).toBe(
      'pages.trash [{"spaceId":"s","pageId":"a"},{"spaceId":"s","pageId":"b"}]',
    );
  });
});

describe('replayFrom', () => {
  const version = (pageId: string, revision: string) => ({ spaceId: 's', pageId, revision });

  it('reads each page version afresh, and gives the rest as it was', async () => {
    const reads: string[] = [];
    const replay = replayFrom(async (ref) => {
      reads.push(ref.pageId);
      if (ref.pageId === 'gone')
        throw Object.assign(new Error('Not readable'), { code: 'not-granted' });
      return version(ref.pageId, 'now');
    });
    expect(await replay(version('a', 'then'))).toEqual(version('a', 'now'));
    expect(
      await replay([
        { page: pageA, ok: true, version: version('a', 'then') },
        { page: { spaceId: 's', pageId: 'gone' }, ok: true, version: version('gone', 'then') },
        { page: pageB, ok: false, code: 'conflict', message: 'Changed' },
      ]),
    ).toEqual([
      { page: pageA, ok: true, version: version('a', 'now') },
      {
        page: { spaceId: 's', pageId: 'gone' },
        ok: false,
        code: 'not-granted',
        message: 'Not readable',
      },
      { page: pageB, ok: false, code: 'conflict', message: 'Changed' },
    ]);
    expect(await replay(true)).toBe(true);
    expect(await replay(undefined)).toBeUndefined();
    expect(await replay(folder)).toEqual(folder);
    expect(reads).toEqual(['a', 'a', 'gone']);
  });
});
