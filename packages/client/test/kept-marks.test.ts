// The No going back marks a device keeps, across a browser's tabs (protocol
// section 6.8, accepted with ADR 0015): pending changes of a share, recorded
// before they are sent and told to every tab; clears that never come undone;
// and tabs reading the file again when told.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  generateIdentity,
  IdentityId,
  InstallationId,
  KeptMarks,
  keptUnlock,
  memoryKeptStore,
  ShareId,
  SpaceId,
  type KeptFile,
  type MarksChannel,
} from '../src/index.ts';
import { z } from 'zod';
import { openOnDevice } from '../src/device-seal.ts';
import { canonical } from '../src/encoding.ts';
import { KEEP_CONTACTS_AGAIN_MS } from '../src/kept-marks.ts';
import { changePending } from '../src/key-versions.ts';

const identity = generateIdentity({ id: IdentityId.parse('alice'), kind: 'human' });
const installationId = InstallationId.parse('test-installation');
const spaceId = SpaceId.parse('space');
const shareId = ShareId.parse('share');
const other = ShareId.parse('other');
const who = { identity, installationId };

// One browser: a file its tabs share, written in turn under a lock, and a
// channel that delivers each tab's post to the others.
function browser() {
  let kept: Uint8Array | null = null;
  let turn = Promise.resolve();
  const listeners = new Set<{ from: number; listener: (accepted?: number) => void }>();
  let tabs = 0;
  const tab = (): KeptFile => {
    const me = ++tabs;
    const channel: MarksChannel = {
      post: (accepted) => {
        for (const { from, listener } of listeners) if (from !== me) listener(accepted);
      },
      listen: (listener) => {
        const entry = { from: me, listener };
        listeners.add(entry);
        return () => listeners.delete(entry);
      },
    };
    return {
      read: async () => kept,
      write: async (sealed) => {
        kept = sealed;
      },
      exclusive: <T>(work: () => Promise<T>) => {
        const run = turn.then(work);
        turn = run.then(
          () => {},
          () => {},
        );
        return run;
      },
      channel,
    };
  };
  return { tab };
}

// The same file, without hearing the other tabs.
const withoutChannel = (file: KeptFile): KeptFile => {
  const copy = { ...file };
  delete copy.channel;
  return copy;
};

// The file as an app from before pending changes reads it: strictly.
const OldContents = z.strictObject({
  contactsMark: z.strictObject({ version: z.number().int(), contactsHash: z.string() }).nullable(),
  contactsRecord: z.string().nullable().default(null),
  marks: z.record(z.string(), z.number().int().positive()),
  restoredAt: z.iso.datetime().nullable(),
});
const readAsBefore = async (file: KeptFile) => {
  const plain = openOnDevice(
    identity,
    'trust-marks-key/v1',
    canonical('trust-marks/v1', [installationId, identity.public.id]),
    (await file.read()) ?? new Uint8Array(),
  );
  return plain && OldContents.parse(JSON.parse(new TextDecoder().decode(plain)));
};

const change = (shareId_ = shareId) => ({
  spaceId,
  shareId: shareId_,
  change: 'rotation' as const,
  fromKeyVersion: 1,
});

