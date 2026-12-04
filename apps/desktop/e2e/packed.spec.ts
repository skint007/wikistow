import { listPackage } from '@electron/asar';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import type { DesktopBridge } from '@wikistow/contracts';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { embedIn, embedWorker, PASSAGES, QUERY } from '../../web/e2e/meaning';
import { askHelper, launch, newProfile } from './desktop';

// The app as the Arch package installs it: the one app.asar `scripts/asar.ts`
// packs, with the pages, bundles and icon inside. CI packs it in its build
// step; locally, `node scripts/asar.ts` first.
const ASAR = fileURLToPath(new URL('../out/app.asar', import.meta.url));
// WikiStow.app as scripts/macos-app.sh builds it, for CI's macOS job.
const MAC_APP = process.env['MAC_APP'];

declare global {
  interface Window {
    wikistowDesktop?: DesktopBridge;
  }
}

test('the packed app starts on its own pages', async () => {
  test.skip(Boolean(MAC_APP), 'the Mac app is checked on its own');
  const packed = await access(ASAR).then(
    () => true,
    () => false,
  );
  test.skip(!packed && !process.env['CI'], 'pack it first: node scripts/asar.ts');
  const desktop = await launch(await newProfile(), [], ASAR);
  try {
    await expect(desktop.window.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(await desktop.app.evaluate(({ app }) => app.getName())).toBe('WikiStow');
  } finally {
    await desktop.app.close();
  }
});

// The app ships the search model and the runtime's WebAssembly, and runs
// them under its own policy from its files, with no cache of its own and
// without the Brotli copies, which only the server sends (ADR 0016, step 2).
test('the packed app embeds a text with the model it carries', async () => {
  test.skip(Boolean(MAC_APP), 'the Mac app is checked on its own');
  test.setTimeout(120_000);
  const packed = await access(ASAR).then(
    () => true,
    () => false,
  );
  test.skip(!packed && !process.env['CI'], 'pack it first: node scripts/asar.ts');
  const files = listPackage(ASAR, { isPack: false });
  expect(files.filter((file) => file.endsWith('.br'))).toEqual([]);
  expect(files.filter((file) => /\/web\/assets\/meaning\/.+\.onnx$/.test(file))).toHaveLength(1);
  const desktop = await launch(await newProfile(), [], ASAR);
  try {
    const { window } = desktop;
    await expect(window.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const worker = await embedWorker(
      fileURLToPath(new URL('../../web/dist/assets/', import.meta.url)),
    );
    const run = await embedIn(window, worker, { keep: false, query: QUERY, passages: PASSAGES });
    const { from, loadMs, firstMs, queryMs, passageMs, passageTokens } = run;
    test.info().annotations.push({
      type: 'timing',
      description: JSON.stringify({
        name: 'desktop',
        from,
        loadMs,
        firstMs,
        queryMs,
        passageMs,
        passageTokens,
      }),
    });
    expect(from).toBe('files');
    expect(run.query).toHaveLength(384);
    const [holiday = 0, boiler = 0] = run.scores;
    expect(holiday).toBeGreaterThan(boiler + 0.1);
    expect(await window.evaluate(() => caches.keys())).toEqual([]);
  } finally {
    await desktop.app.close();
  }
});

/**
 * How long the Mac app's first launch on a runner may take to show Sign in.
 * Everything the page shows, the titlebar a moment before Sign in included,
 * comes after its scripts have loaded and run, which is where the time
 * goes, so no signal comes sooner; only how long it may take is in
 * question. On CI's Intel Macs
 * (macos-15-intel: 4 CPUs, at a load of 13 to 23 from the system's own
 * daemons, Spotlight indexing the unzipped app among them), a fresh app on
 * a fresh profile took 3 to 18 s from launch to Sign in, and up to 8 s
 * after Playwright's `firstWindow`, warm launches included. Most of it went
 * on loading and running the page's scripts. Its calls to the main process
 * took under 20 ms each, and `/api/me` answers at once with no server
 * chosen. The default 5 s from `firstWindow` failed twice in 65 runs there
 * (#899).
 */
const MAC_START_MS = 30_000;

/**
 * Launch the Mac app and wait for Sign in. How long it took to the window
 * and on to Sign in is noted, on a failure too.
 */
async function startMac(args: string[]): Promise<{ app: ElectronApplication; page: Page }> {
  test.setTimeout(MAC_START_MS * 2);
  const started = Date.now();
  const timing: { name: string; windowMs?: number; signInMs?: number } = { name: 'mac-start' };
  const note = () =>
    test.info().annotations.push({ type: 'timing', description: JSON.stringify(timing) });
  const app = await _electron.launch({
    executablePath: `${MAC_APP}/Contents/MacOS/WikiStow`,
    args,
  });
  try {
    const page = await app.firstWindow();
    timing.windowMs = Date.now() - started;
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({
      timeout: MAC_START_MS,
    });
    timing.signInMs = Date.now() - started;
    note();
    return { app, page };
  } catch (error) {
    note();
    await app.close();
    throw error;
  }
}

// Starts with its own pages, its menu bar, the Keychain as its secret store,
// and the system's window buttons in place of the titlebar's.
test('the Mac app starts', async () => {
  test.skip(!MAC_APP, 'build it on a Mac first: scripts/macos-app.sh, then MAC_APP=<WikiStow.app>');
  const { app, page } = await startMac([`--user-data-dir=${await newProfile()}`]);
  try {
    const { name, menu } = await app.evaluate(({ app, Menu }) => ({
      name: app.getName(),
      menu: Menu.getApplicationMenu()?.items.map((item) => item.label),
    }));
    expect(name).toBe('WikiStow');
    expect(menu).toEqual(['WikiStow', 'Edit', 'View', 'Window']);
    expect(await page.evaluate(() => window.wikistowDesktop?.secureStorage())).toBe(true);
    const titlebar = page.getByRole('group', { name: 'Window' });
    await expect(titlebar).toBeVisible();
    await expect(titlebar.getByRole('button')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

// The web clipper's helper in the bundle reaches the app on its socket in
// the data folder, with the Mac's peer check and the token's challenge, and
// answers for it once it's closed. The helper finds the app's real data
// folder, so this runs only on CI's fresh runner.
test('the Mac app answers its clipper’s helper', async () => {
  test.skip(!MAC_APP || !process.env['CI'], 'on CI’s macOS job, which has no data to keep');
  const helper = `${MAC_APP}/Contents/MacOS/wikistow-clip-host`;
  // As Firefox starts it: the manifest's path, then the extension's ID,
  // one this launch adds beside the published one.
  const id = 'clip-check@wikistow.invalid';
  const firefox = ['manifest.json', id];
  const { app, page } = await startMac([`--clip-extension=${id}`]);
  try {
    expect(await page.evaluate(() => window.wikistowDesktop?.clipping())).toMatchObject({
      on: true,
      problem: null,
    });
    expect(await askHelper(helper, firefox, { v: 1, id: 'a', type: 'hello' })).toMatchObject({
      id: 'a',
      type: 'status',
      app: 'signed-out',
    });
  } finally {
    await app.close();
  }
  expect(await askHelper(helper, firefox, { v: 1, id: 'b', type: 'hello' })).toEqual({
    v: 1,
    id: 'b',
    type: 'status',
    app: 'closed',
  });
});
