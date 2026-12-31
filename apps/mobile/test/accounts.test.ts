import { describe, expect, it } from 'vite-plus/test';
import { meaningWanted, NotPlaced } from '../src/accounts.ts';
import { swapsOf } from '../src/account-security.ts';
import { accountKey, FIRST, KEYS } from '../src/fresh-install.ts';
import { bytes, HOME, PAT, phone, SAM, updated, WORK } from './phone-accounts.ts';

describe('updating from an app with one account (#1866)', () => {
  it('makes it the first one: signed in, with all it kept, and nothing moved', async () => {
    const held = updated();
    const before = held.keeps(FIRST);
    const { accounts } = held.start();
    const open = await accounts.start();
    expect(open?.stores.slot).toBe(FIRST);
    expect(open?.session).toEqual(held.pats);
    expect(await open?.stores.kept.changesNotSent()).toBe(1);
    expect(held.keeps(FIRST)).toEqual(before);
    // Nothing was written at all: there is nothing to cut short.
    expect(held.secure.has(KEYS.accounts)).toBe(false);
    await open?.stores.look.read;
    expect(open?.stores.look.get()).toMatchObject({ language: 'nb', theme: 'slate' });
  });

  it('opens nothing on a phone nobody signed in on', async () => {
    const held = phone();
    expect(await held.start().accounts.start()).toBeNull();
    expect(held.secure.size).toBe(0);
  });
});

