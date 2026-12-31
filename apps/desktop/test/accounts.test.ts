import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  FILES,
  FIRST,
  isSlot,
  type About,
  type DesktopAccount,
  type Files,
} from '../src/accounts/account.ts';
import { AccountUnread, desktopAccounts } from '../src/accounts/accounts.ts';
import { accountRequests, whoIs } from '../src/accounts/requests.ts';
import { keptFile, keptFolder, keptJson } from '../src/kept-file.ts';
import type { Cipher } from '../src/secrets.ts';

// Stands in for the keyring: reversible, and plainly not the text it sealed.
const cipher: Cipher = {
  encrypt: async (text) => Buffer.from(text).reverse(),
  decrypt: async (sealed) => Buffer.from(sealed).reverse().toString(),
};

const HOME = 'https://home.example.com';
const WORK = 'https://work.example.com';
const SAM: About = { id: 'sam', name: 'Sam', email: 'sam@example.com' };
const KIM: About = { id: 'kim', name: 'Kim', email: 'kim@example.com' };
const token = (name: string) => `better-auth.session_token=${name}`;
const text = (value: string) => new Uint8Array(Buffer.from(value));
const never: typeof fetch = () => Promise.reject(new Error('Sent'));
const newFolder = () => mkdtemp(join(tmpdir(), 'wikistow-accounts-'));

/** The app started on `userData`: its accounts, the sessions it ended, and what it forgot outside their folders. */
async function start(
  userData: string,
  { files, sealer = cipher }: { files?: Files; sealer?: Cipher | null } = {},
) {
  const ended: string[] = [];
  const forgotten: string[] = [];
  const accounts = await desktopAccounts({
    userData,
    cipher: sealer,
    ...(files && { files }),
    forgetOutside: async ({ slot }) => void forgotten.push(slot),
    endOnServer: (server, cookie) => void ended.push(`${server} ${cookie}`),
  });
  const signIn = (
    server: string,
    about: About,
    session: string,
    { asked = null, stays }: { asked?: DesktopAccount | null; stays?: () => boolean } = {},
  ) =>
    accounts.place(
      { server, cookies: [`${token(session)}; Path=/; HttpOnly`], about },
      asked,
      stays,
    );
  return { accounts, ended, forgotten, signIn };
}

/** Every file under `folder`, by its path, but for those `without` starts. */
async function contents(folder: string, without: string[] = []): Promise<Record<string, string>> {
  const all: Record<string, string> = {};
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(folder, path);
    if (entry.isFile() && !without.some((start) => name.startsWith(start)))
      all[name] = await readFile(path, 'latin1');
  }
  return all;
}

/** A data folder as an app from before #1883 leaves it, signed in as Sam with a page and a change kept. */
async function before(userData: string, { cookie = token('old'), whose = SAM } = {}) {
  const seal = async (value: string) => (await cipher.encrypt(value)).toString('base64');
  await writeFile(join(userData, 'config.json'), JSON.stringify({ server: HOME }));
  await writeFile(
    join(userData, 'secrets.json'),
    JSON.stringify({
      version: 2,
      origin: HOME,
      cookie: await seal(cookie),
      vault: {
        accountId: whose.id,
        key: await seal(Buffer.from(new Uint8Array(32).fill(7)).toString('base64')),
      },
    }),
  );
  await writeFile(join(userData, 'kept-account'), JSON.stringify({ id: SAM.id, name: SAM.name }));
  for (const [folder, name] of [
    ['kept', 'page'],
    ['queue', 'eChange'],
    ['unlock', 'me'],
  ] as const) {
    await mkdir(join(userData, folder));
    await writeFile(join(userData, folder, name), `Sam’s ${name}`);
  }
  await writeFile(join(userData, 'search-index'), 'Sam’s index');
}

const meAnswer = (about: About, headers?: Record<string, string>) =>
  Response.json({ account: { ...about, role: 'member' } }, headers ? { headers } : {});

