import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, pick, test, uniqueName } from './fixtures';
import { ownPlugin } from './plugins';
import { adminTab, memberWithVault } from './vault';

// Settings → Installed (#793): what is installed as one plain list, the
// notices above it, and a pane for each plugin that holds the rest.

// Pictures for a pull request, only when asked for (`E2E_SHOTS=<directory>`).
const shot = async (page: Page, name: string) => {
  const dir = process.env['E2E_SHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
};

/** A plugin folder built by hand: a manifest, and a ui file if it has app code. */
function folder(manifest: Record<string, unknown>, ui?: string) {
  const dist = mkdtempSync(join(tmpdir(), 'installed-'));
  writeFileSync(
    join(dist, 'wikistow-plugin.json'),
    JSON.stringify({ api: 1, ...manifest, ...(ui && { ui: 'ui.js' }) }),
  );
  if (ui) writeFileSync(join(dist, 'ui.js'), ui);
  return dist;
}

const TUNED = {
  id: 'tuned',
  name: 'Tuned',
  description: 'Greets you on a space’s home page, the way you set it.',
  access: 'read',
  replaces: ['space.home'],
  settings: [{ key: 'greeting', label: 'Greeting', type: 'text', default: 'Hello' }],
};
const TUNED_UI = `export default {
  activate(host) {
    host.ui.replace('space.home', {
      id: 'home',
      view(element) {
        element.textContent = 'Tuned says hello';
      },
    });
    host.commands.register({ id: 'greet', title: 'Greet', run() {} });
  },
};`;

/** Upload a plugin folder under This server, which installs it for the uploader. */
async function upload(page: Page, dist: string, said: string) {
  await page.goto('/settings/this-server');
  await page.getByLabel('Plugin folder').setInputFiles(dist);
  await page.getByRole('dialog').getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByText(`Uploaded and installed ${said}.`)).toBeVisible({ timeout: 15_000 });
}

/** A plugin's row under This server. */
const inLibrary = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Plugins on this server' }).getByRole('listitem', { name });

