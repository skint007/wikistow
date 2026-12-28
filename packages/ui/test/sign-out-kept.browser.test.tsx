import { QueryClient } from '@tanstack/react-query';
import type { MeAnswer } from '@wikistow/client';
import { accountRoutes } from '@wikistow/contracts';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import {
  forgetKept,
  keptFor,
  keptMe,
  keptStore,
  meKeeper,
  onSignedOutElsewhere,
  whileKeptBy,
} from '../src/data/kept-store.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await forgetKept();
});

const ME = {
  account: {
    id: '00000000-0000-4000-8000-00000000092a',
    email: 'kept@example.test',
    name: 'kept',
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-05T00:00:00.000Z' },
  identity: null,
};

/**
 * `fetch` whose `/api/me` answers once `release` is called, and not before,
 * for a session other than the one `signedIn` read, as another tab's is.
 */
function heldMe() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked!: () => void;
  const sent = new Promise<void>((resolve) => (asked = resolve));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(input).toContain(accountRoutes.me.path);
    asked();
    await held;
    return Response.json({ ...ME, session: { createdAt: '2026-12-05T01:00:00.000Z' } });
  });
  return { sent, release };
}

/** Another account, signed in on the same device. */
const OTHER = {
  ...ME,
  account: { ...ME.account, id: '00000000-0000-4000-8000-00000000095b', name: 'other' },
};

/** Signed in as `me`: the account read and kept, as at sign-in. */
async function signedIn(me: object = ME) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(me));
  return new QueryClient().fetchQuery(meQuery);
}

const keptHere = async () =>
  (await indexedDB.databases()).some((db) => db.name === 'wikistow-kept');

/**
 * Another tab signing out, as this one sees it: the database is deleted,
 * in turn (this tab closes its connection when asked), and `signed-out` is
 * posted, which this tab hears before this resolves.
 */
async function signedOutInAnotherTab(): Promise<void> {
  const listening = new BroadcastChannel('wikistow-kept');
  const heard = new Promise<void>((resolve) => (listening.onmessage = () => resolve()));
  const posting = new BroadcastChannel('wikistow-kept');
  posting.postMessage('signed-out');
  posting.close();
  // In the turn every tab's keeps and deletes take.
  await navigator.locks.request(
    'wikistow-kept-account',
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase('wikistow-kept');
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      }),
  );
  await heard;
  listening.close();
}

it('keeps the account for offline after reading it', async () => {
  await signedIn();
  expect(await keptMe()).toMatchObject({ account: { id: ME.account.id } });
});

it('doesn’t keep the account again when a read of it finishes after signing out (#929)', async () => {
  await signedIn();
  const { sent, release } = heldMe();
  const read = new QueryClient().fetchQuery(meQuery);
  await sent;
  // Sign-out deletes what's kept while the read waits for its answer.
  await forgetKept();
  release();
  await read;
  expect(await keptMe()).toBeNull();
  // Nothing was made again for the next person to find.
  const databases = await indexedDB.databases();
  expect(databases.map((db) => db.name)).not.toContain('wikistow-kept');
});

it('doesn’t keep the first answer read in a tab when it finishes after signing out (#929)', async () => {
  // Nothing is kept yet, so only this tab's sign-out says the answer is stale.
  const { sent, release } = heldMe();
  const read = new QueryClient().fetchQuery(meQuery);
  await sent;
  await forgetKept();
  release();
  await read;
  expect(await keptHere()).toBe(false);
});

it('deletes an answer that was being kept when signing out started (#929)', async () => {
  // Signing out starts as the keep writes whose what's kept is, and the
  // answer is still to come: the sign-out waits for it, then deletes both.
  // Called with the store as `this`, below.
  // eslint-disable-next-line typescript/unbound-method
  const put = IDBObjectStore.prototype.put;
  let signingOut: Promise<void> | undefined;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (key === 'account') signingOut ??= forgetKept();
    return put.call(this, value, key);
  });
  await (
    await meKeeper()
  )(ME as MeAnswer);
  await signingOut;
  expect(signingOut).toBeDefined();
  expect(await keptHere()).toBe(false);
});

it('keeps the account again at the next sign-in after signing out', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(ME));
  await new QueryClient().fetchQuery(meQuery);
  await forgetKept();
  await new QueryClient().fetchQuery(meQuery);
  expect(await keptMe()).toMatchObject({ account: { id: ME.account.id } });
});

it('doesn’t keep the account when a read of it finishes after another tab signed out (#951)', async () => {
  await signedIn();
  const { sent, release } = heldMe();
  const read = new QueryClient().fetchQuery(meQuery);
  await sent;
  // This tab isn’t listening for sign-outs yet, as while it is still loading.
  await signedOutInAnotherTab();
  release();
  await read;
  expect(await keptHere()).toBe(false);
});

it('doesn’t note whose what’s kept is from an answer read before another tab signed out (#951)', async () => {
  const stop = onSignedOutElsewhere(() => {});
  try {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(ME));
    const client = new QueryClient();
    const me = await client.fetchQuery(meQuery);
    await signedOutInAnotherTab();
    // Opening another page behind sign-in, before the next session check.
    await keptFor(me!.account);
    expect(await keptHere()).toBe(false);
  } finally {
    stop();
  }
});

