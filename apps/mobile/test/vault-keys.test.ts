import { ApiError, type ApiClient } from '@wikistow/client/api';
import { vaultRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import {
  AutoLock,
  KeyChanges,
  LockedMeanwhile,
  NO_AUTO_LOCK,
  OpenKeyChanges,
  passphraseFailure,
  readAutoLock,
  sendPassphraseChange,
  writeAutoLock,
} from '../src/vault-keys.ts';
import type { SecretText } from '../src/session.ts';

const MINUTE = 60_000;

/** A clock and timers the test moves by hand, and the locks asked for. */
function clock({ locks = true } = {}) {
  let now = 0;
  let timers: { at: number; run: () => void; id: number }[] = [];
  let id = 0;
  const asked: number[] = [];
  let allow = locks;
  const auto = new AutoLock({
    now: () => now,
    setTimer: (run, ms) => {
      id += 1;
      timers.push({ at: now + ms, run, id });
      return id;
    },
    clearTimer: (timer) => {
      timers = timers.filter((each) => each.id !== timer);
    },
    lock: async () => {
      asked.push(now);
      return allow;
    },
  });
  /** Time passing with the app in front: timers whose time came run. */
  const pass = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const next = timers.filter((each) => each.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((each) => each !== next);
      now = next.at;
      next.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    now = until;
  };
  /** Time passing in the background, where no timer runs. */
  const away = (ms: number) => {
    now += ms;
  };
  return {
    auto,
    asked,
    pass,
    away,
    allow: (on: boolean) => void (allow = on),
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}

describe('locking by itself', () => {
  it('never locks when nothing is chosen, as by default', async () => {
    const c = clock();
    c.auto.choose(NO_AUTO_LOCK);
    await c.pass(120 * MINUTE);
    c.auto.appState('background');
    c.auto.appState('active');
    await c.settle();
    expect(c.asked).toEqual([]);
  });

  it('locks once the delay passes with nobody using the app', async () => {
    const c = clock();
    c.auto.choose({ idle: 5, background: false });
    await c.pass(4 * MINUTE);
    c.auto.active();
    await c.pass(4 * MINUTE);
    expect(c.asked).toEqual([]);
    await c.pass(1 * MINUTE + 1);
    expect(c.asked).toEqual([9 * MINUTE]);
  });

  // Timers don't run in the background: the time counts by the clock.
  it('counts time in the background as idle, and locks on coming back', async () => {
    const c = clock();
    c.auto.choose({ idle: 15, background: false });
    c.auto.appState('background');
    c.away(20 * MINUTE);
    c.auto.appState('active');
    await c.settle();
    expect(c.asked).toEqual([20 * MINUTE]);
  });

  it('locks rather than starting over at the first touch after the delay passed unnoticed', async () => {
    const c = clock();
    c.auto.choose({ idle: 5, background: false });
    c.away(6 * MINUTE);
    c.auto.active();
    await c.settle();
    expect(c.asked).toEqual([6 * MINUTE]);
  });

  it('locks on leaving the app when chosen, and only then', async () => {
    const c = clock();
    c.auto.choose({ idle: null, background: true });
    c.auto.appState('inactive');
    await c.settle();
    expect(c.asked).toEqual([]);
    c.auto.appState('background');
    await c.settle();
    expect(c.asked).toEqual([0]);
  });

  it('keeps the vault open when what an editor holds can’t be saved, and tries again later', async () => {
    const c = clock({ locks: false });
    c.auto.choose({ idle: 5, background: true });
    c.auto.appState('background');
    await c.settle();
    expect(c.asked).toEqual([0]);
    // Back in front: the background lock owed is tried again.
    c.away(MINUTE);
    c.allow(true);
    c.auto.appState('active');
    await c.settle();
    expect(c.asked).toEqual([0, MINUTE]);
  });

  // Back in front while an editor's save on leaving was still settling.
  it('asks once more when the app comes back while a lock still settles', async () => {
    let finish: (locked: boolean) => void = () => {};
    const asked: string[] = [];
    let now = 0;
    const auto = new AutoLock({
      now: () => now,
      setTimer: () => 0,
      clearTimer: () => {},
      lock: () => {
        asked.push(`try ${asked.length + 1}`);
        return new Promise<boolean>((resolve) => (finish = resolve));
      },
    });
    auto.choose({ idle: null, background: true });
    auto.appState('background');
    now += 1000;
    auto.appState('active');
    // The first try's save fails: the vault stayed open, and it asks again.
    finish(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual(['try 1', 'try 2']);
    finish(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual(['try 1', 'try 2']);
  });

  it('starts the delay again after a lock that couldn’t happen', async () => {
    const c = clock({ locks: false });
    c.auto.choose({ idle: 5, background: false });
    await c.pass(5 * MINUTE);
    expect(c.asked).toEqual([5 * MINUTE]);
    await c.pass(4 * MINUTE);
    expect(c.asked).toEqual([5 * MINUTE]);
    await c.pass(MINUTE);
    expect(c.asked).toEqual([5 * MINUTE, 10 * MINUTE]);
  });

  // On Android the system's pickers are other apps' screens (#1378).
  it('doesn’t count a picker of the app’s own as leaving, until it settles', async () => {
    const c = clock();
    c.auto.choose({ idle: null, background: true });
    const settled = c.auto.ownPicker();
    c.auto.appState('background');
    await c.settle();
    expect(c.asked).toEqual([]);
    // The pick lands before the app is back in front, as Android hands it over.
    settled();
    c.auto.appState('active');
    c.auto.appState('background');
    await c.settle();
    expect(c.asked).toEqual([0]);
  });

  // Android's cropper for an avatar comes after its photo picker, with the app in front between.
  it('covers a pick that leaves the app twice, as a photo and then its cropper', async () => {
    const c = clock();
    c.auto.choose({ idle: null, background: true });
    const settled = c.auto.ownPicker();
    c.auto.appState('background');
    c.auto.appState('active');
    c.auto.appState('background');
    await c.settle();
    expect(c.asked).toEqual([]);
    // Another app over the cropper: the phone says so.
    c.auto.left('hidden');
    await c.settle();
    expect(c.asked).toEqual([0]);
    settled();
  });

  it('locks when the phone says the person left while the picker is up', async () => {
    for (const reason of ['hidden', 'long', 'screenOff', 'homekey', 'recentapps']) {
      const c = clock();
      c.auto.choose({ idle: null, background: true });
      const settled = c.auto.ownPicker();
      c.auto.appState('background');
      c.away(1000);
      c.auto.left(reason);
      await c.settle();
      expect(c.asked, reason).toEqual([1000]);
      settled();
    }
  });

  // Expo makes the picked image ready after its picker returns, before the pick settles.
  it('still locks on a sign of leaving after the pick settled while the app was away', async () => {
    const c = clock();
    c.auto.choose({ idle: null, background: true });
    const settled = c.auto.ownPicker();
    c.auto.appState('background');
    settled();
    c.auto.left('hidden');
    await c.settle();
    expect(c.asked).toEqual([0]);
  });

  it('locks on Home pressed as the picker opens, before the app is in the background', async () => {
    const c = clock();
    c.auto.choose({ idle: null, background: true });
    c.auto.ownPicker();
    c.auto.left('homekey');
    await c.settle();
    expect(c.asked).toEqual([0]);
  });

  it('tries again on coming back when locking from the picker couldn’t save an editor', async () => {
    const c = clock({ locks: false });
    c.auto.choose({ idle: null, background: true });
    const settled = c.auto.ownPicker();
    c.auto.appState('background');
    c.auto.left('screenOff');
    await c.settle();
    expect(c.asked).toEqual([0]);
    c.allow(true);
    settled();
    c.away(MINUTE);
    c.auto.appState('active');
    await c.settle();
    expect(c.asked).toEqual([0, MINUTE]);
  });

  it('leaves the phone’s signs to going to the background while the app is in front, but for the screen', async () => {
    const c = clock();
    c.auto.choose({ idle: null, background: true });
    c.auto.left('homekey');
    await c.settle();
    expect(c.asked).toEqual([]);
    // One that came late, from a picker's stretch: the screen did go off.
    c.auto.left('screenOff');
    await c.settle();
    expect(c.asked).toEqual([0]);
  });

  it('doesn’t lock on the phone’s signs, or count a picker, unless leaving is chosen', async () => {
    const c = clock();
    c.auto.choose({ idle: 5, background: false });
    c.auto.ownPicker();
    c.auto.appState('background');
    c.auto.left('screenOff');
    c.auto.left('homekey');
    await c.settle();
    expect(c.asked).toEqual([]);
    // Time in the picker still counts as idle.
    c.away(6 * MINUTE);
    c.auto.appState('active');
    await c.settle();
    expect(c.asked).toEqual([6 * MINUTE]);
  });

  it('does nothing once stopped, as when the vault locked', async () => {
    const c = clock();
    c.auto.choose({ idle: 5, background: true });
    c.auto.stop();
    await c.pass(10 * MINUTE);
    c.auto.appState('background');
    c.auto.active();
    await c.settle();
    expect(c.asked).toEqual([]);
  });
});

describe('the choice as kept', () => {
  const store = (text: string | null): SecretText & { text: string | null } => {
    const held = {
      text,
      read: async () => held.text,
      write: async (next: string) => void (held.text = next),
      clear: async () => void (held.text = null),
    };
    return held;
  };

  it('reads back what was chosen, and anything else as the default', async () => {
    const kept = store(null);
    expect(await readAutoLock(kept)).toEqual(NO_AUTO_LOCK);
    await writeAutoLock(kept, { idle: 15, background: true });
    expect(await readAutoLock(kept)).toEqual({ idle: 15, background: true });
    for (const text of ['nonsense', '[]', '{"idle":-5,"background":"yes"}'])
      expect(await readAutoLock(store(text))).toEqual(NO_AUTO_LOCK);
    const failing: SecretText = {
      read: () => Promise.reject(new Error('locked')),
      write: async () => {},
      clear: async () => {},
    };
    expect(await readAutoLock(failing)).toEqual(NO_AUTO_LOCK);
  });
});

describe('sending a passphrase change', () => {
  const api = {} as ApiClient;
  const tracking = (failAt: 'read' | 'send', error: unknown) => async (tracked: ApiClient) => {
    if (failAt === 'send') {
      await tracked.call(vaultRoutes.replaceVault, { body: {} as never }).catch(() => {});
    }
    throw error;
  };

  it('answers what the change came to', async () => {
    const changed = await sendPassphraseChange(api, async () => ({ version: 3, wrapper: 'w' }));
    expect(changed).toEqual({ outcome: 'changed', changed: { version: 3, wrapper: 'w' } });
  });

  it('says it may have landed only when the change itself went out', async () => {
    const lost = new ApiError(0, 'network', 'No answer');
    const calling: ApiClient = { call: async () => Promise.reject(lost) } as unknown as ApiClient;
    expect(await sendPassphraseChange(calling, tracking('send', lost))).toEqual({
      outcome: 'unknown',
    });
    // Failed before the change went: nothing changed, and that stands.
    await expect(sendPassphraseChange(calling, tracking('read', lost))).rejects.toBe(lost);
    // A refusal is no lost answer.
    const refused = new ApiError(409, 'stale-vault-version', 'Moved');
    await expect(sendPassphraseChange(calling, tracking('send', refused))).rejects.toBe(refused);
  });

  it('says why one didn’t happen', () => {
    expect(passphraseFailure(new ApiError(409, 'stale-vault-version', 'x'))).toBe('stale');
    expect(passphraseFailure(new ApiError(401, 'unauthenticated', 'x'))).toBe('signedOut');
    expect(passphraseFailure(new Error('other'))).toBe('other');
  });
});

describe('a key change and the locks', () => {
  /** A request the test answers by hand. */
  function pending<T>() {
    let answer!: (value: T) => void;
    let fail!: (error: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
    return { promise, answer, fail };
  }

  /** A change that reads first, then writes, each answered by hand. */
  function change(changes: KeyChanges<string>) {
    const read = pending<void>();
    const write = pending<string>();
    let wrote = false;
    const sent = changes.send(async (writing) => {
      await read.promise;
      writing();
      wrote = true;
      return write.promise;
    });
    return { read, write, sent, wrote: () => wrote };
  }

  it('has a lock wait for a write in flight, and tells it what the change came to', async () => {
    const changes = new KeyChanges<string>();
    const run = change(changes);
    run.read.answer();
    await Promise.resolve();
    await Promise.resolve();
    expect(changes.writing()).toBe(true);
    const held = changes.hold();
    let settled: string | null | undefined;
    void held.settled.then((outcome) => (settled = outcome));
    await Promise.resolve();
    expect(settled).toBeUndefined();
    run.write.answer('changed');
    expect(await run.sent).toBe('changed');
    expect(await held.settled).toBe('changed');
    expect(changes.writing()).toBe(false);
  });

  it('refuses the write of a change still reading when a lock begins, and doesn’t wait for it', async () => {
    const changes = new KeyChanges<string>();
    const run = change(changes);
    const held = changes.hold();
    expect(await held.settled).toBeNull();
    run.read.answer();
    await expect(run.sent).rejects.toBeInstanceOf(LockedMeanwhile);
    expect(run.wrote()).toBe(false);
  });

  it('refuses a change while held, and sends again once released', async () => {
    const changes = new KeyChanges<string>();
    const held = changes.hold();
    let ran = false;
    await expect(
      changes.send(async () => {
        ran = true;
        return 'changed';
      }),
    ).rejects.toBeInstanceOf(LockedMeanwhile);
    expect(ran).toBe(false);
    // The lock didn't go ahead, as when an editor's text couldn't be saved.
    held.release();
    held.release();
    expect(await changes.send(async (writing) => (writing(), 'changed'))).toBe('changed');
  });

  it('keeps what a waited-for write came to for the next lock, when the first didn’t happen', async () => {
    const changes = new KeyChanges<string>();
    const run = change(changes);
    run.read.answer();
    await Promise.resolve();
    await Promise.resolve();
    const first = changes.hold();
    run.write.answer('changed');
    expect(await first.settled).toBe('changed');
    first.release();
    // The second try finds nothing in flight, and still knows what the first waited for.
    expect(await changes.hold().settled).toBeNull();
    expect(changes.waited()).toBe('changed');
  });

  it('answers a lock at once with nothing written, as while a recent sign-in is asked for', async () => {
    const changes = new KeyChanges<string>();
    // A first try refused for want of a recent sign-in: it ended, and nothing is in flight.
    await expect(
      changes.send(() => Promise.reject(new ApiError(403, 'reauth-required', 'Sign in'))),
    ).rejects.toThrow();
    expect(await changes.hold().settled).toBeNull();
    expect(changes.waited()).toBeNull();
  });

  it('tells a lock that a failed write came to nothing', async () => {
    const changes = new KeyChanges<string>();
    const run = change(changes);
    run.read.answer();
    await Promise.resolve();
    await Promise.resolve();
    const held = changes.hold();
    run.write.fail(new ApiError(409, 'stale-vault-version', 'Moved'));
    await expect(run.sent).rejects.toThrow();
    expect(await held.settled).toBeNull();
  });

  it('runs one change at a time, and none once the vault locked', async () => {
    const changes = new KeyChanges<string>();
    const run = change(changes);
    await expect(changes.send(async () => 'again')).rejects.toBeInstanceOf(LockedMeanwhile);
    run.read.answer();
    run.write.answer('changed');
    await run.sent;
    changes.close();
    await expect(changes.send(async () => 'later')).rejects.toBeInstanceOf(LockedMeanwhile);
  });

  it('says nothing of a waited-for write once a later write ended, which the person sees', async () => {
    const changes = new KeyChanges<string>();
    const first = change(changes);
    first.read.answer();
    await Promise.resolve();
    await Promise.resolve();
    const held = changes.hold();
    first.write.answer('unknown');
    expect(await held.settled).toBe('unknown');
    held.release();
    expect(changes.waited()).toBe('unknown');
    // Tried again, it landed, with no lock waiting: the form says so, not a lock.
    const again = change(changes);
    again.read.answer();
    again.write.answer('changed');
    await again.sent;
    expect(changes.waited()).toBeNull();
    // A try that never wrote leaves what was kept as it was.
    const third = change(changes);
    const lock = changes.hold();
    third.read.answer();
    await expect(third.sent).rejects.toBeInstanceOf(LockedMeanwhile);
    lock.release();
    expect(changes.waited()).toBeNull();
  });

  it('keeps signing out from meeting a change: busy while one runs, holding them once pressed', async () => {
    const open = new OpenKeyChanges();
    // No vault open: nothing to hold.
    open.holdForLeaving()?.();
    const changes = new KeyChanges<string>();
    open.use(changes as KeyChanges<unknown>);
    let told = 0;
    open.subscribe(() => (told += 1));
    const before = told;
    const run = change(changes);
    // Under way from its first read: Sign out waits, and is told so at once.
    expect(open.busy()).toBe(true);
    expect(told).toBeGreaterThan(before);
    expect(open.holdForLeaving()).toBeNull();
    run.read.answer();
    run.write.answer('changed');
    await run.sent;
    expect(open.busy()).toBe(false);
    const release = open.holdForLeaving();
    expect(release).not.toBeNull();
    // While the person is asked about unsaved work, no change starts.
    await expect(changes.send(async (writing) => (writing(), 'x'))).rejects.toBeInstanceOf(
      LockedMeanwhile,
    );
    // They stayed: changes go again.
    release?.();
    expect(await changes.send(async (writing) => (writing(), 'x'))).toBe('x');
    open.use(null);
    expect(open.busy()).toBe(false);
  });
});

describe('the write a passphrase change makes', () => {
  it('is refused, with nothing sent, when the hook before it says no', async () => {
    const asked: unknown[] = [];
    const api = {
      call: async (route: unknown) => {
        asked.push(route);
        return { version: 2 };
      },
    } as unknown as ApiClient;
    const change = (tracked: ApiClient) =>
      tracked.call(vaultRoutes.replaceVault, { body: {} } as never);
    await expect(
      sendPassphraseChange(api, change, () => {
        throw new LockedMeanwhile();
      }),
    ).rejects.toBeInstanceOf(LockedMeanwhile);
    expect(asked).toEqual([]);
  });
});