describe('a second account', () => {
  it('has stores of its own, and the first one’s stay as they were', async () => {
    const held = updated();
    const before = held.keeps(FIRST);
    const { accounts, list } = held.start();
    const placed = await accounts.place(held.session(WORK, SAM));
    const { slot, kept, text } = placed.stores;
    expect(slot).not.toBe(FIRST);
    await kept.forSession().content.items.write('page', bytes('sealed for Sam'));
    await text.autoLock.write('{"idle":1}');
    expect(held.keeps(FIRST)).toEqual(before);
    expect(await list.slots()).toEqual([FIRST, slot]);
    expect(await kept.whose()).toEqual({ id: SAM.id, name: 'Sam', server: WORK });
    expect(await placed.stores.about.read()).toMatchObject({ email: SAM.email, server: WORK });

    // The app opens on the one used last, whichever it is.
    await accounts.used(placed);
    expect((await held.start().accounts.start())?.stores.slot).toBe(slot);
    const first = await accounts.open(FIRST);
    if (first) await accounts.used(first);
    expect((await held.start().accounts.start())?.stores.slot).toBe(FIRST);
  });

  it('is another one with the same ID on another server, as a server’s copy has', async () => {
    const held = updated();
    const placed = await held.start().accounts.place(held.session(WORK, PAT));
    expect(placed.stores.slot).not.toBe(FIRST);
  });

  it('is another one on the same server', async () => {
    const held = updated();
    const placed = await held.start().accounts.place(held.session(HOME, SAM));
    expect(placed.stores.slot).not.toBe(FIRST);
    expect(await placed.stores.kept.changesNotSent()).toBe(0);
  });

  it('that is here already takes the new session, and its old one ends', async () => {
    const held = updated();
    const { accounts, list } = held.start();
    const next = held.session(HOME, PAT, 'later');
    const placed = await accounts.place(next);
    expect(placed.stores.slot).toBe(FIRST);
    expect(await list.slots()).toEqual([FIRST]);
    expect((await held.start().accounts.start())?.session).toEqual(next);
    expect(await placed.stores.kept.changesNotSent()).toBe(1);
    expect(held.ended).toEqual([held.pats.cookie]);
  });

  it('is kept nowhere while its server can’t say whose the session is', async () => {
    const held = updated();
    const before = new Map(held.secure);
    const { accounts } = held.start();
    const session = held.session(WORK, SAM);
    held.state.offline = true;
    const placing = accounts.place(session);
    await expect(placing).rejects.toThrow(NotPlaced);
    await expect(placing).rejects.toMatchObject({ why: 'unreachable' });
    expect(held.secure).toEqual(before);
  });

  it('waits while one that may be the same account can’t be read, for its changes not to be stranded', async () => {
    const held = updated();
    held.end(held.pats);
    const first = held.start();
    const pat = await first.accounts.open(FIRST);
    if (pat) await first.accounts.leave(pat, true);
    held.state.unreadable = (name) => name === `${FIRST}/meta/account`;
    const { accounts, list } = held.start();
    await expect(accounts.place(held.session(HOME, PAT, 'later'))).rejects.toThrow('can’t be read');
    expect(await list.slots()).toEqual([FIRST]);
    held.state.unreadable = () => false;
    const placed = await accounts.place(held.session(HOME, PAT, 'again'));
    expect(placed.stores.slot).toBe(FIRST);
    expect(await placed.stores.kept.changesNotSent()).toBe(1);
  });

  it('can be added while one signed in on another server can’t be read', async () => {
    const held = updated();
    held.state.unreadable = (name) => name === `${FIRST}/meta/account`;
    const placed = await held.start().accounts.place(held.session(WORK, SAM));
    expect(placed.stores.slot).not.toBe(FIRST);
  });

  it('is one, however many times at once it signs in', async () => {
    const held = updated();
    const { accounts, list } = held.start();
    const session = held.session(WORK, SAM, 'sam');
    const placed = await Promise.all([
      accounts.place({ ...session }),
      accounts.place({ ...session }),
    ]);
    expect(placed[0]?.stores.slot).toBe(placed[1]?.stores.slot);
    expect(placed[0]?.session).toBe(placed[1]?.session);
    expect(await list.slots()).toHaveLength(2);
    expect(held.ended).toEqual([]);
  });

  it('waits while the accounts here can’t be told, for one not to be made twice', async () => {
    const held = updated();
    await held.start().accounts.place(held.session(WORK, SAM, 'sam'));
    const { accounts, list } = held.start();
    held.state.unreadable = (name) => name === KEYS.accounts;
    await expect(accounts.place(held.session(WORK, SAM, 'again'))).rejects.toThrow('Can’t read');
    held.state.unreadable = () => false;
    expect(await list.slots()).toHaveLength(2);
  });

  it('is listed again where only its folder named it, for a fresh install to find', async () => {
    const held = updated();
    const sam = await held.start().accounts.place(held.session(WORK, SAM, 'sam'));
    const { slot } = sam.stores;
    // As a phone restored from a backup: its files came back, and the list didn't.
    held.secure.delete(KEYS.accounts);
    held.secure.delete(accountKey(slot, 'session'));
    const again = await held.start().accounts.place(held.session(WORK, SAM, 'again'));
    expect(again.stores.slot).toBe(slot);
    expect(JSON.parse(held.secure.get(KEYS.accounts) ?? '[]')).toContain(slot);
  });

  it('is listed though its sign-in came as it was being signed out of', async () => {
    const held = updated();
    const { accounts } = held.start();
    const sam = await accounts.place(held.session(WORK, SAM, 'sam'));
    const [, again] = await Promise.all([
      accounts.leave(sam, false),
      accounts.place(held.session(WORK, SAM, 'again')),
    ]);
    const { slot } = again.stores;
    expect(JSON.parse(held.secure.get(KEYS.accounts) ?? '[]')).toContain(slot);
    expect((await held.start().accounts.open(slot))?.session).toEqual(again.session);
  });

  it('isn’t one the phone has, before its server first said whose it is', async () => {
    // Signed in, and closed before the first answer: nothing names it.
    const held = phone();
    held.secure.set('wikistow.session', JSON.stringify(held.session(HOME, PAT, 'pat')));
    const placed = await held.start().accounts.place(held.session(HOME, PAT, 'later'));
    expect(placed.stores.slot).toBe(FIRST);
  });
});

