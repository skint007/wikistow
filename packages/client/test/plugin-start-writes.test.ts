import { describe, expect, it } from 'vite-plus/test';
import {
  keptAnswer,
  replayFrom,
  startWrites,
  type KeptAnswer,
} from '../src/plugin-host/start-writes.ts';

// A plugin's start, made once a session for each version (#1469): the
// phone starts it again in every document and frame that shows it.

const folder = { spaceId: 's', folderId: null };
const pageA = { spaceId: 's', pageId: 'a' };
const pageB = { spaceId: 's', pageId: 'b' };
const version = (pageId: string, revision: string) => ({ spaceId: 's', pageId, revision });

/** A write that counts how often it is made, answered with a version of its count. */
const counter = () => {
  let made = 0;
  return {
    made: () => made,
    make: () => Promise.resolve(version('made', String((made += 1)))),
  };
};
/** Replays as kept: the page a version was of, or what was kept as it was. */
const asKept = async (kept: KeptAnswer) =>
  kept.kind === 'version' ? kept.page.pageId : kept.kind === 'as-is' ? kept.value : kept.results;

describe('start writes', () => {
  it('are made once for each version, and every other start is answered from it', async () => {
    const starts = startWrites();
    const create = counter();
    const write = (occurrence: number) =>
      starts.answer(
        'v1',
        'pages.create',
        [folder, { title: 'Log' }],
        occurrence,
        create.make,
        asKept,
      );
    expect(await write(0)).toEqual(version('made', '1'));
    // A second of the same in one start is its own.
    expect(await write(1)).toEqual(version('made', '2'));
    // Another start's first and second: answered, not made.
    expect(await write(0)).toBe('made');
    expect(await write(1)).toBe('made');
    expect(create.made()).toBe(2);
  });

  it('makes a write that differs in anything: another page, title, heading or batch', async () => {
    const starts = startWrites();
    const made: unknown[][] = [];
    const write = (call: string, args: unknown[]) =>
      starts.answer('v1', call, args, 0, async () => made.push(args), asKept);
    await write('pages.create', [folder, { title: 'Inbox' }]);
    await write('pages.create', [folder, { title: 'Session log' }]);
    await write('pages.saveDraft', [pageA, { base: '1', markdown: 'x' }]);
    await write('pages.saveDraft', [pageB, { base: '1', markdown: 'x' }]);
    await write('pages.saveDraft', [pageA, { base: '2', markdown: 'x' }]);
    await write('pages.saveDrafts', [[{ page: pageA, base: '1' }]]);
    await write('pages.saveDrafts', [
      [
        { page: pageA, base: '1' },
        { page: pageB, base: '1' },
      ],
    ]);
    expect(made).toHaveLength(7);
  });

  it('answers a start under way with the write another start is still making', async () => {
    const starts = startWrites();
    let finish: (value: undefined) => void = () => {};
    let moves = 0;
    const move = () => {
      moves += 1;
      return new Promise<undefined>((resolve) => (finish = resolve));
    };
    const args = [{ spaceId: 's', id: 'p' }, folder];
    const first = starts.answer('v1', 'pages.move', args, 0, move, asKept);
    const second = starts.answer('v1', 'pages.move', args, 0, move, asKept);
    finish(undefined);
    // A move answers nothing, and is still made once.
    expect([await first, await second, moves]).toEqual([undefined, undefined, 1]);
    await starts.answer('v1', 'pages.move', args, 0, move, asKept);
    expect(moves).toBe(1);
  });

  it('keeps no failure: the next start makes it afresh, one under way is told it', async () => {
    const starts = startWrites();
    let tries = 0;
    const refused = () => {
      tries += 1;
      return Promise.reject(new Error('rate-limited'));
    };
    const first = starts.answer('v1', 'pages.create', [folder, {}], 0, refused, asKept);
    const under = starts.answer('v1', 'pages.create', [folder, {}], 0, refused, asKept);
    await expect(first).rejects.toThrow('rate-limited');
    await expect(under).rejects.toThrow('rate-limited');
    expect(tries).toBe(1);
    const create = counter();
    expect(await starts.answer('v1', 'pages.create', [folder, {}], 0, create.make, asKept)).toEqual(
      version('made', '1'),
    );
  });

  it('keeps each version to itself, and makes its writes again once forgotten', async () => {
    const starts = startWrites();
    const create = counter();
    const write = (v: string) =>
      starts.answer(v, 'pages.create', [folder, {}], 0, create.make, asKept);
    await write('v1');
    await write('v2');
    starts.forget('v1');
    await write('v1');
    await write('v1');
    expect(create.made()).toBe(3);
  });
});

describe('a kept answer', () => {
  it('keeps the page of each version, not its text, and what names no page as it was', () => {
    expect(keptAnswer({ ...version('a', '1'), markdown: 'secret' })).toEqual({
      kind: 'version',
      page: pageA,
    });
    expect(
      keptAnswer([
        { page: pageA, ok: true, version: { ...version('a', '2'), markdown: 'secret' } },
        { page: pageB, ok: false, code: 'conflict', message: 'Changed' },
      ]),
    ).toEqual({
      kind: 'results',
      results: [
        { page: pageA, ok: true, version: pageA },
        { page: pageB, ok: false, code: 'conflict', message: 'Changed' },
      ],
    });
    expect(keptAnswer(true)).toEqual({ kind: 'as-is', value: true });
    expect(keptAnswer(folder)).toEqual({ kind: 'as-is', value: folder });
  });

  it('is given another start with each page read afresh, within the access set now', async () => {
    const reads: string[] = [];
    const replay = replayFrom(async (ref) => {
      reads.push(ref.pageId);
      if (ref.pageId === 'gone')
        throw Object.assign(new Error('Not readable'), { code: 'not-granted' });
      return version(ref.pageId, 'now');
    });
    expect(await replay(keptAnswer(version('a', 'then')))).toEqual(version('a', 'now'));
    const gone = { spaceId: 's', pageId: 'gone' };
    expect(
      await replay(
        keptAnswer([
          { page: pageA, ok: true, version: version('a', 'then') },
          { page: gone, ok: true, version: version('gone', 'then') },
          { page: pageB, ok: false, code: 'conflict', message: 'Changed' },
        ]),
      ),
    ).toEqual([
      { page: pageA, ok: true, version: version('a', 'now') },
      { page: gone, ok: false, code: 'not-granted', message: 'Not readable' },
      { page: pageB, ok: false, code: 'conflict', message: 'Changed' },
    ]);
    await expect(
      replayFrom(async () => {
        throw new Error('not-granted');
      })(keptAnswer(version('a', '1'))),
    ).rejects.toThrow('not-granted');
    expect(reads).toEqual(['a', 'a', 'gone']);
  });
});
