import { describe, expect, it } from 'vite-plus/test';
import {
  ACCOUNT_KEYS,
  accountKey,
  afterFresh,
  clearEarlierInstall,
  FIRST,
  freshInstall,
  KEYS,
  listedRecords,
  restoreRecords,
  vaultKeyOf,
  type GuardedPlace,
  type InstallMark,
} from '../src/fresh-install.ts';
import type { SecretText, Session } from '../src/session.ts';

/** The secure store as iOS leaves it across a delete: a map of keys, which outlives the app. */
function keychain(kept: Record<string, string> = {}) {
  const items = new Map(Object.entries(kept));
  const text = (key: string): SecretText => ({
    read: async () => items.get(key) ?? null,
    write: async (value) => {
      items.set(key, value);
    },
    clear: async () => {
      items.delete(key);
    },
  });
  return { items, text };
}

/** The app's own files: gone with a delete, kept by an update. */
function files() {
  let marked = false;
  let unreadable = false;
  let unwritable = false;
  const mark: InstallMark = {
    has: () => {
      if (unreadable) throw new Error('Documents unreadable');
      return marked;
    },
    set: () => {
      if (unwritable) throw new Error('Disk full');
      marked = true;
    },
  };
  return {
    mark,
    marked: () => marked,
    deleteApp: () => {
      marked = false;
    },
    unreadable: (on: boolean) => {
      unreadable = on;
    },
    unwritable: (on: boolean) => {
      unwritable = on;
    },
  };
}

/** One start of the app: its store as the app sees it, through the install check. */
function start(store: ReturnType<typeof keychain>, app: ReturnType<typeof files>) {
  const clear = async () => {
    for (const key of [...store.items.keys()]) await store.text(key).clear();
  };
  const ready = freshInstall(app.mark, clear);
  return (key: string) => afterFresh(ready, store.text(key));
}

describe('freshInstall', () => {
  it('opens signed out after a delete and install, with the vault key gone', async () => {
    const store = keychain();
    const app = files();
    const first = start(store, app);
    await first('session').write('{"server":"https://wiki.example","cookie":"a=1"}');
    await first('vault.key').write('key');
    expect(app.marked()).toBe(true);

    // An update keeps the app's files: still signed in.
    const updated = start(store, app);
    expect(await updated('session').read()).not.toBeNull();
    expect(await updated('vault.key').read()).toBe('key');

    // Deleted and installed again: the Keychain kept it all, the files went.
    app.deleteApp();
    const reinstalled = start(store, app);
    expect(await reinstalled('session').read()).toBeNull();
    expect(store.items.size).toBe(0);
    expect(app.marked()).toBe(true);
  });

  it('clears before the first use, whichever it is, and only once a start', async () => {
    const store = keychain({ session: 'old', look: 'dark' });
    const app = files();
    let clears = 0;
    const ready = freshInstall(app.mark, async () => {
      clears += 1;
      store.items.clear();
    });
    const look = afterFresh(ready, store.text('look'));
    const session = afterFresh(ready, store.text('session'));
    // A write first, as a new sign-in's, isn't cleared after it.
    await Promise.all([session.write('new'), look.read()]);
    expect(await session.read()).toBe('new');
    expect(await look.read()).toBeNull();
    expect(clears).toBe(1);
  });

  it('fails each use while the clear fails, then clears at the next use', async () => {
    const store = keychain({ session: 'old' });
    const app = files();
    let failing = true;
    const ready = freshInstall(app.mark, async () => {
      if (failing) throw new Error('Keychain busy');
      store.items.clear();
    });
    const session = afterFresh(ready, store.text('session'));
    await expect(session.read()).rejects.toThrow('Keychain busy');
    await expect(session.write('new')).rejects.toThrow('Keychain busy');
    expect(store.items.get('session')).toBe('old');
    expect(app.marked()).toBe(false);
    failing = false;
    expect(await session.read()).toBeNull();
    expect(app.marked()).toBe(true);
  });

  it('keeps nothing until the mark is set: a session kept without it would go at the next start', async () => {
    const store = keychain({ session: 'old' });
    const app = files();
    app.unwritable(true);
    const first = start(store, app);
    await expect(first('session').read()).rejects.toThrow('Disk full');
    await expect(first('session').write('new')).rejects.toThrow('Disk full');
    expect(store.items.has('session')).toBe(false);
    // Room again, later in the same run: the clear and the mark go through.
    app.unwritable(false);
    await first('session').write('new');
    expect(app.marked()).toBe(true);
    const next = start(store, app);
    expect(await next('session').read()).toBe('new');
  });

  it('fails the clear when the mark reads back as not set', async () => {
    const store = keychain({ session: 'old' });
    const ready = freshInstall({ has: () => false, set: () => {} }, async () => {});
    await expect(afterFresh(ready, store.text('session')).read()).rejects.toThrow('install mark');
  });

  it('leaves the store alone when the mark cannot be read', async () => {
    const store = keychain({ session: 'kept' });
    const app = files();
    app.unreadable(true);
    const updated = start(store, app);
    expect(await updated('session').read()).toBe('kept');
  });
});