describe('signing out', () => {
  /** Pat's, from before, and Sam's on another server, each with work not sent. */
  async function two() {
    const held = updated();
    const app = held.start();
    const sam = await app.accounts.place(held.session(WORK, SAM, 'sam'));
    await sam.stores.kept.forSession().content.queue.write('eBBBB', bytes('a change of Sam’s'));
    await sam.stores.text.autoLock.write('{"idle":1}');
    await sam.stores.keys.key.write('sam’s vault key');
    await sam.stores.keys.marker.write('{"for":"sam"}');
    const pat = await app.accounts.open(FIRST);
    if (!pat) throw new Error('Pat isn’t signed in');
    return { ...held, ...app, sam, pat };
  }
  const NOTHING = { note: null, secure: {}, files: {} };

  it('of one deletes all of it, and touches no other', async () => {
    const held = await two();
    const { slot } = held.sam.stores;
    const before = held.keeps(FIRST);
    await held.accounts.leave(held.sam, false);
    expect(held.keeps(slot)).toEqual(NOTHING);
    expect(held.keeps(FIRST)).toEqual(before);
    expect(await held.list.slots()).toEqual([FIRST]);
    expect(held.outside).toEqual([{ slot, byServer: false, last: false }]);
    expect((await held.accounts.start())?.stores.slot).toBe(FIRST);
  });

  it('of the first leaves the second, and then of that leaves nobody', async () => {
    const held = await two();
    const { slot } = held.sam.stores;
    const before = held.keeps(slot);
    await held.accounts.leave(held.pat, false);
    expect(held.keeps(FIRST)).toEqual(NOTHING);
    expect(held.keeps(slot)).toEqual(before);
    const next = await held.start().accounts.start();
    expect(next?.stores.slot).toBe(slot);
    await held.accounts.leave(held.sam, false);
    expect(held.outside.at(-1)).toMatchObject({ slot, last: true });
    expect(await held.start().accounts.start()).toBeNull();
  });

  it('by the server keeps the account’s pages, changes and settings for its next sign-in', async () => {
    const held = await two();
    const { slot } = held.sam.stores;
    held.end(held.sam.session);
    await held.accounts.leave(held.sam, true);
    expect(await held.sam.stores.kept.changesNotSent()).toBe(1);
    expect(held.keeps(slot).secure).toEqual({ [accountKey(slot, 'autoLock')]: '{"idle":1}' });
    expect((await held.accounts.start())?.stores.slot).toBe(FIRST);
    // Pat's sign-in deletes none of it, and Sam's takes it up again.
    await held.accounts.place(held.session(HOME, PAT, 'pat again'));
    expect(await held.sam.stores.kept.changesNotSent()).toBe(1);
    const again = await held.start().accounts.place(held.session(WORK, SAM, 'sam again'));
    expect(again.stores.slot).toBe(slot);
    expect(await again.stores.kept.changesNotSent()).toBe(1);
  });

  it('never opens the one just left again, though its store wouldn’t clear', async () => {
    const held = await two();
    await held.accounts.used(held.sam);
    held.state.left = 0;
    await held.accounts.leave(held.sam, false);
    expect((await held.accounts.start(held.sam.stores.slot))?.stores.slot).toBe(FIRST);
    await held.accounts.leave(held.pat, false);
    expect((await held.accounts.start(FIRST))?.stores.slot).not.toBe(FIRST);
  });

  it('keeps a session a change on the server gives meanwhile with the account it is for', async () => {
    const held = await two();
    const { slot, turns } = held.sam.stores;
    const before = held.keeps(FIRST);
    // Pat's is open by now: Sam's password change is answered late.
    const next = held.session(WORK, SAM, 'swapped');
    await turns.keep(held.sam.session, next, { ...held.sam.session });
    expect(held.keeps(FIRST)).toEqual(before);
    expect(JSON.parse(held.secure.get(accountKey(slot, 'session')) ?? '')).toEqual(next);
  });

  it('gives every screen of an account one session, so a cookie answered late reaches the open one', async () => {
    const held = await two();
    const { slot, turns } = held.sam.stores;
    // A password change is under way as Pat's opens, and answered once Sam's is open again.
    const again = await held.accounts.open(slot);
    expect(again?.session).toBe(held.sam.session);
    if (!again) return;
    const next = held.session(WORK, SAM, 'swapped');
    const before = { ...held.sam.session };
    const keeping = turns.keep(held.sam.session, next, before);
    held.sam.session.cookie = next.cookie;
    await keeping;
    await held.accounts.leave(again, false);
    // Nothing of it is left to open at the next start.
    expect(held.keeps(slot)).toEqual(NOTHING);
    expect(await held.start().accounts.open(slot)).toBeNull();
  });

  it('goes on with whichever cookie came last, of a sign-in again and a change answered late', async () => {
    const held = await two();
    const { stores, session } = held.sam;
    const stored = () => JSON.parse(held.secure.get(accountKey(stores.slot, 'session')) ?? '{}');
    const again = await held.accounts.place(held.session(WORK, SAM, 'again'));
    expect(again.session).toBe(session);
    expect(stored().cookie).toBe(session.cookie);
    // A password change sent with the cookie before ends every other session: its own is the one left.
    const late = held.session(WORK, SAM, 'late');
    const placing = held.accounts.place(held.session(WORK, SAM, 'third'));
    const keeping = stores.turns.keep(session, late, { ...session });
    await Promise.all([keeping, placing]);
    expect(session.cookie).toBe(stored().cookie);
    // Signing out leaves neither.
    await held.accounts.leave({ stores, session }, false);
    expect(held.keeps(stores.slot)).toEqual(NOTHING);
  });

  it('tells the screen of an account open that a sign-in gave it a new cookie', async () => {
    const held = await two();
    const { stores, session } = held.pat;
    const swaps = swapsOf(session, stores.turns.keep);
    let asked = 0;
    swaps.subscribe(() => (asked += 1));
    expect(swaps.unsure()).toBe(false);
    await held.accounts.place(held.session(HOME, PAT, 'again'));
    expect(session.cookie).toBe('s=again');
    // A refusal of the cookie before is then asked about again, not taken for a sign-out.
    expect(swaps.unsure()).toBe(true);
    expect(asked).toBe(1);
    expect(swapsOf(session, stores.turns.keep)).toBe(swaps);
  });

  it('keeps the changes of a session signed in after signing out', async () => {
    const held = await two();
    await held.accounts.leave(held.sam, true);
    const again = await held.accounts.place(held.session(WORK, SAM, 'again'));
    const opened = await held.accounts.open(again.stores.slot);
    expect(opened?.session).toBe(again.session);
    const next = held.session(WORK, SAM, 'swapped');
    await again.stores.turns.keep(again.session, next, { ...again.session });
    expect(held.ended).not.toContain(next.cookie);
  });

  it('keeps no session given late for one opened before, once signed out', async () => {
    const held = await two();
    const { slot, turns } = held.sam.stores;
    // Opened again since, as after switching away and back: another object for the same session.
    const again = await held.accounts.open(slot);
    if (!again) throw new Error('Sam isn’t signed in');
    await held.accounts.leave(again, false);
    const late = held.session(WORK, SAM, 'late');
    expect(turns.keep(held.sam.session, late, { ...held.sam.session })).toBe('left');
    expect(held.secure.has(accountKey(slot, 'session'))).toBe(false);
    expect(held.ended).toContain(late.cookie);
  });

  it('keeps an account listed until its key behind the check is surely gone', async () => {
    const held = await two();
    const { slot, keys } = held.sam.stores;
    const clear = keys.key.clear;
    keys.key.clear = async () => {
      throw new Error('Keychain busy');
    };
    await held.accounts.leave(held.sam, false);
    expect(await held.list.slots()).toContain(slot);
    keys.key.clear = clear;
    await held.accounts.open(slot);
    expect(await held.list.slots()).toEqual([FIRST]);
    expect(held.keeps(slot)).toEqual(NOTHING);
  });

  it('ends what the account’s own work keeps after it, and no other’s', async () => {
    const held = await two();
    const sams = held.sam.stores.kept.forSession().content;
    const pats = held.pat.stores.kept.forSession().content;
    await held.accounts.leave(held.sam, false);
    await expect(sams.items.write('late', bytes('Sam’s'))).rejects.toThrow('Signed out since');
    await pats.items.write('late', bytes('Pat’s'));
    expect(held.keeps(FIRST).files['items/late']).toBe('Pat’s');
  });

  it('cut short anywhere is finished at the next start, with the other untouched', async () => {
    for (let after = 0; ; after += 1) {
      const held = await two();
      const { slot } = held.sam.stores;
      const before = held.keeps(FIRST);
      held.state.left = after;
      await held.accounts.leave(held.sam, false);
      const done = held.state.left > 0;
      held.state.left = Infinity;
      expect(held.keeps(FIRST), `closed after ${after}`).toEqual(before);
      if (after > 0) {
        // Noted before anything else: never opened again.
        const app = held.start();
        expect((await app.accounts.start())?.stores.slot, `after ${after}`).toBe(FIRST);
        expect(await app.accounts.open(slot)).toBeNull();
        expect(held.keeps(slot), `after ${after}`).toEqual(NOTHING);
        // What it left outside its stores went with it, whichever start finished it.
        expect([...held.outside, ...app.outside]).toContainEqual({
          slot,
          byServer: false,
          last: false,
        });
        expect(await app.list.slots()).toEqual([FIRST]);
        expect(held.keeps(FIRST)).toEqual(before);
      }
      if (done) break;
    }
  });
});

