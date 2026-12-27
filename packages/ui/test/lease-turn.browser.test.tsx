// Tabs without Web Locks, as a page served over plain HTTP has none, take
// turns at the queue through a lease in the kept database (#1140). Each
// `leaseTurn` stands for a tab of its own: its turns in this tab are its
// own, and only the database is shared.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  browserKeptStore,
  forgetKept,
  leasedQueue,
  leaseOnce,
  leaseTurn,
} from '../src/data/kept-store.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await forgetKept();
});

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

// The lease `name` written straight into the database, as a tab left it.
async function leaveLease(name: string, token = 'gone') {
  // The database made as the app makes it, by a turn of its own.
  await leaseTurn('making')(async () => {});
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wikistow-kept');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ token, beat: 0 }, `lock ${name}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

// The lease `name` gone from the database, as the tab that took it gives it back.
async function releaseLease(name: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wikistow-kept');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').delete(`lock ${name}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

it('keeps one tab’s turn from starting while another’s runs', async () => {
  const first = leaseTurn('turns');
  const second = leaseTurn('turns');
  const order: string[] = [];
  const held = gate();
  const started = gate();
  const one = first(async () => {
    order.push('first in');
    started.open();
    await held.opened;
    order.push('first out');
  });
  await started.opened;
  const two = second(async () => {
    order.push('second in');
  });
  // Long enough for the second tab to have asked many times.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(order).toEqual(['first in']);
  held.open();
  await Promise.all([one, two]);
  expect(order).toEqual(['first in', 'first out', 'second in']);
});

it('lets a turn that failed go, so the next tab’s runs', async () => {
  const first = leaseTurn('failing');
  const second = leaseTurn('failing');
  await expect(first(() => Promise.reject(new Error('Failed')))).rejects.toThrow('Failed');
  expect(await second(async () => 'ran')).toBe('ran');
});

it('keeps a lease renewed while a turn runs past it, then takes one a closed tab left once it is past', async () => {
  const leaseMs = 300;
  const first = leaseTurn('renewed', { leaseMs, renewMs: 50 });
  const second = leaseTurn('renewed', { leaseMs, renewMs: 50 });
  const held = gate();
  const started = gate();
  let secondIn = false;
  const one = first(async () => {
    started.open();
    await held.opened;
  });
  await started.opened;
  const two = second(async () => {
    secondIn = true;
  });
  // Past the lease, renewed: the second tab still waits.
  await new Promise((resolve) => setTimeout(resolve, leaseMs * 2));
  expect(secondIn).toBe(false);
  held.open();
  await Promise.all([one, two]);
  expect(secondIn).toBe(true);

  // A tab that closed holding it: taken once seen unrenewed for a lease.
  await leaveLease('left');
  const after = leaseTurn('left', { leaseMs });
  const asked = performance.now();
  await after(async () => {});
  expect(performance.now() - asked).toBeGreaterThanOrEqual(leaseMs);
});

it('keeps a live holder’s lease when the time of day is set back', async () => {
  const leaseMs = 300;
  const first = leaseTurn('clock', { leaseMs, renewMs: 50 });
  const second = leaseTurn('clock', { leaseMs, renewMs: 50 });
  const held = gate();
  const started = gate();
  let secondIn = false;
  const one = first(async () => {
    started.open();
    await held.opened;
  });
  await started.opened;
  // The clock corrected an hour back while the first tab holds it.
  const now = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => now() - 60 * 60 * 1000);
  const two = second(async () => {
    secondIn = true;
  });
  await new Promise((resolve) => setTimeout(resolve, leaseMs * 2));
  expect(secondIn).toBe(false);
  held.open();
  await Promise.all([one, two]);
  expect(secondIn).toBe(true);
});

it('writes nothing from a turn whose lease another tab took, as after a stall, nor takes it back', async () => {
  const renewMs = 50;
  const { turn, items } = leasedQueue('stalled', { leaseMs: 300, renewMs });
  const written = await turn(async () => {
    await items.write('entry', new Uint8Array([1]));
    // Stalled past its lease, as under a dialog: another tab took it.
    await leaveLease('stalled', 'other tab');
    await expect(items.write('entry', new Uint8Array([2]))).rejects.toThrow(/Another tab/);
    await expect(items.remove(['entry'])).rejects.toThrow(/Another tab/);
    // The other tab gives it back: its renewals never take it again.
    await releaseLease('stalled');
    await new Promise((resolve) => setTimeout(resolve, renewMs * 4));
    await expect(items.write('entry', new Uint8Array([3]))).rejects.toThrow(/Another tab/);
    return items.read('entry');
  });
  expect(written).toEqual(new Uint8Array([1]));
  // Outside a turn, as before: unchecked.
  await items.write('loose', new Uint8Array([4]));
  expect(await items.read('loose')).toEqual(new Uint8Array([4]));
});

it('keeps the lease of a tab whose timers a browser slowed, which renews it as another asks', async () => {
  const leaseMs = 300;
  // Its own renewals would come far too late.
  const first = leaseTurn('slowed', { leaseMs, renewMs: 60_000 });
  const second = leaseTurn('slowed', { leaseMs });
  const held = gate();
  const started = gate();
  let secondIn = false;
  const one = first(async () => {
    started.open();
    await held.opened;
  });
  await started.opened;
  const two = second(async () => {
    secondIn = true;
  });
  await new Promise((resolve) => setTimeout(resolve, leaseMs * 4));
  expect(secondIn).toBe(false);
  held.open();
  await Promise.all([one, two]);
  expect(secondIn).toBe(true);
});

for (const where of ['this tab', 'another tab'] as const) {
  it(`waits no longer for ${where} once what’s kept is deleted, as at a sign-out, and doesn’t make it afresh`, async () => {
    const first = leaseTurn('deleted');
    const held = gate();
    const started = gate();
    const one = first(async () => {
      started.open();
      await held.opened;
    });
    await started.opened;
    let ran = false;
    const waiting = where === 'this tab' ? first : leaseTurn('deleted');
    const two = waiting(async () => {
      ran = true;
    });
    // Handled as it is made, as it may fail before it is looked at below.
    const ended = expect(two).rejects.toThrow('deleted at a sign-out');
    await forgetKept();
    held.open();
    await ended;
    await one;
    expect(ran).toBe(false);
    const databases = await indexedDB.databases();
    expect(databases.some((db) => db.name === 'wikistow-kept')).toBe(false);
  });
}

it('leaves no database behind when what’s kept is deleted just as it takes the lease', async () => {
  const turn = leaseTurn('claimed');
  await turn(async () => {});
  let gone: Promise<void> | undefined;
  const begin = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(function (
    this: IDBDatabase,
    ...asked
  ) {
    const tx = begin.apply(this, asked);
    // Heard before the tab hears that it has the lease.
    tx.addEventListener('complete', () => {
      this.dispatchEvent(new IDBVersionChangeEvent('versionchange'));
      gone = new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase('wikistow-kept');
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    });
    return tx;
  });
  let ran = false;
  await expect(turn(async () => void (ran = true))).rejects.toThrow('deleted at a sign-out');
  await gone;
  expect(ran).toBe(false);
  const databases = await indexedDB.databases();
  expect(databases.some((db) => db.name === 'wikistow-kept')).toBe(false);
});

// The lease `name` as it is in the database now.
async function readLease(name: string): Promise<{ next?: string[] } | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wikistow-kept');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const read = db.transaction('meta').objectStore('meta').get(`lock ${name}`);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
  } finally {
    db.close();
  }
}

it('lets tabs in by the order they asked, though one has more to do, and their timers are slowed', async () => {
  // Each would look again far too late by itself.
  const slowed = { retryMs: 60_000, renewMs: 60_000 };
  const [first, second, third] = [1, 2, 3].map(() => leaseTurn('line', slowed));
  const order: string[] = [];
  const held = gate();
  const waiting = (count: number) =>
    vi.waitFor(async () => expect((await readLease('line'))?.next).toHaveLength(count));
  const turns = [
    first!(async () => {
      order.push('first');
      await held.opened;
    }),
  ];
  await vi.waitFor(() => expect(order).toEqual(['first']));
  turns.push(second!(async () => void order.push('second')));
  await waiting(1);
  turns.push(third!(async () => void order.push('third')));
  await waiting(2);
  // More came for the first tab meanwhile, as changes do for its keeper.
  turns.push(first!(async () => void order.push('first again')));
  held.open();
  await Promise.all(turns);
  expect(order).toEqual(['first', 'second', 'third', 'first again']);
  expect(await readLease('line')).toBeUndefined();
});

it('passes over a tab that closed as it waited in line', async () => {
  const leaseMs = 300;
  const first = leaseTurn('closed', { leaseMs });
  const second = leaseTurn('closed', { leaseMs });
  const order: string[] = [];
  const one = first(async () => {
    order.push('first');
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('wikistow-kept');
      request.onsuccess = () => resolve(request.result);
    });
    const { token } = first.holding()[0]!;
    db.transaction('meta', 'readwrite')
      .objectStore('meta')
      .put({ token, beat: 0, next: ['closed tab'] }, 'lock closed');
    db.close();
  });
  await one;
  await second(async () => void order.push('second'));
  expect(order).toEqual(['first', 'second']);
});

// One tab sends the queue at a time (#1597).
it('leaves sending to the tab at it, and tells that tab when another took over', async () => {
  const leaseMs = 300;
  const first = leaseOnce('sending', { leaseMs });
  const second = leaseOnce('sending', { leaseMs });
  const held = gate();
  const started = gate();
  const answers: boolean[] = [];
  const one = first(async (still) => {
    answers.push(await still());
    started.open();
    await held.opened;
    answers.push(await still());
    // The other tab is done: it never becomes this one's again.
    await releaseLease('sending');
    answers.push(await still());
  });
  await started.opened;
  let sent = 0;
  const send = async () => void (sent += 1);
  expect(await second(send)).toBe(false);
  // Nor twice from one tab.
  expect(await first(send)).toBe(false);
  expect(sent).toBe(0);
  await leaveLease('sending', 'other tab');
  held.open();
  expect(await one).toBe(true);
  expect(answers).toEqual([true, false, false]);
  expect(await second(send)).toBe(true);
  expect(sent).toBe(1);
});

it('asks again whether it still sends when the answer comes late, as after a stall', async () => {
  let stalled = 0;
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + stalled);
  const answers: boolean[] = [];
  await leaseOnce('sending', { renewMs: 60_000 })(async (still) => {
    const begin = IDBDatabase.prototype.transaction;
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(function (
      this: IDBDatabase,
      ...asked
    ) {
      const tx = begin.apply(this, asked);
      // Renewed, then stalled before it hears so, as another tab takes it.
      tx.addEventListener('complete', () => {
        stalled = 60_000;
        const store = this.transaction('meta', 'readwrite').objectStore('meta');
        store.put({ token: 'other tab', beat: 0 }, 'lock sending');
      });
      return tx;
    });
    answers.push(await still());
  });
  expect(answers).toEqual([false]);
});

it('leaves sending for later when its lease can’t be taken for now', async () => {
  const once = leaseOnce('sending');
  await once(async () => {});
  const failing = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(() => {
    throw new DOMException('Storage failed', 'UnknownError');
  });
  let sent = 0;
  const send = async () => void (sent += 1);
  expect(await once(send)).toBe(false);
  expect(failing).toHaveBeenCalled();
  expect(await once(send)).toBe(true);
  expect(sent).toBe(1);
});

it('sends in place of a tab that closed as it sent', async () => {
  const leaseMs = 300;
  await leaveLease('sending');
  let sent = false;
  const ran = await leaseOnce('sending', { leaseMs })(async () => {
    sent = true;
  });
  expect(ran).toBe(true);
  expect(sent).toBe(true);
});

describe('two tabs of a server reached over plain HTTP', () => {
  // As there: no Web Locks. Each store made is a tab's own.
  beforeEach(() => {
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined as unknown as LockManager);
  });
  const bytes = new Uint8Array([1]);

  it('run their keepers one after another, so neither deletes what the other just kept (#1588)', async () => {
    const [a, b] = [browserKeptStore(), browserKeptStore()];
    const asked = gate();
    const answered = gate();
    // Tab A's keeper: reads what's kept, asks the server, and deletes the rest.
    const keepingA = a.exclusive(async () => {
      const named = new Set((await a.items.list()).map((item) => item.name));
      await a.items.write('from-a', bytes);
      named.add('from-a');
      asked.open();
      await answered.opened;
      const unnamed = (await a.items.list()).map((item) => item.name);
      await a.items.remove(unnamed.filter((name) => !named.has(name)));
    });
    await asked.opened;
    let kept = false;
    const keepingB = b.exclusive(async () => {
      await b.items.write('from-b', bytes);
      kept = true;
    });
    // Long enough for tab B to have looked more than once.
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(kept).toBe(false);
    answered.open();
    await Promise.all([keepingA, keepingB]);
    expect((await a.items.list()).map((item) => item.name).sort()).toEqual(['from-a', 'from-b']);
  });

  it('keep and delete nothing more once another took the keeper’s turn, or the queue’s (#1588)', async () => {
    const store = browserKeptStore();
    await store.items.write('kept', bytes);
    for (const lease of ['wikistow-kept', 'wikistow-kept-queue']) {
      await store.exclusive(() =>
        store.queueExclusive(async () => {
          await store.items.write('kept', bytes);
          await leaveLease(lease, 'other tab');
          await expect(store.items.write('late', bytes)).rejects.toThrow(/Another tab/);
          await expect(store.items.remove(['kept'])).rejects.toThrow(/Another tab/);
        }),
      );
      await releaseLease(lease);
    }
    expect((await store.items.list()).map((item) => item.name)).toEqual(['kept']);
  });

  it('write nothing of a send once another took over, even within its queue turn, but what the person does (#1597)', async () => {
    const store = browserKeptStore();
    await store.sending(async (sender) => {
      if (!sender) throw new Error('No other tab can take over');
      await sender.queueExclusive(async () => {
        await store.queue.write('before', bytes);
        // Taken over part way through the turn, whose own lease is still held.
        await leaveLease('wikistow-kept-sending', 'other tab');
        await expect(store.queue.write('late', bytes)).rejects.toThrow(/Another tab/);
        await expect(store.queue.remove(['before'])).rejects.toThrow(/Another tab/);
      });
      expect(await sender.still()).toBe(false);
      await store.queueExclusive(() => store.queue.write('typed', bytes));
    });
    expect((await store.queue.list()).map((item) => item.name).sort()).toEqual(['before', 'typed']);
  });

  it('send the queue one at a time (#1597)', async () => {
    const [a, b] = [browserKeptStore(), browserKeptStore()];
    const sending = gate();
    const answered = gate();
    const one = a.sending(async () => {
      sending.open();
      await answered.opened;
    });
    await sending.opened;
    let twice = false;
    expect(await b.sending(async () => void (twice = true))).toBe(false);
    expect(twice).toBe(false);
    answered.open();
    expect(await one).toBe(true);
    expect(await b.sending(async () => {})).toBe(true);
  });
});
