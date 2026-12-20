import { describe, expect, it } from 'vite-plus/test';
import { afterFresh, freshInstall, listedRecords, type InstallMark } from '../src/fresh-install.ts';
import type { SecretText } from '../src/session.ts';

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

  it('clears again at the next start when the mark could not be set', async () => {
    const store = keychain({ session: 'old' });
    const app = files();
    app.unwritable(true);
    const first = start(store, app);
    expect(await first('session').read()).toBeNull();
    await first('session').write('new');
    expect(app.marked()).toBe(false);
    app.unwritable(false);
    const next = start(store, app);
    expect(await next('session').read()).toBeNull();
    expect(app.marked()).toBe(true);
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
