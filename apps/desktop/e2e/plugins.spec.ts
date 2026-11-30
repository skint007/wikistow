import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { showIn, visual } from '../../web/e2e/editor';
import { expect, pick, serverBlobDir, test } from '../../web/e2e/fixtures';
import {
  ask,
  expectLoopStopped,
  fromFrame,
  frameRefusedAll,
  openSandbox,
  outsideServer,
  PROBE as SANDBOX_PROBE,
  refusedAll,
  start,
} from '../../web/e2e/sandbox';
import {
  adminTab,
  expectSource,
  fillSource,
  memberWithVault,
  newPage,
  PASSPHRASE,
  waitForSave,
} from '../../web/e2e/vault';
import { accountMenu, launch, newProfile, signInThroughBrowser, type Desktop } from './desktop';

const PROBE = fileURLToPath(new URL('probe-plugin', import.meta.url));
const BUILD = fileURLToPath(new URL('../../../packages/plugin-sdk/src/build.ts', import.meta.url));
const CALCULATOR = fileURLToPath(new URL('../../../examples/plugins/calculator', import.meta.url));

let desktop: Desktop | null = null;
test.afterEach(async () => {
  await desktop?.app.close();
  desktop = null;
});

/** What the page says a plugin command did (the probe throws its outcome). */
async function runCommand(window: Page, title: string) {
  await window.getByRole('button', { name: 'Plugins' }).click();
  await window.getByRole('menuitem', { name: title }).click();
  const notice = window.getByRole('alert').filter({ hasText: title });
  await expect(notice).toBeVisible({ timeout: 20_000 });
  const text = (await notice.textContent()) ?? '';
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  return text;
}

// In the app, never by loading an address: that would lock the vault.
const toSettings = async (window: Page, section: 'Installed' | 'Build and test') => {
  await window.getByRole('link', { name: 'Settings' }).first().click();
  await window
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: section })
    .click();
};
/** To Settings → Installed, the list of what is installed. */
const toPlugins = (window: Page) => toSettings(window, 'Installed');
/**
 * Install the plugin the folder dialog answers with, which opens its pane,
 * and end on Installed. Until Build and test has a page of its own (#795),
 * its entry opens the Plugins page from before, whose header holds
 * **Install plugin…**.
 */
const installFromFolder = async (window: Page, name: string) => {
  await toSettings(window, 'Build and test');
  await window.getByRole('button', { name: 'Install plugin…' }).click();
  const approval = window.getByRole('dialog');
  await expect(approval).toBeVisible();
  return {
    approval,
    approve: async () => {
      await approval.getByRole('button', { name: 'Install' }).click();
      await expect(window.getByRole('region', { name, exact: true })).toBeVisible();
      await window
        .getByRole('navigation', { name: 'Settings' })
        .getByRole('link', { name: 'Installed' })
        .click();
    },
  };
};
/** One installed plugin's pane, opened from its row in the Installed list. */
const openPane = async (window: Page, name: string) => {
  const pane = window.getByRole('region', { name, exact: true });
  if (!(await pane.isVisible()))
    await window
      .getByRole('list', { name: 'Installed plugins' })
      .getByRole('link', { name, exact: true })
      .first()
      .click();
  await expect(pane).toBeVisible();
  return pane;
};
/** Back out of Settings, however many of its pages were opened. */
const leavePlugins = async (window: Page) => {
  while (new URL(window.url()).pathname.startsWith('/settings')) await window.goBack();
};
const backToPage = async (window: Page) => {
  await leavePlugins(window);
  await expect(window.locator('#page-title')).toHaveValue('Probed');
};

async function setAccess(window: Page, access: 'none' | 'Read' | 'Read and write') {
  const probe = await openPane(window, 'Probe');
  const listed = probe.getByRole('list', { name: 'Page access' });
  if (await listed.isVisible()) await listed.getByRole('button', { name: 'Remove' }).click();
  if (access === 'none') return;
  await pick(probe.getByRole('button', { name: /^Where/ }), (await wholeSpace(window)) ?? '');
  await pick(probe.getByRole('button', { name: /^Access/ }), access);
  await probe.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(probe.getByRole('list', { name: 'Page access' })).toContainText(
    access === 'Read' ? ': read' : 'read and write',
  );
}

