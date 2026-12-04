// Settings' This server and Build and test sections (#795), which with
// Installed and the Catalog replaced the Plugins page: what people on the
// server uploaded, each in a row that opens the plugin dialog, and the
// folder, workshop and safe mode actions that were that page's header.
import type { Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, pick, test, uniqueName } from './fixtures';
import { ownPlugin } from './plugins';
import { adminTab, memberWithVault } from './vault';

// Pictures for a pull request, only when asked for (`E2E_SHOTS=<directory>`).
const shot = async (page: Page, name: string) => {
  const dir = process.env['E2E_SHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
};

/** Write a plugin folder by hand: a manifest, and a ui file if it has app code. */
function write(dist: string, manifest: Record<string, unknown>, ui?: string) {
  writeFileSync(
    join(dist, 'wikistow-plugin.json'),
    JSON.stringify({ api: 1, ...manifest, ...(ui && { ui: 'ui.js' }) }),
  );
  if (ui) writeFileSync(join(dist, 'ui.js'), ui);
  return dist;
}
const folder = (manifest: Record<string, unknown>, ui?: string) =>
  write(mkdtempSync(join(tmpdir(), 'sections-')), manifest, ui);

const DUSK = { id: 'dusk-795', name: 'Dusk', description: 'A plum dusk theme with serif type.' };
const GLOSSARY = {
  id: 'team-glossary-795',
  name: 'Team glossary',
  description: 'Links the first use of each term on a page to our glossary.',
};
const UI = `export default { activate() {} };`;

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
/** A plugin's row under This server. */
const row = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Plugins on this server' }).getByRole('listitem', { name });
/** Whether the page fits its window, with nothing to scroll sideways to. */
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** Upload a plugin folder under This server, which installs it for the uploader. */
async function upload(page: Page, dist: string, said: string) {
  await sidebar(page).getByRole('link', { name: 'This server' }).click();
  await page.getByLabel('Plugin folder').setInputFiles(dist);
  await page.getByRole('dialog').getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByText(`Uploaded and installed ${said}.`)).toBeVisible({ timeout: 15_000 });
}

