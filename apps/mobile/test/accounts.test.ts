import { describe, expect, it } from 'vite-plus/test';
import { NotPlaced } from '../src/accounts.ts';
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

  it('that is open takes it in the session its requests go with', async () => {
    const held = updated();
    const { accounts } = held.start();
    const next = held.session(HOME, PAT, 'later');
    const taken: unknown[] = [];
    await accounts.place(next, { slot: FIRST, take: async (session) => void taken.push(session) });
    expect(taken).toEqual([next]);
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
        expect(await app.list.slots()).toEqual([FIRST]);
        expect(held.keeps(FIRST)).toEqual(before);
      }
      if (done) break;
    }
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

describe('a session kept with another account’s stores', () => {
  it('goes to its own, and what was kept stays for its account', async () => {
    // Pat's pages from before, and Sam signed in as the app was updated.
    const held = updated();
    const sams = held.session(HOME, SAM, 'sam');
    held.secure.set('wikistow.session', JSON.stringify(sams));
    const { accounts } = held.start();
    const open = await accounts.start();
    if (!open) throw new Error('Nobody is signed in');
    const { kept } = open.stores;
    expect(await kept.keptFor(SAM, open.session, kept.signOuts())).toBe('other');
    const moved = await accounts.moved(open);
    expect(moved.stores.slot).not.toBe(FIRST);
    expect(moved.session).toEqual(sams);
    expect(held.ended).toEqual([]);
    expect(await kept.changesNotSent()).toBe(1);
    expect(await kept.whose()).toMatchObject({ id: PAT.id });
    // Pat's is signed out, and the app opens on Sam's.
    expect((await held.start().accounts.start())?.stores.slot).toBe(moved.stores.slot);
    expect(held.secure.has('wikistow.session')).toBe(false);
  });
});