async function wholeSpace(window: Page) {
  const probe = await openPane(window, 'Probe');
  await probe.getByRole('button', { name: /^Where/ }).click();
  const option = window.getByRole('menuitemradio', { name: /whole space/ }).first();
  const name = await option.textContent();
  await window.keyboard.press('Escape');
  return name;
}

// A script plugin installed from a folder: its worker reaches nothing but
// the host, and the host gives it only the page access the person chose.
test('a script plugin gets only the page access it is given', async ({
  page,
  freshPage,
  admin,
  baseURL,
}) => {
  test.setTimeout(240_000);
  execFileSync(process.execPath, [BUILD, 'build', PROBE], { stdio: 'inherit' });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  desktop = await launch(await newProfile());
  const { app, window } = desktop;
  await signInThroughBrowser(desktop, page, baseURL ?? '');
  await window.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await window.getByRole('button', { name: 'Unlock' }).click();
  await newPage(window, 'Probed');
  await fillSource(window, 'Before the probe.');
  await waitForSave(window);

  // The folder dialog answers with the built probe.
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, `${PROBE}/dist`);
  const { approval, approve } = await installFromFolder(window, 'Probe');
  await expect(approval).toContainText('Script');
  await expect(approval).toContainText('sandbox');
  await approve();
  await expect(window.getByRole('listitem', { name: 'Probe' })).toBeVisible();

  await backToPage(window);
  // The worker's own policy refuses every request, the app's API included.
  expect(await runCommand(window, 'Try the network')).toContain('probe: network blocked');
  // The page shown needs no access. What was typed just before is kept:
  // the handle reads the draft as it is now, not as it opened.
  await fillSource(window, 'Typed before appending.');
  await waitForSave(window);
  await window.getByRole('button', { name: 'Plugins' }).click();
  await window.getByRole('menuitem', { name: 'Append a line' }).click();
  await expectSource(window, 'Typed before appending.\n\nAppended by the probe.\n');
  await waitForSave(window);
  // No page access: not even reading.
  expect(await runCommand(window, 'Save a draft here')).toContain('may not read there');

  await toPlugins(window);
  await setAccess(window, 'Read');
  await backToPage(window);
  // Read access reads, but can't save.
  expect(await runCommand(window, 'Save a draft here')).toContain('may not change pages there');

  await toPlugins(window);
  await setAccess(window, 'Read and write');
  await backToPage(window);
  expect(await runCommand(window, 'Save a draft here')).toContain('write saved');

  // Disabled, it registers nothing: no menu, no commands. The page opened
  // again shows the draft the probe saved.
  await toPlugins(window);
  await window.getByRole('switch', { name: 'Probe enabled' }).click();
  await expect(window.getByRole('switch', { name: 'Probe enabled' })).not.toBeChecked();
  await backToPage(window);
  await expect(window.locator('#page-source')).toContainText('The probe wrote this.');
  await expect(window.getByRole('button', { name: 'Plugins' })).toHaveCount(0);
});