describe('updating from an app that kept one account', () => {
  it('makes it the first, with everything where it was', async () => {
    const userData = await newFolder();
    await before(userData);
    const was = await contents(userData);

    const { accounts } = await start(userData);
    const [sam] = accounts.all();
    expect(accounts.start()).toBe(sam);
    expect(sam!.slot).toBe(FIRST);
    expect(sam!.server()).toBe(HOME);
    expect(sam!.cookie()).toBe(token('old'));
    expect(sam!.rememberedVault('sam')).toEqual(new Uint8Array(32).fill(7));
    expect(Buffer.from((await sam!.kept('queue')!.read('eChange'))!).toString()).toBe(
      'Sam’s eChange',
    );
    // Opening it moved and wrote nothing.
    expect(await contents(userData)).toEqual(was);
  });

  it('sends nothing until the server says the session is the account’s', async () => {
    const userData = await newFolder();
    await before(userData);
    const { accounts, ended } = await start(userData);
    const sam = accounts.start();
    const toServer = accountRequests({ endOnServer: () => {} });
    const sent: string[] = [];
    let me: () => Response | Promise<Response> = () => Promise.reject(new TypeError('offline'));
    const send = (async (url: string) => {
      sent.push(new URL(url).pathname);
      return url.endsWith('/api/me') ? me() : Response.json({});
    }) as typeof fetch;
    const own = globalThis.fetch;
    globalThis.fetch = send;
    try {
      const change = () =>
        toServer(sam, new Request('app://wikistow/api/drafts', { method: 'POST', body: '{}' }));
      await expect(change()).rejects.toThrow('offline');
      expect(sent).toEqual(['/api/me']);

      me = () => meAnswer(SAM);
      expect((await change()).status).toBe(200);
      expect((await change()).status).toBe(200);
      expect(sent).toEqual(['/api/me', '/api/me', '/api/drafts', '/api/drafts']);
      expect(ended).toEqual([]);
    } finally {
      globalThis.fetch = own;
    }
    // Known from here on, at the next start too.
    await accounts.settled();
    expect((await start(userData)).accounts.start().checked()).toBe(true);
  });

  it('ends a session that is someone else’s, and keeps what the account has', async () => {
    const userData = await newFolder();
    // Signed in to as Kim, and updated before the old app heard whose it was.
    await before(userData, { cookie: token('kim'), whose: KIM });
    const { accounts } = await start(userData);
    const sam = accounts.start();
    const ended: string[] = [];
    const toServer = accountRequests({
      endOnServer: (server, cookie) => void ended.push(`${server} ${cookie}`),
    });
    const answer = await toServer(sam, new Request('app://wikistow/api/me'), async () =>
      meAnswer(KIM),
    );
    expect(answer.status).toBe(401);
    expect(await answer.text()).not.toContain('Kim');
    expect(ended).toEqual([`${HOME} ${token('kim')}`]);
    expect(sam.cookie()).toBeNull();
    expect(sam.rememberedVault('kim')).toBeNull();
    expect(sam.about()?.id).toBe('sam');
    expect(await sam.kept('queue')!.list()).toHaveLength(1);
    await accounts.settled();
    expect(await readFile(join(userData, 'queue', 'eChange'), 'utf8')).toBe('Sam’s eChange');
  });

  it('takes nobody’s word for whose it is while the pages’ note can’t be read', async () => {
    const userData = await newFolder();
    await before(userData, { cookie: token('kim'), whose: KIM });
    const note = join(userData, 'kept-account');
    const was = await readFile(note);
    await rm(note);
    await mkdir(note);
    const { accounts } = await start(userData);
    const sam = accounts.start();
    const toServer = accountRequests({ endOnServer: () => {} });
    const me = () => toServer(sam, new Request('app://wikistow/api/me'), async () => meAnswer(KIM));
    await expect(me()).rejects.toThrow();
    expect(sam.checked()).toBe(false);
    await rm(note, { recursive: true });
    await writeFile(note, was);
    expect((await me()).status).toBe(401);
    expect(sam.about()?.id).toBe('sam');
  });

  it('leaves a session signed in to since alone, when a late answer names another', async () => {
    const userData = await newFolder();
    await before(userData, { cookie: token('kim'), whose: KIM });
    const { accounts, signIn } = await start(userData);
    const sam = accounts.start();
    const ended: string[] = [];
    const toServer = accountRequests({
      endOnServer: (server, cookie) => void ended.push(`${server} ${cookie}`),
    });
    let answer = (_answer: Response) => {};
    const late = new Promise<Response>((resolve) => (answer = resolve));
    const sent: (string | null)[] = [];
    const asked = toServer(sam, new Request('app://wikistow/api/me'), (_url, init) => {
      sent.push(new Headers(init?.headers).get('cookie'));
      return sent.length === 1 ? late : Promise.resolve(meAnswer(SAM));
    });
    await signIn(HOME, SAM, 'new', { asked: sam });
    answer(meAnswer(KIM));
    expect(await (await asked).json()).toMatchObject({ account: { id: 'sam' } });
    expect(sent).toEqual([token('kim'), token('new')]);
    expect(sam.cookie()).toBe(token('new'));
    expect(ended).toEqual([]);
  });

  it('takes a folder its person signed out of for nobody’s, and starts with its server', async () => {
    const userData = await newFolder();
    await writeFile(join(userData, 'config.json'), JSON.stringify({ server: HOME }));
    // What the old app keeps then: the server, and its cookie that isn't a session.
    const device = (await cipher.encrypt('wikistow.device=known')).toString('base64');
    await writeFile(
      join(userData, 'secrets.json'),
      JSON.stringify({ version: 2, origin: HOME, cookie: device }),
    );
    const { accounts, signIn } = await start(userData);
    expect(accounts.all()).toEqual([]);
    expect(accounts.start()).toBe(accounts.nobody);
    expect(accounts.lastServer()).toBe(HOME);
    // The next account goes there, where the old app finds it too.
    expect((await signIn(HOME, SAM, 'new')).slot).toBe(FIRST);
    await accounts.settled();

    // Signed out of in the old app, which leaves the config this one wrote.
    await rm(join(userData, 'secrets.json'));
    const again = await start(userData);
    expect(again.accounts.all()).toEqual([]);
    expect(again.accounts.lastServer()).toBe(HOME);
  });

  it('lets what waits in either of one account’s two slots be sent, by the pages it is asked on', async () => {
    const userData = await newFolder();
    await before(userData);
    const first = await start(userData);
    const kim = await first.signIn(HOME, KIM, 'kim');
    await kim.keptToWrite('queue')!.write('eKim', text('Kim’s'));
    await first.accounts.settled();
    // Back in the old app, Kim signs in there, in the data folder.
    await writeFile(join(userData, 'config.json'), JSON.stringify({ server: HOME }));
    await writeFile(join(userData, 'kept-account'), JSON.stringify({ id: 'kim', name: 'Kim' }));
    const { accounts, signIn } = await start(userData);
    const [inFolder, inSlot] = accounts.all().sort((a) => (a.slot === FIRST ? -1 : 1));
    expect([inFolder!.about()?.id, inSlot!.about()?.id]).toEqual(['kim', 'kim']);
    expect(await signIn(HOME, KIM, 'one', { asked: inSlot! })).toBe(inSlot);
    expect(await signIn(HOME, KIM, 'two', { asked: inFolder! })).toBe(inFolder);
    expect(await inSlot!.kept('queue')!.list()).toHaveLength(1);
  });

  it('believes the pages’ note over its own, once the old app signed in as someone else', async () => {
    const userData = await newFolder();
    const { accounts, signIn } = await start(userData);
    await signIn(HOME, SAM, 'one');
    await accounts.settled();
    // The old app rewrites both files, without what it doesn't know, and notes Kim's.
    await before(userData, { cookie: token('kim'), whose: KIM });
    await writeFile(join(userData, 'kept-account'), JSON.stringify({ id: 'kim', name: 'Kim' }));
    const again = (await start(userData)).accounts.start();
    expect(again.about()).toMatchObject({ id: 'kim', name: 'Kim' });
    expect(again.checked()).toBe(false);
  });
});

