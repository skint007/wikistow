import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { DesktopBridge } from '@wikistow/contracts';
import { expect, test } from '../../web/e2e/fixtures';
import { fillSource, memberWithVault, newPage, PASSPHRASE, waitForSave } from '../../web/e2e/vault';
import {
  accountMenu,
  catchBrowser,
  launch,
  newProfile,
  openLink,
  signInThroughBrowser,
  type Desktop,
} from './desktop';

// Keeping sessions between launches needs GNOME Keyring on a session bus;
// CI sets one up and says so with KEYRING=1 (`remember.spec.ts`).
const KEYRING = process.env['KEYRING'] === '1';

let running: Desktop[] = [];
test.afterEach(async ({}, testInfo) => {
  // Failed, a page may still hold text, and closing would wait for an answer nobody gives.
  if (testInfo.status !== testInfo.expectedStatus) {
    for (const { app } of running) app.process().kill('SIGKILL');
  }
  await Promise.all(running.map((desktop) => desktop.app.close().catch(() => {})));
  running = [];
});

async function open(profile: string) {
  const desktop = await launch(profile, ['--password-store=gnome-libsecret']);
  running.push(desktop);
  return desktop;
}

async function unlock(window: Page) {
  await window.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await window.getByRole('button', { name: 'Unlock' }).click();
  await expect(window.getByRole('heading', { name: 'Unlock your vault' })).toBeHidden();
}

/**
 * Main's requests, from now on: `online(false)` leaves them without an
 * answer, as with no network, until `online(true)`, and `joins` counts the
 * live sessions whose stream the server has opened.
 */
async function connection({ app }: Desktop) {
  await app.evaluate(() => {
    const send = globalThis.fetch;
    let joins = 0;
    Reflect.set(globalThis, '__joins', () => joins);
    globalThis.fetch = async (input, init) => {
      if (Reflect.get(globalThis, '__offline') === true) throw new TypeError('fetch failed');
      const answer = await send(input, init);
      const { pathname } = new URL(input instanceof Request ? input.url : input);
      if (answer.ok && /^\/api\/live\/[^/]+\/stream$/.test(pathname)) joins++;
      return answer;
    };
  });
  return {
    online: (on: boolean) =>
      app.evaluate((_electron, off) => Reflect.set(globalThis, '__offline', off), !on),
    joins: () => app.evaluate(() => (Reflect.get(globalThis, '__joins') as () => number)()),
  };
}

const queued = (folder: string) =>
  readdir(join(folder, 'queue')).then(
    (names) => names.filter((name) => name.startsWith('e')).length,
    () => 0,
  );

/** The one account's folder but for the first's, which is the profile itself. */
async function second(profile: string) {
  const names = await readdir(join(profile, 'accounts'));
  expect(names).toHaveLength(1);
  return join(profile, 'accounts', names[0] ?? '');
}

/**
 * Two people's accounts in one app (#1883), which only the real app can
 * show: Chromium keeps apart what each origin stores, and main knows whose
 * page a call came from even as the window moves on. Sam's session ends on
 * the server with a change not sent; Kim signs in and out; Sam's change is
 * still there, and is sent once Sam signs in again.
 */
