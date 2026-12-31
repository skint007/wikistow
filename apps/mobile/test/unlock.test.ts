import {
  confirmSession,
  createVault,
  generateIdentity,
  inlineVaultCrypto,
  keepWrapper,
  keptUnlock,
  replaceKeysOperations,
  sameKeys,
  unlocks,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { ApiError, type ApiClient } from '@wikistow/client/api';
import { AccountId, IdentityId, vaultRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { memoryFolders, phoneKept } from '../src/kept.ts';
import type { SecretText } from '../src/session.ts';
import {
  checkKept,
  forget,
  keepRotated,
  keepSentRotation,
  keptKeysNews,
  keyChanges,
  lock,
  open,
  openRemembered,
  remember,
  rememberedFor,
  servedVault,
  type GuardedText,
  type KeptForUnlock,
  type KeyStores,
  type Marker,
  type VaultLibrary,
  Overtaken,
} from '../src/unlock.ts';

// Argon2id at libsodium's least cost, as `@wikistow/client/testing` has it
// (which brings Node's types, which this package's code goes without).
const FAST_KDF = { opsLimit: 1, memLimit: 8192 };

const SESSION = { server: 'https://wiki.example.com', cookie: 'wikistow.session_token=abc.def' };
const ACCOUNT = AccountId.parse('5b1d6f1e-8c1f-4a39-9a1e-2f6a5c3d7e01');
const PASSPHRASE = 'correct horse battery staple';
const identity = generateIdentity({ kind: 'human', id: IdentityId.parse('person') });
const { wrapper } = createVault({
  accountId: ACCOUNT,
  identity,
  passphrase: PASSPHRASE,
  kdf: FAST_KDF,
});

/** A server that serves `wrapper` at `version`, or answers as `answer` says. */
function server(
  answer: () => Response | Promise<Response> = () => Response.json({ wrapper, version: 3 }),
) {
  const asked: Request[] = [];
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    asked.push(request);
    if (new URL(request.url).pathname !== vaultRoutes.getVault.path) return Response.json({});
    // As a real `fetch`: giving up rejects, however long the answer takes.
    return new Promise<Response>((resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason));
      Promise.resolve(answer()).then(resolve, reject);
    });
  };
  return { send, asked };
}

const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** The client library with the session's start stood in for: it's the server's business. */
function library(
  start: (api: ApiClient, vault: UnlockedVault) => Promise<unknown> = async () => ({}),
) {
  const opened: UnlockedVault[] = [];
  const closed: unknown[] = [];
  const lib: VaultLibrary = {
    crypto: inlineVaultCrypto,
    unlocks,
    async openSession(api, vault) {
      opened.push(vault);
      return (await start(api, vault)) as ClientContext;
    },
    closeSession: (ctx) => void closed.push(ctx),
  };
  return { lib, opened, closed };
}

/** A store for one text, which can be made to fail. */
function store(text: string | null = null) {
  const held = {
    text,
    reads: 0,
    failRead: null as Error | null,
    failWrite: null as Error | null,
    failClear: null as Error | null,
    async read() {
      held.reads += 1;
      if (held.failRead) throw held.failRead;
      return held.text;
    },
    async write(next: string) {
      if (held.failWrite) throw held.failWrite;
      held.text = next;
    },
    async clear() {
      if (held.failClear) throw held.failClear;
      held.text = null;
    },
  };
  return held satisfies SecretText & GuardedText;
}

function stores() {
  const marker = store();
  const key = store();
  return { marker, key, stores: { marker, key } satisfies KeyStores };
}

const passphrase = (text = PASSPHRASE) => ({ kind: 'passphrase', passphrase: text }) as const;

describe('opening the vault', () => {
  it('opens with the passphrase, at the version the server serves', async () => {
    const { lib, opened } = library();
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib });
    expect(result.ok && result.unlocked.version).toBe(3);
    expect(result.ok && result.unlocked.vault.identity.public).toEqual(identity.public);
    expect(opened).toHaveLength(1);
  });

  it('asks the session’s server, as the session', async () => {
    const { send, asked } = server();
    await open(SESSION, passphrase(), { send, library: library().lib });
    expect(asked[0]?.url).toBe(`${SESSION.server}/api/vault`);
    expect(asked[0]?.headers.get('cookie')).toBe(SESSION.cookie);
    expect(asked[0]?.headers.get('origin')).toBe(SESSION.server);
  });

  it('says so when the passphrase is wrong, and starts no session', async () => {
    const { lib, opened } = library();
    const result = await open(SESSION, passphrase('not it at all'), {
      send: server().send,
      library: lib,
    });
    expect(result).toEqual({ ok: false, problem: 'wrongPassphrase' });
    expect(opened).toHaveLength(0);
  });

  it('tells each refusal apart', async () => {
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => refusal(404, 'vault-missing'), 'noVault'],
      [() => refusal(401, 'unauthenticated'), 'signedOut'],
      [() => Response.json({ wrapper: { ...wrapper, format: 9 }, version: 3 }), 'newerFormat'],
      [() => Promise.reject(new TypeError('Network request failed')), 'unreachable'],
      [() => new Response('<html>Bad gateway</html>', { status: 502 }), 'unreachable'],
      // A proxy's own 401 is no word on the session.
      [() => new Response('<html>Authorization required</html>', { status: 401 }), 'failed'],
    ];
    for (const [answer, problem] of cases) {
      const { lib, opened } = library();
      const result = await open(SESSION, passphrase(), { send: server(answer).send, library: lib });
      expect(result, problem).toEqual({ ok: false, problem });
      expect(opened).toHaveLength(0);
    }
  });

  it('never takes a session that fails to start for a wrong passphrase', async () => {
    // As a contacts record that doesn't open: the passphrase was right.
    const refused = Object.assign(new Error('contacts record'), { code: 'decrypt-failed' });
    const { lib } = library(async () => {
      throw refused;
    });
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib });
    expect(result).toEqual({ ok: false, problem: 'failed' });
  });

  it('gives up on a server that stops halfway through its answer', async () => {
    const stalled = server(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"wrapper":'));
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    // As a real `fetch`: giving up errors the body being read.
    const send: typeof fetch = async (input, init) => {
      const answer = await stalled.send(input, init);
      const reader = answer.body!.getReader();
      const body = new ReadableStream({
        async pull(controller) {
          const read = reader.read();
          const stop = new Promise<never>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
          );
          const { done, value } = await Promise.race([read, stop]);
          if (done) controller.close();
          else controller.enqueue(value);
        },
      });
      return new Response(body, { headers: answer.headers });
    };
    const { lib, opened } = library();
    const result = await open(SESSION, passphrase(), { send, library: lib, waitMs: 50 });
    expect(result).toEqual({ ok: false, problem: 'unreachable' });
    expect(opened).toHaveLength(0);
  });

  it('zeroes the keys when the session doesn’t start', async () => {
    const { lib, opened } = library(async () => {
      throw new Error('contacts record refused');
    });
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib });
    expect(result).toEqual({ ok: false, problem: 'failed' });
    const [vault] = opened;
    expect(vault?.vaultKey.every((byte) => byte === 0)).toBe(true);
    expect(vault?.identity.boxSecretKey.every((byte) => byte === 0)).toBe(true);
    expect(vault?.identity.signSecretKey.every((byte) => byte === 0)).toBe(true);
  });

  it('gives up on a server that says nothing, and the open session’s reads wait for each part', async () => {
    const silent = server(() => new Promise<Response>(() => {}));
    const stopped = await servedVault(SESSION, {
      send: silent.send,
      library: library().lib,
      waitMs: 50,
    });
    expect(stopped).toEqual({ ok: false, problem: 'unreachable' });

    // Slow only after the vault opened: the session's own reads wait.
    let slow = false;
    let sessionApi: ApiClient | null = null;
    const { lib } = library(async (api) => {
      sessionApi = api;
      return {};
    });
    let silentNow = false;
    const { send } = server(async () => {
      if (silentNow) return new Promise<Response>(() => {});
      if (slow) await new Promise((done) => setTimeout(done, 150));
      return Response.json({ wrapper, version: 3 });
    });
    const result = await open(SESSION, passphrase(), {
      send,
      library: lib,
      waitMs: 50,
      sessionWaitMs: 300,
    });
    expect(result.ok).toBe(true);
    // Past the unlock's own deadline, each read has a wait of its own.
    slow = true;
    await expect(sessionApi!.call(vaultRoutes.getVault)).resolves.toMatchObject({ version: 3 });
    await expect(sessionApi!.call(vaultRoutes.getVault)).resolves.toMatchObject({ version: 3 });
    silentNow = true;
    const started = Date.now();
    await expect(sessionApi!.call(vaultRoutes.getVault)).rejects.toMatchObject({ code: 'network' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
  });
});