describe('signing in', () => {
  it('gives each account files of its own, and leaves the others’ as they are', async () => {
    const userData = await newFolder();
    await before(userData);
    const { accounts, signIn, ended } = await start(userData);
    const sam = accounts.start();
    const was = await contents(userData, ['accounts']);

    const work = await signIn(WORK, SAM, 'work');
    const kim = await signIn(HOME, KIM, 'kim');
    expect(new Set([sam, work, kim]).size).toBe(3);
    expect(isSlot(work.slot) && isSlot(kim.slot)).toBe(true);
    await kim.keptToWrite('queue')!.write('eKim', text('Kim’s'));
    await kim.keepKeptAccount({ id: 'kim', name: 'Kim' });
    await kim.searchIndex.write(text('Kim’s index'));
    expect(await contents(userData, ['accounts'])).toEqual(was);
    expect(ended).toEqual([]);

    // Each is there at the next start, and the last used opens.
    accounts.use(kim);
    accounts.use(work);
    await accounts.settled();
    await expect.poll(async () => (await contents(userData))['accounts.json']).toContain(work.slot);
    const again = await start(userData);
    expect(again.accounts.all()).toHaveLength(3);
    expect(again.accounts.start()).toMatchObject({ slot: work.slot });
    expect(again.accounts.at(kim.slot)?.cookie()).toBe(token('kim'));
    expect(again.accounts.at(kim.slot)?.checked()).toBe(true);
    expect(again.accounts.at('nobody-here')).toBeNull();
    const waiting = await Promise.all(
      [FIRST, work.slot, kim.slot].map((slot) => again.accounts.at(slot)!.notSent()),
    );
    expect(waiting).toEqual([1, 0, 1]);
  });

  it('lists them in the order they were added, though their folders have random names', async () => {
    const userData = await newFolder();
    const { accounts, signIn } = await start(userData);
    const added: string[] = [];
    for (let n = 0; n < 7; n++) {
      const about = { id: `id${n}`, name: `N${n}`, email: '' };
      added.push((await signIn(HOME, about, `s${n}`)).slot);
    }
    await accounts.settled();
    expect((await start(userData)).accounts.all().map(({ slot }) => slot)).toEqual(added);
  });

  it('updates an account already here, ending the session it had', async () => {
    const userData = await newFolder();
    await before(userData);
    const { accounts, signIn, ended } = await start(userData);
    const sam = accounts.start();
    const again = await signIn(HOME, { ...SAM, name: 'Samantha' }, 'new');
    expect(again).toBe(sam);
    expect(accounts.all()).toHaveLength(1);
    expect(sam.cookie()).toBe(token('new'));
    expect(sam.about()?.name).toBe('Samantha');
    expect(ended).toEqual([`${HOME} ${token('old')}`]);
    // The passphrase is asked for again; what it kept stays.
    expect(sam.rememberedVault('sam')).toBeNull();
    expect(await sam.kept('kept')!.list()).toHaveLength(1);
    expect(await sam.kept('queue')!.list()).toHaveLength(1);
  });

  it('leaves the remembered unlock of an account that is open and stays so', async () => {
    const userData = await newFolder();
    await before(userData);
    const { accounts, signIn } = await start(userData);
    await signIn(HOME, SAM, 'new', { stays: () => true });
    expect(accounts.start().rememberedVault('sam')).not.toBeNull();
  });

  it('puts two sign-ins to one account, at once, in one slot', async () => {
    const { accounts, signIn, ended } = await start(await newFolder());
    const [one, two] = await Promise.all([signIn(HOME, SAM, 'one'), signIn(HOME, SAM, 'two')]);
    expect(one).toBe(two);
    expect(accounts.all()).toHaveLength(1);
    expect(ended).toEqual([`${HOME} ${token('one')}`]);
  });

  it('refuses while an account that may be the one can’t be read, and deletes nothing', async () => {
    const userData = await newFolder();
    const first = await start(userData);
    await first.signIn(HOME, KIM, 'kim');
    const sam = await first.signIn(HOME, SAM, 'sam');
    await sam.keptToWrite('queue')!.write('eSam', text('Sam’s'));
    await first.accounts.settled();
    // Its config can't be read for now, as while another program holds it.
    const config = join(userData, 'accounts', sam.slot, 'config.json');
    const was = await readFile(config, 'utf8');
    await rm(config);
    await mkdir(config);

    const next = await start(userData);
    // The other opens all the same.
    expect(next.accounts.start().about()?.id).toBe('kim');
    await expect(next.signIn(HOME, SAM, 'again')).rejects.toThrow(AccountUnread);
    expect(next.accounts.all()).toHaveLength(2);
    // Read again as soon as it can be, with no restart.
    await rm(config, { recursive: true });
    await writeFile(config, was);
    const again = await next.signIn(HOME, SAM, 'again');
    expect(again.slot).toBe(sam.slot);
    expect(await again.kept('queue')!.list()).toHaveLength(1);
  });

  it('refuses while which server an account is on can’t be read, whoever the pages’ note names', async () => {
    const userData = await newFolder();
    const first = await start(userData);
    await first.signIn(HOME, KIM, 'kim');
    const sam = await first.signIn(HOME, SAM, 'sam');
    await sam.keepKeptAccount({ id: 'sam', name: 'Sam' });
    await sam.keptToWrite('queue')!.write('eSam', text('Sam’s'));
    await first.accounts.settled();
    const config = join(userData, 'accounts', sam.slot, 'config.json');
    await rm(config);
    await mkdir(config);
    const next = await start(userData);
    // A copy of that server has the same IDs, so the ID alone doesn't say it is this one.
    await expect(next.signIn(WORK, SAM, 'work')).rejects.toThrow(AccountUnread);
    expect(await next.accounts.at(sam.slot)!.kept('queue')!.list()).toHaveLength(1);
  });

  it('finds an account whose config is damaged by what else it keeps', async () => {
    const userData = await newFolder();
    const first = await start(userData);
    await first.signIn(HOME, KIM, 'kim');
    const sam = await first.signIn(WORK, SAM, 'sam');
    await sam.keepKeptAccount({ id: 'sam', name: 'Sam' });
    await first.accounts.settled();
    await writeFile(join(userData, 'accounts', sam.slot, 'config.json'), '{"serv');
    const next = await start(userData);
    expect(next.accounts.at(sam.slot)?.server()).toBe(WORK);
    expect(next.accounts.at(sam.slot)?.cookie()).toBe(token('sam'));
    expect((await next.signIn(WORK, SAM, 'again')).slot).toBe(sam.slot);
  });
});

