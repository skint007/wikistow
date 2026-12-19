import {
  inlineVaultCrypto,
  prepareVault,
  registerVault,
  unlocks,
  type ClientContext,
  type PreparedVault,
  type SpaceId,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { AccountId, vaultRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import type { SecretText } from '../src/session.ts';
import { open, registerPrepared, type VaultLibrary } from '../src/unlock.ts';
import { FirstSpaces, HeldSetup, makeFirstSpace, type OwedSpace } from '../src/vault-setup.ts';

// Argon2id at libsodium's least cost, as `@wikistow/client/testing` has it.
const FAST_KDF = { opsLimit: 1, memLimit: 8192 };
const SESSION = { server: 'https://wiki.example.com', cookie: 'wikistow.session_token=abc.def' };
const ACCOUNT = AccountId.parse('5b1d6f1e-8c1f-4a39-9a1e-2f6a5c3d7e01');
const PASSPHRASE = 'correct horse battery staple';
const SPACE = 'first-space' as SpaceId;

const prepared = (): Promise<PreparedVault> =>
  prepareVault({
    crypto: inlineVaultCrypto,
    accountId: ACCOUNT,
    passphrase: PASSPHRASE,
    kdf: FAST_KDF,
  });

const zeroed = (bytes: Uint8Array) => bytes.every((byte) => byte === 0);

const library = (): VaultLibrary => ({
  crypto: inlineVaultCrypto,
  unlocks,
  openSession: async () => ({}) as ClientContext,
  closeSession: () => {},
  setup: {
    prepareVault,
    registerVault,
    createSpace: async () => SPACE,
    newSpaceId: () => SPACE,
  },
});

/** A text store, which can be made to fail. */
function store(): SecretText & { text: string | null; failing: boolean } {
  const held = {
    text: null as string | null,
    failing: false,
    async read() {
      if (held.failing) throw new Error('unreadable');
      return held.text;
    },
    async write(text: string) {
      if (held.failing) throw new Error('unwritable');
      held.text = text;
    },
    async clear() {
      if (held.failing) throw new Error('unwritable');
      held.text = null;
    },
  };
  return held;
}

const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

describe('a vault made on the phone', () => {
  it('gives up only a copy of its vault key once registered, and zeroes the rest', async () => {
    const vault = await prepared();
    const key = vault.vault.vaultKey.slice();
    const held = new HeldSetup(vault, SPACE);
    expect(held.recoveryKey).toBe(vault.recoveryKey);
    const taken = held.take();
    expect(taken).toEqual(key);
    expect(held.prepared).toBeNull();
    expect(held.recoveryKey).toBeNull();
    expect(zeroed(vault.vault.vaultKey)).toBe(true);
    expect(zeroed(vault.identity.boxSecretKey)).toBe(true);
    expect(zeroed(vault.identity.signSecretKey)).toBe(true);
    expect(held.take()).toBeNull();
  });

  it('is zeroed when dropped', async () => {
    const vault = await prepared();
    const held = new HeldSetup(vault, SPACE);
    held.drop();
    expect(held.recoveryKey).toBeNull();
    expect(zeroed(vault.vault.vaultKey)).toBe(true);
    expect(zeroed(vault.identity.signSecretKey)).toBe(true);
  });

  it('opens from the vault key taken, as an unlock does', async () => {
    const vault = await prepared();
    const send: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === vaultRoutes.getVault.path)
        return Response.json({ wrapper: vault.wrapper, version: 1 });
      return Response.json({});
    };
    const identity = vault.identity.public;
    const taken = new HeldSetup(vault, SPACE).take();
    if (!taken) throw new Error('nothing taken');
    const opened = await open(
      SESSION,
      { kind: 'vault-key', vaultKey: taken },
      { send, library: library() },
    );
    taken.fill(0);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.unlocked.vault.identity.public).toEqual(identity);
    expect(zeroed(opened.unlocked.vault.vaultKey)).toBe(false);
  });
});