describe('locking', () => {
  it('gives up the session’s running request, and every one after, without sending them', async () => {
    let sessionApi: ApiClient | null = null;
    const { lib, closed } = library(async (api) => {
      sessionApi = api;
      return {};
    });
    let hang = false;
    const { send, asked } = server(() =>
      hang ? new Promise<Response>(() => {}) : Response.json({ wrapper, version: 3 }),
    );
    const result = await open(SESSION, passphrase(), { send, library: lib });
    if (!result.ok) throw new Error(result.problem);
    hang = true;
    const running = sessionApi!.call(vaultRoutes.getVault);
    await new Promise((done) => setTimeout(done, 20));
    const before = asked.length;
    lock(result.unlocked, lib);
    await expect(running).rejects.toMatchObject({ code: 'network' });
    await expect(sessionApi!.call(vaultRoutes.getVault)).rejects.toMatchObject({ code: 'network' });
    expect(asked).toHaveLength(before);
    expect(closed).toHaveLength(1);
  });
});

/** An open vault, to remember. */
async function unlocked() {
  const result = await open(SESSION, passphrase(), { send: server().send, library: library().lib });
  if (!result.ok) throw new Error(result.problem);
  return result.unlocked;
}

describe('the remembered key', () => {
  it('isn’t kept by a write still waiting for the finger when it is forgotten meanwhile', async () => {
    const { marker, key, stores: kept } = stores();
    // The fingerprint prompt, open until the person touches the sensor.
    let touch!: () => void;
    const touched = new Promise<void>((done) => (touch = done));
    const write = key.write.bind(key);
    key.write = async (text: string) => {
      await touched;
      await write(text);
    };
    const opened = await unlocked();
    const keeping = remember(kept, SESSION, opened);
    // Signed out meanwhile, as when the server ends the session: that
    // doesn't wait for the prompt.
    await forget(kept);
    touch();
    await expect(keeping).rejects.toBeInstanceOf(Overtaken);
    expect(key.text).toBeNull();
    expect(marker.text).toBeNull();
  });

  it('isn’t kept by an unlock begun before a key was forgotten', async () => {
    const { marker, key, stores: kept } = stores();
    const since = keyChanges(kept);
    await forget(kept);
    await expect(remember(kept, SESSION, await unlocked(), since)).rejects.toBeInstanceOf(
      Overtaken,
    );
    expect(key.text).toBeNull();
    expect(marker.text).toBeNull();
  });

  it('leaves a key kept since alone when an older unlock comes to keep its own', async () => {
    const { marker, key, stores: kept } = stores();
    const since = keyChanges(kept);
    const newer = { ...(await unlocked()), version: 4 };
    await remember(kept, SESSION, newer);
    const [markerThen, keyThen] = [marker.text, key.text];
    await expect(remember(kept, SESSION, await unlocked(), since)).rejects.toBeInstanceOf(
      Overtaken,
    );
    expect(marker.text).toBe(markerThen);
    expect(key.text).toBe(keyThen);
    expect(JSON.parse(marker.text!)).toMatchObject({ version: 4 });
  });

  it('is left be, and not read, by an older attempt that ends after another key was kept', async () => {
    const { marker, key, stores: kept } = stores();
    const first = await unlocked();
    await remember(kept, SESSION, first);
    const found = await rememberedFor(kept, SESSION, first.vault.accountId);
    // The old attempt's question to the server, answered late.
    let answer!: (response: Response) => void;
    const late = new Promise<Response>((done) => (answer = done));
    const attempt = openRemembered(SESSION, found!, kept, {
      send: server(() => late).send,
      library: library().lib,
    });
    // Another key kept meanwhile, as after signing in again.
    await remember(kept, SESSION, { ...(await unlocked()), version: 4 });
    const [markerThen, keyThen, readsThen] = [marker.text, key.text, key.reads];
    answer(Response.json({ wrapper, version: 3 }));
    await expect(attempt).resolves.toEqual({ ok: false, problem: 'notChecked' });
    // Nobody was asked for a finger for the other key, and it stays.
    expect(key.reads).toBe(readsThen);
    expect(marker.text).toBe(markerThen);
    expect(key.text).toBe(keyThen);
  });

  it('is left be by an older attempt that ends after another key was kept, with no vault', async () => {
    const { marker, key, stores: kept } = stores();
    const first = await unlocked();
    await remember(kept, SESSION, first);
    const found = await rememberedFor(kept, SESSION, first.vault.accountId);
    let answer!: (response: Response) => void;
    const late = new Promise<Response>((done) => (answer = done));
    const attempt = openRemembered(SESSION, found!, kept, {
      send: server(() => late).send,
      library: library().lib,
    });
    await remember(kept, SESSION, { ...(await unlocked()), version: 4 });
    const [markerThen, keyThen] = [marker.text, key.text];
    answer(refusal(404, 'vault-missing'));
    await expect(attempt).resolves.toEqual({ ok: false, problem: 'noVault' });
    expect(marker.text).toBe(markerThen);
    expect(key.text).toBe(keyThen);
  });

  it('is kept behind the check, and the marker says for which server, account and version', async () => {
    const kept = stores();
    await remember(kept.stores, SESSION, await unlocked());
    const marker = await rememberedFor(kept.stores, SESSION, ACCOUNT);
    expect(marker).toEqual({ server: SESSION.server, accountId: ACCOUNT, version: 3 });
    // The marker holds no key.
    expect(kept.marker.text).not.toContain('key');
    expect(JSON.parse(kept.key.text!)).toMatchObject({ ...marker, key: expect.any(String) });
  });

  it('is nobody’s on another server or account', async () => {
    const kept = stores();
    await remember(kept.stores, SESSION, await unlocked());
    expect(
      await rememberedFor(
        kept.stores,
        { ...SESSION, server: 'https://other.example.com' },
        ACCOUNT,
      ),
    ).toBeNull();
    expect(await rememberedFor(kept.stores, SESSION, 'another-account')).toBeNull();
    for (const text of ['not json', '{}', '""']) {
      kept.marker.text = text;
      expect(await rememberedFor(kept.stores, SESSION, ACCOUNT)).toBeNull();
    }
  });

  it('writes the marker only once the key is kept', async () => {
    const kept = stores();
    const write = kept.key.write.bind(kept.key);
    // The key's write waits, as the phone's does while it asks for a finger.
    let finish: () => void = () => {};
    const asked = new Promise<void>((done) => (finish = done));
    kept.key.write = async (text) => {
      await asked;
      await write(text);
    };
    const remembering = remember(kept.stores, SESSION, await unlocked());
    await new Promise((done) => setTimeout(done, 20));
    expect(kept.marker.text).toBeNull();
    finish();
    await remembering;
    expect(kept.marker.text).not.toBeNull();
  });

  it('leaves nothing behind when it can’t be kept', async () => {
    for (const fails of ['key', 'marker'] as const) {
      const kept = stores();
      kept[fails].failWrite = new Error('no room');
      await expect(remember(kept.stores, SESSION, await unlocked())).rejects.toThrow('no room');
      expect(kept.marker.text).toBeNull();
      expect(kept.key.text).toBeNull();
    }
  });

  it('is forgotten whole', async () => {
    const kept = stores();
    await remember(kept.stores, SESSION, await unlocked());
    await forget(kept.stores);
    expect(kept.marker.text).toBeNull();
    expect(kept.key.text).toBeNull();
  });

  it('is forgotten by writing over the marker when the store won’t remove it', async () => {
    const kept = stores();
    await remember(kept.stores, SESSION, await unlocked());
    kept.marker.failClear = new Error('not removed');
    await forget(kept.stores);
    expect(await rememberedFor(kept.stores, SESSION, ACCOUNT)).toBeNull();
    expect(kept.key.text).toBeNull();
  });

  it('says so when the marker can be neither removed nor written over', async () => {
    const kept = stores();
    await remember(kept.stores, SESSION, await unlocked());
    kept.marker.failClear = new Error('not removed');
    kept.marker.failWrite = new Error('no room');
    await expect(forget(kept.stores)).rejects.toThrow('not removed');
    // The key goes anyway, as far as the store lets it.
    expect(kept.key.text).toBeNull();
  });
});