describe('signing out', () => {
  it('deletes that account alone, and nothing written after comes back', async () => {
    const userData = await newFolder();
    await before(userData);
    const { accounts, signIn, forgotten } = await start(userData);
    const sam = accounts.start();
    const kim = await signIn(WORK, KIM, 'kim');
    await kim.keptToWrite('queue')!.write('eKim', text('Kim’s'));
    await kim.settled();
    const kims = await contents(join(userData, 'accounts', kim.slot));

    let shownFirst: string | null = 'nothing';
    const leaving = accounts.leave(sam, async () => {
      shownFirst = accounts.after(sam).slot;
      // Its session is gone from the disk before other pages show.
      expect(Object.keys(await contents(userData))).not.toContain('secrets.json');
    });
    expect(accounts.at(FIRST)).toBeNull();
    // Its pages are still going.
    await expect((async () => sam.keptToWrite('queue'))()).rejects.toThrow();
    await expect(sam.trustMarks.write(text('late'))).rejects.toThrow();
    await expect(sam.keepKeptAccount({ id: 'sam', name: 'Sam' })).rejects.toThrow();
    sam.setCookie(token('late'));
    sam.noted(SAM);
    expect(await leaving).toBe(true);
    expect(shownFirst).toBe(kim.slot);
    expect(forgotten).toEqual([FIRST]);
    await sam.settled();
    expect(await contents(userData, ['accounts'])).toEqual({ 'config.json': '{"server":null}' });
    expect(await contents(join(userData, 'accounts', kim.slot))).toEqual(kims);

    // Its person signs in there again, most likely; not after signing out as it is gone.
    expect(accounts.lastServer()).toBeNull();
    // The next account gets a slot nothing late can reach, until the app starts again.
    expect((await signIn(HOME, SAM, 'again')).slot).not.toBe(FIRST);
    expect(await accounts.leave(kim, undefined, WORK)).toBe(true);
    expect(accounts.lastServer()).toBe(WORK);
    expect(await readdir(join(userData, 'accounts'))).not.toContain(kim.slot);
  });

  it('deletes all it can where one file can’t be, and the rest at the next start', async () => {
    const userData = await newFolder();
    await before(userData);
    // Its session's file is held open by another program, as Windows says it.
    let heldOpen = true;
    const files: Files = {
      ...FILES,
      json: ((...args: Parameters<typeof keptJson>) => {
        const file = keptJson(...args);
        const held = args[0].endsWith('secrets.json');
        return {
          ...file,
          remove: () => (held && heldOpen ? Promise.reject(new Error('EPERM')) : file.remove()),
        };
      }) as Files['json'],
    };
    const { accounts } = await start(userData, { files });
    expect(await accounts.leave(accounts.start())).toBe(false);
    expect(Object.keys(await contents(userData)).sort()).toEqual([
      'accounts.json',
      'config.json',
      'secrets.json',
    ]);
    heldOpen = false;
    expect((await start(userData, { files })).accounts.all()).toEqual([]);
    expect(Object.keys(await contents(userData)).sort()).toEqual(['accounts.json', 'config.json']);
  });

  it('is finished by a sign-in, not undone, where its note couldn’t be read at the start', async () => {
    const userData = await newFolder();
    const first = await start(userData);
    await first.signIn(HOME, KIM, 'kim');
    const sam = await first.signIn(HOME, SAM, 'sam');
    await sam.keptToWrite('queue')!.write('eOld', text('Given up'));
    await first.accounts.settled();
    const config = join(userData, 'accounts', sam.slot, 'config.json');
    await rm(config);
    await mkdir(config);
    const next = await start(userData);
    await rm(config, { recursive: true });
    await writeFile(config, JSON.stringify({ server: null, left: true, account: SAM }));
    const again = await next.signIn(HOME, SAM, 'again');
    expect(again.slot).not.toBe(sam.slot);
    expect(await again.kept('queue')!.list()).toEqual([]);
    expect(await readdir(join(userData, 'accounts'))).toEqual([again.slot]);
  });

  it('takes no late cookie into another account, nor back into one that ended', async () => {
    const { accounts, signIn } = await start(await newFolder());
    const sam = await signIn(HOME, SAM, 'sam');
    const kim = await signIn(HOME, KIM, 'kim');
    const toServer = accountRequests({ endOnServer: () => {} });
    let sending = () => {};
    const sent = new Promise<void>((resolve) => (sending = resolve));
    let answer = (_: Response) => {};
    const answered = new Promise<Response>((resolve) => (answer = resolve));
    const slow = toServer(
      sam,
      new Request('app://wikistow/api/drafts', { method: 'POST', body: '{}' }),
      (_url, init) => {
        expect(new Headers(init?.headers).get('cookie')).toBe(token('sam'));
        sending();
        return answered;
      },
    );
    await sent;
    await accounts.leave(sam);
    answer(new Response('{}', { headers: { 'set-cookie': `${token('renewed')}; Path=/` } }));
    await slow;
    expect(kim.cookie()).toBe(token('kim'));
    expect(sam.cookie()).toBeNull();
    // And none of its requests go any more.
    expect((await toServer(sam, new Request('app://wikistow/api/pages'), never)).status).toBe(401);
  });

  it('takes the server’s word that a session is over, and a proxy’s for nothing', async () => {
    const userData = await newFolder();
    const { accounts, signIn } = await start(userData);
    const sam = await signIn(HOME, SAM, 'sam');
    const kim = await signIn(HOME, KIM, 'kim');
    const toServer = accountRequests({ endOnServer: () => {} });
    const me = (answer: Response) =>
      toServer(sam, new Request('app://wikistow/api/me'), async () => answer);
    const refusal = { error: { code: 'unauthenticated', message: 'Sign in first' } };
    await me(new Response('Password, please', { status: 401 }));
    expect(sam.hasSession()).toBe(true);
    expect((await me(Response.json(refusal, { status: 401 }))).status).toBe(401);
    expect(sam.hasSession()).toBe(false);
    expect(accounts.after(kim)).toBe(accounts.nobody);
    // The next start knows it too.
    await accounts.settled();
    const next = (await start(userData)).accounts.at(sam.slot)!;
    expect(next.hasSession()).toBe(false);
    // Signed in again, it is one of them once more.
    await signIn(HOME, SAM, 'again');
    expect(sam.hasSession()).toBe(true);
    await accounts.settled();
    expect((await start(userData)).accounts.at(sam.slot)!.hasSession()).toBe(true);
  });

  it('takes a refusal of a request with no session for nothing', async () => {
    const userData = await newFolder();
    const first = await start(userData);
    await first.signIn(HOME, SAM, 'sam');
    await first.accounts.settled();
    // Its session's file can't be read for now, so its pages ask with none.
    const secrets = join(userData, 'secrets.json');
    const was = await readFile(secrets);
    await rm(secrets);
    await mkdir(secrets);
    const { accounts } = await start(userData);
    const refusal = { error: { code: 'unauthenticated', message: 'Sign in first' } };
    await accountRequests({ endOnServer: () => {} })(
      accounts.start(),
      new Request('app://wikistow/api/me'),
      async () => Response.json(refusal, { status: 401 }),
    );
    await accounts.settled();
    await rm(secrets, { recursive: true });
    await writeFile(secrets, was);
    expect((await start(userData)).accounts.start().hasSession()).toBe(true);
  });

  it('opens the last used of those signed in, or the sign-in page with none', async () => {
    const { accounts, signIn } = await start(await newFolder());
    const sam = await signIn(HOME, SAM, 'sam');
    const kim = await signIn(HOME, KIM, 'kim');
    const work = await signIn(WORK, SAM, 'work');
    for (const each of [work, kim, sam]) accounts.use(each);
    kim.endSession();
    expect(accounts.after(sam)).toBe(work);
    await accounts.leave(work);
    expect(accounts.after(sam)).toBe(accounts.nobody);
  });
});