describe('pending changes across tabs', () => {
  it('records a change in the file before it resolves, and tells the other tabs', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const two = await KeptMarks.open(b.tab(), who);
    let told = 0;
    two.onChange(() => (told += 1));
    const [begun] = await one.begin([change()]);
    expect(begun).toMatchObject({ shareId, lost: false });
    // The other tab read the file again when told.
    await expect.poll(() => changePending(two, spaceId, shareId)).toBe(true);
    expect(told).toBeGreaterThan(0);
    // So does a later launch.
    const later = await KeptMarks.open(b.tab(), who);
    expect(changePending(later, spaceId, shareId)).toBe(true);
    expect(changePending(later, spaceId, other)).toBe(false);
  });

  it('raises the mark and clears the change on a definite answer', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const two = await KeptMarks.open(b.tab(), who);
    const [begun] = await one.begin([change()]);
    await one.settle([begun?.id ?? ''], [{ spaceId, shareId, keyVersion: 2 }]);
    expect(one.get(spaceId, shareId)).toBe(2);
    expect(changePending(one, spaceId, shareId)).toBe(false);
    await expect.poll(() => two.get(spaceId, shareId)).toBe(2);
    await expect.poll(() => changePending(two, spaceId, shareId)).toBe(false);
  });

  it('never brings back a cleared change, whatever a tab that missed the clear writes', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    // A tab that never hears the others.
    const deaf = await KeptMarks.open(withoutChannel(b.tab()), who);
    const [begun] = await one.begin([change()]);
    await deaf.refresh();
    expect(changePending(deaf, spaceId, shareId)).toBe(true);
    await one.settle([begun?.id ?? ''], []);
    // The deaf tab still holds the change, and writes something else.
    deaf.raise(spaceId, other, 5);
    await expect.poll(async () => (await KeptMarks.open(b.tab(), who)).get(spaceId, other)).toBe(5);
    const later = await KeptMarks.open(b.tab(), who);
    expect(changePending(later, spaceId, shareId)).toBe(false);
    expect(changePending(deaf, spaceId, shareId)).toBe(false);
  });

  it('never drops a change another tab began meanwhile', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const two = await KeptMarks.open(withoutChannel(b.tab()), who);
    await Promise.all([one.begin([change()]), two.begin([change(other)])]);
    const later = await KeptMarks.open(b.tab(), who);
    expect(changePending(later, spaceId, shareId)).toBe(true);
    expect(changePending(later, spaceId, other)).toBe(true);
  });

  it('holds a share for a kind of change a newer app recorded', async () => {
    const b = browser();
    const newer = await KeptMarks.open(b.tab(), who);
    // A newer app's kind, kept among the marks as this app keeps its own.
    newer.raise(
      '~change newer-id' as SpaceId,
      `${spaceId} ${shareId} renaming 1` as ShareId,
      Date.now(),
    );
    await expect
      .poll(async () => changePending(await KeptMarks.open(b.tab(), who), spaceId, shareId))
      .toBe(true);
    const later = await KeptMarks.open(b.tab(), who);
    expect(later.pending().map((c) => c.change)).toEqual(['renaming']);
  });

  it('tells this tab’s own listeners of its own changes', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    let told = 0;
    one.onChange(() => (told += 1));
    await one.begin([change()]);
    expect(told).toBeGreaterThan(0);
    one.close();
    expect(one.pending()).toEqual([]);
  });

  it('never lets a write queued while it waited carry a change it couldn’t record', async () => {
    let kept: Uint8Array | null = null;
    let writes = 0;
    let gate: Promise<void> | null = null;
    let release: () => void = () => {};
    const file: KeptFile = {
      read: () => Promise.resolve(kept),
      write: async (sealed) => {
        if (gate) await gate;
        writes += 1;
        // The change's own write is the third, and fails.
        if (writes === 3) throw new Error('Quota exceeded');
        kept = sealed;
      },
    };
    const marks = await KeptMarks.open(file, who);
    gate = new Promise<void>((resolve) => (release = resolve));
    marks.raise(spaceId, other, 2);
    const begun = marks.begin([change()]);
    // Queued while the change waits on the write before it.
    marks.raise(spaceId, other, 3);
    release();
    gate = null;
    await expect(begun).rejects.toThrow('Quota exceeded');
    const later = await KeptMarks.open(file, who);
    expect(later.get(spaceId, other)).toBe(3);
    expect(changePending(later, spaceId, shareId)).toBe(false);
  });

  it('keeps a change whose answer was lost, marked so', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const [begun] = await one.begin([change()]);
    await one.lose([begun?.id ?? '']);
    const later = await KeptMarks.open(b.tab(), who);
    expect(later.pending()).toMatchObject([{ id: begun?.id, lost: true }]);
  });

  it('takes in other tabs’ higher marks when told, though it raised none itself', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const two = await KeptMarks.open(b.tab(), who);
    one.raise(spaceId, shareId, 4);
    await expect.poll(() => two.get(spaceId, shareId)).toBe(4);
  });

  it('writes a file an app from before pending changes still opens, keeping them', async () => {
    const b = browser();
    const file = b.tab();
    const one = await KeptMarks.open(file, who);
    one.raise(spaceId, shareId, 3);
    const [begun] = await one.begin([{ ...change(), fromKeyVersion: 3 }]);
    const old = await readAsBefore(file);
    expect(old?.marks[`${spaceId} ${shareId}`]).toBe(3);
    // It keeps every mark it finds, so the change survives its writes.
    expect(Object.keys(old?.marks ?? {}).some((key) => key.includes(begun?.id ?? '?'))).toBe(true);
  });

  it('refuses to begin a change it can’t record, so it is never sent', async () => {
    const failing: KeptFile = {
      read: () => Promise.resolve(null),
      write: () => Promise.reject(new Error('Quota exceeded')),
    };
    const marks = await KeptMarks.open(failing, who);
    const heard: boolean[] = [];
    marks.onChange(() => heard.push(changePending(marks, spaceId, shareId)));
    await expect(marks.begin([change()])).rejects.toThrow('Quota exceeded');
    // Listeners last heard it isn't pending.
    expect(heard.at(-1) ?? false).toBe(false);
    // Never sent, so it holds nothing here either.
    expect(changePending(marks, spaceId, shareId)).toBe(false);
    marks.close();
    await expect(marks.begin([change()])).rejects.toThrow();
  });

  it('never lets a write queued before it carry a change it couldn’t record', async () => {
    let kept: Uint8Array | null = null;
    let writes = 0;
    const file: KeptFile = {
      read: () => Promise.resolve(kept),
      // The first write lands; the second, the change's own, fails.
      write: (sealed) => {
        writes += 1;
        if (writes === 2) return Promise.reject(new Error('Quota exceeded'));
        kept = sealed;
        return Promise.resolve();
      },
    };
    const marks = await KeptMarks.open(file, who);
    marks.raise(spaceId, other, 2);
    await expect(marks.begin([change()])).rejects.toThrow('Quota exceeded');
    const later = await KeptMarks.open(file, who);
    expect(later.get(spaceId, other)).toBe(2);
    expect(changePending(later, spaceId, shareId)).toBe(false);
  });

  it('keeps changes still being sent through a restore it hadn’t seen', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const two = await KeptMarks.open(withoutChannel(b.tab()), who);
    one.raise(spaceId, other, 4);
    await one.begin([change()]);
    await two.refresh();
    two.startOver('2026-11-13T00:00:00.000Z');
    await expect.poll(async () => (await KeptMarks.open(b.tab(), who)).restoredAt).not.toBeNull();
    const later = await KeptMarks.open(b.tab(), who);
    expect(later.get(spaceId, other)).toBe(0);
    expect(changePending(later, spaceId, shareId)).toBe(true);
    // And the tab that sent it, writing after, keeps it too.
    one.raise(spaceId, other, 1);
    await expect
      .poll(async () => changePending(await KeptMarks.open(b.tab(), who), spaceId, shareId))
      .toBe(true);
  });

  it('refuses a change once its marks close while it waits for the lock', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const file: KeptFile = {
      read: () => Promise.resolve(null),
      write: () => Promise.resolve(),
      exclusive: async (work) => {
        await gate;
        return work();
      },
    };
    const marks = await KeptMarks.open(file, who);
    const begun = marks.begin([change()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    marks.close();
    release();
    await expect(begun).rejects.toThrow();
  });

  it('refuses, under the lock, a change from a version behind a mark another tab raised', async () => {
    const b = browser();
    const one = await KeptMarks.open(withoutChannel(b.tab()), who);
    const two = await KeptMarks.open(b.tab(), who);
    two.raise(spaceId, shareId, 5);
    await expect
      .poll(async () => (await KeptMarks.open(b.tab(), who)).get(spaceId, shareId))
      .toBe(5);
    // Tab one hasn't heard; its change from version 1 is refused as it records it.
    expect(one.get(spaceId, shareId)).toBe(0);
    let told = 0;
    one.onChange(() => (told += 1));
    await expect(one.begin([change()])).rejects.toMatchObject({ code: 'stale-head' });
    expect(changePending(one, spaceId, shareId)).toBe(false);
    // What it took in reached its own listeners, though its write was refused.
    expect(one.get(spaceId, shareId)).toBe(5);
    expect(told).toBeGreaterThan(0);
    const later = await KeptMarks.open(b.tab(), who);
    expect(changePending(later, spaceId, shareId)).toBe(false);
  });

  it('writes nothing for no changes', async () => {
    const marks = await KeptMarks.open(
      { read: () => Promise.resolve(null), write: () => Promise.reject(new Error('No storage')) },
      who,
    );
    await expect(marks.begin([])).resolves.toEqual([]);
  });

  it('writes nothing once closed, and gives a late answer to the next session', async () => {
    let kept: Uint8Array | null = null;
    let writes = 0;
    const file: KeptFile = {
      read: () => Promise.resolve(kept),
      write: (sealed) => {
        writes += 1;
        kept = sealed;
        return Promise.resolve();
      },
    };
    const one = await KeptMarks.open(file, who);
    const [begun] = await one.begin([change()]);
    one.close();
    const before = writes;
    // The rotation's answer comes after the app locked.
    await one.settle([begun?.id ?? ''], [{ spaceId, shareId, keyVersion: 2 }]);
    expect(writes).toBe(before);
    // The next session of this person takes it in, and writes it.
    const next = await KeptMarks.open(file, who);
    expect(next.get(spaceId, shareId)).toBe(2);
    expect(changePending(next, spaceId, shareId)).toBe(false);
    await expect.poll(async () => (await KeptMarks.open(file, who)).get(spaceId, shareId)).toBe(2);
    // Another person's session never does.
    const stranger0 = generateIdentity({ id: IdentityId.parse('carol'), kind: 'human' });
    expect(
      (await KeptMarks.open(file, { identity: stranger0, installationId })).get(spaceId, shareId),
    ).toBe(0);
  });

  it('tells the other tabs of a change that landed as its session closed', async () => {
    const b = browser();
    const base = b.tab();
    let closing: KeptMarks | null = null;
    const one = await KeptMarks.open(
      {
        ...base,
        write: async (sealed) => {
          await base.write(sealed);
          closing?.close();
        },
      },
      who,
    );
    const two = await KeptMarks.open(b.tab(), who);
    closing = one;
    await one.begin([change()]);
    await expect.poll(() => changePending(two, spaceId, shareId)).toBe(true);
  });

  it('keeps an answer whose write was still queued when the session closed', async () => {
    let bytes: Uint8Array | null = null;
    let gate: Promise<void> | null = null;
    let release: () => void = () => {};
    const file: KeptFile = {
      read: () => Promise.resolve(bytes),
      write: (sealed) => {
        bytes = sealed;
        return Promise.resolve();
      },
      exclusive: async (work) => {
        if (gate) await gate;
        return work();
      },
    };
    const marks = await KeptMarks.open(file, who);
    const [begun] = await marks.begin([change()]);
    gate = new Promise<void>((resolve) => (release = resolve));
    const settled = marks.settle([begun?.id ?? ''], [{ spaceId, shareId, keyVersion: 2 }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    marks.close();
    release();
    gate = null;
    await settled;
    const next = await KeptMarks.open(file, who);
    expect(next.get(spaceId, shareId)).toBe(2);
    expect(changePending(next, spaceId, shareId)).toBe(false);
  });

  it('keeps a late answer until it lands, and drops its raises across a restore', async () => {
    const memory = (): KeptFile => {
      let bytes: Uint8Array | null = null;
      return {
        read: () => Promise.resolve(bytes),
        write: (sealed) => {
          bytes = sealed;
          return Promise.resolve();
        },
      };
    };
    // A session that closes before the answer's write lands leaves it for the next.
    const quick = memory();
    const first = await KeptMarks.open(quick, who);
    const [one] = await first.begin([change()]);
    first.close();
    await first.settle([one?.id ?? ''], [{ spaceId, shareId, keyVersion: 3 }]);
    const brief = await KeptMarks.open(quick, who);
    brief.close();
    const lasting = await KeptMarks.open(quick, who);
    expect(lasting.get(spaceId, shareId)).toBe(3);
    expect(changePending(lasting, spaceId, shareId)).toBe(false);
    lasting.close();
    // A restore the closed session didn't know of drops its raises, not its clears.
    const restored = memory();
    const sender = await KeptMarks.open(restored, who);
    const [two] = await sender.begin([change()]);
    const elsewhere = await KeptMarks.open(restored, who);
    sender.close();
    await sender.settle([two?.id ?? ''], [{ spaceId, shareId, keyVersion: 4 }]);
    elsewhere.startOver('2026-11-13T00:00:00.000Z');
    await expect.poll(async () => (await restored.read()) !== null).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    elsewhere.close();
    const after = await KeptMarks.open(restored, who);
    expect(after.restoredAt).toBe('2026-11-13T00:00:00.000Z');
    expect(after.get(spaceId, shareId)).toBe(0);
    expect(changePending(after, spaceId, shareId)).toBe(false);
  });

  it('stops listening once closed', async () => {
    const b = browser();
    const one = await KeptMarks.open(b.tab(), who);
    const two = await KeptMarks.open(b.tab(), who);
    two.close();
    await one.begin([change()]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(changePending(two, spaceId, shareId)).toBe(false);
  });
});

describe('after replacing keys (section 4.6)', () => {
  const next = generateIdentity({ id: IdentityId.parse('alice'), kind: 'human', keyVersion: 2 });

  it('reads what was kept under an earlier key, contacts mark included, and seals it again at once', async () => {
    const b = browser();
    const before = await KeptMarks.open(b.tab(), who);
    const mark = { version: 4, contactsHash: 'A'.repeat(43) };
    before.keepContacts({ mark, sealed: { kept: 'record' } });
    before.raise(spaceId, shareId, 7);
    await expect
      .poll(async () => (await KeptMarks.open(b.tab(), who)).get(spaceId, shareId))
      .toBe(7);
    // The new key alone reads nothing; with the earlier one retired, the mark stands.
    expect(
      (await KeptMarks.open(b.tab(), { identity: next, installationId })).get(spaceId, shareId),
    ).toBe(0);
    const after = await KeptMarks.open(b.tab(), {
      identity: next,
      installationId,
      retired: [identity],
    });
    expect(after.get(spaceId, shareId)).toBe(7);
    // The record is checked across the rotation when it is read (section 8.5).
    expect(after.contactsMark).toEqual(mark);
    expect(after.contactsRecord).toEqual({ kept: 'record' });
    // Sealed under the new key at once, so the new key alone reads it.
    await expect
      .poll(async () =>
        (await KeptMarks.open(b.tab(), { identity: next, installationId })).get(spaceId, shareId),
      )
      .toBe(7);
  });
});

it('keeps the marks as they were when the keys are wiped before a write (#1693)', async () => {
  const b = browser();
  const before = await KeptMarks.open(b.tab(), who);
  await before.settle([], [{ spaceId, shareId, keyVersion: 7 }]);
  const wiped = { ...identity, boxSecretKey: identity.boxSecretKey.slice() };
  const file = b.tab();
  const opening = await KeptMarks.open(file, { identity: wiped, installationId });
  expect(opening.get(spaceId, shareId)).toBe(7);
  // The session never opened, so nothing closed its marks.
  wiped.boxSecretKey.fill(0);
  await opening.settle([], [{ spaceId, shareId: other, keyVersion: 2 }]);
  expect((await KeptMarks.open(b.tab(), who)).get(spaceId, shareId)).toBe(7);
});

describe('a contacts record the device couldn’t keep (#1560)', () => {
  afterEach(() => vi.useRealTimers());

  const record = (version: number) => ({
    mark: { version, contactsHash: String(version).repeat(43) },
    sealed: { kept: version },
  });

  // A device whose file takes nothing while it is `full`, though it still deletes.
  function device(shared = browser()) {
    const file = shared.tab();
    const store = memoryKeptStore();
    const state = { full: false };
    const whileRoom =
      <A extends unknown[]>(write: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        if (state.full) throw new Error('No room left');
        await write(...args);
      };
    const kept: KeptFile = { ...file, write: whileRoom(file.write) };
    Object.assign(store.unlock, { write: whileRoom(store.unlock.write) });
    const open = () => KeptMarks.open(kept, { ...who, store });
    // Another tab of the same browser, which hears of the first's writes.
    const tab = () => {
      const other = shared.tab();
      return KeptMarks.open({ ...other, write: whileRoom(other.write) }, { ...who, store });
    };
    // What an offline unlock would go by: the version kept, and whether it is current.
    const unlock = async () => {
      const marks = await open();
      marks.close();
      return { version: marks.contactsMark?.version, outOfDate: marks.contactsOutOfDate };
    };
    return { state, store, file, open, tab, unlock };
  }
  const turns = () => vi.advanceTimersByTimeAsync(0);

  it('is noted as out of date, and kept once there is room again', async () => {
    vi.useFakeTimers();
    const { state, open, unlock } = device();
    const marks = await open();
    marks.keepContacts(record(1));
    await turns();
    expect(await unlock()).toEqual({ version: 1, outOfDate: false });
    state.full = true;
    marks.keepContacts(record(2));
    await turns();
    expect(await unlock()).toEqual({ version: 1, outOfDate: true });
    await vi.advanceTimersByTimeAsync(KEEP_CONTACTS_AGAIN_MS);
    expect(await unlock()).toEqual({ version: 1, outOfDate: true });
    state.full = false;
    await vi.advanceTimersByTimeAsync(KEEP_CONTACTS_AGAIN_MS);
    expect(await unlock()).toEqual({ version: 2, outOfDate: false });
    // Kept: nothing is tried again.
    expect(vi.getTimerCount()).toBe(0);
    marks.close();
  });

  it('stays out of date until a session takes the server’s record again', async () => {
    vi.useFakeTimers();
    const { state, open, unlock } = device();
    const marks = await open();
    marks.keepContacts(record(1));
    await turns();
    state.full = true;
    marks.keepContacts(record(2));
    await turns();
    marks.close();
    expect(vi.getTimerCount()).toBe(0);
    state.full = false;
    // A session opened offline writes a mark of its own, which says nothing of the record.
    const offline = await open();
    offline.raise(spaceId, shareId, 3);
    await turns();
    offline.close();
    expect(await unlock()).toEqual({ version: 1, outOfDate: true });
    // Online, the record it has is the newest after all, as after a restore: noted so.
    const online = await open();
    online.keepContacts(record(1));
    await turns();
    expect(await unlock()).toEqual({ version: 1, outOfDate: false });
    online.close();
  });

  it('is out of date when the session closed before its turn to be written', async () => {
    const { open, unlock } = device();
    const marks = await open();
    marks.keepContacts(record(1));
    await expect.poll(unlock).toEqual({ version: 1, outOfDate: false });
    marks.keepContacts(record(2));
    marks.close();
    await expect.poll(unlock).toEqual({ version: 1, outOfDate: true });
    // As when the vault locked before the server answered a write.
    const later = await open();
    later.keepContacts(record(1));
    await expect.poll(unlock).toEqual({ version: 1, outOfDate: false });
    later.close();
    later.keepContacts(record(2));
    await expect.poll(unlock).toEqual({ version: 1, outOfDate: true });
  });

  it('is never noted as current by another tab, which doesn’t know of the newer one', async () => {
    vi.useFakeTimers();
    const { state, open, tab, unlock } = device();
    const one = await open();
    one.keepContacts(record(1));
    await turns();
    const two = await tab();
    two.keepContacts(record(1));
    one.keepContacts(record(2));
    await turns();
    // The other tab took it in from the file, and leaves its note be.
    two.raise(spaceId, shareId, 2);
    await turns();
    expect(await unlock()).toEqual({ version: 2, outOfDate: false });
    state.full = true;
    one.keepContacts(record(3));
    await turns();
    one.close();
    state.full = false;
    two.raise(spaceId, shareId, 3);
    await vi.advanceTimersByTimeAsync(KEEP_CONTACTS_AGAIN_MS);
    expect(await unlock()).toEqual({ version: 2, outOfDate: true });
    two.close();
  });

  it('is not noted from another tab’s older one, kept only once there is room again', async () => {
    vi.useFakeTimers();
    const { state, open, tab, unlock } = device();
    const [one, two] = [await open(), await tab()];
    one.keepContacts(record(1));
    two.keepContacts(record(1));
    await turns();
    state.full = true;
    two.keepContacts(record(2));
    await turns();
    // Declined in the first tab, which closes with it unkept.
    one.keepContacts(record(3));
    await turns();
    one.close();
    state.full = false;
    await vi.advanceTimersByTimeAsync(KEEP_CONTACTS_AGAIN_MS * 2);
    expect((await unlock()).outOfDate).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    // Once it takes a newer one itself, it is noted.
    two.keepContacts(record(4));
    await turns();
    expect(await unlock()).toEqual({ version: 4, outOfDate: false });
    two.close();
  });

  it('has a note an older tab’s write left taken back at the next try', async () => {
    vi.useFakeTimers();
    const { state, store, open, unlock } = device();
    const marks = await open();
    marks.keepContacts(record(1));
    await turns();
    state.full = true;
    marks.keepContacts(record(2));
    await turns();
    // As by a tab already writing its note as this one accepted its record.
    state.full = false;
    await keptUnlock(store).keepContactsNote(1);
    state.full = true;
    expect(await unlock()).toEqual({ version: 1, outOfDate: false });
    await vi.advanceTimersByTimeAsync(KEEP_CONTACTS_AGAIN_MS);
    expect(await unlock()).toEqual({ version: 1, outOfDate: true });
    marks.close();
  });

  it('keeps its note through a mark an older tab writes after the server was restored', async () => {
    vi.useFakeTimers();
    const { open, tab, unlock } = device();
    const old = await tab();
    old.keepContacts(record(5));
    await turns();
    const restored = await open();
    restored.startOver('2026-12-28T00:00:00.000Z');
    restored.keepContacts(record(3));
    await turns();
    expect(await unlock()).toEqual({ version: 3, outOfDate: false });
    old.raise(spaceId, shareId, 2);
    await turns();
    expect(await unlock()).toEqual({ version: 3, outOfDate: false });
    expect(vi.getTimerCount()).toBe(0);
    old.close();
    restored.close();
  });

  it('keeps its note when an answer to a session since closed comes late, and none after a sign-out', async () => {
    vi.useFakeTimers();
    const { store, open, unlock } = device();
    const locked = await open();
    locked.keepContacts(record(1));
    await turns();
    locked.close();
    const next = await open();
    next.keepContacts(record(2));
    await turns();
    locked.keepContacts(record(2));
    await turns();
    expect(await unlock()).toEqual({ version: 2, outOfDate: false });
    next.close();
    await store.clear();
    next.keepContacts(record(3));
    await turns();
    expect(await keptUnlock(store).contactsNote()).toBeUndefined();
  });

  it('is noted though the session closed as it was written, but not once signed out', async () => {
    vi.useFakeTimers();
    const { store, file, open, unlock } = device();
    const first = await open();
    first.keepContacts(record(1));
    await turns();
    first.close();
    // The next write is held until the session closed.
    let release = () => {};
    const { write } = file;
    const held: KeptFile = {
      ...file,
      write: async (sealed) => {
        await new Promise<void>((resolve) => (release = resolve));
        await write(sealed);
      },
    };
    const closing = await KeptMarks.open(held, { ...who, store });
    closing.keepContacts(record(2));
    await turns();
    closing.close();
    release();
    await turns();
    expect(await unlock()).toEqual({ version: 2, outOfDate: false });
    const leaving = await KeptMarks.open(held, { ...who, store });
    leaving.keepContacts(record(3));
    await turns();
    leaving.close();
    await store.clear();
    release();
    await turns();
    expect(await keptUnlock(store).contactsNote()).toBeUndefined();
  });

  it('is current where an app from before the note kept it, or kept a newer one since', async () => {
    const { file, open, unlock } = device();
    const before = await KeptMarks.open(file, who);
    before.keepContacts(record(1));
    await expect.poll(unlock).toEqual({ version: 1, outOfDate: false });
    const marks = await open();
    marks.keepContacts(record(1));
    marks.close();
    before.keepContacts(record(2));
    await expect.poll(unlock).toEqual({ version: 2, outOfDate: false });
    before.close();
  });

  it('is tried again where the device can note nothing, then left', async () => {
    vi.useFakeTimers();
    const file = browser().tab();
    const { write } = file;
    let writes = 0;
    file.write = async (sealed) => {
      if (++writes === 1) throw new Error('No room left');
      await write(sealed);
    };
    const marks = await KeptMarks.open(file, who);
    marks.keepContacts(record(1));
    await vi.advanceTimersByTimeAsync(KEEP_CONTACTS_AGAIN_MS * 4);
    expect(writes).toBe(2);
    expect((await KeptMarks.open(file, who)).contactsMark?.version).toBe(1);
    marks.close();
  });

  it('is out of date where the file it was in is damaged', async () => {
    const { file, open, unlock } = device();
    const marks = await open();
    marks.keepContacts(record(1));
    await expect.poll(unlock).toEqual({ version: 1, outOfDate: false });
    marks.close();
    await file.write(new Uint8Array(8));
    expect(await unlock()).toEqual({ version: undefined, outOfDate: true });
  });
});
