// A page left offline with its live session unfinished (#1906): until when
// the session goes on, and how it ends. What it does meanwhile is
// `draft-session-live.test.ts`'s, and the whole of it an end-to-end test's.
import { PageId } from '@wikistow/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { leaveDraft, LEFT_MS, leftDraft, showLeft } from '../src/page/left-drafts.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A session left, which still has something to save. */
function left() {
  const page = PageId.parse('notes');
  const ended: string[] = [];
  const heard = {
    session: new Set<() => void>(),
    queue: new Set<() => void>(),
    lock: new Set<() => void>(),
  };
  const on = (listeners: Set<() => void>) => (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const state = { unfinished: true, asKept: true, away: false };
  const opened = {
    session: {
      unfinished: () => state.unfinished,
      goOn: () => void (state.away = true),
      subscribe: on(heard.session),
      close: () => void ended.push('closed'),
      drop: () => void ended.push('dropped'),
    },
    stop: () => void ended.push('unheard'),
  };
  const leave = () =>
    leaveDraft(page, opened, {
      onQueueChanged: on(heard.queue),
      onLock: on(heard.lock),
      asKept: async () => state.asKept,
    });
  const tell = async (who: keyof typeof heard) => {
    for (const listener of [...heard[who]]) listener();
    await vi.advanceTimersByTimeAsync(0);
  };
  const listening = () => heard.session.size + heard.queue.size + heard.lock.size;
  leave();
  return { page, opened, state, ended, tell, listening, leave };
}

it('goes on until what was typed is saved, then leaves as any page does', async () => {
  const s = left();
  await s.tell('session');
  await s.tell('queue');
  expect([leftDraft(s.page) === s.opened, s.state.away, s.ended]).toEqual([true, true, []]);
  s.state.unfinished = false;
  await s.tell('session');
  expect([leftDraft(s.page), s.ended, s.listening()]).toEqual([null, ['unheard', 'closed'], 0]);
  await vi.advanceTimersByTimeAsync(LEFT_MS);
  expect(s.ended).toHaveLength(2);
});

it('is over at once where nothing is left to save', () => {
  const s = left();
  showLeft(s.page, s.opened);
  s.state.unfinished = false;
  s.leave();
  expect([leftDraft(s.page), s.ended]).toEqual([null, ['unheard', 'closed']]);
});

it('ends after two minutes, its change left to the queue', async () => {
  const s = left();
  await vi.advanceTimersByTimeAsync(LEFT_MS - 1);
  expect(s.ended).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect([leftDraft(s.page), s.ended]).toEqual([null, ['unheard', 'closed']]);
});

it.each(['lock', 'queue'] as const)(
  'saves nothing more once the vault locks, or its change is no longer as it kept it: %s',
  async (why) => {
    const s = left();
    s.state.asKept = why !== 'queue';
    await s.tell(why);
    expect([leftDraft(s.page), s.ended, s.listening()]).toEqual([null, ['unheard', 'dropped'], 0]);
  },
);

it('drops one the page was left with before and never showed again', () => {
  const s = left();
  const quiet = () => () => undefined;
  const next = {
    session: { ...s.opened.session, subscribe: quiet, drop: () => {} },
    stop: () => {},
  };
  leaveDraft(s.page, next, { onQueueChanged: quiet, onLock: quiet, asKept: async () => true });
  expect([leftDraft(s.page) === next, s.ended, s.listening()]).toEqual([
    true,
    ['unheard', 'dropped'],
    0,
  ]);
  showLeft(s.page, next);
});

it('goes on with the page opened again, ended by nothing heard before', async () => {
  const s = left();
  // Discarded just as the page is opened: on screen, the view itself says what becomes of it.
  s.state.asKept = false;
  const told = s.tell('queue');
  showLeft(s.page, s.opened);
  await told;
  await vi.advanceTimersByTimeAsync(LEFT_MS);
  expect([leftDraft(s.page), s.ended, s.listening()]).toEqual([null, [], 0]);
});