describe('without a trusted keyring', () => {
  it('writes no secret, and keeps each account’s unsent changes', async () => {
    const userData = await newFolder();
    const { accounts, signIn } = await start(userData, { sealer: null });
    const sam = await signIn(HOME, SAM, 'sam');
    const kim = await signIn(WORK, KIM, 'kim');
    for (const each of [sam, kim]) {
      await expect(each.rememberVault('x', new Uint8Array(32))).rejects.toThrow();
      expect(each.keptToWrite('kept')).toBeNull();
      await each.trustMarks.write(text('marks'));
      await each.keptToWrite('queue')!.write('eChange', text(each.slot));
    }
    await accounts.settled();
    const files = await contents(userData);
    expect(JSON.stringify(files)).not.toContain('session_token');
    expect(Object.keys(files).filter((name) => /secrets|marks/.test(name))).toEqual([]);

    const again = await start(userData, { sealer: null });
    expect(again.accounts.all()).toHaveLength(2);
    for (const each of again.accounts.all()) {
      expect(each.cookie()).toBeNull();
      expect(await each.kept('queue')!.list()).toHaveLength(1);
    }
  });
});

/** The app's files, which stop for good, as a computer turned off does, after `writes` of them. */
function cutShort(writes: number): { files: Files; still: () => boolean; begun: () => number } {
  let left = writes;
  let count = 0;
  let running = 0;
  const step =
    <A extends unknown[], R>(work: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      count += 1;
      if (left <= 0) return new Promise(() => {});
      left -= 1;
      running += 1;
      return work(...args).finally(() => (running -= 1));
    };
  return {
    begun: () => count,
    /** Whether none of those that run is running. */
    still: () => running === 0,
    files: {
      json: ((...args: Parameters<typeof keptJson>) => {
        const file = keptJson(...args);
        return { ...file, write: step(file.write), remove: step(file.remove) };
      }) as Files['json'],
      file: (path) => {
        const file = keptFile(path);
        return { ...file, write: step(file.write), remove: step(file.remove) };
      },
      folder: (path) => {
        const folder = keptFolder(path);
        return {
          ...folder,
          write: step(folder.write),
          remove: step(folder.remove),
          clear: step(folder.clear),
        };
      },
    },
  };
}

