import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  accountRoutes,
  contactsRoutes,
  systemRoutes,
  type SealedContacts,
} from '@wikistow/contracts';
import {
  ACCOUNT_SETTINGS_NAMESPACE,
  accountSettings,
  accountSettingsIn,
  applyContactsChange,
  closeSession,
  contactsHash,
  FavouritesFull,
  generateIdentity,
  IdentityId,
  InstallationId,
  keyHash,
  MAX_FAVOURITES,
  memoryKeptStore,
  newContactsPayloads,
  newId,
  openContacts,
  openKeptSession,
  openSession,
  PageId,
  queueOperations,
  saveContacts,
  SpaceId,
  utf8,
  withAccountSettings,
  type AccountSettingsChange,
  type ContactsPayloads,
  type Favourite,
  type KeptFile,
  type KeptStore,
  type PrivateContacts,
  type PrivateIdentity,
  type UnlockedVault,
} from '../src/index.ts';
import { ApiError, type ApiClient } from '../src/api/client.ts';
import { keepSetting, sealSettingsAgain, waitingSettings } from '../src/kept-settings.ts';
import { keptSealer } from '../src/kept-store.ts';
import { prepareRotation } from '../src/operations/replace-keys.ts';
import { directoryEntry } from './support/testing.ts';

const spaceId = SpaceId.parse('space');
const page = (id: string): Favourite => ({ kind: 'page', id: PageId.parse(id), spaceId });
const add = (id: string, after?: string | null): AccountSettingsChange => ({
  kind: 'favourite-add',
  favourite: page(id),
  ...(after !== undefined && { after: after === null ? null : PageId.parse(after) }),
});
const remove = (id: string): AccountSettingsChange => ({
  kind: 'favourite-remove',
  id: PageId.parse(id),
});
const move = (id: string, after: string | null): AccountSettingsChange => ({
  kind: 'favourite-move',
  id: PageId.parse(id),
  after: after === null ? null : PageId.parse(after),
});
const ids = ({ favourites }: { favourites: readonly Favourite[] }) => favourites.map((f) => f.id);

describe('account settings in the record', () => {
  let seq = 0;
  const apply = (own: PrivateContacts, ...changes: AccountSettingsChange[]) =>
    withAccountSettings(own, {
      changes: changes.map((change) => ({ sender: 'here', seq: ++seq, change })),
    });
  const empty = newContactsPayloads().private;

  it('adds, moves, replaces and removes favourites on top of what is there', () => {
    const three = apply(empty, add('a'), add('b'), add('c', null), add('a', null));
    expect(ids(accountSettingsIn(three))).toEqual(['c', 'a', 'b']);
    expect(ids(accountSettingsIn(apply(three, move('c', 'b'))))).toEqual(['a', 'b', 'c']);
    // The favourite it went after is gone by then: before the one it went before.
    const beside = { ...move('b', 'gone'), before: PageId.parse('a') } as AccountSettingsChange;
    expect(ids(accountSettingsIn(apply(three, beside)))).toEqual(['c', 'b', 'a']);
    expect(ids(accountSettingsIn(apply(three, move('b', 'gone'))))).toEqual(['c', 'a', 'b']);
    // Nor does a move bring back one another device removed.
    expect(ids(accountSettingsIn(apply(three, remove('a'), move('a', null))))).toEqual(['c', 'b']);
    const replaced: AccountSettingsChange = {
      kind: 'favourite-replace',
      id: PageId.parse('a'),
      with: page('d'),
    };
    // Two devices finding a page moved both say so.
    expect(ids(accountSettingsIn(apply(three, replaced, replaced)))).toEqual(['c', 'd', 'b']);
    expect(ids(accountSettingsIn(apply(three, add('d'), replaced)))).toEqual(['c', 'b', 'd']);
  });

  it('keeps what it can’t read, and skips it', () => {
    const newer = { kind: 'view', id: 'v', query: 'x' };
    const own: PrivateContacts = {
      ...empty,
      extensions: {
        other: 1,
        [ACCOUNT_SETTINGS_NAMESPACE]: {
          later: [1],
          favourites: [{ ...page('a'), label: 'mine' }, newer],
          dailyNotes: { future: true },
        },
      },
    };
    expect(accountSettingsIn(own)).toEqual({ favourites: [page('a')], dailyNotes: null });
    const next = apply(own, add('b'), move('a', 'b'));
    expect(next.extensions).toMatchObject({
      other: 1,
      [ACCOUNT_SETTINGS_NAMESPACE]: {
        later: [1],
        favourites: [newer, page('b'), { ...page('a'), label: 'mine' }],
        dailyNotes: { future: true },
      },
    });
  });

  it('applies each change once, and is the same object when it holds them all', () => {
    const first = { sender: 'here', seq: 1, change: add('a') };
    const own = withAccountSettings(empty, { changes: [first] });
    const removed = withAccountSettings(own, {
      changes: [{ sender: 'elsewhere', seq: 1, change: remove('a') }],
    });
    expect(withAccountSettings(removed, { changes: [first] })).toBe(removed);
    const base: ContactsPayloads = { ...newContactsPayloads(), private: removed };
    expect(applyContactsChange(base, { kind: 'account-settings', changes: [first] })).toBe(base);
  });
});