describe('opening with the remembered key', () => {
  async function remembered() {
    const kept = stores();
    await remember(kept.stores, SESSION, await unlocked());
    const marker = (await rememberedFor(kept.stores, SESSION, ACCOUNT)) as Marker;
    return { ...kept, found: marker };
  }

  it('opens the vault with no passphrase', async () => {
    const kept = await remembered();
    const { lib, opened } = library();
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: server().send,
      library: lib,
    });
    expect(result.ok && result.unlocked.vault.identity.public).toEqual(identity.public);
    expect(opened).toHaveLength(1);
    expect(kept.key.reads).toBe(1);
  });

  it('forgets it, before asking for a face or finger, once the passphrase changed elsewhere', async () => {
    const kept = await remembered();
    const moved = server(() => Response.json({ wrapper, version: 4 }));
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: moved.send,
      library: library().lib,
    });
    expect(result).toEqual({ ok: false, problem: 'forgotten' });
    expect(kept.key.reads).toBe(0);
    expect(kept.marker.text).toBeNull();
    expect(kept.key.text).toBeNull();
  });

  it('keeps it when the person cancels the check', async () => {
    const kept = await remembered();
    kept.key.failRead = new Error('User canceled the authentication');
    const { lib, opened } = library();
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: server().send,
      library: lib,
    });
    expect(result).toEqual({ ok: false, problem: 'notChecked' });
    expect(opened).toHaveLength(0);
    expect(kept.marker.text).not.toBeNull();
    expect(kept.key.text).not.toBeNull();
  });

  it('forgets it when the system dropped the key, as after a finger was added', async () => {
    const kept = await remembered();
    kept.key.text = null;
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: server().send,
      library: library().lib,
    });
    expect(result).toEqual({ ok: false, problem: 'forgotten' });
    expect(kept.marker.text).toBeNull();
  });

  it('forgets a key that doesn’t open the vault, or is for something else', async () => {
    const wrong = await remembered();
    const kept = JSON.parse(wrong.key.text!);
    const changes = [
      { ...kept, key: btoa('x'.repeat(32)) },
      { ...kept, key: '%' },
      { ...kept, key: btoa('short') },
      { ...kept, accountId: 'another-account' },
      { ...kept, server: 'https://other.example.com' },
      { ...kept, version: 2 },
      { nothing: 'here' },
    ];
    for (const change of changes) {
      const again = await remembered();
      again.key.text = JSON.stringify(change);
      const { lib, opened } = library();
      const result = await openRemembered(SESSION, again.found, again.stores, {
        send: server().send,
        library: lib,
      });
      expect(result, JSON.stringify(change)).toEqual({ ok: false, problem: 'forgotten' });
      expect(opened).toHaveLength(0);
      expect(again.marker.text).toBeNull();
      expect(again.key.text).toBeNull();
    }
  });

  it('keeps it when the session fails to start after the key opened the vault', async () => {
    const kept = await remembered();
    const refused = Object.assign(new Error('contacts record'), { code: 'decrypt-failed' });
    const { lib } = library(async () => {
      throw refused;
    });
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: server().send,
      library: lib,
    });
    expect(result).toEqual({ ok: false, problem: 'failed' });
    expect(kept.marker.text).not.toBeNull();
    expect(kept.key.text).not.toBeNull();
  });

  it('forgets it when the version moved between the check and the key, whatever the format', async () => {
    const kept = await remembered();
    // The first ask, before the finger, sees the old version; the second a newer vault.
    let asked = 0;
    const moved = server(() =>
      ++asked === 1
        ? Response.json({ wrapper, version: 3 })
        : Response.json({ wrapper: { ...wrapper, format: 9 }, version: 4 }),
    );
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: moved.send,
      library: library().lib,
    });
    expect(result).toEqual({ ok: false, problem: 'forgotten' });
    expect(kept.marker.text).toBeNull();
  });

  it('forgets it when the version moved, even with a newer format to update for', async () => {
    const kept = await remembered();
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: server(() => Response.json({ wrapper: { ...wrapper, format: 9 }, version: 4 })).send,
      library: library().lib,
    });
    expect(result).toEqual({ ok: false, problem: 'newerFormat' });
    expect(kept.key.reads).toBe(0);
    expect(kept.marker.text).toBeNull();
    expect(kept.key.text).toBeNull();
  });

  it('keeps it when the server can’t be reached or serves a newer format', async () => {
    const answers = [
      () => Promise.reject(new TypeError('Network request failed')),
      () => Response.json({ wrapper: { ...wrapper, format: 9 }, version: 3 }),
    ];
    for (const answer of answers) {
      const kept = await remembered();
      const result = await openRemembered(SESSION, kept.found, kept.stores, {
        send: server(answer).send,
        library: library().lib,
      });
      expect(result.ok).toBe(false);
      expect(kept.key.reads).toBe(0);
      expect(kept.marker.text).not.toBeNull();
      expect(kept.key.text).not.toBeNull();
    }
  });

  it('forgets it when the account has no vault any more', async () => {
    const kept = await remembered();
    const result = await openRemembered(SESSION, kept.found, kept.stores, {
      send: server(() => refusal(404, 'vault-missing')).send,
      library: library().lib,
    });
    expect(result).toEqual({ ok: false, problem: 'noVault' });
    expect(kept.marker.text).toBeNull();
  });
});

