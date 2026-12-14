// Tabs without Web Locks, as a page served over plain HTTP has none, take
// turns at the queue through a lease in the kept database (#1140). Each
// `leaseTurn` stands for a tab of its own: its turns in this tab are its
// own, and only the database is shared.
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { forgetKept, leasedQueue, leaseTurn } from '../src/data/kept-store.ts';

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