test('This server lists what people here uploaded, and a row opens the plugin dialog', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const dusk = ownPlugin(DUSK);
  const glossary = ownPlugin(GLOSSARY);
  const adminPage = await adminTab(freshPage, admin.email);
  const other = await freshPage();
  const otherName = uniqueName('Mara Lind');
  const ownName = uniqueName('Wren Abara');
  await memberWithVault(other, adminPage, otherName);
  await memberWithVault(page, adminPage, ownName);
  await page.goto('/settings/this-server');
  await other.goto('/settings/this-server');
  await expect(section(page, 'This server')).toContainText(
    'Plugins that people on this server uploaded',
  );

  await test.step('an upload shows as the person’s own, installed, with Who sees it', async () => {
    await upload(page, folder({ ...dusk, version: '1.0.0' }), `${dusk.name} 1.0.0`);
    const mine = row(page, dusk.name);
    await expect(mine).toContainText('Theme');
    await expect(mine).toContainText('Installed');
    await expect(mine).toContainText(
      `Uploaded by ${ownName} (you) · Updated today · A plum dusk theme with serif type.`,
    );
    await expect(mine.getByRole('button', { name: 'Who sees it: Shared' })).toBeVisible();
    await expect(mine.getByRole('button', { name: 'Install…' })).toHaveCount(0);
    // The sidebar counts it, and the Catalog doesn't list it: this server follows none.
    await expect(sidebar(page).getByRole('link', { name: /This server/ })).toContainText(/\d/);
    await sidebar(page).getByRole('link', { name: 'Catalog' }).click();
    await expect(section(page, 'Catalog')).toContainText(
      'This server doesn’t follow the public plugin catalog.',
    );
    await expect(section(page, 'Catalog')).not.toContainText(dusk.name);
  });

  await test.step('someone else’s upload has Install…, and installs from its row', async () => {
    await upload(
      other,
      folder({ ...glossary, version: '0.4.0', access: 'read' }, UI),
      `${glossary.name} 0.4.0`,
    );
    await sidebar(page).getByRole('link', { name: 'This server' }).click();
    await page.reload();
    const theirs = row(page, glossary.name);
    await expect(theirs).toContainText(`Uploaded by ${otherName} · Updated today`);
    await expect(theirs.getByRole('button', { name: /^Who sees it/ })).toHaveCount(0);
    await shot(page, 'this-server-light');
    await theirs.getByRole('button', { name: 'Install…' }).click();
    const approval = page.getByRole('dialog', { name: `Install ${glossary.name} 0.4.0?` });
    await expect(approval).toContainText('Its code runs inside WikiStow');
    await approval.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(theirs).toContainText('Installed');
    await expect(theirs.getByRole('button', { name: 'Install…' })).toHaveCount(0);
    // Install… went with the installing: the row's own button has the focus.
    await expect(theirs.getByRole('button', { name: glossary.name, exact: true })).toBeFocused();
  });

  await test.step('a row opens the dialog the Catalog uses, which says it is this server’s', async () => {
    const opener = row(page, glossary.name).getByRole('button', {
      name: glossary.name,
      exact: true,
    });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: glossary.name, exact: true });
    await expect(dialog).toContainText(`Uploaded by ${otherName} · Updated today · Version 0.4.0`);
    const from = dialog.locator('dl > div', { hasText: 'From' });
    await expect(from.locator('dd')).toHaveText('This server');
    await from.getByRole('button', { name: 'About where it’s from' }).click();
    await expect(from).toContainText(
      `This server’s library, not the public plugin catalog. Uploaded by ${otherName}.`,
    );
    // Somebody else's: nothing to remove. Installed, it has Manage.
    await expect(dialog.getByRole('button', { name: /Remove/ })).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: 'Manage' })).toHaveAttribute(
      'href',
      `/settings/installed/${glossary.id}`,
    );
    await shot(page, 'this-server-dialog');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  await test.step('Only me hides the person’s own plugin from the others, and Shared shows it again', async () => {
    await expect(row(other, dusk.name)).toBeVisible();
    await pick(row(page, dusk.name).getByRole('button', { name: /^Who sees it/ }), 'Only me');
    await expect(
      row(page, dusk.name).getByRole('button', { name: 'Who sees it: Only me' }),
    ).toBeVisible();
    await other.reload();
    await expect(row(other, glossary.name)).toBeVisible();
    await expect(row(other, dusk.name)).toHaveCount(0);
    await pick(row(page, dusk.name).getByRole('button', { name: /^Who sees it/ }), 'Shared');
    await expect(
      row(page, dusk.name).getByRole('button', { name: 'Who sees it: Shared' }),
    ).toBeVisible();
    await other.reload();
    await expect(row(other, dusk.name)).toBeVisible();
    await expect(row(other, dusk.name).getByRole('button', { name: 'Install…' })).toBeVisible();
  });

  await test.step('its owner removes one version, then the plugin, in the dialog', async () => {
    await upload(page, folder({ ...dusk, version: '1.1.0' }), `${dusk.name} 1.1.0`);
    await row(page, dusk.name).getByRole('button', { name: dusk.name, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: dusk.name, exact: true });
    await dialog.getByText('2 versions').click();
    const versions = dialog
      .getByRole('list', { name: `${dusk.name} versions` })
      .getByRole('listitem');
    await expect(versions).toHaveText([/^1\.1\.0, .*the one you installed/, /^1\.0\.0, /]);
    await versions.nth(1).getByRole('button', { name: 'Remove version' }).click();
    await page
      .getByRole('dialog', { name: `Remove version 1.0.0 of ${dusk.name}?` })
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await expect(dialog.getByText('1 version', { exact: true })).toBeVisible();
    await expect(versions).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  await test.step('a plugin the catalog lists shows in the Catalog, and no longer here', async () => {
    // This server follows no catalog, so the test answers for it: Dusk is the catalog's.
    await page.route('**/api/plugins/catalog', (route) =>
      route.fulfill({
        json: {
          following: true,
          fetchedAt: new Date().toISOString(),
          plugins: [{ id: dusk.id, author: null, repo: null, versions: [] }],
          pulled: [],
          conflicts: [],
        },
      }),
    );
    await page.reload();
    await expect(row(page, glossary.name)).toBeVisible();
    await expect(row(page, dusk.name)).toHaveCount(0);
    await sidebar(page).getByRole('link', { name: 'Catalog' }).click();
    const cards = page.getByRole('list', { name: 'Catalog plugins' }).getByRole('listitem');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText(dusk.name);
    await expect(section(page, 'Catalog')).not.toContainText(glossary.name);
    await page.unroute('**/api/plugins/catalog');
    await sidebar(page).getByRole('link', { name: 'This server' }).click();
    await page.reload();
    await expect(row(page, dusk.name)).toBeVisible();
  });

  await test.step('the filter narrows the list, in a dark palette and on a phone it fits', async () => {
    // By who uploaded it. Its own rows only: other tests' plugins share the library.
    await page.getByRole('searchbox', { name: 'Filter this server' }).fill('mara');
    await expect(row(page, glossary.name)).toBeVisible();
    await expect(row(page, dusk.name)).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Filter this server' }).fill('');
    await expect(row(page, dusk.name)).toBeVisible();
    await sidebar(page).getByRole('link', { name: 'Appearance' }).click();
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await sidebar(page).getByRole('link', { name: 'This server' }).click();
    await expect(row(page, dusk.name)).toBeVisible();
    await shot(page, 'this-server-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(row(page, dusk.name)).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shot(page, 'this-server-phone');
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('removed by their owners, both leave the library', async () => {
    // The library is the server's, and other tests list it.
    for (const [owner, name] of [
      [page, dusk.name],
      [other, glossary.name],
    ] as const) {
      await owner.reload();
      await row(owner, name).getByRole('button', { name, exact: true }).click();
      await owner
        .getByRole('dialog', { name, exact: true })
        .getByRole('button', { name: 'Remove from library' })
        .click();
      await owner
        .getByRole('dialog', { name: `Remove ${name} from the library?` })
        .getByRole('button', { name: 'Remove', exact: true })
        .click();
      await expect(row(owner, name)).toHaveCount(0);
    }
  });
});

// Chromium has the folder picker, which a test can't answer. Without it, as
// in Firefox and Safari, a development folder is chosen from a folder input.
test('Build and test loads a development folder, reloads it, and opens without plugins', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  const banner = page.locator('[data-region="safe-mode"]');
  const loaded = page.getByRole('list', { name: 'Development folders' }).getByRole('listitem');
  const manifest = { id: 'standup-795', name: 'Standup helper', access: 'read' };
  // In a folder named as its author would name it: the app shows the folder's name.
  const dist = join(mkdtempSync(join(tmpdir(), 'sections-')), 'standup-helper');
  mkdirSync(dist);
  write(dist, { ...manifest, version: '0.1.0' }, UI);

  await test.step('its rows say what each does, and nothing is loaded yet', async () => {
    await page.goto('/settings/build-and-test');
    const here = section(page, 'Build and test');
    await expect(here).toContainText('For making plugins, and for when one misbehaves');
    await expect(here.getByRole('heading', { name: 'Load a development folder' })).toBeVisible();
    await expect(here).toContainText(
      'Runs a plugin from a folder on this computer, in this tab only',
    );
    await expect(
      here.getByRole('heading', { name: 'Open without plugins' }),
    ).toHaveAccessibleDescription(
      'Ctrl+Shift+Alt+P, or ?safe-mode in the address, opens this tab without plugins',
    );
    // A browser installs only from the library.
    await expect(here.getByRole('heading', { name: 'Install a plugin from a folder' })).toHaveCount(
      0,
    );
    await expect(loaded).toHaveCount(0);
    // Nothing of the old page's header is left.
    await expect(page.getByRole('button', { name: 'Load development folder…' })).toHaveCount(0);
  });

  await test.step('a folder loads after approval, and opens as the installed plugin it is', async () => {
    await expect(page.getByRole('button', { name: 'Choose folder to load…' })).toHaveText(
      'Choose folder…',
    );
    await page.getByLabel('Development folder').setInputFiles(dist);
    const approval = page.getByRole('dialog', { name: 'Load Standup helper 0.1.0?' });
    await expect(approval).toContainText('It runs in this tab only');
    await approval.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/installed\/standup-795$/);
    const pane = section(page, 'Standup helper');
    await expect(pane).toContainText('A development folder · Version 0.1.0');
    await expect(pane.getByRole('switch', { name: 'Standup helper enabled' })).toBeChecked();
  });

  await test.step('it is listed under Loaded in this tab, where Reload reads it again', async () => {
    // In the app, never by loading an address: a development folder lasts as long as the tab.
    await sidebar(page).getByRole('link', { name: 'Build and test' }).click();
    await expect(page.getByRole('group', { name: 'Loaded in this tab' })).toBeVisible();
    await expect(loaded).toHaveCount(1);
    const row = loaded.first();
    await expect(row).toContainText('Standup helper');
    await expect(row).toContainText('App');
    await expect(row).toContainText('You choose standup-helper again at each Reload');
    await shot(page, 'build-and-test-light');

    write(dist, { ...manifest, version: '0.2.0' }, UI);
    await row.getByLabel('Standup helper’s folder').setInputFiles(dist);
    // Reloading asks nothing, and stays here. The row opens the plugin as installed.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await row.getByRole('link', { name: 'Standup helper' }).click();
    await expect(page).toHaveURL(/\/settings\/installed\/standup-795$/);
    await expect(section(page, 'Standup helper')).toContainText('Version 0.2.0');
    await section(page, 'Standup helper').getByRole('link', { name: 'Installed' }).click();
    await expect(
      page.getByRole('list', { name: 'Installed plugins' }).getByRole('listitem'),
    ).toHaveText([/^Standup helperAppDevelopment folder, this tab$/]);
  });

  await test.step('a folder that now asks for more is approved again, without leaving the section', async () => {
    await sidebar(page).getByRole('link', { name: 'Build and test' }).click();
    write(dist, { ...manifest, access: 'write', version: '0.3.0' }, UI);
    await loaded.first().getByLabel('Standup helper’s folder').setInputFiles(dist);
    const approval = page.getByRole('dialog', { name: 'Update Standup helper 0.3.0?' });
    await expect(approval).toContainText('and now asks for reading and changing drafts');
    await approval.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(approval).toBeHidden();
    await expect(page).toHaveURL(/\/settings\/build-and-test$/);
    await expect(loaded).toHaveCount(1);
  });

  await test.step('in a dark palette, and on a phone, the section fits', async () => {
    await sidebar(page).getByRole('link', { name: 'Appearance' }).click();
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await sidebar(page).getByRole('link', { name: 'Build and test' }).click();
    await expect(loaded).toHaveCount(1);
    await shot(page, 'build-and-test-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(loaded).toHaveCount(1);
    expect(await fits(page)).toBe(true);
    await shot(page, 'build-and-test-phone');
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('Open without plugins turns safe mode on, and its button turns plugins back on', async () => {
    const here = section(page, 'Build and test');
    await here.getByRole('button', { name: 'Reload without plugins' }).click();
    await expect(banner).toContainText('plugins are off');
    await expect(
      here.getByRole('heading', { name: 'Open without plugins' }),
    ).toHaveAccessibleDescription('Safe mode is on in this tab: no plugins are running.');
    await expect(here.getByRole('button', { name: 'Reload without plugins' })).toHaveCount(0);
    await here.getByRole('button', { name: 'Turn plugins back on' }).click();
    await expect(banner).toHaveCount(0);
    await expect(here.getByRole('button', { name: 'Reload without plugins' })).toBeVisible();
    // The banner's Manage plugins leads to Installed, as it did.
    await here.getByRole('button', { name: 'Reload without plugins' }).click();
    await banner.getByRole('link', { name: 'Manage plugins' }).click();
    await expect(page).toHaveURL(/\/settings\/installed$/);
    await banner.getByRole('button', { name: 'Turn plugins back on' }).click();
    await expect(banner).toHaveCount(0);
  });
});