it('doesn’t note whose what’s kept is from a copy of the account made after another tab signed out (#951)', async () => {
  const stop = onSignedOutElsewhere(() => {});
  try {
    const me = await signedIn();
    // Saving the language replaces the cached answer with a copy.
    const copy = { ...me!.account, language: 'de' as const };
    await signedOutInAnotherTab();
    await keptFor(copy);
    expect(await keptHere()).toBe(false);
  } finally {
    stop();
  }
});

it('deletes what another account kept, where the browser can’t list its databases', async () => {
  await signedIn(OTHER);
  const { store } = await keptStore();
  await store.items.write('page', new Uint8Array([1]));
  // As Firefox before 126: `indexedDB.databases` is missing.
  Object.defineProperty(indexedDB, 'databases', { value: undefined, configurable: true });
  try {
    await signedIn();
  } finally {
    delete (indexedDB as { databases?: unknown }).databases;
  }
  expect(await keptMe()).toMatchObject({ account: { id: ME.account.id } });
  expect(await store.items.read('page')).toBeNull();
});

it('notes whose what’s kept is between keeps, not while another account’s replaces it (#951)', async () => {
  await signedIn();
  // Another account signs in: what's kept is deleted, then noted as its own.
  // Just after the delete, a tab starts reading the account.
  // eslint-disable-next-line typescript/unbound-method
  const deleteDatabase = IDBFactory.prototype.deleteDatabase;
  let keeper: ReturnType<typeof meKeeper> | undefined;
  const spy = vi.spyOn(IDBFactory.prototype, 'deleteDatabase').mockImplementation(function (
    this: IDBFactory,
    name,
  ) {
    const request = deleteDatabase.call(this, name);
    request.addEventListener('success', () => (keeper ??= meKeeper()));
    return request;
  });
  await signedIn(OTHER);
  spy.mockRestore();
  expect(keeper).toBeDefined();
  // The other account signs out in another tab before that read's answer.
  await signedOutInAnotherTab();
  const keep = await keeper!;
  await keep({ ...OTHER, session: { createdAt: '2026-12-05T01:00:00.000Z' } } as MeAnswer);
  expect(await keptHere()).toBe(false);
});

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

// A queue turn bound to what's kept as it was asked for: another tab's
// sign-out deletes the database, and the turn, part way through or still
// waiting, would otherwise write into one opened afresh (#1169).
it('writes nothing of a queue turn under way once another tab signed out (#1169)', async () => {
  const { store } = await keptStore();
  const written = gate();
  const goOn = gate();
  const turn = store.queueExclusive(async () => {
    await store.queue.write('e-first', new Uint8Array([1]));
    written.open();
    await goOn.opened;
    // As a rotation's `sealQueueAgain` reads an item and writes it anew.
    await store.queue.read('e-first');
    await store.queue.write('e-again', new Uint8Array([2]));
  });
  await written.opened;
  await signedOutInAnotherTab();
  goOn.open();
  await expect(turn).rejects.toThrow('deleted at a sign-out');
  expect(await keptHere()).toBe(false);
});

it('writes nothing of a queue turn asked for before another tab signed out (#1169)', async () => {
  const { store } = await keptStore();
  // This tab has the database open, as a tab with a vault open does.
  await store.queue.list();
  const otherTab = gate();
  const taken = gate();
  const holding = navigator.locks.request('wikistow-kept-queue', async () => {
    taken.open();
    await otherTab.opened;
  });
  await taken.opened;
  const turn = store.queueExclusive(() => store.queue.write('e-late', new Uint8Array([3])));
  await signedOutInAnotherTab();
  otherTab.open();
  await holding;
  await expect(turn).rejects.toThrow('deleted at a sign-out');
  expect(await keptHere()).toBe(false);
});

it('writes nothing of a turn asked for before a sign-out this tab heard of, with no database open (#1169)', async () => {
  const { store } = await keptStore();
  // Nothing open here, so only the sign-out heard says what's kept went.
  const heard = gate();
  const stop = onSignedOutElsewhere(heard.open);
  const otherTab = gate();
  const taken = gate();
  const holding = navigator.locks.request('wikistow-kept-queue', async () => {
    taken.open();
    await otherTab.opened;
  });
  await taken.opened;
  const turn = store.queueExclusive(() => store.queue.write('e-heard', new Uint8Array([5])));
  await signedOutInAnotherTab();
  await heard.opened;
  otherTab.open();
  await holding;
  stop();
  await expect(turn).rejects.toThrow('deleted at a sign-out');
  expect(await keptHere()).toBe(false);
});

it('takes queue turns again after a sign-out', async () => {
  const { store } = await keptStore();
  await store.queue.list();
  await signedOutInAnotherTab();
  await store.queueExclusive(() => store.queue.write('e-next', new Uint8Array([4])));
  expect(await store.queue.read('e-next')).toEqual(new Uint8Array([4]));
});

