import { describe, expect, it, vi } from 'vite-plus/test';
import {
  AccountId,
  aeadEncrypt,
  ApiError,
  changeVaultPassphrase,
  newId,
  type ApiClient,
  type VaultCrypto,
  type VaultWrapper,
  canonical,
  changePassphrase,
  createApiClient,
  createRotatedVault,
  createVault,
  generateIdentity,
  IdentityId,
  inlineVaultCrypto,
  keepWrapper,
  keptUnlock,
  memoryKeptStore,
  openVault,
  outcomeUnknown,
  ServedVaultWrapper,
  toBase64,
  UNLOCKED_FORMATS,
  vaultWrapper,
  unlockVault,
  utf8,
  type PrivateIdentity,
} from '../src/index.ts';
import { buildWorld, FAST_KDF, MARKERS } from './fixture/world.ts';

describe('vault unlocking', () => {
  const world = buildWorld();
  const { server, owner, ownerAccount, ownerVault } = world;
  const wrapper = () => server.vaults.get(ownerAccount);

  it('recovers the same keyring from the passphrase and from the recovery key, independently', () => {
    const viaPassphrase = unlockVault({
      wrapper: wrapper(),
      secret: { kind: 'passphrase', passphrase: MARKERS.ownerPassphrase },
    });
    const viaRecovery = unlockVault({
      wrapper: wrapper(),
      secret: { kind: 'recovery-key', recoveryKey: ownerVault.recoveryKey },
    });
    for (const unlocked of [viaPassphrase, viaRecovery]) {
      expect(unlocked.identity.public).toEqual(owner.identity.public);
      expect(unlocked.identity.boxSecretKey).toEqual(owner.identity.boxSecretKey);
      expect(unlocked.identity.signSecretKey).toEqual(owner.identity.signSecretKey);
    }
  });

  it('zeroes the vault key it opened when the keyring after it doesn’t open', () => {
    const vaultKey = unlockVault({
      wrapper: wrapper(),
      secret: { kind: 'passphrase', passphrase: MARKERS.ownerPassphrase },
    }).vaultKey;
    const intact = wrapper() as VaultWrapper & { keyring: { ciphertext: string } };
    const flipped = intact.keyring.ciphertext.startsWith('A') ? 'B' : 'A';
    const damaged = {
      ...intact,
      keyring: { ...intact.keyring, ciphertext: flipped + intact.keyring.ciphertext.slice(1) },
    };
    // The key is the function's own copy, which nothing outside can reach:
    // watch every 32-byte array zeroed while it runs.
    const fill = vi.spyOn(Uint8Array.prototype, 'fill');
    try {
      for (const secret of [
        { kind: 'passphrase', passphrase: MARKERS.ownerPassphrase } as const,
        { kind: 'vault-key', vaultKey } as const,
      ]) {
        fill.mockClear();
        expect(() => unlockVault({ wrapper: damaged, secret })).toThrow();
        const zeroed = fill.mock.contexts.filter(
          (array, i) => (array as Uint8Array).length === 32 && fill.mock.calls[i]?.[0] === 0,
        );
        expect(zeroed, secret.kind).toHaveLength(1);
        expect((zeroed[0] as Uint8Array).every((byte) => byte === 0)).toBe(true);
      }
    } finally {
      fill.mockRestore();
    }
  });

  it('sets a new passphrase after recovery without changing the keyring', () => {
    const recovered = unlockVault({
      wrapper: ownerVault.wrapper,
      secret: { kind: 'recovery-key', recoveryKey: ownerVault.recoveryKey },
    });
    const next = changePassphrase({
      vault: recovered,
      wrapper: ownerVault.wrapper,
      passphrase: 'fresh passphrase',
      kdf: FAST_KDF,
    });

    expect(next.keyring).toEqual(ownerVault.wrapper.keyring);
    expect(
      unlockVault({ wrapper: next, secret: { kind: 'passphrase', passphrase: 'fresh passphrase' } })
        .identity.public,
    ).toEqual(owner.identity.public);
    expect(() =>
      unlockVault({
        wrapper: next,
        secret: { kind: 'passphrase', passphrase: MARKERS.ownerPassphrase },
      }),
    ).toThrow(expect.objectContaining({ code: 'decrypt-failed' }));
    expect(() =>
      unlockVault({
        wrapper: next,
        secret: { kind: 'recovery-key', recoveryKey: ownerVault.recoveryKey },
      }),
    ).not.toThrow();
  });

  // What the desktop app remembers: the vault key, which outlives passphrase changes.
  it('unlocks with the vault key alone, after a passphrase change too', () => {
    const remembered = unlockVault({
      wrapper: ownerVault.wrapper,
      secret: { kind: 'passphrase', passphrase: MARKERS.ownerPassphrase },
    }).vaultKey;
    const next = changePassphrase({
      vault: ownerVault.vault,
      wrapper: ownerVault.wrapper,
      passphrase: 'another fresh passphrase',
      kdf: FAST_KDF,
    });
    for (const wrapper of [ownerVault.wrapper, next]) {
      const unlocked = unlockVault({
        wrapper,
        secret: { kind: 'vault-key', vaultKey: remembered },
      });
      expect(unlocked.identity.signSecretKey).toEqual(owner.identity.signSecretKey);
    }
  });

  it('still unlocks with a passphrase that is not well-formed', () => {
    const lone = 'cut off \ud83d';
    const identity = generateIdentity({ id: IdentityId.parse('fresh'), kind: 'human' });
    const accountId = AccountId.parse('fresh-account');
    // Encoded, the lone surrogate becomes U+FFFD, as it did for wrappers made before.
    const { wrapper } = createVault({
      accountId,
      identity,
      passphrase: 'cut off \ufffd',
      kdf: FAST_KDF,
    });
    expect(
      unlockVault({ wrapper, secret: { kind: 'passphrase', passphrase: lone } }).identity.public,
    ).toEqual(identity.public);
  });
});