describe('the list of accounts', () => {
  it('says each, signed in or out, with the changes that wait in it', async () => {
    const held = updated();
    const { accounts } = held.start();
    // From before the app kept several, its email comes with its server's next answer.
    expect(await accounts.list()).toEqual([
      {
        slot: FIRST,
        state: 'signedIn',
        server: HOME,
        name: 'Pat',
        email: null,
        avatar: null,
        notSent: 1,
      },
    ]);
    const sam = await accounts.place(held.session(WORK, SAM, 'sam'));
    const { slot } = sam.stores;
    await sam.stores.kept.forSession().content.queue.write('eBBBB', bytes('a change'));
    await accounts.leave(sam, true);
    expect((await accounts.list()).at(-1)).toMatchObject({
      slot,
      state: 'signedOut',
      email: SAM.email,
      server: WORK,
      notSent: 1,
    });
    // Signed out by the person, it is gone.
    const pat = await accounts.open(FIRST);
    if (pat) await accounts.leave(pat, false);
    expect((await accounts.list()).map((each) => each.slot)).toEqual([slot]);
  });

  it('has nobody on a new phone', async () => {
    expect(await phone().start().accounts.list()).toEqual([]);
  });

  it('says one that can’t be read, beside the others', async () => {
    const held = updated();
    const sam = await held.start().accounts.place(held.session(WORK, SAM, 'sam'));
    const { slot } = sam.stores;
    for (const part of [accountKey(slot, 'session'), `${slot}/note`, `${slot}/own`]) {
      held.state.unreadable = (name) => name.startsWith(part);
      const listed = await held.start().accounts.list();
      expect(
        listed.map(({ state }) => state),
        part,
      ).toEqual(['signedIn', 'unread']);
    }
    held.state.unreadable = (name) => name.startsWith(`${slot}/queue`);
    expect((await held.start().accounts.list()).at(-1)?.notSent).toBeNull();
  });

  it('forgets one signed out, all of it and no other, wherever it is cut short', async () => {
    for (let after = 0; ; after += 1) {
      const held = updated();
      const app = held.start();
      const sam = await app.accounts.place(held.session(WORK, SAM, 'sam'));
      const { slot } = sam.stores;
      await sam.stores.kept.forSession().content.queue.write('eBBBB', bytes('a change'));
      await app.accounts.leave(sam, true);
      const before = held.keeps(FIRST);
      held.state.left = after;
      const done = await app.accounts.forget(slot);
      const all = held.state.left > 0;
      held.state.left = Infinity;
      if (after > 0) {
        expect((await held.start().accounts.start())?.stores.slot).toBe(FIRST);
        const next = held.start();
        await next.accounts.open(slot);
        expect(held.keeps(slot), `closed after ${after}`).toEqual({
          note: null,
          secure: {},
          files: {},
        });
        expect((await next.accounts.list()).map((each) => each.slot)).toEqual([FIRST]);
      } else expect(done).toBe(false);
      expect(held.keeps(FIRST)).toEqual(before);
      if (all) break;
    }
  });
});