describe('listedRecords', () => {
  it('lists each record before writing it, and forgets every one listed', async () => {
    const store = keychain();
    const records = listedRecords(store.text('list'), (id) => store.text(`record.${id}`));
    await Promise.all([records.write('a', '2026-01-01'), records.write('b', '')]);
    await records.write('a', '2026-02-01');
    expect(JSON.parse(store.items.get('list') ?? '[]')).toEqual(['a', 'b']);
    expect(await records.read('a')).toBe('2026-02-01');
    expect(await records.read('b')).toBe('');
    await records.clear();
    expect(store.items.size).toBe(0);
  });

  it('keeps no record a failed listing would leave out', async () => {
    const store = keychain();
    const list = store.text('list');
    let failing = true;
    const records = listedRecords(
      {
        ...list,
        write: async (text) => {
          if (failing) throw new Error('Keychain busy');
          await list.write(text);
        },
      },
      (id) => store.text(`record.${id}`),
    );
    await expect(records.write('a', 'x')).rejects.toThrow('Keychain busy');
    expect(store.items.has('record.a')).toBe(false);
    // The next write isn't held up by the failed one.
    failing = false;
    await records.write('b', 'y');
    expect(await records.read('b')).toBe('y');
    expect(JSON.parse(store.items.get('list') ?? '[]')).toEqual(['b']);
  });
});

describe('clearEarlierInstall', () => {
  // The Keychain by service and key, as expo-secure-store keeps it on iOS.
  const SESSION: Session = { server: 'https://wiki.example', cookie: 'a=1' };
  const OTHER: Session = { server: 'https://other.example', cookie: 'b=2' };
  const SLOT = '0123456789abcdef';
  const at = ({ service, key }: GuardedPlace) => `${service}/${key}`;
  /** Everything two accounts, and the phone, can have kept. */
  function earlier() {
    const kept = (slot: string, session: Session) => ({
      ...Object.fromEntries(
        (Object.keys(ACCOUNT_KEYS) as (keyof typeof ACCOUNT_KEYS)[]).map((name) => [
          accountKey(slot, name),
          'kept',
        ]),
      ),
      [accountKey(slot, 'session')]: JSON.stringify(session),
    });
    const store = keychain({
      ...Object.fromEntries(Object.values(KEYS).map((key) => [key, 'kept'])),
      ...kept(FIRST, SESSION),
      ...kept(SLOT, OTHER),
      [KEYS.accounts]: JSON.stringify([FIRST, SLOT]),
      [KEYS.restores]: JSON.stringify(['install-1']),
      'wikistow.restore.install-1': '2026-01-01',
    });
    const guarded = new Map([FIRST, SLOT].map((slot) => [at(vaultKeyOf(slot)), 'vault key']));
    const ended: (Session | null)[] = [];
    return {
      store,
      guarded,
      ended,
      install: {
        text: store.text,
        clearGuarded: async (place: GuardedPlace) => {
          guarded.delete(at(place));
        },
        endSession: (session: Promise<Session | null>) => {
          void session.then((one) => ended.push(one));
        },
      },
    };
  }

  it('forgets every account’s vault key, session and settings, and the phone’s own keys (#1866)', async () => {
    const left = earlier();
    await clearEarlierInstall(left.install);
    expect(left.guarded.size).toBe(0);
    expect([...left.store.items.keys()]).toEqual([]);
    expect(left.ended).toEqual([SESSION, OTHER]);
  });

  it('forgets the one account of an app from before it kept a list', async () => {
    const left = earlier();
    left.store.items.delete(KEYS.accounts);
    await clearEarlierInstall(left.install);
    expect(left.store.items.has('wikistow.session')).toBe(false);
    expect(left.guarded.has('wikistow.vault/wikistow.vault.key')).toBe(false);
    expect(left.ended).toEqual([SESSION]);
  });

  it('throws when a key will not go, and deletes what is left when tried again', async () => {
    const left = earlier();
    let failing = true;
    const text = left.store.text;
    const install = {
      ...left.install,
      text: (key: string) => ({
        ...text(key),
        clear: async () => {
          if (failing && key === accountKey(SLOT, 'look')) throw new Error('Keychain busy');
          await text(key).clear();
        },
      }),
    };
    await expect(clearEarlierInstall(install)).rejects.toThrow('Keychain busy');
    // Still listed, for the next try to find.
    expect(JSON.parse(left.store.items.get(KEYS.accounts) ?? '[]')).toContain(SLOT);
    failing = false;
    await clearEarlierInstall(install);
    expect([...left.store.items.keys()]).toEqual([]);
  });

  it('lists restore records under keys of their own', async () => {
    const store = keychain();
    await restoreRecords(store.text).write('install-2', '');
    expect(store.items.get('wikistow.restore.install-2')).toBe('');
    expect(JSON.parse(store.items.get(KEYS.restores) ?? '[]')).toEqual(['install-2']);
  });
});