describe('format 2 vaults (section 4.6)', () => {
  const accountId = AccountId.parse('rotated-account');
  const id = IdentityId.parse('rotated-person');
  const keys = [1, 2, 3].map((keyVersion) => generateIdentity({ kind: 'human', id, keyVersion }));
  const [first, second, third] = keys as [PrivateIdentity, PrivateIdentity, PrivateIdentity];
  const passphrase = 'rotated passphrase';
  const made = createRotatedVault({
    accountId,
    identity: third,
    retired: [first, second],
    passphrase,
    kdf: FAST_KDF,
  });
  const both = [1, 2] as const;
  const code = (code: string) => expect.objectContaining({ code });

  it('opens with the passphrase and the recovery key, earlier keys included, where asked', () => {
    for (const secret of [
      { kind: 'passphrase', passphrase },
      { kind: 'recovery-key', recoveryKey: made.recoveryKey },
    ] as const) {
      const vault = unlockVault({ wrapper: made.wrapper, secret, formats: both });
      expect(vault.identity.public).toEqual(third.public);
      expect(vault.identity.signSecretKey).toEqual(third.signSecretKey);
      expect(vault.retired.map((key) => key.public)).toEqual([first.public, second.public]);
      expect(vault.retired[0]?.boxSecretKey).toEqual(first.boxSecretKey);
    }
    expect(made.wrapper.format).toBe(2);
    expect(made.vault.retired).toHaveLength(2);
  });

  // This version can't open what earlier keys hold yet, so it asks to update.
  it('opens format 2 by default, and asks to update for a later one before any secret is tried', () => {
    expect(UNLOCKED_FORMATS).toEqual([1, 2]);
    expect(
      unlockVault({ wrapper: made.wrapper, secret: { kind: 'passphrase', passphrase } }).retired,
    ).toHaveLength(2);
    expect(() =>
      unlockVault({
        wrapper: made.wrapper,
        secret: { kind: 'passphrase', passphrase },
        formats: [1],
      }),
    ).toThrow(code('unsupported-format'));
    expect(() =>
      unlockVault({
        wrapper: { format: 3, accountId, anything: true },
        secret: { kind: 'passphrase', passphrase: 'wrong' },
      }),
    ).toThrow(code('unsupported-format'));
    expect(() =>
      changePassphrase({
        vault: made.vault,
        wrapper: { format: 3, accountId },
        passphrase: 'new passphrase',
        kdf: FAST_KDF,
      }),
    ).toThrow(code('unsupported-format'));
    expect(ServedVaultWrapper.parse({ format: 3, accountId })).toEqual({ format: 3, accountId });
  });

  it('keeps format 2 through a passphrase change', () => {
    const changed = changePassphrase({
      vault: made.vault,
      wrapper: made.wrapper,
      passphrase: 'a new passphrase for it',
      kdf: FAST_KDF,
    });
    expect(changed).toMatchObject({ format: 2, keyring: made.wrapper.keyring });
    const opened = unlockVault({
      wrapper: changed,
      secret: { kind: 'passphrase', passphrase: 'a new passphrase for it' },
      formats: both,
    });
    expect(opened.retired.map((key) => key.public)).toEqual(
      made.vault.retired.map((key) => key.public),
    );
  });

  it('never opens as the other format', () => {
    const vaultKey = made.vault.vaultKey;
    const secret = { kind: 'vault-key', vaultKey } as const;
    expect(() =>
      unlockVault({ wrapper: { ...made.wrapper, format: 1 }, secret, formats: both }),
    ).toThrow(code('decrypt-failed'));
    const v1 = createVault({ accountId, identity: first, passphrase, kdf: FAST_KDF });
    expect(() =>
      unlockVault({
        wrapper: { ...v1.wrapper, format: 2 },
        secret: { kind: 'vault-key', vaultKey: v1.vault.vaultKey },
        formats: both,
      }),
    ).toThrow(code('decrypt-failed'));
    expect(v1.vault.retired).toEqual([]);
  });

  // A keyring sealed under the vault key as given, to test its rules.
  const sealedKeyring = (plaintext: string) => ({
    ...made.wrapper,
    keyring: aeadEncrypt({
      key: made.vault.vaultKey,
      plaintext: utf8(plaintext),
      ad: canonical('vault-keyring/v2', [accountId]),
    }),
  });
  const open = (plaintext: string) =>
    unlockVault({
      wrapper: sealedKeyring(plaintext),
      secret: { kind: 'vault-key', vaultKey: made.vault.vaultKey },
      formats: both,
    });
  const exported = (key: PrivateIdentity) => ({
    public: key.public,
    boxSecretKey: toBase64(key.boxSecretKey),
    signSecretKey: toBase64(key.signSecretKey),
  });
  const keyring = (changes: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: 2,
      ...exported(third),
      retired: [exported(first), exported(second)],
      ...changes,
    });

  it('keeps the rules of the keyring', () => {
    expect(open(keyring()).retired).toHaveLength(2);
    const refused = {
      missing: { retired: [exported(second)] },
      'out of order': { retired: [exported(second), exported(first)] },
      'another person': {
        retired: [
          exported(
            generateIdentity({ kind: 'human', id: IdentityId.parse('else'), keyVersion: 1 }),
          ),
          exported(second),
        ],
      },
      'an agent': {
        retired: [
          { ...exported(first), public: { ...first.public, kind: 'agent' } },
          exported(second),
        ],
      },
      'secret keys of another key': {
        retired: [
          { ...exported(first), boxSecretKey: toBase64(second.boxSecretKey) },
          exported(second),
        ],
      },
      'a short secret key': {
        retired: [
          { ...exported(first), signSecretKey: toBase64(new Uint8Array(3)) },
          exported(second),
        ],
      },
      // libsodium would sign with the public key this one ends with.
      'a signing key ending in another public key': {
        retired: [
          {
            ...exported(first),
            signSecretKey: toBase64(
              Uint8Array.of(
                ...first.signSecretKey.subarray(0, 32),
                ...second.signSecretKey.subarray(32),
              ),
            ),
          },
          exported(second),
        ],
      },
      'another format': { format: 1 },
      'an unknown property': { reason: 'leak' },
      'an unknown property in a key': {
        retired: [{ ...exported(first), note: 1 }, exported(second)],
      },
    };
    for (const [why, changes] of Object.entries(refused)) {
      expect(() => open(keyring(changes)), why).toThrow(code('malformed'));
    }
    // Section 3.3, rules 6 and 7.
    expect(() => open(keyring().replace('"format":2', '"format":2.0'))).toThrow(code('malformed'));
    expect(() => open(keyring().replace('"keyVersion":1,', '"keyVersion":1e0,'))).toThrow(
      code('malformed'),
    );
    expect(() => open(keyring().replace('{"format":2,', '{"format":2,"format":2,'))).toThrow(
      code('malformed'),
    );
  });

  // Before, the server's answer failed to parse, and the app said to try again.
  it('is read from the server, and a later format asks to update rather than to try again', async () => {
    for (const wrapper of [{ format: 3, accountId, later: {} }]) {
      const api = createApiClient({
        fetch: async () =>
          new Response(JSON.stringify({ wrapper, version: 2 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      });
      await expect(
        openVault({ api, crypto: inlineVaultCrypto, secret: { kind: 'passphrase', passphrase } }),
      ).rejects.toThrow(code('unsupported-format'));
    }
  });

  // Kept, a later format would only ask to update offline, in place of the wrapper that opens.
  it('is kept to unlock offline, and a later format isn’t', async () => {
    const store = memoryKeptStore();
    const v1 = createVault({ accountId, identity: first, passphrase, kdf: FAST_KDF });
    await keepWrapper(store, { wrapper: v1.wrapper, version: 1 });
    await keepWrapper(store, { wrapper: made.wrapper, version: 2 });
    expect(await keptUnlock(store).vault()).toMatchObject({ wrapper: made.wrapper, version: 2 });
    await keepWrapper(store, { wrapper: { format: 3, accountId }, version: 3 });
    expect(await keptUnlock(store).vault()).toMatchObject({ wrapper: made.wrapper, version: 2 });
  });

  it('is never made with keys that break those rules', () => {
    for (const retired of [[second], [second, first], [first, second, second]]) {
      expect(() =>
        createRotatedVault({ accountId, identity: third, retired, passphrase, kdf: FAST_KDF }),
      ).toThrow(code('malformed'));
    }
  });
});

describe('the wrapper kept to unlock offline, with a slow answer (#1886)', () => {
  const accountId = newId(AccountId);
  const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
  const made = createVault({ accountId, identity, passphrase: 'the first', kdf: FAST_KDF });
  const changedTo = (passphrase: string, from: ServedVaultWrapper = made.wrapper) =>
    changePassphrase({ vault: made.vault, wrapper: from, passphrase, kdf: FAST_KDF });
  const first = { wrapper: made.wrapper as ServedVaultWrapper, version: 1 };
  const second = { wrapper: changedTo('the second') as ServedVaultWrapper, version: 2 };

  /** A device keeping `kept`, and a server that answers with `served`, once told to. */
  async function device(kept: typeof first | null, served: typeof first) {
    const store = memoryKeptStore();
    if (kept) await keepWrapper(store, kept);
    let answer = () => {};
    const asked = Promise.withResolvers<void>();
    const api = {
      call: async () => {
        asked.resolve();
        await new Promise<void>((resolve) => (answer = resolve));
        return served;
      },
    } as unknown as ApiClient;
    /** Which passphrase opens the vault offline. */
    const opensWith = async () => {
      const now = await keptUnlock(store).vault();
      return ['the first', 'the second', 'the third'].filter((passphrase) => {
        try {
          unlockVault({ wrapper: now?.wrapper, secret: { kind: 'passphrase', passphrase } });
          return true;
        } catch {
          return false;
        }
      });
    };
    /** Ask, do `meanwhile` before the answer comes, and keep the answer. */
    const ask = async (meanwhile: () => Promise<void> = async () => {}) => {
      const answered = vaultWrapper(api, store, { keep: false });
      await asked.promise;
      await meanwhile();
      answer();
      await keepWrapper(store, await answered);
    };
    return { store, ask, opensWith };
  }

  it.each([
    ['', first],
    [' where none was kept', null],
  ])('stays the one from a passphrase change since it was asked%s', async (_, kept) => {
    const { store, ask, opensWith } = await device(kept, first);
    await ask(() => keepWrapper(store, second));
    expect(await opensWith()).toEqual(['the second']);
  });

  it('is a restored server’s, though its version is lower', async () => {
    const { ask, opensWith } = await device(second, first);
    await ask();
    expect(await opensWith()).toEqual(['the first']);
  });

  it('is a restored server’s, though another tab kept the one before it again meanwhile', async () => {
    const { store, ask, opensWith } = await device(second, first);
    await ask(async () => {
      await keepWrapper(store, second);
    });
    expect(await opensWith()).toEqual(['the first']);
  });

  it('stays the one from a passphrase change on a restored server, at the version kept before it', async () => {
    const { store, ask, opensWith } = await device(second, first);
    const third = { wrapper: changedTo('the third') as ServedVaultWrapper, version: 2 };
    await ask(() => keepWrapper(store, third));
    expect(await opensWith()).toEqual(['the third']);
  });

  it('is a restored server’s, though the one kept couldn’t be read as it was asked', async () => {
    const { store, ask, opensWith } = await device(second, first);
    const read = store.unlock.read.bind(store.unlock);
    store.unlock.read = async () => {
      store.unlock.read = read;
      throw new Error('I/O error');
    };
    await ask();
    expect(await opensWith()).toEqual(['the first']);
  });

  it('is the newer one served, whatever was kept meanwhile', async () => {
    const { store, ask, opensWith } = await device(null, second);
    await ask(() => keepWrapper(store, first));
    expect(await opensWith()).toEqual(['the second']);
  });

  it('stays the one from a later change than one whose own answer is slow', async () => {
    const store = memoryKeptStore();
    await keepWrapper(store, first);
    let stored = first;
    const api = {
      call: async (route: { method: string }, input?: { body: { wrapper: VaultWrapper } }) => {
        if (route.method === 'GET') return stored;
        stored = { wrapper: input!.body.wrapper, version: stored.version + 1 };
        const answer = { version: stored.version };
        // Another tab changes it again, and keeps that, before this answer comes.
        await keepWrapper(store, { wrapper: changedTo('the third', stored.wrapper), version: 3 });
        return answer;
      },
    } as unknown as ApiClient;
    const changed = await changeVaultPassphrase({
      api,
      crypto: inlineVaultCrypto,
      vault: made.vault,
      passphrase: 'the second',
      kdf: FAST_KDF,
      keptNow: () => keptUnlock(store).vault(),
    });
    expect(changed.version).toBe(2);
    await keepWrapper(store, changed);
    expect((await keptUnlock(store).vault())?.version).toBe(3);
  });
});

describe('changing the passphrase', () => {
  it('wraps the vault key as it was when asked, though a lock zeroes it meanwhile', async () => {
    const accountId = newId(AccountId);
    const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
    const made = createVault({
      accountId,
      identity,
      passphrase: 'the first passphrase',
      kdf: FAST_KDF,
    });
    let stored = { wrapper: made.wrapper as VaultWrapper, version: 1 };
    const api = {
      call: async (route: { method: string }, input?: { body?: { wrapper: VaultWrapper } }) => {
        if (route.method === 'GET') return stored;
        stored = { wrapper: input!.body!.wrapper, version: stored.version + 1 };
        return { version: stored.version };
      },
    } as unknown as ApiClient;
    // A worker that starts slowly: the vault locks before it reads its input.
    const slow: VaultCrypto = {
      ...inlineVaultCrypto,
      changePassphrase: async (input) => {
        made.vault.vaultKey.fill(0);
        await Promise.resolve();
        return inlineVaultCrypto.changePassphrase(input);
      },
    };
    await changeVaultPassphrase({
      api,
      crypto: slow,
      vault: made.vault,
      passphrase: 'the second passphrase',
      kdf: FAST_KDF,
    });
    const opened = unlockVault({
      wrapper: stored.wrapper,
      secret: { kind: 'passphrase', passphrase: 'the second passphrase' },
    });
    expect(opened.identity.public).toEqual(identity.public);
  });

  // Android's HTTP client sends a request again when its connection dropped
  // before any answer, and a proxy may too: the second is refused, as the
  // first moved the version (#1774).
  describe('refused as the vault moved', () => {
    const accountId = newId(AccountId);
    const identity = generateIdentity({ id: newId(IdentityId), kind: 'human' });
    const made = createVault({ accountId, identity, passphrase: 'the first one', kdf: FAST_KDF });
    type Stored = { wrapper: ServedVaultWrapper; version: number };
    const stale = () => new ApiError(409, 'stale-vault-version', 'Stale vault version');
    const elsewhere = (from: VaultWrapper) =>
      changePassphrase({
        vault: made.vault,
        wrapper: from,
        passphrase: 'one from another device',
        kdf: FAST_KDF,
      });

    /** A server whose answer to the change is a refusal, with `after` its vault by then. */
    const changing = (after: (sent: VaultWrapper) => Stored | ApiError) => {
      let stored: Stored | ApiError = { wrapper: made.wrapper, version: 1 };
      let sent: VaultWrapper | undefined;
      const api = {
        call: async (route: { method: string }, input?: { body?: { wrapper: VaultWrapper } }) => {
          if (route.method === 'GET') {
            if (stored instanceof ApiError) throw stored;
            return stored;
          }
          sent = input!.body!.wrapper;
          stored = after(sent);
          throw stale();
        },
      } as unknown as ApiClient;
      const change = changeVaultPassphrase({
        api,
        crypto: inlineVaultCrypto,
        vault: made.vault,
        passphrase: 'the second one',
        kdf: FAST_KDF,
      });
      return { change, sent: () => sent! };
    };

    it('is changed when the vault holds the very wrapper sent', async () => {
      // Its keys in another order, as the database gives them back.
      const { change, sent } = changing((wrapper) => ({
        wrapper: Object.fromEntries(Object.entries(wrapper).toReversed()) as VaultWrapper,
        version: 2,
      }));
      expect(await change).toEqual({ wrapper: sent(), version: 2 });
    });

    it('didn’t change when the vault holds another wrapper', async () => {
      const changes: ((sent: VaultWrapper) => Stored)[] = [
        // Another device's passphrase, in place of this one or over it.
        () => ({ wrapper: elsewhere(made.wrapper), version: 2 }),
        (sent) => ({ wrapper: elsewhere(sent), version: 3 }),
        // Keys replaced with a newer app.
        () => ({ wrapper: { format: 3 }, version: 2 }),
      ];
      for (const after of changes)
        await expect(changing(after).change).rejects.toMatchObject({ code: 'stale-vault-version' });
    });

    it('can’t be told when the vault can’t be read, whatever the reason', async () => {
      for (const failure of [
        new ApiError(0, 'network', 'No answer'),
        new ApiError(500, 'internal', 'Failed'),
        new ApiError(429, 'rate-limited', 'Later'),
        // Signed out since: by whom, and whether this change came first, isn't known.
        new ApiError(401, 'unauthenticated', 'Signed out'),
      ]) {
        const error = await changing(() => failure).change.catch((caught: unknown) => caught);
        expect(outcomeUnknown(error)).toBe(true);
      }
    });
  });
});