// The frame scripts run in, under `app://` as in the browser (ADR 0002): it
// and its workers reach none of the app's storage, document, bridge or
// network, and a script in a loop is stopped while the window keeps answering.
test('a script in the host frame reaches nothing of the app, and a loop stops', async ({
  page,
  freshPage,
  admin,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const outside = await outsideServer();
  try {
    // Signed in and unlocked: main holds a session the app's requests use.
    await memberWithVault(page, await adminTab(freshPage, admin.email));
    desktop = await launch(await newProfile());
    const { window } = desktop;
    await signInThroughBrowser(desktop, page, baseURL ?? '');
    await window.getByLabel('Vault passphrase').fill(PASSPHRASE);
    await window.getByRole('button', { name: 'Unlock' }).click();
    await expect(window.getByText('Pick a page')).toBeVisible();
    await window.evaluate(async () => {
      localStorage.setItem('sandbox-secret', 'local');
      sessionStorage.setItem('sandbox-secret', 'session');
      await caches.open('sandbox-secret');
      indexedDB.open('sandbox-secret');
    });
    const sandbox = await openSandbox(window);
    expect(await fromFrame(window)).toEqual(frameRefusedAll);
    // Main's preload gives the bridge to the app's own document only.
    const frame = window.frames().find((each) => each.url() === 'app://wikistow/plugin-host.html');
    expect(await frame?.evaluate(() => typeof Reflect.get(window, 'wikistowDesktop'))).toBe(
      'undefined',
    );

    // The server's log can't show it here: main serves the app's files
    // itself and refuses API requests from any origin but the app's. The
    // refusals and the outside server show the frame's policy holds.
    await start(sandbox, 1, SANDBOX_PROBE);
    expect(await ask(sandbox, 1, { app: 'app://wikistow', outside: outside.url })).toEqual({
      message: {
        origin: 'null',
        name: 'sandbox-test',
        indexedDB: expect.stringMatching(/^refused: /),
        caches: expect.stringMatching(/^refused: /),
        session: 'refused: TypeError',
        app: refusedAll,
        outside: refusedAll,
      },
    });
    expect(outside.arrived).toEqual([]);

    // Removing the frame ends its workers, as the app does when it stops answering.
    await sandbox.evaluate((frame) => frame.iframe.remove());
    const scripts = () => window.workers().filter((worker) => worker.url().startsWith('data:'));
    await expect.poll(() => scripts().length, { timeout: 10_000 }).toBe(0);
    await expectLoopStopped(window);
  } finally {
    outside.close();
  }
});

// A plugin shared to the library from one computer and approved there
// installs on another at unlock, from the server, only once every file
// matches the approved hash; a file changed on the server is refused.
test('a library plugin installs at unlock, checked against its hash', async ({
  page,
  freshPage,
  admin,
  baseURL,
}) => {
  test.setTimeout(300_000);
  execFileSync(process.execPath, [BUILD, 'build', PROBE], { stdio: 'inherit' });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  const unlock = async (window: Page) => {
    await window.getByLabel('Vault passphrase').fill(PASSPHRASE);
    await window.getByRole('button', { name: 'Unlock' }).click();
  };
  const copies = (profile: string) =>
    readdir(join(profile, 'library-plugins', 'probe')).catch(() => []);

  // The first computer installs the probe from its folder and shares it,
  // which installs it from the library, used once the folder install goes.
  desktop = await launch(await newProfile());
  const first = desktop;
  await signInThroughBrowser(first, page, baseURL ?? '');
  await unlock(first.window);
  await newPage(first.window, 'Probed');
  await first.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, `${PROBE}/dist`);
  await (await installFromFolder(first.window, 'Probe')).approve();
  const installed = (from: 'A folder on this computer' | 'This server') =>
    first.window
      .getByRole('list', { name: 'Installed plugins' })
      .getByRole('listitem', { name: 'Probe' })
      .filter({ hasText: from });
  const folderInstall = installed('A folder on this computer');
  await expect(folderInstall).toBeVisible();
  // Shared from its pane, which then says the library's is installed too.
  const pane = await openPane(first.window, 'Probe');
  await pane.getByRole('button', { name: 'Share to library…' }).click();
  await first.window.getByRole('dialog').getByRole('button', { name: 'Upload' }).click();
  await expect(
    first.window.getByText(
      'Shared Probe 1.0.0 to the library and installed it on all your devices.',
    ),
  ).toBeVisible();
  await expect(pane).toContainText('You also installed Probe from the library.');
  // Removed, the list is left with the library's.
  await pane.getByRole('button', { name: 'Remove Probe' }).click();
  await expect(installed('This server')).toBeVisible();
  await expect(folderInstall).toHaveCount(0);
  await backToPage(first.window);
  expect(await runCommand(first.window, 'Try the network')).toContain('probe: network blocked');
  // Copied by now: it ran from the copy.
  const [hash = ''] = await copies(first.profile);
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  await first.app.close();

  // Changed on the server after it was approved: the second computer refuses it.
  const script = join(await serverBlobDir(), 'plugins', hash, 'script.js');
  const original = await readFile(script);
  await writeFile(script, Buffer.concat([original, Buffer.from('\n// changed\n')]));
  desktop = await launch(await newProfile());
  const second = desktop;
  await signInThroughBrowser(second, page, baseURL ?? '');
  await unlock(second.window);
  await newPage(second.window, 'Second computer');
  await toPlugins(second.window);
  await expect(
    second.window.getByRole('list', { name: 'Plugin notices' }).getByRole('alert'),
  ).toContainText('don’t match the version you approved');
  expect(await copies(second.profile)).toEqual([]);

  // Put back, it installs at the next unlock, with nothing to approve, and runs.
  await writeFile(script, original);
  await leavePlugins(second.window);
  await expect(second.window.locator('#page-title')).toHaveValue('Second computer');
  await accountMenu(second.window, 'Lock vault');
  await unlock(second.window);
  expect(await runCommand(second.window, 'Try the network')).toContain('probe: network blocked');
  expect(await copies(second.profile)).toEqual([hash]);
});

