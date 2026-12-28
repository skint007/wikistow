import { describe, expect, it } from 'vite-plus/test';
import { listOrFail, queueOperations } from '@wikistow/client';
import { memoryFolders, phoneKept, type MeAnswer } from '../src/kept.ts';

const SERVER = 'https://wiki.example.com';
const SESSION = { server: SERVER, cookie: 'wikistow.session_token=one' };
// A stand-in for the hash: tests keep no secret anywhere.
const tag = (session: { server: string; cookie: string }) => `${session.server} ${session.cookie}`;
const PAT = { id: '0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e0f', name: 'Pat' };
const SAM = { id: '0190a8e2-7b1c-7c3e-9d2a-5f6b7c8d9e10', name: 'Sam' };
const me = (account: { id: string; name: string }): MeAnswer => ({
  account: {
    ...account,
    email: `${account.name.toLowerCase()}@example.com`,
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-10T08:00:00.000Z' },
  identity: null,
});

const bytes = (text: string) => new TextEncoder().encode(text);

describe('what the phone keeps', () => {
  it('is one account’s, on one server', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    expect(await kept.keptFor(PAT, SERVER, kept.signOuts())).toBe('kept');
    await kept.forSession().content.items.write('page', bytes('sealed'));
    expect(await kept.whose()).toEqual({ ...PAT, server: SERVER });
    expect(await kept.forSession().content.account()).toEqual(PAT);

    // The same account keeps it all.
    expect(await kept.keptFor(PAT, SERVER, kept.signOuts())).toBe('kept');
    expect(await kept.forSession().content.items.read('page')).toEqual(bytes('sealed'));

    // Another account deletes it first.
    expect(await kept.keptFor(SAM, SERVER, kept.signOuts())).toBe('kept');
    expect(await kept.forSession().content.items.read('page')).toBeNull();
    expect(await kept.whose()).toEqual({ ...SAM, server: SERVER });
  });

  it('is deleted for the same account on another server', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    await kept.forSession().content.items.write('page', bytes('sealed'));
    await kept.keptFor(PAT, 'https://other.example.com', kept.signOuts());
    expect(await kept.forSession().content.items.read('page')).toBeNull();
  });

  it('keeps the account’s answer for opening offline, for its server only', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    // Not the account kept for: not kept.
    await kept.keepMe(me(SAM), SESSION, kept.signOuts());
    expect(await kept.keptMe(SESSION)).toBeNull();
    await kept.keepMe(me(PAT), SESSION, kept.signOuts());
    expect((await kept.keptMe(SESSION))?.account.id).toBe(PAT.id);
    expect(await kept.keptMe({ ...SESSION, server: 'https://other.example.com' })).toBeNull();
    // A later session, though on the same server, until it has had an answer of its own.
    expect(await kept.keptMe({ ...SESSION, cookie: 'wikistow.session_token=two' })).toBeNull();
    // The server ending the session: the rest stays.
    await kept.forSession().content.items.write('page', bytes('sealed'));
    await kept.forgetMe();
    expect(await kept.keptMe(SESSION)).toBeNull();
    expect(await kept.forSession().content.items.read('page')).toEqual(bytes('sealed'));
  });

  it('is all deleted at sign-out, and an answer read before it keeps nothing after', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    const before = kept.signOuts();
    await kept.keptFor(PAT, SERVER, before);
    await kept.forSession().content.items.write('page', bytes('sealed'));
    await kept.forgetAll();
    expect(await kept.whose()).toBeNull();
    expect(await kept.forSession().content.items.list()).toEqual([]);
    expect(await kept.keptFor(PAT, SERVER, before)).toBe('signedOut');
    await kept.keepMe(me(PAT), SESSION, before);
    expect(await kept.whose()).toBeNull();
    expect(await kept.keptMe(SESSION)).toBeNull();
  });

  it('waits for the keeper before deleting', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    const session = kept.forSession().content;
    let release = () => {};
    const keeping = session.exclusive(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      await session.items.write('page', bytes('late')).catch(() => {});
    });
    const deleting = kept.forgetAll();
    // The keeper's turn has begun, and holds the delete back.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([keeping, deleting]);
    expect(await kept.forSession().content.items.read('page')).toBeNull();
  });

  it('keeps nothing a session writes after its sign-out, and waits for a write under way', async () => {
    const folders = memoryFolders();
    let land = () => {};
    const files = folders.unlock.files;
    folders.unlock.write = async (name, value) => {
      await new Promise<void>((resolve) => (land = resolve));
      files.set(name, value.slice());
    };
    const kept = phoneKept(folders, tag);
    const { content, marks } = kept.forSession();
    const underWay = content.unlock.write('vault', bytes('wrapper'));
    const deleting = kept.forgetAll();
    await new Promise((resolve) => setTimeout(resolve, 0));
    land();
    await Promise.all([underWay, deleting]);
    expect(await content.unlock.read('vault')).toBeNull();
    await expect(content.unlock.write('anchor', bytes('keys'))).rejects.toThrow();
    await expect(marks.write(bytes('marks'))).rejects.toThrow();
    expect(await kept.forSession().marks.read()).toBeNull();
  });

  it('counts the changes waiting to be sent, as the client counts them', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    const { content } = kept.forSession();
    expect(await kept.changesNotSent()).toBe(0);
    // Two changes, and a file one of them names.
    await content.queue.write('eAAAA', bytes('change'));
    await content.queue.write('eBBBB', bytes('change'));
    await content.queue.write('bCCCC', bytes('file'));
    expect(await kept.changesNotSent()).toBe(2);
    expect(await queueOperations.queuedChanges(content)).toBe(2);
    // And the account's settings waiting, as one.
    await content.queue.write('sDDDD', bytes('settings'));
    expect(await kept.changesNotSent()).toBe(3);
    expect(await queueOperations.queuedChanges(content)).toBe(3);
  });

  it('takes only names that stay inside their folder, and lists no file half written', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await expect(kept.forSession().content.items.write('../account', bytes('x'))).rejects.toThrow();
    await expect(kept.forSession().content.unlock.read('a/b')).rejects.toThrow();
    await kept.forSession().content.items.write('page', bytes('abc'));
    await folders.items.write('page.next', bytes('half'));
    expect(await kept.forSession().content.items.list()).toEqual([{ name: 'page', size: 3 }]);
  });

  it('tells the keeper a folder it can’t list from an empty one (#1552)', async () => {
    const folders = memoryFolders();
    const { queue, items } = phoneKept(folders, tag).forSession().content;
    await queue.write('entry', Uint8Array.of(1));
    expect(await listOrFail(queue)).toEqual([{ name: 'entry', size: 0 }]);
    // As Android's own listing answers one it couldn't read.
    folders.queue.list = async () => [];
    folders.queue.names = async () => {
      throw new Error('Too many open files');
    };
    expect(await queue.list()).toEqual([]);
    await expect(listOrFail(queue)).rejects.toThrow('Too many open files');
    expect(await listOrFail(items)).toEqual([]);
  });

  it('counts no changes as none where the queue can’t be listed (#1599)', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await kept.forSession().content.queue.write('eAAAA', bytes('change'));
    // As Android's own listing answers one it couldn't read.
    folders.queue.list = async () => [];
    folders.queue.names = async () => {
      throw new Error('Too many open files');
    };
    expect(await kept.changesNotSent()).toBeNull();
  });

  describe('at sign-in', () => {
    /** What's kept for Pat, with a change not sent. */
    async function withChange() {
      const folders = memoryFolders();
      const kept = phoneKept(folders, tag);
      await kept.keptFor(PAT, SERVER, kept.signOuts());
      await kept.forSession().content.queue.write('eAAAA', bytes('change'));
      return { folders, kept };
    }
    const fails = async () => {
      throw new Error('Too many open files');
    };

    it('says whose changes wait, and nothing where nothing is kept', async () => {
      const { kept } = await withChange();
      expect(await kept.atSignIn()).toEqual({ name: PAT.name, notSent: 1 });
      await kept.forgetAll();
      expect(await kept.atSignIn()).toEqual({ name: null, notSent: 0 });
    });

    it('counts the changes a sign-in would delete when whose they are can’t be read (#1622)', async () => {
      const { folders, kept } = await withChange();
      const read = folders.meta.read;
      folders.meta.read = fails;
      expect(await kept.atSignIn()).toEqual({ name: null, notSent: 1 });
      // Signing in while it can't be read deletes them, the same account too.
      expect(await kept.keptFor(PAT, SERVER, kept.signOuts())).toBe('kept');
      folders.meta.read = read;
      expect(await kept.changesNotSent()).toBe(0);
    });

    it('says so when they can’t be counted either, never as none', async () => {
      const { folders, kept } = await withChange();
      folders.queue.names = fails;
      expect(await kept.atSignIn()).toEqual({ name: PAT.name, notSent: null });
      folders.meta.read = fails;
      expect(await kept.atSignIn()).toEqual({ name: null, notSent: null });
    });
  });

  it('reads an account file it can’t make sense of as nothing kept', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await folders.meta.write('account', bytes('{not json'));
    expect(await kept.whose()).toBeNull();
    // And keeping for an account then deletes nothing it can't place, and notes it.
    expect(await kept.keptFor(PAT, SERVER, kept.signOuts())).toBe('kept');
    expect(await kept.whose()).toEqual({ ...PAT, server: SERVER });
  });

  it('keeps nothing a session writes after the server ended it, and keeps the pages', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    const { content } = kept.forSession();
    await content.items.write('page', bytes('sealed'));
    await kept.forgetMe();
    await expect(content.unlock.write('vault', bytes('wrapper'))).rejects.toThrow();
    expect(await kept.forSession().content.items.read('page')).toEqual(bytes('sealed'));
  });

  it('never tags an answer with a session it didn’t come to', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    await kept.keepMe(me(PAT), SESSION, kept.signOuts());
    const later = { ...SESSION, cookie: 'wikistow.session_token=two' };
    const files = folders.unlock.files;
    folders.unlock.write = async (name, value) => {
      if (name === 'me-session') throw new Error('No room');
      files.set(name, value.slice());
    };
    await kept.keepMe(me(PAT), later, kept.signOuts());
    expect(await kept.keptMe(later)).toBeNull();
    expect((await kept.keptMe(SESSION))?.account.id).toBe(PAT.id);
  });

  it('says when it couldn’t make what’s kept this account’s, and keeps the name it couldn’t note no matter', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    const files = folders.meta.files;
    folders.meta.write = async () => {
      throw new Error('No room');
    };
    // The same account, renamed: still its own.
    expect(await kept.keptFor({ ...PAT, name: 'Pat Renamed' }, SERVER, kept.signOuts())).toBe(
      'kept',
    );
    // Another account: what's kept is deleted, and whose it is can't be noted.
    expect(await kept.keptFor(SAM, SERVER, kept.signOuts())).toBe('failed');
    expect(files.size).toBe(0);
  });

  it('keeps the answer kept before when a new one can’t be written', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    await kept.keepMe(me(PAT), SESSION, kept.signOuts());
    folders.unlock.write = async () => {
      throw new Error('No room');
    };
    await kept.keepMe(me(PAT), SESSION, kept.signOuts());
    expect((await kept.keptMe(SESSION))?.account.id).toBe(PAT.id);
  });

  it('deletes what’s kept when nobody can say whose it is, before noting a new owner', async () => {
    const folders = memoryFolders();
    const kept = phoneKept(folders, tag);
    await kept.keptFor(PAT, SERVER, kept.signOuts());
    await kept.forSession().content.unlock.write('anchor', bytes('pat keys'));
    // Pat's record can't be read now: whose the anchor is, nobody can say.
    await folders.meta.write('account', bytes('{not json'));
    expect(await kept.keptFor(SAM, SERVER, kept.signOuts())).toBe('kept');
    expect(await kept.forSession().content.unlock.read('anchor')).toBeNull();
  });

  it('has the trust marks’ writes take turns across sessions', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    const first = kept.forSession().marks;
    const second = kept.forSession().marks;
    const order: string[] = [];
    let release = () => {};
    const one = first.exclusive?.(async () => {
      order.push('first');
      await new Promise<void>((resolve) => (release = resolve));
      order.push('first done');
    });
    const two = second.exclusive?.(async () => void order.push('second'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([one, two]);
    expect(order).toEqual(['first', 'first done', 'second']);
  });

  it('has a session’s first read of the trust marks wait for a write under way', async () => {
    const kept = phoneKept(memoryFolders(), tag);
    const first = kept.forSession().marks;
    let release = () => {};
    const writing = first.exclusive?.(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      await first.write(bytes('newer'));
    });
    const reading = kept.forSession().marks.read();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await writing;
    expect(await reading).toEqual(bytes('newer'));
  });
});