describe('cut short at any write', () => {
  /** `work` on a copy of `made`, stopped after each number of writes in turn; `check` on what a new start finds. */
  async function everywhere(
    made: string,
    work: (app: Awaited<ReturnType<typeof start>>) => Promise<unknown>,
    check: (app: Awaited<ReturnType<typeof start>>, userData: string) => Promise<void>,
  ) {
    for (let writes = 0; ; writes++) {
      const userData = await newFolder();
      await cp(made, userData, { recursive: true });
      const cut = cutShort(writes);
      const app = await start(userData, { files: cut.files });
      const finished = await Promise.race([
        work(app).then(() => true),
        // Every step that will run has: none is running, and no other began for a while.
        (async () => {
          for (let was = -1; was !== cut.begun() || !cut.still();) {
            was = cut.begun();
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          return false;
        })(),
      ]);
      await check(await start(userData), userData);
      if (finished) return expect(writes).toBeGreaterThan(1);
    }
  }

  it('a sign-in leaves the others as they were, and nobody signed out', async () => {
    const made = await newFolder();
    await before(made);
    const was = await contents(made);
    await everywhere(
      made,
      ({ signIn }) => signIn(WORK, KIM, 'kim'),
      async ({ accounts }, userData) => {
        expect(accounts.start().cookie()).toBe(token('old'));
        expect(await contents(userData, ['accounts'])).toEqual(was);
      },
    );
  });

  it('a sign-in to an account already here keeps all it has, its session the old or the new', async () => {
    const made = await newFolder();
    await before(made);
    const sessions = new Set<string | null>();
    await everywhere(
      made,
      ({ signIn }) => signIn(HOME, SAM, 'new'),
      async ({ accounts }) => {
        expect(accounts.all()).toHaveLength(1);
        const sam = accounts.start();
        sessions.add(sam.cookie());
        expect(await sam.kept('queue')!.list()).toHaveLength(1);
        expect(await sam.kept('kept')!.list()).toHaveLength(1);
      },
    );
    expect([...sessions].sort()).toEqual([token('new'), token('old')]);
  });

  it('a sign-out is finished at the next start, and touches no other', async () => {
    const made = await newFolder();
    await before(made);
    const first = await start(made);
    const kim = await first.signIn(WORK, KIM, 'kim');
    await kim.keptToWrite('queue')!.write('eKim', text('Kim’s'));
    await first.accounts.settled();
    const kims = await contents(join(made, 'accounts', kim.slot));
    for (const leaves of [FIRST, kim.slot]) {
      const whole: boolean[] = [];
      let finished = false;
      await everywhere(
        made,
        ({ accounts }) => accounts.leave(accounts.at(leaves)!),
        async ({ accounts, forgotten }, userData) => {
          const slots = accounts.all().map(({ slot }) => slot);
          const still = accounts.at(leaves);
          expect(slots).toEqual([FIRST, kim.slot].filter((slot) => slot !== leaves || still));
          whole.push(still !== null);
          // What is outside its folder goes too, unless the run before got to it.
          if (still) expect(forgotten).toEqual([]);
          else finished ||= forgotten.includes(leaves);
          // Before it is noted, as if nobody had signed out; after, nothing of it is left.
          if (still) {
            expect(still.hasSession()).toBe(true);
            expect(await still.kept('queue')!.list()).toHaveLength(1);
          } else if (leaves === FIRST) {
            const own = Object.keys(await contents(userData, ['accounts/']));
            expect(own.filter((name) => name !== 'accounts.json')).toEqual(['config.json']);
          } else expect(await readdir(join(userData, 'accounts'))).toEqual([]);
          if (leaves === FIRST) {
            expect(await contents(join(userData, 'accounts', kim.slot))).toEqual(kims);
          } else {
            expect(accounts.start().cookie()).toBe(token('old'));
            expect(await accounts.at(FIRST)!.kept('queue')!.list()).toHaveLength(1);
          }
        },
      );
      expect(whole).toContain(true);
      expect(whole).toContain(false);
      expect(finished).toBe(true);
    }
  });
});

it('asks the server whose a new session is, with only that session', async () => {
  const seen: Request[] = [];
  const who = await whoIs(HOME, token('new'), async (url, init) => {
    seen.push(new Request(url as string, init as RequestInit));
    expect(new Headers(init?.headers).get('cookie')).toBe(token('new'));
    return meAnswer(SAM, { 'set-cookie': `${token('renewed')}; Path=/` });
  });
  expect(seen.map(({ url }) => url)).toEqual([`${HOME}/api/me`]);
  expect(who).toEqual({ about: SAM, cookies: [`${token('renewed')}; Path=/`] });
  expect(
    await whoIs(HOME, token('new'), async () => new Response('busy', { status: 503 })),
  ).toBeNull();
  expect(await whoIs(HOME, token('new'), () => Promise.reject(new Error('offline')))).toBeNull();
});

it('is made of the files the app uses', () => {
  expect(FILES).toEqual({ json: keptJson, file: keptFile, folder: keptFolder });
});