it('tells the browser’s other tabs, and not itself, as someone else signs in (#1709)', async () => {
  await signedIn();
  const channel = new BroadcastChannel('wikistow-kept');
  const said: string[] = [];
  channel.onmessage = ({ data }) => said.push(data);
  const here = vi.fn();
  const elsewhere = vi.fn();
  const stop = onSignedOutElsewhere(here, here, elsewhere);
  try {
    // The same person again, which is nothing to the others.
    await signedIn({ ...ME, session: { createdAt: '2026-12-05T01:00:00.000Z' } });
    await signedIn(OTHER);
    await expect
      .poll(() => said)
      .toEqual([expect.stringMatching(new RegExp(`^signed-in \\S+ ${OTHER.account.id}$`))]);
    // Another tab says so, heard after this tab's own.
    channel.postMessage(`signed-in another ${ME.account.id}`);
    await expect.poll(() => elsewhere.mock.calls).toEqual([[ME.account.id]]);
    expect(here).not.toHaveBeenCalled();
  } finally {
    stop();
    channel.close();
  }
});

it('keeps for unlocking offline only what is of the person signed in (#1709)', async () => {
  await signedIn();
  const keep = vi.fn(async () => {});
  await whileKeptBy(ME.account.id, keep);
  expect(keep).toHaveBeenCalledOnce();
  await signedIn(OTHER);
  await whileKeptBy(ME.account.id, keep);
  await forgetKept();
  await whileKeptBy(OTHER.account.id, keep);
  expect(keep).toHaveBeenCalledOnce();
  expect(await keptHere()).toBe(false);
});

it('goes by the vault kept since an answer without one was asked for, and no longer (#1710)', async () => {
  const identity = {
    id: '00000000-0000-4000-8000-0000000017a0',
    kind: 'human',
    keyVersion: 1,
    boxPublicKey: 'A'.repeat(43),
    signPublicKey: 'A'.repeat(43),
  };
  await signedIn();
  // A tab asks just before the vault is registered in another.
  const keep = await meKeeper();
  await signedIn({ ...ME, identity });
  const late = await keep({
    ...ME,
    session: { createdAt: '2026-12-05T01:00:00.000Z' },
  } as MeAnswer);
  expect(late.identity).toEqual(identity);
  expect((await keptMe())?.identity).toEqual(identity);
  // Asked since, there is none: the server was restored from before it.
  expect((await signedIn())?.identity).toBeNull();
  expect((await keptMe())?.identity).toBeNull();
});

it('answers who is signed in with a vault another tab registered meanwhile (#1710)', async () => {
  await signedIn();
  const identity = {
    id: '00000000-0000-4000-8000-0000000017a1',
    kind: 'human',
    keyVersion: 1,
    boxPublicKey: 'A'.repeat(43),
    signPublicKey: 'A'.repeat(43),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    // The server answered before it; the answer comes after.
    const elsewhere = await meKeeper();
    await elsewhere({ ...ME, identity } as MeAnswer);
    return Response.json(ME);
  });
  expect((await new QueryClient().fetchQuery(meQuery))?.identity).toEqual(identity);
});

it('forgets the answer kept in turn, so a change to it under way can’t put it back (#1710)', async () => {
  await signedIn();
  const ended = await meKeeper();
  let over: () => void = () => {};
  const changing = new Promise<void>((resolve) => (over = resolve));
  void navigator.locks.request('wikistow-kept-account', () => changing);
  const forgetting = ended(null);
  try {
    await expect
      .poll(async () => (await navigator.locks.query()).pending?.map(({ name }) => name))
      .toContain('wikistow-kept-account');
  } finally {
    over();
  }
  await forgetting;
  expect(await keptMe()).toBeNull();
});

it('forgets the answer kept as its own session ends, never the next person’s (#1709)', async () => {
  await signedIn();
  await (
    await meKeeper()
  )(null);
  expect(await keptMe()).toBeNull();
  await forgetKept();
  // Asked as nobody was signed in, and answered once someone was.
  const ended = await meKeeper();
  await signedIn(OTHER);
  await ended(null);
  expect(await keptMe()).toMatchObject({ account: { id: OTHER.account.id } });
});

it('goes on without keeping where whose it is can’t be read (#1709)', async () => {
  await signedIn();
  const keep = vi.fn(async () => {});
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
    throw new Error('No storage');
  });
  await whileKeptBy(ME.account.id, keep);
  expect(keep).not.toHaveBeenCalled();
});

it('doesn’t take its own sign-out for one in another tab (#1709)', async () => {
  await signedIn();
  const heard = vi.fn();
  const stop = onSignedOutElsewhere(heard);
  const other = new BroadcastChannel('wikistow-kept');
  const said: unknown[] = [];
  other.onmessage = ({ data }) => said.push(data);
  try {
    // Heard, it asks who is signed in again, as this tab is on its way to sign-in.
    await forgetKept();
    await expect.poll(() => said).toEqual(['signed-out']);
    expect(heard).not.toHaveBeenCalled();
    // Another tab's, heard after its own would have been.
    other.postMessage('signed-out');
    await expect.poll(() => heard.mock.calls.length).toBe(1);
  } finally {
    stop();
    other.close();
  }
});