const installationId = InstallationId.parse('test-installation');

/** One person's record on a server: a compare-and-swap, as `putContacts` is, which can be cut off. */
function server() {
  const versions: SealedContacts[] = [];
  const state = {
    versions,
    /** What happens to the next requests: `before` never arrives, `after` loses its answer. */
    cut: null as null | 'before' | 'after',
    /** Runs before each write is stored. */
    onPut: async () => {},
    /** Runs once each is stored, before its answer. */
    onStored: async () => {},
    puts: 0,
  };
  const call = async (
    route: unknown,
    input: {
      query?: { after?: number };
      body?: { expectedVersion: number; record: SealedContacts };
    },
    options?: { signal?: AbortSignal },
  ) => {
    const offline = () => new ApiError(0, 'network', 'No answer');
    if (state.cut === 'before') throw offline();
    if (route === systemRoutes.installation) return { installationId, restore: null };
    if (route === accountRoutes.me) return {};
    if (route === contactsRoutes.getContacts) {
      const after = input.query?.after ?? versions.length;
      const chain = versions.slice(after).map(({ record, signature }) => ({ record, signature }));
      return structuredClone({ record: versions.at(-1) ?? null, chain });
    }
    if (route !== contactsRoutes.putContacts) throw new Error('Not served here');
    state.puts++;
    const given = Promise.withResolvers<never>();
    given.promise.catch(() => {});
    options?.signal?.addEventListener('abort', () => given.reject(offline()));
    await Promise.race([state.onPut(), given.promise]);
    if (input.body!.expectedVersion !== versions.length) {
      throw new ApiError(409, 'stale-head', 'Changed');
    }
    versions.push(structuredClone(input.body!.record));
    const version = versions.length;
    await state.onStored();
    if (state.cut === 'after') throw offline();
    return { version };
  };
  return { ...state, state, api: { call } as unknown as ApiClient };
}

const person = (): PrivateIdentity => generateIdentity({ kind: 'human', id: newId(IdentityId) });
const vaultOf = (identity: PrivateIdentity, retired: PrivateIdentity[] = []) =>
  ({ identity, retired, accountId: 'account' }) as unknown as UnlockedVault;

function memoryFile(): KeptFile {
  let kept: Uint8Array | null = null;
  return {
    read: async () => kept,
    write: async (sealed) => {
      kept = sealed;
    },
  };
}