describe('an account whose session wouldn’t clear', () => {
  it.each([true, false])('is forgotten at the next start, session read %s', async (readable) => {
    const held = updated();
    const app = held.start();
    const sam = await app.accounts.place(held.session(WORK, SAM, 'sam'));
    const { slot, text } = sam.stores;
    text.session.clear = async () => {
      throw new Error('Keychain busy');
    };
    if (!readable) held.state.unreadable = (name) => name === accountKey(slot, 'session');
    expect(await app.accounts.forget(slot)).toBe(false);
    held.state.unreadable = () => false;
    const next = held.start();
    expect(await next.accounts.open(slot)).toBeNull();
    expect(held.keeps(slot)).toEqual({ note: null, secure: {}, files: {} });
    expect((await next.accounts.list()).map((each) => each.slot)).toEqual([FIRST]);
  });
});

describe('signing in to an account as its server ends the session open', () => {
  it('gives a session of its own, which tells it from the screen that is over', async () => {
    const held = updated();
    const { accounts } = held.start();
    const open = await accounts.start();
    if (!open) throw new Error('Nobody is signed in');
    const [, placed] = await Promise.all([
      accounts.leave(open, true),
      accounts.place(held.session(HOME, PAT, 'again')),
    ]);
    expect(placed.stores.slot).toBe(FIRST);
    expect(placed.session).not.toBe(open.session);
    expect((await held.start().accounts.start())?.session).toEqual(placed.session);
    expect(await placed.stores.kept.changesNotSent()).toBe(1);
  });
});