test('keeps an account’s unsent changes as another signs in, and nothing crosses over', async ({
  page,
  freshPage,
  admin,
  baseURL,
}) => {
  test.skip(!KEYRING, 'needs GNOME Keyring on a session bus (KEYRING=1)');
  test.setTimeout(240_000);
  const kims = await freshPage();
  await Promise.all([memberWithVault(page, admin, 'Sam'), memberWithVault(kims, admin, 'Kim')]);
  for (const [tab, title] of [
    [page, 'Bean soup'],
    [kims, 'Rye bread'],
  ] as const) {
    await newPage(tab, title);
    await fillSource(tab, `${title}, as first written.`);
    await waitForSave(tab);
  }

  const profile = await newProfile();
  const desktop = await open(profile);
  const { window } = desktop;
  await signInThroughBrowser(desktop, page, baseURL ?? '');
  await unlock(window);
  await window.getByRole('treeitem', { name: 'Bean soup' }).click();
  await expect(window.getByText('Bean soup, as first written.')).toBeVisible();
  await window.evaluate(() => localStorage.setItem('wikistow.test', 'Sam’s'));

  // A change made offline, with the session ended on the server meanwhile.
  const { online } = await connection(desktop);
  await online(false);
  await fillSource(window, 'Bean soup, changed offline.');
  await expect.poll(() => queued(profile), { timeout: 30_000 }).toBe(1);
  await page.goto('/settings/sign-in');
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByTestId('desktop-sessions').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByTestId('desktop-sessions')).toBeHidden();
  await online(true);
  await expect(window.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 60_000 });
  // Nothing warns of deleting them, as nothing does.
  await expect(window.getByText(/haven’t been saved yet/)).toHaveCount(0);

  // Sam's page still asks main to keep things, down to its last moment.
  await window.evaluate(() => {
    const late = new TextEncoder().encode('Sam’s, late');
    const bridge = Reflect.get(globalThis, 'wikistowDesktop') as DesktopBridge;
    const keep = () => {
      void bridge.keepItem('queue', 'late', late).catch(() => {});
      void bridge.keepTrustMarks(late).catch(() => {});
    };
    setInterval(keep, 1);
    addEventListener('pagehide', keep);
  });
  await signInThroughBrowser(desktop, kims, baseURL ?? '');
  await expect(window.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  const kimsFolder = await second(profile);
  const kimsPages = await window.evaluate(() => location.origin);
  expect(kimsPages).not.toBe('app://wikistow');
  expect(await window.evaluate(() => localStorage.getItem('wikistow.test'))).toBeNull();
  await window.evaluate(() => localStorage.setItem('wikistow.test', 'Kim’s'));
  // Going back finds nothing of Sam's.
  await window.goBack().catch(() => null);
  await expect(window.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await unlock(window);
  await expect(window.getByRole('treeitem', { name: 'Rye bread' })).toBeVisible();
  await expect(window.getByRole('treeitem', { name: 'Bean soup' })).toHaveCount(0);
  expect(await readdir(join(kimsFolder, 'queue')).catch(() => [])).toEqual([]);
  expect(await readFile(join(profile, 'queue', 'late'), 'utf8')).toBe('Sam’s, late');
  await expect
    .poll(() => readFile(join(kimsFolder, 'trust-marks'), 'utf8').catch(() => 'Sam’s'))
    .not.toContain('Sam’s');
  expect(await queued(profile)).toBe(1);

  // Kim signs out: hers go, and nothing of Sam's, whose sign-in is asked for again.
  await accountMenu(window, 'Sign out');
  await expect(window.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect.poll(() => readdir(join(profile, 'accounts'))).toEqual([]);
  expect(await queued(profile)).toBe(1);
  // What Kim's pages stored is gone too, though their origin can still be asked.
  const left = await desktop.app.evaluate(async ({ BrowserWindow }, origin) => {
    const asking = new BrowserWindow({ show: false });
    await asking.loadURL(`${origin}/`).catch(() => {});
    const kept: unknown = await asking.webContents.executeJavaScript(
      'JSON.stringify([location.origin, localStorage.length])',
    );
    asking.destroy();
    return kept;
  }, kimsPages);
  expect(left).toBe(JSON.stringify([kimsPages, 0]));
  // Sam is listed as signed out, with the change waiting, and has a sign-in page of their own.
  const sams = window.getByRole('button', { name: /^Switch to Sam.*, Signed out, .*not sent: 1$/ });
  await sams.click();
  await expect(window.getByText(/is signed out here/)).toBeVisible();
  expect(await window.evaluate(() => localStorage.getItem('wikistow.test'))).toBe('Sam’s');

  // Sam's change goes once Sam signs in again, through another launch.
  await desktop.app.close();
  running = [];
  const again = await open(profile);
  await expect(again.window.getByLabel('Server')).toHaveValue(baseURL ?? '');
  await signInThroughBrowser(again, page, baseURL ?? '');
  await unlock(again.window);
  await expect.poll(() => queued(profile), { timeout: 30_000 }).toBe(0);
  await page.goto('/');
  await page.getByRole('treeitem', { name: 'Bean soup' }).click();
  await expect(page.getByText('Bean soup, changed offline.')).toBeVisible();
});

/** Open the account menu, and answer its row that starts with `name`. */
async function accountRow(window: Page, name: RegExp) {
  await window.getByRole('button', { name: 'Account' }).click();
  return window.getByRole('menuitem', { name });
}

/**
 * Adding an account and switching, in the real app: two documents of two
 * origins, one after the other in one window, with main's files behind
 * each. What is typed as the person switches is saved first; offline, it
 * waits in its own account, which the other's menu says.
 */
test('adds an account, switches between them, and opens on the last used', async ({
  page,
  freshPage,
  admin,
  baseURL,
}) => {
  test.skip(!KEYRING, 'needs GNOME Keyring on a session bus (KEYRING=1)');
  test.setTimeout(240_000);
  const kims = await freshPage();
  const [sam, kim] = await Promise.all([
    memberWithVault(page, admin, 'Sam'),
    memberWithVault(kims, admin, 'Kim'),
  ]);
  for (const [title, text] of [
    ['Lentil soup', 'Lentils and stock.'],
    ['Bean soup', 'Beans and stock.'],
  ] as const) {
    await newPage(page, title);
    await fillSource(page, text);
    await waitForSave(page);
  }

  const profile = await newProfile();
  const desktop = await open(profile);
  const { window } = desktop;
  await signInThroughBrowser(desktop, page, baseURL ?? '');
  // With one account, no other is offered.
  await expect(window.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await expect(window.getByText('Other accounts')).toHaveCount(0);
  await window.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await window.getByLabel('Remember on this computer').click();
  await window.getByRole('button', { name: 'Unlock' }).click();
  await window.getByRole('treeitem', { name: 'Bean soup' }).click();
  await expect(window.getByText('Beans and stock.')).toBeVisible();

  await test.step('given up, adding one changes nothing', async () => {
    await (await accountRow(window, /^Add an account/)).click();
    const adding = window.getByRole('dialog', { name: 'Add an account' });
    await catchBrowser(desktop);
    await adding.getByLabel('Server').fill(baseURL ?? '');
    await expect(adding.getByText(`may still be signed in there as ${sam.name}`)).toBeVisible();
    await adding.getByRole('button', { name: 'Sign in with your browser' }).click();
    await expect(adding.getByText('Finish signing in in your browser.')).toBeVisible();
    await adding.getByRole('button', { name: 'Close' }).click();
    await expect(window.getByText('Beans and stock.')).toBeVisible();
    // Left waiting by a reload, it is given up too: its link signs nobody in.
    await (await accountRow(window, /^Add an account/)).click();
    const opened = await catchBrowser(desktop);
    await adding.getByLabel('Server').fill(baseURL ?? '');
    await adding.getByRole('button', { name: 'Sign in with your browser' }).click();
    await kims.goto(await opened());
    await window.reload();
    await expect(window.getByText('Beans and stock.')).toBeVisible();
    await kims.getByRole('button', { name: 'Sign in to the desktop app' }).click();
    const link = kims.getByTestId('desktop-link');
    await openLink(desktop, (await link.getAttribute('href')) ?? '');
    expect(await readdir(join(profile, 'accounts')).catch(() => [])).toEqual([]);
  });

  await test.step('one more on the same server opens in place of the first', async () => {
    await fillSource(window, 'Beans, stock and thyme.');
    // Straight away, before the editor saves by itself.
    await (await accountRow(window, /^Add an account/)).click();
    await signInThroughBrowser(desktop, kims, baseURL ?? '');
    await expect(window.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
    await expect(window.getByRole('button', { name: `Switch to ${sam.name}` })).toBeVisible();
    await unlock(window);
    await expect(window.getByRole('treeitem', { name: 'Bean soup' })).toHaveCount(0);
  });

  const { online, joins } = await connection(desktop);
  /** Open Sam's page, and wait until it is in its live session, all saved: what is typed goes there from then on. */
  const openPage = async (title: string, text: string) => {
    const before = await joins();
    await window.getByRole('treeitem', { name: title }).click();
    await expect(window.getByText(text)).toBeVisible();
    await expect.poll(joins).toBeGreaterThan(before);
    await waitForSave(window);
  };
  await test.step('switching back opens by the remembered unlock, with what was typed', async () => {
    await (await accountRow(window, new RegExp(`^Switch to ${sam.name}`))).click();
    await openPage('Bean soup', 'Beans, stock and thyme.');
  });

  /** Switch to Kim's offline: Sam's change waits in Sam's account, which Kim's page says. */
  const leaveOffline = async () => {
    await (await accountRow(window, new RegExp(`^Switch to ${kim.name}`))).click();
    await expect(window.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
    expect(await queued(profile)).toBe(1);
    const sams = new RegExp(`^Switch to ${sam.name}.*not sent: 1$`);
    await expect(window.getByRole('button', { name: sams })).toBeVisible();
  };
  // In a live session, whose save would get no answer until it gave up (#1896).
  await test.step('changes made offline wait in their account, and the other says so', async () => {
    await online(false);
    await fillSource(window, 'Beans, stock, thyme and salt.');
    await leaveOffline();
  });

  await test.step('so do those already saved on this device', async () => {
    await online(true);
    await window.getByRole('button', { name: new RegExp(`^Switch to ${sam.name}`) }).click();
    await expect.poll(() => queued(profile), { timeout: 30_000 }).toBe(0);
    await openPage('Lentil soup', 'Lentils and stock.');
    await online(false);
    await fillSource(window, 'Lentils, stock and cumin.');
    // The session keeps it here once its save has had no answer for 10 seconds.
    await expect(window.getByText('Saved on this device').first()).toBeVisible({ timeout: 30_000 });
    await leaveOffline();
  });

  await test.step('the app opens on the last used, and signing out of it opens the other', async () => {
    await desktop.app.close();
    running = [];
    const again = await open(profile);
    await expect(again.window.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
    await unlock(again.window);
    await accountMenu(again.window, 'Sign out');
    await again.window.getByRole('treeitem', { name: 'Lentil soup' }).click();
    await expect(again.window.getByText('Lentils, stock and cumin.')).toBeVisible();
    await again.window.getByRole('treeitem', { name: 'Bean soup' }).click();
    await expect(again.window.getByText('Beans, stock, thyme and salt.')).toBeVisible();
    await expect.poll(() => queued(profile), { timeout: 30_000 }).toBe(0);
    await expect.poll(() => readdir(join(profile, 'accounts'))).toEqual([]);
  });
});