describe('registering it', () => {
  const answering =
    (answer: () => Response | Promise<Response>): typeof fetch =>
    async () =>
      answer();

  it('says whether it was registered, or why not', async () => {
    const vault = await prepared();
    const tools = (answer: () => Response | Promise<Response>) => ({
      send: answering(answer),
      library: library(),
    });
    expect(
      await registerPrepared(
        SESSION,
        vault,
        tools(() => Response.json({ version: 1 })),
      ),
    ).toEqual({
      kind: 'registered',
    });
    expect(
      await registerPrepared(
        SESSION,
        vault,
        tools(() => refusal(409, 'vault-exists')),
      ),
    ).toEqual({
      kind: 'exists',
    });
    expect(
      await registerPrepared(
        SESSION,
        vault,
        tools(() => refusal(401, 'unauthenticated')),
      ),
    ).toEqual({ kind: 'signedOut' });
    expect(
      await registerPrepared(
        SESSION,
        vault,
        tools(() => Promise.reject(new TypeError('Network request failed'))),
      ),
    ).toEqual({ kind: 'unreachable' });
    const other = await registerPrepared(
      SESSION,
      vault,
      tools(() => refusal(400, 'invalid-request')),
    );
    expect(other.kind).toBe('failed');
  });

  it('gives up on a server that never answers', async () => {
    const vault = await prepared();
    const send: typeof fetch = (input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    expect(await registerPrepared(SESSION, vault, { send, library: library(), waitMs: 1 })).toEqual(
      {
        kind: 'unreachable',
      },
    );
  });
});

describe('the first space owed', () => {
  const owed: OwedSpace = {
    server: SESSION.server,
    accountId: ACCOUNT,
    identityId: 'person',
    spaceId: SPACE,
  };

  it('is kept on the phone until it is made, for its own vault only', async () => {
    const kept = store();
    await new FirstSpaces(kept).owe(owed);
    // A restart reads it back from the phone.
    const later = new FirstSpaces(kept);
    expect(await later.owedTo(SESSION.server, ACCOUNT, 'person')).toEqual(owed);
    expect(await later.owedTo('https://other.example.com', ACCOUNT, 'person')).toBeNull();
    await later.paid(owed);
    expect(kept.text).toBeNull();
    expect(await later.owedTo(SESSION.server, ACCOUNT, 'person')).toBeNull();
  });

  it('is dropped when the account’s vault is another one', async () => {
    const kept = store();
    const spaces = new FirstSpaces(kept);
    await spaces.owe(owed);
    expect(await spaces.owedTo(SESSION.server, ACCOUNT, 'someone-else')).toBeNull();
    expect(kept.text).toBeNull();
    expect(await spaces.owedTo(SESSION.server, ACCOUNT, 'person')).toBeNull();
  });

  it('is still owed in memory when the phone can’t keep it', async () => {
    const kept = store();
    kept.failing = true;
    const spaces = new FirstSpaces(kept);
    await spaces.owe(owed);
    expect(await spaces.owedTo(SESSION.server, ACCOUNT, 'person')).toEqual(owed);
    await spaces.paid(owed);
    expect(await spaces.owedTo(SESSION.server, ACCOUNT, 'person')).toBeNull();
  });

  it('is made under the ID chosen, and an ID already taken counts as made', async () => {
    const asked: unknown[] = [];
    const ctx = {} as ClientContext;
    const made = (answer: () => Promise<unknown>) =>
      makeFirstSpace(
        ctx,
        owed,
        async (_ctx, input) => {
          asked.push(input);
          return answer();
        },
        'Personal',
      );
    expect(await made(async () => SPACE)).toBe(true);
    expect(asked[0]).toEqual({ name: 'Personal', emoji: '🏠', spaceId: SPACE });
    expect(
      await made(() => Promise.reject(new ApiError(409, 'duplicate', 'That space ID is taken'))),
    ).toBe(true);
    expect(await made(() => Promise.reject(new ApiError(503, 'network', 'offline')))).toBe(false);
  });
});