describe('signing in cut short', () => {
  it('anywhere changes no other account, and can be done again', async () => {
    for (let after = 0; ; after += 1) {
      const held = updated();
      const before = held.keeps(FIRST);
      const { accounts } = held.start();
      held.state.left = after;
      const placed = await accounts.place(held.session(WORK, SAM, 'sam')).catch(() => null);
      const done = placed !== null && held.state.left > 0;
      held.state.left = Infinity;
      expect(held.keeps(FIRST), `closed after ${after}`).toEqual(before);
      const app = held.start();
      expect((await app.accounts.start())?.stores.slot).toBeDefined();
      // Whatever was kept was listed first, so a fresh install finds it.
      const listed = held.secure.get(KEYS.accounts) ?? '[]';
      for (const key of held.secure.keys()) {
        const slot = /\.([0-9a-f]{16})$/.exec(key)?.[1];
        if (slot) expect(listed, key).toContain(slot);
      }
      const again = await app.accounts.place(held.session(WORK, SAM, 'sam again'));
      expect(await again.stores.kept.whose()).toMatchObject({ id: SAM.id });
      const sams = (await app.list.slots()).filter((slot) => slot !== FIRST);
      const signedIn = await Promise.all(sams.map((slot) => app.accounts.open(slot)));
      expect(signedIn.filter(Boolean), `closed after ${after}`).toHaveLength(1);
      expect(held.keeps(FIRST)).toEqual(before);
      if (done) break;
    }
  });
});