describe('opening with what the phone kept', () => {
  /** The client library with what keeping adds, its sessions stood in for. */
  function keeping({
    keysCheck = async () => ({ kind: 'same' }) as const,
    judge = replaceKeysOperations.judgeUnlock,
  }: {
    keysCheck?: typeof replaceKeysOperations.checkKeys;
    judge?: typeof replaceKeysOperations.judgeUnlock;
  } = {}) {
    const { lib, opened } = library();
    const started = { online: 0, offline: [] as number[] };
    lib.offline = {
      // As the client library's: it asks the server, so it fails with no answer.
      openSession: async (api, vault, _kept, beforeSealing) => {
        await api.call(vaultRoutes.getVault);
        await beforeSealing?.();
        started.online += 1;
        return (await lib.openSession(api, vault)) as ClientContext;
      },
      openKeptSession: async (_api, vault, _kept, vaultVersion) => {
        started.offline.push(vaultVersion);
        opened.push(vault);
        return { unconfirmed: { vaultVersion } } as unknown as ClientContext;
      },
      keptUnlock,
      keepWrapper,
      judgeUnlock: judge,
      checkKeys: keysCheck,
      sameKeys,
      confirmSession: async () => 'confirmed',
      CryptoError: Error as never,
    };
    const kept: KeptForUnlock = phoneKept(
      memoryFolders(),
      (session) => session.server,
    ).forSession();
    return { lib, opened, started, kept };
  }
  const silent = () => server(() => Promise.reject(new TypeError('Network request failed')));

  it('keeps the wrapper served and the keys it opened to, online', async () => {
    const { lib, kept, started } = keeping();
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    expect(result.ok && result.unlocked.keptAt).toBeNull();
    expect(started.online).toBe(1);
    expect((await keptUnlock(kept.content).vault())?.version).toBe(3);
    expect((await keptUnlock(kept.content).anchor())?.anchor).toEqual(identity.public);
  });

  it('opens against the wrapper kept with no answer, to be confirmed later', async () => {
    const { lib, kept, started } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const result = await open(SESSION, passphrase(), { send: silent().send, library: lib, kept });
    expect(result.ok && result.unlocked.keptAt).toEqual(expect.any(String));
    expect(result.ok && result.unlocked.version).toBe(3);
    expect(result.ok && result.unlocked.ctx.unconfirmed).toEqual({ vaultVersion: 3 });
    expect(started.offline).toEqual([3]);
  });

  it('opens the session from what’s kept when only the session gets no answer', async () => {
    const { lib, kept, started } = keeping();
    const { lib: plain } = library(async () => {
      throw new ApiError(0, 'network', 'No answer');
    });
    lib.openSession = (api, vault) => plain.openSession(api, vault);
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    expect(result.ok && result.unlocked.keptAt).toBeNull();
    expect(started.offline).toEqual([3]);
  });

  it('sends no change until a session opened offline is confirmed', async () => {
    const { lib, kept } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const seen = server();
    let answers = false;
    const send: typeof fetch = (input, init) =>
      answers ? seen.send(input, init) : silent().send(input, init);
    const result = await open(SESSION, passphrase(), { send, library: lib, kept });
    if (!result.ok) throw new Error('not opened');
    answers = true;
    const url = `${SESSION.server}/api/me/contacts`;
    await expect(result.unlocked.fetch(url, { method: 'PUT' })).rejects.toThrow();
    expect(seen.asked).toHaveLength(0);
    await result.unlocked.fetch(url);
    expect(seen.asked).toHaveLength(1);
    delete result.unlocked.ctx.unconfirmed;
    await result.unlocked.fetch(url, { method: 'PUT' });
    expect(seen.asked).toHaveLength(2);
  });

  it('never puts back an older wrapper when a slow answer comes after a passphrase change (#1928)', async () => {
    const { lib, kept } = keeping();
    const changed = createVault({
      accountId: ACCOUNT,
      identity,
      passphrase: 'the passphrase after',
      kdf: FAST_KDF,
    });
    const before = () => Response.json({ wrapper, version: 3 });
    const after = () => Response.json({ wrapper: changed.wrapper, version: 4 });
    await open(SESSION, passphrase(), { send: server(before).send, library: lib, kept });
    // The account is left while the server is slow, opened again, and its passphrase changed.
    let answer = (_: Response) => {};
    const waiting = new Promise<Response>((resolve) => (answer = resolve));
    let heard = () => {};
    const asked = new Promise<void>((resolve) => (heard = resolve));
    let asks = 0;
    const slow = server(() => {
      heard();
      asks += 1;
      // Only the first: the session then asks too.
      return asks === 1 ? waiting : before();
    });
    const first = open(SESSION, passphrase(), { send: slow.send, library: lib, kept });
    await asked;
    await open(SESSION, passphrase('the passphrase after'), {
      send: server(after).send,
      library: lib,
      kept,
    });
    answer(before());
    expect((await first).ok).toBe(true);
    expect((await keptUnlock(kept.content).vault())?.version).toBe(4);
    const offline = { send: silent().send, library: lib, kept };
    expect((await open(SESSION, passphrase('the passphrase after'), offline)).ok).toBe(true);
  });

  it('keeps a lower version from a restored server, with nothing kept since it was asked', async () => {
    const { lib, kept } = keeping();
    const at = (version: number) => server(() => Response.json({ wrapper, version })).send;
    await open(SESSION, passphrase(), { send: at(5), library: lib, kept });
    await open(SESSION, passphrase(), { send: at(2), library: lib, kept });
    expect((await keptUnlock(kept.content).vault())?.version).toBe(2);
  });

  it('opens nothing from what’s kept when only the server’s will do, as for the recovery key', async () => {
    const { lib, kept, started } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const result = await open(SESSION, passphrase(), {
      send: silent().send,
      library: lib,
      kept,
      serverOnly: true,
    });
    expect(result).toEqual({ ok: false, problem: 'unreachable' });
    expect(started.offline).toEqual([]);
    // Only the session gets no answer: nor does it open from what’s kept.
    const { lib: plain } = library(async () => {
      throw new ApiError(0, 'network', 'No answer');
    });
    lib.openSession = (api, vault) => plain.openSession(api, vault);
    const sessionLost = await open(SESSION, passphrase(), {
      send: server().send,
      library: lib,
      kept,
      serverOnly: true,
      offline: true,
    });
    expect(sessionLost.ok).toBe(false);
    expect(started.offline).toEqual([]);
  });

  it('opens from what’s kept at once when the app knows it is offline, asking the server nothing', async () => {
    const { lib, kept, started } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const quiet = server(() => new Promise<Response>(() => {}));
    const result = await open(SESSION, passphrase(), {
      send: quiet.send,
      library: lib,
      kept,
      offline: true,
    });
    expect(result.ok && result.unlocked.keptAt).toEqual(expect.any(String));
    expect(started.offline).toEqual([3]);
    expect(quiet.asked).toHaveLength(0);
  });

  it('says before unlocking that the keys were replaced elsewhere, or put in their place', async () => {
    const newer = {
      ...generateIdentity({ kind: 'human', id: IdentityId.parse('person') }).public,
      keyVersion: 2,
    };
    let answer: 'same' | 'replaced' | 'substituted' = 'same';
    const { lib, kept } = keeping({
      keysCheck: async () =>
        answer === 'replaced' ? { kind: 'replaced', current: newer, own: false } : { kind: answer },
    });
    const tools = { send: server().send, library: lib, kept };
    expect(await checkKept(SESSION, tools)).toBeNull();
    await open(SESSION, passphrase(), tools);
    expect(await checkKept(SESSION, tools)).toBe('same');
    answer = 'substituted';
    expect(await checkKept(SESSION, tools)).toBe('substituted');
    answer = 'replaced';
    expect(await checkKept(SESSION, tools)).toBe('replaced');
    // Noted: with no answer later, it still says so.
    expect(await checkKept(SESSION, { ...tools, send: silent().send })).toBe('replaced');
  });

  it('opens against the wrapper kept when WikiStow fails with a 5xx of its own', async () => {
    const { lib, kept } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const failing = server(() => refusal(500, 'internal'));
    const result = await open(SESSION, passphrase(), { send: failing.send, library: lib, kept });
    expect(result.ok && result.unlocked.keptAt).toEqual(expect.any(String));
  });

  it('says offline what it noted of replaced keys, with no word from the directory', async () => {
    const newer = {
      ...generateIdentity({ kind: 'human', id: IdentityId.parse('person') }).public,
      keyVersion: 2,
    };
    const { lib, kept } = keeping({
      keysCheck: async () => ({ kind: 'replaced', current: newer, own: false }),
    });
    expect(await keptKeysNews({ library: lib, kept })).toBeNull();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    await checkKept(SESSION, { send: server().send, library: lib, kept });
    expect(await keptKeysNews({ library: lib, kept })).toBe('replaced');
  });

  it('opens only the replacement the person approved, not a later one', async () => {
    const person = () => generateIdentity({ kind: 'human', id: IdentityId.parse('person') });
    const second = person();
    const third = person();
    const v2 = { ...second.public, keyVersion: 2 };
    const v3 = { ...third.public, keyVersion: 3 };
    const vault3 = createVault({
      accountId: ACCOUNT,
      identity: { ...third, public: v3 },
      passphrase: PASSPHRASE,
      kdf: FAST_KDF,
    });
    const { lib, kept } = keeping({
      keysCheck: async () => ({ kind: 'replaced', current: v3, own: false }),
      judge: () => 'ok',
    });
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const result = await open(SESSION, passphrase(), {
      send: server(() => Response.json({ wrapper: vault3.wrapper, version: 6 })).send,
      library: lib,
      kept,
      approved: v2,
    });
    expect(result).toEqual({ ok: false, problem: 'keysReplaced' });
  });

  it('tells the connection when the wrapper got no answer and the kept one stood in', async () => {
    const { lib, kept } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    let lost = 0;
    const link = { now: () => 0, lost: () => void (lost += 1), heard: () => true };
    await open(SESSION, passphrase(), { send: silent().send, library: lib, kept, link });
    expect(lost).toBe(1);
  });

  it('keeps the remembered key when a moved vault turns out to hold keys put in place of its own', async () => {
    const { lib, kept } = keeping({ keysCheck: async () => ({ kind: 'substituted' }) });
    const first = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const keys = stores();
    await remember(keys.stores, SESSION, first.ok ? first.unlocked : (null as never));
    const marker = (await rememberedFor(keys.stores, SESSION, ACCOUNT)) as Marker;
    const moved = server(() => Response.json({ wrapper, version: 4 }));
    const result = await openRemembered(SESSION, marker, keys.stores, {
      send: moved.send,
      library: lib,
      kept,
    });
    expect(result).toEqual({ ok: false, problem: 'keysRollback' });
    expect(keys.marker.text).not.toBeNull();
  });

  it('asks the server for the wrapper once, with the remembered key, when it gets no answer', async () => {
    const { lib, kept } = keeping();
    const first = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const keys = stores();
    await remember(keys.stores, SESSION, first.ok ? first.unlocked : (null as never));
    const marker = (await rememberedFor(keys.stores, SESSION, ACCOUNT)) as Marker;
    const quiet = silent();
    const result = await openRemembered(SESSION, marker, keys.stores, {
      send: quiet.send,
      library: lib,
      kept,
    });
    expect(result.ok && result.unlocked.keptAt).toEqual(expect.any(String));
    expect(quiet.asked).toHaveLength(1);
  });

  it('keeps the last good wrapper when the directory shows the keys put in place of its own', async () => {
    let substituted = false;
    const { lib, kept } = keeping({
      keysCheck: async () => (substituted ? { kind: 'substituted' } : { kind: 'same' }),
    });
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    substituted = true;
    const result = await open(SESSION, passphrase(), {
      send: server(() => Response.json({ wrapper, version: 7 })).send,
      library: lib,
      kept,
    });
    expect(result).toEqual({ ok: false, problem: 'keysRollback' });
    expect((await keptUnlock(kept.content).vault())?.version).toBe(3);
  });

  it('can’t be reached with nothing kept', async () => {
    const { lib, kept } = keeping();
    const result = await open(SESSION, passphrase(), { send: silent().send, library: lib, kept });
    expect(result).toEqual({ ok: false, problem: 'unreachable' });
  });

  it('says when the wrapper kept was, for a passphrase it doesn’t take', async () => {
    const { lib, kept } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const result = await open(SESSION, passphrase('not it at all'), {
      send: silent().send,
      library: lib,
      kept,
    });
    expect(result).toEqual({ ok: false, problem: 'keptRefused', keptAt: expect.any(String) });
  });

  it('refuses keys that don’t follow from the ones it last unlocked with, and keeps its own', async () => {
    const { lib, kept, opened } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    // The same person, at the same key version, with other keys: rolled back, or made up.
    const other = generateIdentity({ kind: 'human', id: IdentityId.parse('person') });
    const swapped = createVault({
      accountId: ACCOUNT,
      identity: other,
      passphrase: PASSPHRASE,
      kdf: FAST_KDF,
    });
    const result = await open(SESSION, passphrase(), {
      send: server(() => Response.json({ wrapper: swapped.wrapper, version: 4 })).send,
      library: lib,
      kept,
    });
    expect(result).toEqual({ ok: false, problem: 'keysRollback' });
    expect(opened).toHaveLength(1);
    expect((await keptUnlock(kept.content).vault())?.version).toBe(3);
    expect((await keptUnlock(kept.content).anchor())?.anchor).toEqual(identity.public);
  });

  it('opens newer keys online only when the directory’s chain reaches them', async () => {
    const newer = generateIdentity({ kind: 'human', id: IdentityId.parse('person') });
    const at = { ...newer.public, keyVersion: 2 };
    const rotated = createVault({
      accountId: ACCOUNT,
      identity: { ...newer, public: at },
      passphrase: PASSPHRASE,
      kdf: FAST_KDF,
    });
    for (const [check, problem] of [
      [{ kind: 'replaced', current: at, own: false }, null],
      [{ kind: 'substituted' }, 'keysRollback'],
    ] as const) {
      // Keys that follow from the anchor, as a keyring holding it retired does.
      const { lib, kept } = keeping({ keysCheck: async () => check, judge: () => 'ok' });
      await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
      const newer = () =>
        server(() => Response.json({ wrapper: rotated.wrapper, version: 5 })).send;
      // Not until the person says the keys were theirs.
      const unasked = await open(SESSION, passphrase(), { send: newer(), library: lib, kept });
      expect(unasked).toEqual({ ok: false, problem: problem ?? 'keysReplaced' });
      const result = await open(SESSION, passphrase(), {
        send: newer(),
        library: lib,
        kept,
        approved: at,
      });
      if (problem) expect(result).toEqual({ ok: false, problem });
      else expect(result.ok && result.unlocked.vault.identity.public).toEqual(at);
    }
  });

  it('refuses the keys it last unlocked with once the directory shows them replaced', async () => {
    const newer = {
      ...generateIdentity({ kind: 'human', id: IdentityId.parse('person') }).public,
      keyVersion: 2,
    };
    let replaced = false;
    const { lib, kept } = keeping({
      keysCheck: async () =>
        replaced ? { kind: 'replaced', current: newer, own: false } : { kind: 'same' },
    });
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    replaced = true;
    // The server still serves the old wrapper.
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    expect(result).toEqual({ ok: false, problem: 'keysReplaced' });
    expect((await keptUnlock(kept.content).anchor())?.successor).toEqual(newer);
    // Offline, what was noted stands.
    const offline = await open(SESSION, passphrase(), { send: silent().send, library: lib, kept });
    expect(offline).toEqual({ ok: false, problem: 'keysReplaced' });
  });

  it('refuses the keys it last unlocked with when the directory shows others in their place', async () => {
    let substituted = false;
    const { lib, kept } = keeping({
      keysCheck: async () => (substituted ? { kind: 'substituted' } : { kind: 'same' }),
    });
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    substituted = true;
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    expect(result).toEqual({ ok: false, problem: 'keysRollback' });
  });

  it('takes a rotation it sent, which landed while the app was closed, as its own', async () => {
    const newer = {
      ...generateIdentity({ kind: 'human', id: IdentityId.parse('person') }).public,
      keyVersion: 2,
    };
    let replaced = false;
    const { lib, kept } = keeping({
      keysCheck: async (_api, _from, options) =>
        replaced
          ? { kind: 'replaced', current: newer, own: options?.sent === 'statement' }
          : { kind: 'same' },
    });
    const tools = { send: server().send, library: lib, kept };
    await open(SESSION, passphrase(), tools);
    await keepSentRotation(tools, 'statement');
    replaced = true;
    // Not asked who replaced the keys: the anchor moves to them, and what was sent is forgotten.
    expect(await checkKept(SESSION, tools)).toBe('replacedHere');
    const anchor = await keptUnlock(kept.content).anchor();
    expect(anchor?.anchor).toEqual(newer);
    expect(anchor?.successor).toBeNull();
    expect(await keptUnlock(kept.content).sentRotation()).toBeNull();
    // Someone else's rotation is still asked about.
    await keepSentRotation(tools, null);
    const other = keeping({
      keysCheck: async () => ({ kind: 'replaced', current: newer, own: false }),
    });
    await open(SESSION, passphrase(), { ...tools, library: other.lib, kept: other.kept });
    expect(await checkKept(SESSION, { ...tools, library: other.lib, kept: other.kept })).toBe(
      'replaced',
    );
  });

  it('takes the keys a rotation made as its own, keeping only the rotation’s own wrapper', async () => {
    const { lib, kept } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const tools = { send: server().send, library: lib, kept };
    await keepSentRotation(tools, 'statement');
    const newer = generateIdentity({ kind: 'human', id: IdentityId.parse('person') });
    // Only the public half: the old vault, and the prepared one, are zeroed by then.
    const identity = { ...newer.public, keyVersion: 2 };
    await keepRotated(SESSION, identity, { ...tools, mine: () => false });
    expect((await keptUnlock(kept.content).anchor())?.anchor).toEqual(identity);
    expect(await keptUnlock(kept.content).sentRotation()).toBeNull();
    // A wrapper that isn't the rotation's isn't kept over the one before.
    expect((await keptUnlock(kept.content).vault())?.version).toBe(3);
  });

  it('keeps what it sent noted when the anchor can’t be kept, and never notes it as someone else’s', async () => {
    const newer = {
      ...generateIdentity({ kind: 'human', id: IdentityId.parse('person') }).public,
      keyVersion: 2,
    };
    let replaced = false;
    const { lib, kept } = keeping({
      keysCheck: async (_api, _from, options) =>
        replaced
          ? { kind: 'replaced', current: newer, own: options?.sent === 'statement' }
          : { kind: 'same' },
    });
    const tools = { send: server().send, library: lib, kept };
    await open(SESSION, passphrase(), tools);
    await keepSentRotation(tools, 'statement');
    replaced = true;
    lib.offline = {
      ...lib.offline!,
      keptUnlock: (store) => ({
        ...keptUnlock(store),
        keepAnchor: () => Promise.reject(new Error('Storage full')),
      }),
    };
    expect(await checkKept(SESSION, tools)).toBeNull();
    expect((await keptUnlock(kept.content).sentRotation())?.statementHash).toBe('statement');
    expect((await keptUnlock(kept.content).anchor())?.successor).toBeNull();
  });

  it('asks the directory from the successor noted, so a newer chain must run through it', async () => {
    const person = () => generateIdentity({ kind: 'human', id: IdentityId.parse('person') }).public;
    const third = { ...person(), keyVersion: 3 };
    const second = { ...person(), keyVersion: 2 };
    let shown: typeof third | null = null;
    const asked: number[] = [];
    const { lib, kept } = keeping({
      // As the directory answers: a chain from `from`, or nothing newer than it.
      keysCheck: async (_api, from) => {
        asked.push(from.keyVersion);
        if (!shown) return { kind: 'same' };
        return shown.keyVersion > from.keyVersion
          ? { kind: 'replaced', current: shown, own: false }
          : { kind: 'substituted' };
      },
    });
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    shown = third;
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    expect((await keptUnlock(kept.content).anchor())?.successor).toEqual(third);
    // An older chain, or another one, no longer answers from the successor.
    shown = second;
    const result = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    expect(result).toEqual({ ok: false, problem: 'keysRollback' });
    expect(asked).toEqual([1, 3]);
    expect((await keptUnlock(kept.content).anchor())?.successor).toEqual(third);
  });

  it('refuses keys of another identity than the one it anchored', async () => {
    const { lib, kept } = keeping();
    await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const stranger = generateIdentity({ kind: 'human', id: IdentityId.parse('someone-else') });
    const theirs = createVault({
      accountId: ACCOUNT,
      identity: stranger,
      passphrase: PASSPHRASE,
      kdf: FAST_KDF,
    });
    const result = await open(SESSION, passphrase(), {
      send: server(() => Response.json({ wrapper: theirs.wrapper, version: 4 })).send,
      library: lib,
      kept,
    });
    expect(result).toEqual({ ok: false, problem: 'keysRollback' });
    expect((await keptUnlock(kept.content).anchor())?.anchor).toEqual(identity.public);
  });

  it('opens with the remembered key offline, at the version kept', async () => {
    const { lib, kept, started } = keeping();
    const first = await open(SESSION, passphrase(), { send: server().send, library: lib, kept });
    const keys = stores();
    await remember(keys.stores, SESSION, first.ok ? first.unlocked : (null as never));
    const marker = (await rememberedFor(keys.stores, SESSION, ACCOUNT)) as Marker;
    const result = await openRemembered(SESSION, marker, keys.stores, {
      send: silent().send,
      library: lib,
      kept,
    });
    expect(result.ok && result.unlocked.keptAt).toEqual(expect.any(String));
    expect(started.offline).toEqual([3]);
    expect(keys.key.reads).toBe(1);
  });

  describe('after keys this phone replaced landed with no answer (#1924)', () => {
    const NEW = 'a brand new passphrase to use';
    /** A phone that unlocked online, then sent a rotation whose answer never came. */
    async function replacedHere() {
      const next = generateIdentity({
        kind: 'human',
        id: IdentityId.parse('person'),
        keyVersion: 2,
      });
      const made = await inlineVaultCrypto.rotate({
        accountId: ACCOUNT,
        identity: next,
        retired: [identity],
        passphrase: NEW,
        kdf: FAST_KDF,
      });
      let landed = false;
      const parts = keeping({
        // As the directory answers: the chain from the keys asked about.
        keysCheck: async (_api, from, options) =>
          landed && from.keyVersion === 1
            ? { kind: 'replaced', current: next.public, own: options?.sent === 'statement' }
            : { kind: 'same' },
      });
      const { lib, kept } = parts;
      const old = () => Response.json({ wrapper, version: 3 });
      const now = () => Response.json({ wrapper: made.wrapper, version: 4 });
      const online = { send: server(() => (landed ? now() : old())).send, library: lib, kept };
      const offline = { ...online, send: silent().send };
      const first = await open(SESSION, passphrase(), online);
      if (!first.ok) throw new Error('not opened');
      await keepSentRotation(online, 'statement');
      return {
        ...parts,
        next: next.public,
        old,
        now,
        online,
        offline,
        first: first.unlocked,
        land: () => void (landed = true),
      };
    }

    it('opens offline with the passphrase of the vault it kept, and leaves the anchor at the new keys', async () => {
      const { land, online, offline, kept, next, started } = await replacedHere();
      land();
      expect(await checkKept(SESSION, online)).toBe('replacedHere');
      // The new passphrase is told to use the one from before, which opens it.
      expect(await open(SESSION, passphrase(NEW), offline)).toMatchObject({
        problem: 'keptRefused',
      });
      for (let i = 0; i < 2; i += 1) {
        const result = await open(SESSION, passphrase(), offline);
        expect(result.ok && result.unlocked.vault.identity.public).toEqual(identity.public);
        expect((await keptUnlock(kept.content).anchor())?.anchor).toEqual(next);
      }
      expect(started.online).toBe(1);
    });

    it('opens offline after a clear answer too, where the new vault could not be kept', async () => {
      const { offline, next } = await replacedHere();
      await keepRotated(SESSION, next, { ...offline, mine: () => true });
      expect((await open(SESSION, passphrase(), offline)).ok).toBe(true);
    });

    it('still warns of the old vault from the server, once the phone knows its new keys', async () => {
      const { land, online, old, kept, next } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      const result = await open(SESSION, passphrase(), { ...online, send: server(old).send });
      expect(result).toEqual({ ok: false, problem: 'keysRollback' });
      expect((await keptUnlock(kept.content).anchor())?.anchor).toEqual(next);
    });

    it('never confirms a session on the replaced keys, whatever version the server serves', async () => {
      const { land, online, offline, old, lib, started } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      const result = await open(SESSION, passphrase(), offline);
      if (!result.ok) throw new Error('not opened');
      // A server that went silent for the unlock, and then serves the old vault.
      const installationId = '5b1d6f1e-8c1f-4a39-9a1e-2f6a5c3d7e02';
      const api = {
        call: async (route: unknown) =>
          route === vaultRoutes.getVault ? await old().json() : { installationId, restore: null },
      } as unknown as ApiClient;
      const { unconfirmed } = result.unlocked.ctx;
      const ctx = { api, installationId, unconfirmed } as unknown as ClientContext;
      expect(await confirmSession(ctx, { keepWrapper: false })).toBe('passphrase-changed');
      // Nor is one started with the server where the phone kept too little to open.
      lib.offline = { ...lib.offline!, openKeptSession: async () => null };
      const vaultOnly = server(old);
      let asked = 0;
      const flaky: typeof fetch = (input, init) =>
        (asked += 1) === 1 ? silent().send(input, init) : vaultOnly.send(input, init);
      const none = await open(SESSION, passphrase(), { ...online, send: flaky });
      expect(none).toEqual({ ok: false, problem: 'unreachable' });
      expect(started.online).toBe(1);
    });

    it('opens the old vault no more once the new keys opened a session', async () => {
      const { land, online, offline, lib } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      // Said until then, as after the app was closed meanwhile, also with no answer.
      expect(await checkKept(SESSION, online)).toBe('replacedHere');
      const { offline: answered } = lib;
      lib.offline = {
        ...answered!,
        checkKeys: () => Promise.reject(new ApiError(0, 'network', 'No answer')),
      };
      expect(await checkKept(SESSION, online)).toBe('replacedHere');
      lib.offline = answered!;
      expect((await open(SESSION, passphrase(NEW), online)).ok).toBe(true);
      expect(await open(SESSION, passphrase(), offline)).toMatchObject({ problem: 'keptRefused' });
      expect(await checkKept(SESSION, online)).toBe('same');
    });

    it('keeps the old vault while the new keys’ first session gets no answer', async () => {
      const { land, online, offline, lib } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      const { offline: before } = lib;
      lib.offline = {
        ...lib.offline!,
        openSession: async () => {
          throw new ApiError(0, 'network', 'No answer');
        },
        // What is kept is still under the old keys: the new ones aren't tried on it.
        openKeptSession: async () => {
          throw new Error('Contacts record is for another owner');
        },
      };
      expect(await open(SESSION, passphrase(NEW), online)).toEqual({
        ok: false,
        problem: 'unreachable',
      });
      lib.offline = before!;
      expect((await open(SESSION, passphrase(), offline)).ok).toBe(true);
    });

    it('opens the old vault no more once what is kept is being sealed again, cut short or not', async () => {
      const { land, online, offline, lib, kept } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      const { offline: before } = lib;
      // The app is killed halfway through, as far as what it kept can tell.
      const sealing = new Promise<void>((resolve) => {
        lib.offline = {
          ...lib.offline!,
          openSession: async (_api, _vault, _kept, beforeSealing) => {
            await beforeSealing?.();
            resolve();
            return new Promise<ClientContext>(() => {});
          },
        };
      });
      void open(SESSION, passphrase(NEW), online);
      await sealing;
      lib.offline = before!;
      expect(await open(SESSION, passphrase(), offline)).toMatchObject({ problem: 'keptRefused' });
      expect((await open(SESSION, passphrase(NEW), offline)).ok).toBe(true);
      expect(await keptUnlock(kept.content).replacedKeys()).toBeNull();
    });

    it('opens offline with the new keys though the note of the old ones was left behind', async () => {
      const { land, online, offline, next, kept } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      expect((await open(SESSION, passphrase(NEW), online)).ok).toBe(true);
      const unlock = keptUnlock(kept.content);
      await unlock.keepReplacedKeys({ from: identity.public, to: next });
      expect((await open(SESSION, passphrase(NEW), offline)).ok).toBe(true);
      expect(await unlock.replacedKeys()).toBeNull();
    });

    it('leaves the marks under the old keys until the server has answered a session with the new ones', async () => {
      const { land, online, lib, kept } = await replacedHere();
      const bytes = (text: string) => new TextEncoder().encode(text);
      await kept.marks.write(bytes('old keys'));
      land();
      await checkKept(SESSION, online);
      let answers = false;
      let written: Promise<unknown> = Promise.resolve();
      lib.offline = {
        ...lib.offline!,
        // As the client library's: sealed again as it begins, waiting for no write.
        openSession: async (_api, _vault, { marks }, beforeSealing) => {
          written =
            marks.exclusive?.(() => marks.write(bytes('new keys'))).catch(() => {}) ??
            Promise.reject(new Error('Not held'));
          if (!answers) throw new ApiError(0, 'network', 'No answer');
          await beforeSealing?.();
          return {} as ClientContext;
        },
        openKeptSession: async () => null,
      };
      const marks = async () => new TextDecoder().decode((await kept.marks.read())!);
      expect((await open(SESSION, passphrase(NEW), online)).ok).toBe(false);
      await written;
      expect(await marks()).toBe('old keys');
      answers = true;
      expect((await open(SESSION, passphrase(NEW), online)).ok).toBe(true);
      await written;
      expect(await marks()).toBe('new keys');
    });

    it('asks for the vault again when the new keys land between it and the directory', async () => {
      const { land, online, offline, old, now } = await replacedHere();
      let asked = 0;
      const landing = server(() => {
        asked += 1;
        if (asked > 1) return now();
        land();
        return old();
      });
      expect(await open(SESSION, passphrase(), { ...online, send: landing.send })).toEqual({
        ok: false,
        problem: 'wrongPassphrase',
      });
      expect((await open(SESSION, passphrase(), offline)).ok).toBe(true);
    });

    it('warns when the server still serves the old vault after showing the new keys', async () => {
      const { land, online, old } = await replacedHere();
      land();
      const stale = server(old);
      const result = await open(SESSION, passphrase(), { ...online, send: stale.send });
      expect(result).toEqual({ ok: false, problem: 'keysRollback' });
      expect(stale.asked).toHaveLength(2);
    });

    it('asks who replaced them, and opens nothing, once someone else’s keys follow its own', async () => {
      const { land, online, offline, lib, next } = await replacedHere();
      land();
      await checkKept(SESSION, online);
      const third = { ...next, keyVersion: 3 };
      lib.offline = {
        ...lib.offline!,
        checkKeys: async () => ({ kind: 'replaced', current: third, own: false }),
      };
      expect(await checkKept(SESSION, online)).toBe('replaced');
      expect((await open(SESSION, passphrase(), offline)).ok).toBe(false);
    });

    it('opens offline with the key remembered for the vault it kept', async () => {
      const { land, online, offline, first } = await replacedHere();
      const keys = stores();
      await remember(keys.stores, SESSION, first);
      const marker = (await rememberedFor(keys.stores, SESSION, ACCOUNT)) as Marker;
      land();
      await checkKept(SESSION, online);
      expect((await openRemembered(SESSION, marker, keys.stores, offline)).ok).toBe(true);
    });
  });
});