/** A device of `identity`'s: its stores outlast its sessions, and its tabs share them. */
function device(api: ApiClient, identity: PrivateIdentity) {
  const content: KeptStore = memoryKeptStore();
  const file = memoryFile();
  const copy = () => ({
    ...identity,
    boxSecretKey: identity.boxSecretKey.slice(),
    signSecretKey: identity.signSecretKey.slice(),
  });
  return {
    content,
    file,
    open: () => openSession(api, vaultOf(copy()), { kept: file, content }),
    openOffline: async () => {
      const opened = await openKeptSession(api, vaultOf(copy()), {
        kept: file,
        content,
        vaultVersion: 1,
      });
      if (!opened) throw new Error('Nothing kept');
      return opened;
    },
  };
}

/** What waits on a device, as a backup of it would hold. */
const itemsOf = async ({ queue }: KeptStore) =>
  Promise.all(
    (await queue.list()).map(async ({ name }) => [name, (await queue.read(name))!] as const),
  );

const accept = () => {
  const id = newId(IdentityId);
  const owner = { id, keyHash: keyHash(generateIdentity({ kind: 'human', id }).public) };
  return { kind: 'accept-owner' as const, spaceId: newId(SpaceId), owner } as never;
};

describe('account settings in a session', () => {
  it('shows a change made offline at once, after a restart too, and sends it once', async () => {
    const { state, api } = server();
    const identity = person();
    const phone = device(api, identity);
    const first = await phone.open();
    await saveContacts(first, [accept()]);
    await accountSettings(first).change(add('a'));
    expect(await accountSettings(first).send()).toBe('sent');
    state.cut = 'before';
    const heard = vi.fn<() => void>();
    accountSettings(first).subscribe(heard);
    await accountSettings(first).change(add('b'));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(accountSettings(first).get()).toMatchObject({ waiting: true, ready: true });
    expect(ids(accountSettings(first).get())).toEqual(['a', 'b']);
    expect(await accountSettings(first).send()).toBe('offline');
    // Counted before a vault opens, for the warning before signing out.
    expect(await queueOperations.queuedChanges(phone.content)).toBe(1);
    // Nothing readable is kept.
    for (const { name } of await phone.content.queue.list()) {
      const bytes = await phone.content.queue.read(name);
      expect(Buffer.from(bytes!).toString('latin1')).not.toContain('favourite');
    }
    closeSession(first);

    const again = accountSettings(await phone.openOffline());
    await again.heard();
    expect(ids(again.get())).toEqual(['a', 'b']);
    expect(again.get().waiting).toBe(true);
    // Not until the session is confirmed.
    state.cut = null;
    expect(await again.send()).toBe('offline');

    const online = accountSettings(await phone.open());
    const puts = state.puts;
    expect(await online.send()).toBe('sent');
    expect(await online.send()).toBe('sent');
    expect(state.puts).toBe(puts + 1);
    expect(online.get().waiting).toBe(false);
    expect(await queueOperations.queuedChanges(phone.content)).toBe(0);
    expect(ids(accountSettings(await device(api, identity).open()).get())).toEqual(['a', 'b']);
  });

  it('merges what two devices changed, and never applies one twice after a lost answer', async () => {
    const { state, api } = server();
    const identity = person();
    const phone = device(api, identity);
    const laptop = device(api, identity);
    const onPhone = accountSettings(await phone.open());
    const onLaptop = accountSettings(await laptop.open());
    await onPhone.change(add('a'));
    state.cut = 'after';
    expect(await onPhone.send()).toBe('offline');
    state.cut = null;
    expect(onPhone.get().waiting).toBe(true);
    // The laptop, which had read no record, adds one of its own, then takes the phone's out.
    await onLaptop.change(add('b'));
    expect(await onLaptop.send()).toBe('sent');
    expect(ids(onLaptop.get())).toEqual(['a', 'b']);
    await onLaptop.change(remove('a'));
    expect(await onLaptop.send()).toBe('sent');
    const versions = state.versions.length;
    expect(await onPhone.send()).toBe('sent');
    expect(ids(onPhone.get())).toEqual(['b']);
    expect(onPhone.get().waiting).toBe(false);
    // It held the change already: no version was written for it.
    expect(state.versions).toHaveLength(versions);
  });

  it('keeps both tabs’ changes, and shows each what the other sent', async () => {
    const { api } = server();
    const browser = device(api, person());
    const one = accountSettings(await browser.open());
    const two = accountSettings(await browser.open());
    one.onKept(() => void two.heard());
    // Taken out in a tab that hasn't heard it was added.
    const quiet = accountSettings(await browser.open());
    await quiet.heard();
    await one.change(add('c'));
    await quiet.change(remove('c'));
    await Promise.all([one.change(add('a')), two.change(add('b'))]);
    await two.heard();
    expect(ids(two.get()).toSorted()).toEqual(['a', 'b']);
    const seen: string[][] = [];
    two.subscribe(() => seen.push(ids(two.get()).toSorted()));
    expect(await one.send()).toBe('sent');
    await two.heard();
    expect(two.get().waiting).toBe(false);
    // Never without them, while its own record didn't hold them yet.
    expect(seen.every((shown) => shown.length === 2)).toBe(true);
    await two.change(remove('a'));
    expect(await two.send()).toBe('sent');
    expect(ids(two.get())).toEqual(['b']);
  });

  it('neither holds up nor fails a write about keys, which never carries it', async () => {
    const { state, api } = server();
    const ctx = await device(api, person()).open();
    const settings = accountSettings(ctx);
    await settings.change(add('a'));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let hang = true;
    state.onPut = () => {
      const now = hang;
      hang = false;
      return now ? held : Promise.resolve();
    };
    const sending = settings.send();
    await vi.waitFor(() => expect(state.puts).toBe(1));
    await saveContacts(ctx, [accept()]);
    expect(state.versions).toHaveLength(1);
    expect(accountSettingsIn(ctx.contacts.book.payloads.private).favourites).toEqual([]);
    release();
    expect(await sending).toBe('sent');
    // The session's record is the newest, with both.
    expect(ctx.contacts.book.mark?.contactsHash).toBe(contactsHash(state.versions[1]!.record));
    expect(ctx.contacts.book.payloads.shared.spaceOwners).toHaveLength(1);
    expect(ids(accountSettingsIn(ctx.contacts.book.payloads.private))).toEqual(['a']);
  });

  it('never puts back an older record when its answer comes after later writes', async () => {
    const { state, api } = server();
    const ctx = await device(api, person()).open();
    const settings = accountSettings(ctx);
    await settings.change(add('a'));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    state.onStored = () => (state.versions.length === 1 ? held : Promise.resolve());
    const sending = settings.send();
    await vi.waitFor(() => expect(state.versions).toHaveLength(1));
    await saveContacts(ctx, [accept()]);
    await saveContacts(ctx, [accept()]);
    release();
    expect(await sending).toBe('sent');
    expect(ctx.contacts.book.mark?.version).toBe(3);
    expect(ctx.contacts.book.payloads.shared.spaceOwners).toHaveLength(2);
    expect(settings.get()).toMatchObject({ favourites: [page('a')], waiting: false });
    expect(state.versions).toHaveLength(3);
  });

  it('takes each of a few quick changes on top of the one before', async () => {
    const { api } = server();
    const kept = accountSettings(await device(api, person()).open());
    const direct = accountSettings(await openSession(server().api, vaultOf(person())));
    for (const settings of [kept, direct]) {
      await Promise.all([
        settings.change(add('a')),
        settings.change(remove('a')),
        settings.change(add('b')),
        settings.change(add('b')),
      ]);
      expect(ids(settings.get())).toEqual(['b']);
    }
  });

  it('sends what a device restored from a backup changes, whatever it sent before', async () => {
    const { api } = server();
    const phone = device(api, person());
    const { queue } = phone.content;
    const first = accountSettings(await phone.open());
    await first.change(add('a'));
    const backup = await itemsOf(phone.content);
    await first.send();
    await first.change(add('b'));
    await first.change(remove('a'));
    await first.send();
    for (const [name, sealed] of backup) await queue.write(name, sealed);
    const restored = accountSettings(await phone.open());
    await restored.change(add('c'));
    expect(await restored.send()).toBe('sent');
    // The change in the backup had landed: it doesn't bring `a` back.
    expect(ids(restored.get())).toEqual(['b', 'c']);
  });

  it('gives up a write under way when keys are replaced, or the vault locks', async () => {
    vi.useFakeTimers();
    try {
      const { state, api } = server();
      const ctx = await device(api, person()).open();
      const settings = accountSettings(ctx);
      await settings.change(add('a'));
      state.onPut = () => new Promise(() => {});
      const sending = settings.send();
      await vi.waitFor(() => expect(state.puts).toBe(1));
      let held = false;
      const holding = settings.hold(1_000).then(() => (held = true));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(held).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await holding;
      expect(await sending).toBe('offline');
      const again = settings.send();
      await vi.waitFor(() => expect(state.puts).toBe(2));
      closeSession(ctx);
      expect(await again).toBe('offline');
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the pins of the record it wrote on top of', async () => {
    const { api } = server();
    const identity = person();
    const here = await device(api, identity).open();
    const there = await device(api, identity).open();
    const fern = person();
    there.trust.use(directoryEntry(fern.public, 'Fern'));
    await saveContacts(there);
    await accountSettings(here).change(add('a'));
    expect(await accountSettings(here).send()).toBe('sent');
    expect(here.trust.check(fern.public).kind).toBe('pinned');
  });

  it('keeps the record it wrote with its mark, for the next offline unlock', async () => {
    const { api } = server();
    const phone = device(api, person());
    const ctx = await phone.open();
    await accountSettings(ctx).change(add('a'));
    expect(await accountSettings(ctx).send()).toBe('sent');
    closeSession(ctx);
    const offline = accountSettings(await phone.openOffline());
    await offline.heard();
    expect(offline.get()).toMatchObject({ favourites: [page('a')], waiting: false });
  });

  it('refuses one favourite too many, and lets go of a change that changes nothing', async () => {
    const { state, api } = server();
    const ctx = await device(api, person()).open();
    const settings = accountSettings(ctx);
    const changes = Array.from({ length: MAX_FAVOURITES }, (_, i) => ({
      sender: 'elsewhere',
      seq: i + 1,
      change: add(`p${i}`),
    }));
    await saveContacts(ctx, [{ kind: 'account-settings', changes }]);
    // The most a person can have, with a daily notes folder, is small beside the 1 MB a write may be.
    expect(JSON.stringify(state.versions[0]).length).toBeLessThan(32 * 1024);
    await expect(settings.change(add('more'))).rejects.toThrow(FavouritesFull);
    await settings.change(add('p3'));
    await settings.change({ kind: 'daily-notes', dailyNotes: null });
    expect(settings.get().waiting).toBe(false);
    await settings.change(remove('p3'));
    await settings.change(add('more'));
    expect(ids(settings.get())).toHaveLength(MAX_FAVOURITES);
  });

  it('sends at once, or fails, on a device that keeps nothing', async () => {
    const { state, api } = server();
    const ctx = await openSession(api, vaultOf(person()));
    const settings = accountSettings(ctx);
    await settings.change(add('a'));
    expect(state.versions).toHaveLength(1);
    state.cut = 'before';
    await expect(settings.change(add('b'))).rejects.toThrow('No answer');
    expect(ids(settings.get())).toEqual(['a']);
  });

  it('never takes a list it can’t read for an empty one', async () => {
    const { state, api } = server();
    state.cut = null;
    const phone = device(api, person());
    const settings = accountSettings(await phone.open());
    await settings.change(add('a'));
    const read = phone.content.queue.read;
    // As the desktop app's files answer a read that failed.
    phone.content.queue.read = async () => null;
    await expect(settings.change(add('b'))).rejects.toThrow('could not be read');
    phone.content.queue.read = read;
    await settings.change(add('c'));
    expect(ids(settings.get())).toEqual(['a', 'c']);
  });

  it('waits while keys are replaced, and moves to the new key', async () => {
    const { state, api } = server();
    const identity = person();
    const phone = device(api, identity);
    const ctx = await phone.open();
    const settings = accountSettings(ctx);
    // Its preparation reads agents this server doesn't serve: held from its first step.
    await prepareRotation(ctx, {
      vault: vaultOf(identity),
      crypto: {} as never,
      passphrase: 'new',
      keep: [],
    }).catch(() => {});
    await settings.change(add('a'));
    const sent = await settings.send();
    expect(sent).toEqual({ later: expect.any(Number) as number });
    expect(state.puts).toBe(0);

    const next = generateIdentity({ kind: 'human', id: identity.public.id, keyVersion: 2 });
    const { queue } = phone.content;
    const old = await itemsOf(phone.content);
    const unlock = async () => {
      const after = await openSession(server().api, vaultOf(next, [identity]), {
        content: phone.content,
      });
      await accountSettings(after).heard();
      return accountSettings(after);
    };
    const after = await unlock();
    expect(ids(after.get())).toEqual(['a']);
    await after.change(add('b'));
    // A run that stopped before removing the old copy: each counts once, in the order made.
    for (const [name, sealed] of old) await queue.write(name, sealed);
    const again = await unlock();
    expect(ids(again.get())).toEqual(['a', 'b']);
    // Its keys wiped as it is read, as by a lock meanwhile, it stays for the next unlock.
    for (const [name, sealed] of old) await queue.write(name, sealed);
    const { name: named } = keptSealer({ identity, installationId });
    const wiped = { ...identity, boxSecretKey: new Uint8Array(32) };
    const from = { ...keptSealer({ identity: wiped, installationId }), name: named };
    const to = keptSealer({ identity: next, installationId });
    const listed = new Set(old.map(([name]) => name));
    await sealSettingsAgain(phone.content, { from, to }, listed);
    for (const [name] of old) expect(await queue.read(name)).not.toBeNull();
    await unlock();
    // Nothing is left under the old key.
    const names = new Set((await queue.list()).map((item) => item.name));
    expect(old.filter(([name]) => names.has(name))).toEqual([]);
  });

  it('keeps a session’s changes in order as they move to a new key in two goes', async () => {
    const { queue } = memoryKeptStore();
    const [from, to] = [person(), person()].map((identity) =>
      keptSealer({ identity, installationId }),
    );
    const move = async () => {
      const listed = new Set((await queue.list()).map((item) => item.name));
      await sealSettingsAgain({ queue }, { from: from!, to: to! }, listed);
    };
    const [one, two] = ['a', 'b'].map((id, i) => ({ sender: 's', seq: i + 1, change: add(id) }));
    await keepSetting({ queue }, from!, one!);
    await move();
    // The session was still open under the earlier key.
    await keepSetting({ queue }, from!, two!);
    await move();
    expect(await waitingSettings({ queue }, to!)).toEqual([one, two]);
  });

  it('refuses a change behind one of a kind it doesn’t know, which stays', async () => {
    const { api } = server();
    const identity = person();
    const phone = device(api, identity);
    const settings = accountSettings(await phone.open());
    await settings.change(add('a'));
    const sealer = keptSealer({ identity, installationId });
    const { name } = (await phone.content.queue.list())[0]!;
    const newer = { sender: 'newer', seq: 1, change: { kind: 'view' } };
    const sealed = sealer.seal(name, utf8(JSON.stringify({ changes: [newer] })));
    await phone.content.queue.write(name, sealed);
    await expect(settings.change(add('b'))).rejects.toThrow('newer version');
    expect(await phone.content.queue.read(name)).toEqual(sealed);
  });

  it('follows a newer record read for the plugins, without the session taking it', async () => {
    const { api } = server();
    const identity = person();
    const here = await device(api, identity).open();
    const there = accountSettings(await device(api, identity).open());
    await there.change(add('a'));
    await there.send();
    const { readNewerContacts } = await import('../src/index.ts');
    const book = await readNewerContacts(here);
    accountSettings(here).observe(book!);
    expect(ids(accountSettings(here).get())).toEqual(['a']);
    expect(here.contacts.book.mark).toBeNull();
  });

  it('is sealed to the person alone', async () => {
    const { state, api } = server();
    const identity = person();
    const settings = accountSettings(await device(api, identity).open());
    await settings.change({
      kind: 'daily-notes',
      dailyNotes: { spaceId, folderId: null, template: null },
    });
    await settings.send();
    const opened = openContacts({
      reader: identity,
      owner: identity.public,
      installationId,
      sealed: state.versions[0],
    });
    expect(accountSettingsIn(opened.private!).dailyNotes).toEqual({
      spaceId,
      folderId: null,
      template: null,
    });
    expect(JSON.stringify(opened.shared)).not.toContain(ACCOUNT_SETTINGS_NAMESPACE);
  });
});

describe('sending account settings', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reads what waits again after a read that failed, offline too', async () => {
    const { state, api } = server();
    const phone = device(api, person());
    const first = await phone.open();
    await saveContacts(first, [accept()]);
    await accountSettings(first).change(add('a'));
    closeSession(first);
    state.cut = 'before';
    const { read } = phone.content.queue;
    const opened = await phone.openOffline();
    phone.content.queue.read = async () => null;
    const settings = accountSettings(opened);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settings.get()).toMatchObject({ favourites: [], ready: false });
    phone.content.queue.read = read;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settings.get()).toMatchObject({ favourites: [page('a')], ready: true });
  });

  it('leaves a key declined whose decline is still to be written', async () => {
    const { state, api } = server();
    const session = await device(api, person()).open();
    await saveContacts(session, [accept()]);
    const fern = generateIdentity({ kind: 'human', id: newId(IdentityId) }).public;
    session.trust.declineKey(fern);
    state.cut = 'before';
    await expect(saveContacts(session)).rejects.toThrow();
    expect(session.contacts.pending).toHaveLength(1);
    state.cut = null;
    await accountSettings(session).change(add('a'));
    expect(await accountSettings(session).send()).toBe('sent');
    // The record written holds the favourite, and not the decline yet.
    expect(session.contacts.book.payloads.shared.removed).toEqual([]);
    expect(session.trust.check(fern).kind).toBe('removed');
    await saveContacts(session);
    expect(session.contacts.book.payloads.shared.removed).toHaveLength(1);
    expect(session.trust.check(fern).kind).toBe('removed');
  });

  it('sends what another tab made and closed on', async () => {
    const { state, api } = server();
    const browser = device(api, person());
    const [one, two] = [await browser.open(), await browser.open()];
    const stop = accountSettings(two).sendWhile();
    await vi.advanceTimersByTimeAsync(0);
    await accountSettings(one).change(add('a'));
    closeSession(one);
    await accountSettings(two).heard();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.versions).toHaveLength(1);
    stop();
  });

  it('sends a few changes in a row as one version, and tries a failed send again', async () => {
    const { state, api } = server();
    const settings = accountSettings(await device(api, person()).open());
    const stop = settings.sendWhile();
    await settings.change(add('a'));
    await vi.advanceTimersByTimeAsync(1_000);
    await settings.change(add('b'));
    await settings.change(move('b', null));
    expect(state.puts).toBe(0);
    state.cut = 'before';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settings.get().waiting).toBe(true);
    state.cut = null;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.versions).toHaveLength(1);
    expect(settings.get().waiting).toBe(false);
    expect(ids(settings.get())).toEqual(['b', 'a']);
    stop();
    await settings.change(add('c'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.versions).toHaveLength(1);
  });
});
