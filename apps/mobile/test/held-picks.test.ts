import type { PageId, SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { coverMark, PickKeeper, type PickPlace } from '../src/held-picks.ts';

const me = { server: 'https://wiki.test', accountId: 'me' };
const other = { server: 'https://wiki.test', accountId: 'other' };
const banner: PickPlace = {
  kind: 'cover',
  spaceId: 's' as SpaceId,
  pageId: 'p' as PageId,
  cover: 'banner',
  was: coverMark({ kind: 'theme' }),
};

/** A picker the test answers, and what was let go of. */
function picker() {
  let answer: (value: string | null) => void = () => {};
  const released: string[] = [];
  return {
    open: () => new Promise<string | null>((resolve) => (answer = resolve)),
    answer: (value: string | null) => answer(value),
    release: (value: string) => void released.push(value),
    released,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('picks across a lock', () => {
  it('go back to the screen that asked while its vault stays open', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    const picked = keeper.pick(banner, photos.open, photos.release);
    photos.answer('photo');
    expect(await picked).toBe('photo');
    expect(keeper.waiting()).toBeNull();
    expect(photos.released).toEqual([]);
  });

  it('are kept, unread, when the vault locked meanwhile, and go on after the same account unlocks', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    const picked = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    photos.answer('photo');
    // The screen that asked gets nothing, and must not let it go.
    expect(await picked).toBeNull();
    expect(photos.released).toEqual([]);
    // Locked: nothing to go on with, though the locked screen says one waits.
    expect(keeper.waiting()).toBeNull();
    expect(keeper.keptFor(me)).toBe(true);
    expect(keeper.take('pick-1')).toBeNull();
    keeper.opened(me);
    const waiting = keeper.waiting();
    expect(waiting?.place).toEqual(banner);
    expect(keeper.take(waiting!.id)).toEqual({ place: banner, value: 'photo' });
    // Taken once only.
    expect(keeper.waiting()).toBeNull();
    expect(keeper.take(waiting!.id)).toBeNull();
    expect(photos.released).toEqual([]);
  });

  it('wait for a lock under way: kept if it locks, the screen’s if it doesn’t', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    let end = keeper.locking();
    let picked = keeper.pick(banner, photos.open, photos.release);
    photos.answer('first');
    let got: string | null | undefined;
    void picked.then((value) => (got = value));
    await settle();
    expect(got).toBeUndefined();
    // The lock didn't happen: an editor's text couldn't be saved.
    end();
    expect(await picked).toBe('first');

    end = keeper.locking();
    picked = keeper.pick(banner, photos.open, photos.release);
    photos.answer('second');
    await settle();
    keeper.closed();
    end();
    expect(await picked).toBeNull();
    expect(keeper.keptFor(me)).toBe(true);
  });

  it('that land while the app is away wait for its return and the lock that starts then', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    keeper.appState('background');
    const photos = picker();
    let picked = keeper.pick(banner, photos.open, photos.release);
    photos.answer('first');
    let got: string | null | undefined;
    void picked.then((value) => (got = value));
    await settle();
    expect(got).toBeUndefined();
    // Back in front, an idle lock overdue starts as the app hears of it, after the keeper.
    keeper.appState('active');
    let end = keeper.locking();
    await settle();
    expect(got).toBeUndefined();
    keeper.closed();
    end();
    expect(await picked).toBeNull();
    expect(keeper.keptFor(me)).toBe(true);

    // A lock kept open and tried again at once: the pick waits for the second try too.
    keeper.opened(me);
    keeper.take(keeper.waiting()!.id);
    picked = keeper.pick(banner, photos.open, photos.release);
    end = keeper.locking();
    photos.answer('second');
    got = undefined;
    void picked.then((value) => (got = value));
    end();
    const again = keeper.locking();
    await settle();
    expect(got).toBeUndefined();
    again();
    expect(await picked).toBe('second');
  });

  it('are let go of on another account’s unlock, or a sign-out', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    const first = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    photos.answer('mine');
    await first;
    keeper.opened(other);
    expect(keeper.waiting()).toBeNull();
    expect(keeper.keptFor(me)).toBe(false);
    expect(photos.released).toEqual(['mine']);

    keeper.closed();
    keeper.opened(me);
    const second = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    photos.answer('again');
    await second;
    keeper.forget(me);
    expect(photos.released).toEqual(['mine', 'again']);
    keeper.opened(me);
    expect(keeper.waiting()).toBeNull();
  });

  it('that land after a sign-out, or with another account open, are let go of', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    let picked = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    keeper.forget(me);
    photos.answer('late');
    expect(await picked).toBeNull();
    expect(photos.released).toEqual(['late']);
    expect(keeper.keptFor(me)).toBe(false);

    keeper.opened(me);
    picked = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    keeper.opened(other);
    photos.answer('theirs?');
    expect(await picked).toBeNull();
    expect(photos.released).toEqual(['late', 'theirs?']);
    expect(keeper.waiting()).toBeNull();
  });

  it('that wait for the app’s return are let go of at a sign-out, with no return needed', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    keeper.appState('background');
    const photos = picker();
    const picked = keeper.pick(banner, photos.open, photos.release);
    photos.answer('photo');
    await settle();
    // The server ended the session: the panel and its listener go.
    keeper.forget(me);
    expect(await picked).toBeNull();
    expect(photos.released).toEqual(['photo']);
    // And one that lands after the sign-out doesn't wait at all.
    const late = keeper.pick(banner, photos.open, photos.release);
    photos.answer('late');
    expect(await late).toBeNull();
    expect(photos.released).toEqual(['photo', 'late']);
  });

  it('let an older pick that lands last go, for the later one', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    const older = keeper.pick(banner, photos.open, photos.release);
    const answerOlder = photos.answer;
    keeper.closed();
    keeper.opened(me);
    // Back and unlocked while the older pick is still being made ready: another pick, kept too.
    const files = picker();
    const newer = keeper.pick(
      { kind: 'import', spaceId: 's' as SpaceId, folderId: null },
      files.open,
      files.release,
    );
    keeper.closed();
    files.answer('zip');
    await newer;
    answerOlder('photo');
    expect(await older).toBeNull();
    expect(photos.released).toEqual(['photo']);
    expect(files.released).toEqual([]);
    keeper.opened(me);
    expect(keeper.waiting()?.place.kind).toBe('import');
  });

  it('keep the last one only, and let go of one whose screen couldn’t open', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    for (const value of ['one', 'two']) {
      const picked = keeper.pick(banner, photos.open, photos.release);
      keeper.closed();
      photos.answer(value);
      await picked;
      keeper.opened(me);
    }
    expect(photos.released).toEqual(['one']);
    const waiting = keeper.waiting()!;
    keeper.drop(waiting.id);
    expect(photos.released).toEqual(['one', 'two']);
    expect(keeper.waiting()).toBeNull();
  });

  it('wait for the next unlock when the vault locks before the screen opened again took them', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const files = picker();
    const place: PickPlace = { kind: 'files', spaceId: 's' as SpaceId, pageId: 'p' as PageId };
    const picked = keeper.pick(place, files.open, files.release);
    keeper.closed();
    files.answer('note');
    expect(await picked).toBeNull();
    keeper.opened(me);
    const { id } = keeper.waiting()!;
    // Locked again: the screen goes with the vault, after its keys.
    keeper.closed();
    expect(keeper.drop(id)).toBeNull();
    expect(files.released).toEqual([]);
    expect(keeper.keptFor(me)).toBe(true);
    keeper.opened(me);
    expect(keeper.waiting()).toEqual({ id, place });
    // The person leaves its screen, the vault open: gone, and said for what.
    expect(keeper.drop(id)).toEqual(place);
    expect(files.released).toEqual(['note']);
    expect(keeper.drop(id)).toBeNull();
  });

  it('say whether leaving locks, so the editor’s page leaves its picker to the app', () => {
    const keeper = new PickKeeper();
    let heard = 0;
    keeper.subscribe(() => (heard += 1));
    expect(keeper.locksOnLeaving).toBe(false);
    keeper.lockOnLeaving(true);
    keeper.lockOnLeaving(true);
    expect(keeper.locksOnLeaving).toBe(true);
    expect(heard).toBe(1);
  });

  it('tell who listens as one is kept and taken', async () => {
    const keeper = new PickKeeper();
    let told = 0;
    const stop = keeper.subscribe(() => (told += 1));
    keeper.opened(me);
    const photos = picker();
    const picked = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    photos.answer('photo');
    await picked;
    keeper.opened(me);
    keeper.take(keeper.waiting()!.id);
    stop();
    // Opened, closed, kept, opened, taken.
    expect(told).toBe(5);
  });

  it('let a kept pick go once a later pick begins', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    const first = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    photos.answer('kept');
    await first;
    keeper.opened(me);
    const kept = keeper.waiting()!;
    // Its screen not open yet, another pick, which comes straight back.
    const second = keeper.pick(banner, photos.open, photos.release);
    expect(photos.released).toEqual(['kept']);
    expect(keeper.take(kept.id)).toBeNull();
    photos.answer('new');
    expect(await second).toBe('new');
  });

  it('mark a cover part the same only while it is the same', () => {
    expect(coverMark({ kind: 'theme' })).toBe(coverMark({ kind: 'theme' }));
    expect(coverMark({ kind: 'theme' })).not.toBe(coverMark({ kind: 'preset', name: 'dawn' }));
    expect(coverMark({ icon: null, symbol: null })).not.toBe(
      coverMark({ icon: { attachmentId: 'a' }, symbol: null }),
    );
  });

  it('none chosen is nothing kept', async () => {
    const keeper = new PickKeeper();
    keeper.opened(me);
    const photos = picker();
    const picked = keeper.pick(banner, photos.open, photos.release);
    keeper.closed();
    photos.answer(null);
    expect(await picked).toBeNull();
    expect(keeper.keptFor(me)).toBe(false);
  });
});
