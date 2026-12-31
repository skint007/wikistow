import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { DesktopBridge } from '@wikistow/contracts';
import { expect, test } from '../../web/e2e/fixtures';
import { fillSource, memberWithVault, newPage, PASSPHRASE, waitForSave } from '../../web/e2e/vault';
import { accountMenu, launch, newProfile, signInThroughBrowser, type Desktop } from './desktop';

// Keeping sessions between launches needs GNOME Keyring on a session bus;
// CI sets one up and says so with KEYRING=1 (`remember.spec.ts`).
const KEYRING = process.env['KEYRING'] === '1';

let running: Desktop[] = [];
test.afterEach(async () => {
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

/** From now on main's requests get no answer, as with no network, until `on(true)`. */
async function connection({ app }: Desktop) {
  await app.evaluate(() => {
    const send = globalThis.fetch;
    globalThis.fetch = (input, init) =>
      Reflect.get(globalThis, '__offline') === true
        ? Promise.reject(new TypeError('fetch failed'))
        : send(input, init);
  });
  return (on: boolean) =>
    app.evaluate((_electron, off) => Reflect.set(globalThis, '__offline', off), !on);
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
  const online = await connection(desktop);
  await online(false);
  await window.getByRole('button', { name: 'Edit' }).first().click();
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