describe('an account that can’t be read', () => {
  async function two() {
    const held = updated();
    const app = held.start();
    const sam = await app.accounts.place(held.session(WORK, SAM, 'sam'));
    await app.accounts.used(sam);
    return { ...held, slot: sam.stores.slot };
  }

  it('keeps no other from opening, and nothing of it is deleted', async () => {
    const held = await two();
    const before = held.keeps(held.slot);
    for (const part of [`.${held.slot}`, `${held.slot}/note`, held.slot]) {
      held.state.unreadable = (name) => name.includes(part);
      expect((await held.start().accounts.start())?.stores.slot, part).toBe(FIRST);
      held.state.unreadable = () => false;
      expect(held.keeps(held.slot), part).toEqual(before);
    }
    // Read again, it opens as before.
    expect((await held.start().accounts.start())?.stores.slot).toBe(held.slot);
  });

  it('is still found where the list of accounts is damaged or can’t be read', async () => {
    const held = await two();
    held.secure.set(KEYS.accounts, '[not json');
    expect((await held.start().accounts.start())?.stores.slot).toBe(held.slot);
    held.state.unreadable = (name) => name === KEYS.accounts;
    const app = held.start();
    expect((await app.accounts.start())?.stores.slot).toBe(held.slot);
    // And no account is added to a list that can't be seen.
    await expect(app.accounts.place(held.session(HOME, SAM))).rejects.toThrow();
  });
});

describe('signing out with a session kept with another account’s stores', () => {
  /** Pat's pages and changes from before, and Sam signed in as the app was updated. */
  function crossed() {
    const held = updated();
    held.secure.set('wikistow.session', JSON.stringify(held.session(HOME, SAM, 'sam')));
    const { parts } = held.files(FIRST);
    return { ...held, pats: () => [...parts.queue.files.keys(), ...parts.items.files.keys()] };
  }

  it('ends that session alone, however far it gets', async () => {
    for (let after = 0; ; after += 1) {
      const held = crossed();
      const { accounts } = held.start();
      const open = await accounts.start();
      if (!open) throw new Error('Nobody is signed in');
      // Before its server said whose it is, as with no answer yet.
      held.state.left = after;
      await accounts.leave(open, false);
      const done = held.state.left > 0;
      held.state.left = Infinity;
      expect(held.pats(), `closed after ${after}`).toEqual(['eAAAA', 'page']);
      const next = await held.start().accounts.start();
      if (after > 0) expect(next, `closed after ${after}`).toBeNull();
      expect(held.pats(), `then started, after ${after}`).toEqual(['eAAAA', 'page']);
      if (done) break;
    }
  });

  it('keeps everything for its account, and the session’s own signs in to a slot of its own', async () => {
    const held = crossed();
    const { accounts } = held.start();
    const open = await accounts.start();
    if (!open) throw new Error('Nobody is signed in');
    const { kept } = open.stores;
    // What the open screen finds, and does: ends the session, as its server would.
    expect(await kept.keptFor(SAM, open.session, kept.signOuts())).toBe('other');
    await accounts.leave(open, true);
    const again = await accounts.place(held.session(HOME, SAM, 'again'));
    expect(again.stores.slot).not.toBe(FIRST);
    expect(held.pats()).toEqual(['eAAAA', 'page']);
    expect(await kept.whose()).toMatchObject({ id: PAT.id });
    expect((await accounts.place(held.session(HOME, PAT, 'back'))).stores.slot).toBe(FIRST);
  });

  it('deletes what is the account’s own, known by the last answer kept, with no answer now', async () => {
    const held = updated();
    held.state.offline = true;
    const { accounts } = held.start();
    const open = await accounts.start();
    if (open) await accounts.leave(open, false);
    expect(held.keeps(FIRST)).toEqual({ note: null, secure: {}, files: {} });
  });
});

describe('search by meaning’s model', () => {
  it('is wanted while an account has the search on, but for the one signed out of', async () => {
    const held = updated();
    const { accounts, list, stores } = held.start();
    const sam = await accounts.place(held.session(WORK, SAM));
    const all = async () => (await list.slots()).map(stores);
    expect(await meaningWanted(await all())).toBe(false);
    await sam.stores.text.meaning.write('1');
    expect(await meaningWanted(await all())).toBe(true);
    expect(await meaningWanted(await all(), FIRST)).toBe(true);
    expect(await meaningWanted(await all(), sam.stores.slot)).toBe(false);
  });
});