// A plugin block is the fence's text, drawn as a form for its script: each
// field edited there rewrites its own line as the person's own text, the
// block is never joined into from beside it, it is kept as text while the
// plugin is off, and in the reader what a reader enters stays theirs.
test('a plugin block keeps its page text whole', async ({ page, freshPage, admin, baseURL }) => {
  test.setTimeout(240_000);
  execFileSync(process.execPath, [BUILD, 'build', CALCULATOR], { stdio: 'inherit' });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  desktop = await launch(await newProfile());
  const { app, window } = desktop;
  await signInThroughBrowser(desktop, page, baseURL ?? '');
  await window.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await window.getByRole('button', { name: 'Unlock' }).click();
  await newPage(window, 'Prices');
  const text = (quantity: number) =>
    `Before.\n\n\`\`\`plugin:calculator/product\nnote: seeds\nquantity: ${quantity}\nprice: 3.5\n\`\`\`\n\nAfter.\n`;
  await fillSource(window, text(2));
  await waitForSave(window);

  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, `${CALCULATOR}/dist`);
  const toggle = async (checked: boolean) => {
    await toPlugins(window);
    await window.getByRole('switch', { name: 'Calculator enabled' }).click();
    await expect(window.getByRole('switch', { name: 'Calculator enabled' })).toBeChecked({
      checked,
    });
    await leavePlugins(window);
  };
  await (await installFromFolder(window, 'Calculator')).approve();
  await expect(window.getByRole('listitem', { name: 'Calculator' })).toBeVisible();
  await leavePlugins(window);

  await showIn(window, 'Visual');
  const total = visual(window).locator('output[data-output="total"]');
  await expect(total).toHaveText('7');
  await visual(window).getByLabel('Quantity').fill('4');
  await expect(total).toHaveText('14');
  // Backspace at the start of the next line selects the block: its hidden text takes nothing.
  await visual(window)
    .locator('p', { hasText: 'After.' })
    .evaluate((paragraph) => {
      paragraph.closest<HTMLElement>('#page-visual')?.focus();
      const selection = paragraph.ownerDocument.getSelection();
      selection?.selectAllChildren(paragraph);
      selection?.collapseToStart();
      paragraph.ownerDocument.dispatchEvent(new Event('selectionchange'));
    });
  await window.keyboard.press('Backspace');
  await expect(visual(window).locator('.code-block.ProseMirror-selectednode')).toHaveCount(1);
  await waitForSave(window);
  await showIn(window, 'Source');
  await expectSource(window, text(4));

  await window.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(window.getByText('Published v1')).toBeVisible();
  const reader = window.locator('.page-body');
  const readerTotal = reader.locator('output[data-output="total"]');
  await reader.getByLabel('Quantity').fill('10');
  await expect(readerTotal).toHaveText('35');
  // The page around it drawn again (History opening) leaves the reader's values.
  await window.getByRole('button', { name: 'History' }).click();
  await expect(window.getByRole('dialog')).toBeVisible();
  await window.keyboard.press('Escape');
  await expect(readerTotal).toHaveText('35');

  await toggle(false);
  await expect(reader).toContainText('without the calculator plugin');
  await expect(reader).toContainText('quantity: 4');
  await toggle(true);
  await expect(readerTotal).toHaveText('14');
});