/** Whether the page fits its window, with nothing to scroll sideways to. */
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('Installed is a plain list, and each plugin’s pane holds the rest', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const tuned = ownPlugin(TUNED);
  const dusk = ownPlugin({ id: 'dusk', name: 'Dusk' });
  const timeline = ownPlugin({ id: 'timeline', name: 'Timeline' });
  const adminPage = await adminTab(freshPage, admin.email);
  // Whoever uploads a plugin has it installed, at its newest version. The
  // reader installs from the library, so an update can wait for them.
  const author = await freshPage();
  const authorName = uniqueName('Hollis Aren');
  await memberWithVault(author, adminPage, authorName);
  await memberWithVault(page, adminPage);

  const installed = page.getByRole('list', { name: 'Installed plugins' });
  const notices = page.getByRole('list', { name: 'Plugin notices' }).getByRole('listitem');
  const row = (name: string) => installed.getByRole('listitem', { name, exact: true });
  const pane = (name: string) => page.getByRole('region', { name, exact: true });

  await test.step('installed from the library, each plugin is one row', async () => {
    await upload(author, folder({ ...tuned, version: '0.1.0' }, TUNED_UI), `${tuned.name} 0.1.0`);
    await upload(
      author,
      folder({ ...dusk, version: '1.0.0', description: 'A plum dusk.' }),
      `${dusk.name} 1.0.0`,
    );
    await upload(author, folder({ ...timeline, version: '1.4.0' }), `${timeline.name} 1.4.0`);
    await page.goto('/settings/this-server');
    for (const { name } of [tuned, dusk, timeline]) {
      await inLibrary(page, name).getByRole('button', { name: 'Install…' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Install' }).click();
      await expect(inLibrary(page, name).getByText('Installed', { exact: true })).toBeVisible();
    }
    // Only me from here on: the library is the server's, and other tests
    // list it. Whoever installed one keeps it, and its updates.
    for (const { name } of [tuned, dusk, timeline]) {
      await pick(inLibrary(author, name).getByRole('button', { name: /^Who sees it/ }), 'Only me');
      await expect(
        inLibrary(author, name).getByRole('button', { name: 'Who sees it: Only me' }),
      ).toBeVisible();
    }

    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: 'Installed' })
      .click();
    await expect(page).toHaveURL(/\/settings\/installed$/);
    await expect(installed.getByRole('listitem')).toHaveText([
      `${dusk.name}ThemeThis server`,
      `${timeline.name}ThemeThis server`,
      `${tuned.name}AppThis server`,
    ]);
    await expect(page.getByText('3 plugins, 3 on.')).toBeVisible();
    await expect(
      row(tuned.name).getByRole('switch', { name: `${tuned.name} enabled` }),
    ).toBeChecked();
    // A row's link is read with its kind and where it came from.
    await expect(installed.getByRole('link', { name: tuned.name })).toHaveAccessibleDescription(
      'App This server',
    );
    // Its pages, shortcuts and what it takes over stay out of the list.
    for (const hidden of ['Page access', 'Shortcuts', 'Takes over', 'Runs on'])
      await expect(page.getByText(hidden, { exact: true })).toHaveCount(0);
    await expect(notices).toHaveCount(0);

    await page.getByRole('searchbox', { name: 'Filter installed' }).fill('plum');
    await expect(installed.getByRole('listitem')).toHaveText([new RegExp(`^${dusk.name}`)]);
    await page.getByRole('searchbox', { name: 'Filter installed' }).fill('');
  });

  await test.step('an update waiting and a plugin that no longer loads are said above the list', async () => {
    await upload(author, folder({ ...tuned, version: '0.2.0' }, TUNED_UI), `${tuned.name} 0.2.0`);
    // Removing from the library is in the plugin's dialog, which its row opens.
    await inLibrary(author, timeline.name)
      .getByRole('button', { name: timeline.name, exact: true })
      .click();
    await author
      .getByRole('dialog', { name: timeline.name, exact: true })
      .getByRole('button', { name: 'Remove from library' })
      .click();
    await author
      .getByRole('dialog', { name: `Remove ${timeline.name} from the library?` })
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await expect(inLibrary(author, timeline.name)).toHaveCount(0);

    await page.reload();
    await expect(notices).toHaveText([
      `${timeline.id} doesn’t load. The version you installed is no longer in the library.RemoveDetails`,
      `${tuned.name} 0.2.0 is in the library.Update…`,
    ]);
    await expect(row(timeline.id)).toContainText('Needs attention');
    await expect(row(timeline.id).getByRole('switch')).toHaveCount(0);
    await expect(row(tuned.name)).toContainText('Update');
    // The sidebar marks Installed, with its dot for the one that needs attention.
    const entry = page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: /Installed/ });
    await expect(entry).toHaveAttribute('aria-current', 'page');
    await expect(entry).toContainText('1 needs attention');
    await shot(page, 'installed-light');
  });

  await test.step('a row opens the plugin’s pane, with a way back to the same row', async () => {
    await installed.getByRole('link', { name: tuned.name }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/settings/installed/${tuned.id}$`));
    const shown = pane(tuned.name);
    await expect(shown.getByRole('heading', { name: tuned.name, level: 2 })).toBeFocused();
    await expect(shown).toContainText(`Uploaded by ${authorName}`);
    await expect(shown).toContainText('Version 0.1.0');
    await expect(shown).toContainText('Version 0.2.0 is in the library.');
    // Installed stays marked in the sidebar.
    await expect(
      page.getByRole('navigation', { name: 'Settings' }).locator('[aria-current="page"]'),
    ).toContainText('Installed');

    await expect(shown.getByRole('region', { name: 'Runs on' })).toContainText('Your account');
    await expect(shown.getByRole('region', { name: 'Page access' })).toContainText('No pages yet.');
    await expect(shown.getByRole('region', { name: `${tuned.name} shortcuts` })).toContainText(
      'Greet',
    );
    await expect(shown.getByRole('region', { name: 'Takes over' })).toContainText(
      `A space’s home page: ${tuned.name} draws it.`,
    );
    await shot(page, 'pane-light');
    // About this plugin stays closed until asked for.
    await expect(shown.getByRole('button', { name: 'About this kind' })).toBeHidden();
    await shown.getByText('About this plugin').click();
    // It says what the plugin dialog says, the same way: Kind and From behind info buttons.
    await expect(shown.getByText('Its code runs inside WikiStow')).toHaveCount(0);
    await shown.getByRole('button', { name: 'About this kind' }).click();
    await expect(shown.getByText('Its code runs inside WikiStow')).toBeVisible();
    await shown.getByRole('button', { name: 'About where it’s from' }).click();
    await expect(shown).toContainText(
      `This server’s library, not the public plugin catalog. Uploaded by ${authorName}.`,
    );
    await expect(
      shown.getByRole('list', { name: `${tuned.name} versions` }).getByRole('listitem'),
    ).toHaveText([/^0\.2\.0, /, /^0\.1\.0, .*, the one you installed/]);

    await shown.getByRole('link', { name: 'Installed' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/installed$/);
    await expect(installed.getByRole('link', { name: tuned.name })).toBeFocused();
  });

  await test.step('what it takes over is chosen in its pane', async () => {
    await installed.getByRole('link', { name: tuned.name }).click();
    const takes = pane(tuned.name).getByRole('region', { name: 'Takes over' });
    await takes.getByRole('button', { name: 'Use the app’s own' }).click();
    await expect(takes).toContainText('A space’s home page: the app’s own.');
    await takes.getByRole('button', { name: `Use ${tuned.name}` }).click();
    await expect(takes).toContainText(`A space’s home page: ${tuned.name} draws it.`);
  });

  await test.step('a plugin asking for its settings opens its pane, with them open', async () => {
    // The address from before the pane, which a plugin's own link and the command used.
    await page.goto(`/settings/plugins?plugin=${tuned.id}`);
    const settings = page.getByRole('dialog', { name: `${tuned.name} settings` });
    await expect(settings).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/settings/installed/${tuned.id}$`));
    await expect(settings.getByLabel('Greeting')).toHaveValue('Hello');
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await expect(pane(tuned.name).getByRole('button', { name: 'Settings' })).toBeFocused();

    // The command, from another section of Settings as from anywhere in the app.
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: 'Pages' })
      .click();
    await page.keyboard.press('Control+k');
    // The dialog's own box: Settings' sidebar has a search box too.
    await page.getByRole('dialog').getByRole('combobox').fill(`>${tuned.name} settings`);
    await page.getByRole('option', { name: `${tuned.name} settings…` }).click();
    await expect(settings).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/settings/installed/${tuned.id}$`));
    await page.keyboard.press('Escape');
  });

  await test.step('Update… in the pane installs the newer version', async () => {
    const shown = pane(tuned.name);
    await shown.getByRole('button', { name: 'Update…' }).click();
    const approval = page.getByRole('dialog');
    await expect(approval).toContainText(`Update ${tuned.name} 0.2.0?`);
    await expect(approval).toContainText('It replaces version 0.1.0.');
    await approval.getByRole('button', { name: 'Update' }).click();
    await expect(shown).toContainText('Version 0.2.0');
    await expect(shown.getByRole('button', { name: 'Update…' })).toHaveCount(0);
  });

  await test.step('off in this browser only, said in the pane and in the row', async () => {
    const shown = pane(tuned.name);
    await shown.getByRole('switch', { name: `${tuned.name} on this browser` }).click();
    await expect(shown).toContainText('Off in this browser. Your other devices still run it.');
    await expect(shown.getByRole('switch', { name: `${tuned.name} enabled` })).toBeChecked();
    // Off here, it takes nothing over here.
    await expect(shown.getByRole('region', { name: 'Takes over' })).toHaveCount(0);
    await shown.getByRole('link', { name: 'Installed' }).click();
    await expect(row(tuned.name)).toContainText('This server · off in this browser');
    await expect(page.getByText('3 plugins, 1 on.')).toBeVisible();
    await installed.getByRole('link', { name: tuned.name }).click();
    await shown.getByRole('switch', { name: `${tuned.name} on this browser` }).click();
    await expect(shown).toContainText('Off here leaves your other devices alone');
  });

  await test.step('a plugin that no longer loads is removed from its pane', async () => {
    await pane(tuned.name).getByRole('link', { name: 'Installed' }).click();
    await notices.filter({ hasText: timeline.id }).getByRole('link', { name: 'Details' }).click();
    const gone = pane(timeline.id);
    await expect(gone).toContainText(
      'The version you installed is no longer in the library, so it doesn’t load. Pages keep its blocks.',
    );
    await gone.getByRole('button', { name: `Remove ${timeline.id}` }).click();
    await expect(page).toHaveURL(/\/settings\/installed$/);
    await expect(row(timeline.id)).toHaveCount(0);
    await expect(notices).toHaveCount(0);
  });

  await test.step('in a dark palette, and on a phone, the list and the pane fit', async () => {
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: 'Appearance' })
      .click();
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: 'Installed' })
      .click();
    await expect(row(tuned.name)).toBeVisible();
    await shot(page, 'installed-dark');
    await installed.getByRole('link', { name: tuned.name }).click();
    await expect(pane(tuned.name)).toBeVisible();
    await shot(page, 'pane-dark');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(pane(tuned.name)).toBeVisible();
    expect(await fits(page)).toBe(true);
    // One way back from a plugin: to Installed, which has the way back to the list.
    const back = page.locator('[data-settings-pane]').getByRole('link', { name: 'Settings' });
    await expect(back).toHaveCount(0);
    await shot(page, 'pane-phone');
    await pane(tuned.name).getByRole('link', { name: 'Installed' }).click();
    await expect(row(tuned.name)).toBeVisible();
    await expect(back).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shot(page, 'installed-phone');
  });
});
