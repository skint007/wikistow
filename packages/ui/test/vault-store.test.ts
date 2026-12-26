import {
  AccountId,
  aiDispatcher,
  aiTool,
  FolderKeyring,
  RevisionCache,
  generateIdentity,
  ShareId,
  SpaceId,
  IdentityId,
  newId,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import { openAiSession } from '../src/ai/session.ts';
import { PLAIN, vaultStore } from '../src/vault/store.ts';

const filled = (length: number) => new Uint8Array(length).fill(7);

const newVault = (): UnlockedVault => ({
  accountId: AccountId.parse('account-1'),
  identity: generateIdentity({ kind: 'human', id: newId(IdentityId) }),
  retired: [],
  vaultKey: filled(32),
});

// The store keeps the context, and locking closes it: only its folder keys
// and the revision and per-space caches are read.
const contextFor = (vault: UnlockedVault) =>
  ({
    identity: vault.identity,
    keyring: new FolderKeyring(),
    revisions: new RevisionCache(),
    spaces: new Map(),
  }) as unknown as ClientContext;

function openVault(vault = newVault()): UnlockedVault {
  vaultStore.unlock(contextFor(vault), vault);
  return vault;
}

const zeroed = (vault: UnlockedVault) =>
  [vault.vaultKey, vault.identity.boxSecretKey, vault.identity.signSecretKey].every((key) =>
    key.every((byte) => byte === 0),
  );

describe('the vault store', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vaultStore.lock();
  });

  it('runs every guard, with the keys still usable, before a requested lock', async () => {
    const vault = openVault();
    const seen: boolean[] = [];
    cleanups.push(
      vaultStore.guardLock(async () => {
        seen.push(zeroed(vault));
        return true;
      }),
    );
    expect(await vaultStore.requestLock()).toBe(true);
    expect(seen).toEqual([false]);
    expect(vaultStore.get().status).toBe('locked');
    expect(zeroed(vault)).toBe(true);
  });

  it('wipes the folder keys the session opened when it locks', () => {
    const vault = newVault();
    const ctx = contextFor(vault);
    vaultStore.unlock(ctx, vault);
    const keys = { draftKey: filled(32), publishedKey: filled(32) };
    const [spaceId, shareId] = [newId(SpaceId), newId(ShareId)];
    ctx.keyring.add({
      spaceId,
      shareId,
      keyVersion: 1,
      ...keys,
      sealer: vault.identity.public,
      earlier: false,
    });
    vaultStore.lock();
    expect(ctx.keyring.versions(spaceId, shareId)).toEqual([]);
    expect([keys.draftKey, keys.publishedKey].every((key) => key.every((b) => b === 0))).toBe(true);
  });

  it('runs the guard of a page opened while it waits for another’s save (#1621)', async () => {
    openVault();
    const saved = Promise.withResolvers<void>();
    cleanups.push(
      vaultStore.guardLock(async () => {
        await saved.promise;
        return true;
      }),
    );
    const locking = vaultStore.requestLock();
    const opened = vi.fn(async () => true);
    cleanups.push(vaultStore.guardLock(opened));
    saved.resolve();
    expect(await locking).toBe(true);
    expect(opened).toHaveBeenCalledOnce();
  });

  it('still asks the guard of a page left while it waits for another’s save', async () => {
    openVault();
    const saved = Promise.withResolvers<void>();
    cleanups.push(
      vaultStore.guardLock(async () => {
        await saved.promise;
        return true;
      }),
    );
    // What it held couldn't be saved.
    const leave = vaultStore.guardLock(async (ask) => ask('Lose it?'));
    const ask = vi.fn(() => false);
    const locking = vaultStore.requestLock(ask);
    leave();
    saved.resolve();
    expect(await locking).toBe(false);
    expect(ask).toHaveBeenCalledWith('Lose it?');
    expect(vaultStore.get().status).toBe('unlocked');
  });

  it('leaves out a page opened and left again while it waits', async () => {
    openVault();
    const saved = Promise.withResolvers<void>();
    cleanups.push(
      vaultStore.guardLock(async () => {
        await saved.promise;
        return true;
      }),
    );
    const locking = vaultStore.requestLock();
    // Its save, tried again now, could go over what the page was given since.
    const visited = vi.fn(async () => true);
    vaultStore.guardLock(visited)();
    saved.resolve();
    expect(await locking).toBe(true);
    expect(visited).not.toHaveBeenCalled();
  });

  it('asks again past its limit for a page opened while it waited', async () => {
    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());
    openVault();
    const stalls = () => vaultStore.guardLock(() => new Promise(() => {}));
    cleanups.push(stalls());
    const answers = [true, false];
    const ask = vi.fn(() => answers.shift()!);
    const locking = vaultStore.requestLock(ask, {
      limit: { ms: 5_000, question: () => 'Go on without it?' },
    });
    await vi.advanceTimersByTimeAsync(3_000);
    cleanups.push(stalls());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ask).toHaveBeenCalledTimes(1);
    // The page opened since has its own time, and its own answer.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await locking).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(vaultStore.get().status).toBe('unlocked');
  });

  it('runs the guard of a page opened during the last question, then asks it again (#1621)', async () => {
    openVault();
    const order: string[] = [];
    const counted = Promise.withResolvers<void>();
    const locking = vaultStore.requestLock(undefined, {
      goOn: async () => {
        order.push('counted');
        await counted.promise;
        return true;
      },
    });
    await vi.waitFor(() => expect(order).toEqual(['counted']));
    cleanups.push(
      vaultStore.guardLock(async () => {
        order.push('saved');
        return true;
      }),
    );
    counted.resolve();
    expect(await locking).toBe(true);
    expect(order).toEqual(['counted', 'saved', 'counted']);
  });

  it('stays open when a guard says so', async () => {
    const vault = openVault();
    cleanups.push(vaultStore.guardLock(async () => false));
    expect(await vaultStore.requestLock()).toBe(false);
    expect(vaultStore.get().status).toBe('unlocked');
    expect(zeroed(vault)).toBe(false);
  });

  it('asks past its limit rather than wait for a guard that never ends (#1621)', async () => {
    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());
    openVault();
    const saved = Promise.withResolvers<void>();
    let answered: boolean | null = null;
    cleanups.push(
      vaultStore.guardLock(async (ask) => {
        // Its time starts over once this is answered.
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        if (!ask('Leave the file out?')) return false;
        await saved.promise;
        answered = ask('Lose what is typed?');
        return answered;
      }),
    );
    const asked: string[] = [];
    let yes = false;
    const limit = { ms: 5_000, question: () => 'Go on without it?' };
    const lock = () =>
      vaultStore.requestLock(
        (question) => {
          asked.push(question);
          return question === 'Leave the file out?' || yes;
        },
        { limit },
      );
    const first = lock();
    await vi.advanceTimersByTimeAsync(3_000 + 4_999);
    expect(asked).toEqual(['Leave the file out?']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBe(false);
    expect(asked).toEqual(['Leave the file out?', 'Go on without it?']);
    expect(vaultStore.get().status).toBe('unlocked');
    yes = true;
    const second = lock();
    await vi.advanceTimersByTimeAsync(3_000 + 5_000);
    expect(await second).toBe(true);
    expect(vaultStore.get().status).toBe('locked');
    // What the guard asks once the person answered for it isn't put to them.
    saved.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toBe(false);
    expect(asked).toHaveLength(4);
  });

  it('asks once past its limit, though more than one guard waits for the same save', async () => {
    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());
    openVault();
    const ran: string[] = [];
    for (const name of ['every page', 'this page']) {
      cleanups.push(
        vaultStore.guardLock(() => {
          ran.push(name);
          return new Promise(() => {});
        }),
      );
    }
    const ask = vi.fn(() => true);
    const locked = vaultStore.requestLock(ask, { limit: { ms: 5_000, question: () => 'Go on?' } });
    // Only once both have had their time: what was typed by then goes too.
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await locked).toBe(true);
    expect(ran).toEqual(['every page', 'this page']);
    expect(ask.mock.calls).toEqual([['Go on?']]);
  });

  // Lock (and sign-out, which locks first) must end AI work: a tool that
  // finishes afterwards can't send its result or start another step.
  it('closes AI conversations, so nothing answered after the lock is sent on', async () => {
    openVault();
    const sent: unknown[] = [];
    const fetch = async (_url: string, init: RequestInit) => {
      sent.push(init.body);
      const events = [
        { type: 'tool-call', call: { id: 'call-1', name: 'read', input: {} } },
        { type: 'finish', reason: 'tool-calls' },
      ];
      return new Response(events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    };
    const running: AbortSignal[] = [];
    let answer = (_text: string) => {};
    const read = aiTool({
      name: 'read',
      description: 'Read the open page',
      input: z.object({}),
      run: (_input, signal) => {
        running.push(signal);
        return new Promise<string>((resolve) => (answer = resolve));
      },
    });
    const session = openAiSession({ fetch, dispatcher: aiDispatcher([read]) });
    const reply = session.send('What does this page say?');
    await vi.waitFor(() => expect(running).toHaveLength(1));
    vaultStore.lock();
    answer('the decrypted page');
    await reply;
    expect(running[0]?.aborted).toBe(true);
    expect(sent).toHaveLength(1);
    expect(session.state()).toMatchObject({ status: 'closed', messages: [] });
  });

  // Replacing keys opens a new session in place of the open one (#1016): a
  // space list the old one was still reading, whose keys it wiped, came back
  // with every name unreadable and stayed shown, as "A space".
  it('drops what a session it replaces was still reading', async () => {
    const queryClient = new QueryClient();
    vaultStore.attach(queryClient);
    cleanups.push(() => queryClient.clear());
    openVault();
    let answer = (_names: string) => {};
    const reading = queryClient.fetchQuery({
      queryKey: [PLAIN, 'spaces'],
      queryFn: () => new Promise<string>((resolve) => (answer = resolve)),
    });
    openVault();
    answer('read by the session replaced');
    await reading.catch(() => {});
    expect(queryClient.getQueryData([PLAIN, 'spaces'])).toBeUndefined();
  });

  it('makes no object URL for bytes decrypted before a lock', () => {
    openVault();
    const before = vaultStore.epoch();
    const url = vaultStore.objectUrl(new Uint8Array([1]), 'image/png', before);
    expect(url).toMatch(/^blob:/);
    vaultStore.lock();
    expect(() => vaultStore.objectUrl(new Uint8Array([1]), 'image/png', before)).toThrow('locked');
  });
});
