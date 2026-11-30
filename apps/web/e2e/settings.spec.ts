// Settings in two panes (#791): the sections in a sidebar, one shown at a
// time, each at an address of its own, with the links from before still
// landing where they did. On a phone the list is a screen of its own.
import type { Page } from '@playwright/test';
import { secretFromUri, totp } from '@wikistow/server-app/testing/totp';
import { expect, PASSWORD, test } from './fixtures';
import { adminTab, memberWithVault, PNG } from './vault';

// Pictures for a pull request, only when asked for (`E2E_SHOTS=<directory>`).
const shot = async (page: Page, name: string) => {
  const dir = process.env['E2E_SHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
};

/** Every section a browser on a computer shows, with its rows, in order. */
const SECTIONS = [
  { link: 'Account', path: '/settings/account', rows: ['Name', 'Avatar', 'Email'] },
  {
    link: 'Sign-in',
    path: '/settings/sign-in',
    rows: ['Password', 'Two-factor sign-in', 'Passkeys', 'Desktop apps'],
  },
  {
    link: 'Vault and keys',
    path: '/settings/vault',
    rows: ['Lock when idle', 'Remember unlock', 'Replace my keys'],
  },
  { link: 'Appearance', path: '/settings/appearance', rows: ['Palette'] },
  { link: 'Pages', path: '/settings/pages', rows: ['Ask before moving', 'Show properties'] },
  {
    link: 'Offline and search',
    path: '/settings/offline',
    rows: ['Keep for offline', 'Search by meaning'],
  },
] as const;

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test('Settings shows one section at a time, each row in one section', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await page.getByRole('link', { name: 'Settings' }).click();
  const nav = sidebar(page);

  await test.step('with no section, Settings opens on Account, marked in the sidebar', async () => {
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(section(page, 'Account')).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Account' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await shot(page, 'account');
  });

  await test.step('each section has its address, its rows, and nobody else’s', async () => {
    const seen: string[] = [];
    for (const { link, path, rows } of SECTIONS) {
      await nav.getByRole('link', { name: link, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      const shown = section(page, link);
      await expect(shown.getByRole('heading', { level: 3 })).toHaveText([...rows]);
      await expect(nav.locator('[aria-current="page"]')).toContainText(link);
      seen.push(...rows);
    }
    expect(new Set(seen).size).toBe(seen.length);
    // The assistant's row is the server's AI provider, or says there is none.
    await nav.getByRole('link', { name: 'AI assistant' }).click();
    await expect(section(page, 'AI assistant').getByRole('heading', { level: 3 })).toHaveCount(1);
  });

  await test.step('rows kept on this device sit under “On this browser”', async () => {
    await nav.getByRole('link', { name: 'Vault and keys' }).click();
    const here = page.getByRole('group', { name: 'On this browser' });
    await expect(here.getByRole('heading', { level: 3 })).toHaveText([
      'Lock when idle',
      'Remember unlock',
    ]);
    await expect(here.getByRole('heading', { name: 'Replace my keys' })).toHaveCount(0);
    // The shortened warning stays in the row.
    await expect(
      page.getByRole('heading', { name: 'Remember unlock' }),
    ).toHaveAccessibleDescription(
      'Skips the passphrase on later visits. Anyone using this browser profile can read your vault.',
    );
    await shot(page, 'vault-and-keys');
  });

  await test.step('a row that acts at once keeps its fuller explanation behind an info button', async () => {
    const about = page.getByRole('button', { name: 'About Lock when idle' });
    const more = page.getByText('Typing is saved first.');
    await expect(more).toHaveCount(0);
    await about.click();
    await expect(about).toHaveAttribute('aria-expanded', 'true');
    await expect(more).toBeVisible();
    await about.click();
    await expect(more).toHaveCount(0);
  });

  await test.step('a form opens under its row, says what it is for, and closes with the section', async () => {
    await nav.getByRole('link', { name: 'Account' }).click();
    await page.getByRole('button', { name: 'Change name' }).click();
    await expect(page.getByLabel('New name')).toBeFocused();
    await expect(page.getByText('Nobody else on this server can use the same name.')).toBeVisible();
    // One at a time.
    await page.getByRole('button', { name: 'Change email' }).click();
    await expect(page.getByLabel('New name')).toHaveCount(0);
    await expect(page.getByLabel('New email')).toBeFocused();
    await shot(page, 'account-form');
    // A picture about to be saved says who can see it, there and not only behind the info button.
    await page.getByLabel('Avatar image').setInputFiles({
      name: 'me.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    const avatar = page.getByRole('heading', { name: 'Avatar' });
    await expect(avatar).toHaveAccessibleDescription(/anyone with its link can see it/);
    await expect(page.getByRole('button', { name: 'Save avatar' })).toBeVisible();
    await page.locator('[data-setting="avatar"]').getByRole('button', { name: 'Cancel' }).click();
    await expect(avatar).toHaveAccessibleDescription('Your initial on a colour');
    // The section's own link, pressed while it shows, changes nothing.
    await page.getByLabel('New email').fill('typed@example.test');
    await nav.getByRole('link', { name: 'Account' }).click();
    await expect(page.getByLabel('New email')).toHaveValue('typed@example.test');
    await nav.getByRole('link', { name: 'Sign-in' }).click();
    await page.goBack();
    await expect(section(page, 'Account')).toBeVisible();
    await expect(page.getByLabel('New email')).toHaveCount(0);
  });

  await test.step('the rail’s Settings link, pressed in Settings, leaves an open form alone', async () => {
    await nav.getByRole('link', { name: 'Account' }).click();
    await page.getByRole('button', { name: 'Change email' }).click();
    await page.getByLabel('New email').fill('typed@example.test');
    await page
      .getByRole('navigation', { name: 'Spaces and navigation' })
      .getByRole('link', { name: 'Settings' })
      .click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(page.getByLabel('New email')).toHaveValue('typed@example.test');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  await test.step('each section starts at its top, in a short window too', async () => {
    await page.setViewportSize({ width: 1280, height: 260 });
    const pane = page.locator('[data-settings-pane]');
    await nav.getByRole('link', { name: 'Sign-in' }).click();
    await expect(section(page, 'Sign-in')).toBeVisible();
    await pane.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    expect(await pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await nav.getByRole('link', { name: 'Account' }).click();
    await expect(section(page, 'Account')).toBeVisible();
    await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBe(0);
    // And stays there once the router has settled.
    await page.waitForTimeout(300);
    expect(await pane.evaluate((element) => element.scrollTop)).toBe(0);
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('a switch still switches', async () => {
    await nav.getByRole('link', { name: 'Pages' }).click();
    const ask = page.getByRole('switch', { name: 'Ask before moving' });
    const row = page.getByRole('heading', { name: 'Ask before moving' });
    await expect(ask).not.toBeChecked();
    await expect(row).toHaveAccessibleDescription(/moves it at once, with Undo/);
    await ask.click();
    await expect(ask).toBeChecked();
    await expect(row).toHaveAccessibleDescription(/opens Move to…/);
    await ask.click();
    await expect(ask).not.toBeChecked();
  });

  await test.step('the palette changes at once, from its new place', async () => {
    await nav.getByRole('link', { name: 'Appearance' }).click();
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await expect(page.getByRole('button', { name: 'Midnight slate' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await shot(page, 'appearance-dark');
    await nav.getByRole('link', { name: 'Sign-in' }).click();
    await expect(section(page, 'Sign-in')).toBeVisible();
    await shot(page, 'sign-in-dark');
    await nav.getByRole('link', { name: 'Installed' }).click();
    await expect(section(page, 'Installed')).toBeVisible();
    await shot(page, 'plugins-in-the-pane-dark');
  });

  await test.step('the keyboard reaches the list, then the section', async () => {
    await nav.getByRole('link', { name: 'Sign-in' }).focus();
    await page.keyboard.press('Enter');
    await expect(section(page, 'Sign-in')).toBeVisible();
    // The link pressed keeps the focus, to go on down the list from.
    await expect(nav.getByRole('link', { name: 'Sign-in' })).toBeFocused();
    await nav.getByRole('link', { name: 'Build and test' }).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Change password' })).toBeFocused();
  });
});

test('links into Settings from before it had sections still land', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  const nav = sidebar(page);
  const current = nav.locator('[aria-current="page"]');

  await test.step('inside the app, the Change theme command opens Appearance', async () => {
    // First, while the vault is open: the loads below lock it.
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').fill('>Change theme');
    await page.getByRole('option', { name: /Change theme/ }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await expect(section(page, 'Appearance')).toBeVisible();
    await expect(current).toContainText('Appearance');
    // Again from there: the same link, with the section already open.
    await nav.getByRole('link', { name: 'Pages' }).click();
    await page.keyboard.press('Control+k');
    // The dialog's own box: Settings' sidebar has a search box too.
    await page.getByRole('dialog').getByRole('combobox').fill('>Change theme');
    await page.getByRole('option', { name: /Change theme/ }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await expect(current).toContainText('Appearance');
  });

  await test.step('a group’s name opens the section that holds most of it', async () => {
    for (const [hash, path, title] of [
      ['account', '/settings/account', 'Account'],
      ['security', '/settings/sign-in', 'Sign-in'],
      ['appearance', '/settings/appearance', 'Appearance'],
      ['pages', '/settings/pages', 'Pages'],
      ['ai', '/settings/ai', 'AI assistant'],
    ] as const) {
      await page.goto(`/settings#${hash}`);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(section(page, title)).toBeVisible();
      await expect(current).toContainText(title);
    }
  });

  await test.step('a row’s name opens its section with its form open', async () => {
    await page.goto('/settings#password');
    await expect(page).toHaveURL(/\/settings\/sign-in#password$/);
    await expect(section(page, 'Sign-in')).toBeVisible();
    await expect(page.getByLabel('Current password')).toBeFocused();
    await page.goto('/settings#passkeys');
    await expect(page).toHaveURL(/\/settings\/sign-in#passkeys$/);
    await expect(page.getByRole('button', { name: 'Close' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await page.goto('/settings#email');
    await expect(page).toHaveURL(/\/settings\/account#email$/);
    await expect(page.getByLabel('New email')).toBeFocused();
  });

  await test.step('the Plugins page’s addresses show it in the pane, beside the sidebar', async () => {
    // Installed has a page of its own, which the old page's own address goes on to.
    for (const old of ['/settings#plugins', '/settings/plugins']) {
      await page.goto(old);
      await expect(page).toHaveURL(/\/settings\/installed$/);
      await expect(current).toContainText('Installed');
      await expect(section(page, 'Installed')).toBeVisible();
    }
    const tabs = page.getByRole('navigation', { name: 'Plugins' });
    const tab = tabs.locator('[aria-current="page"]');
    await expect(page.getByRole('link', { name: 'Back to Settings' })).toHaveCount(0);

    await page.goto('/settings/plugins?tab=library');
    await expect(current).toContainText('Catalog');
    await expect(tab).toHaveText('Library');

    // Until each has a page of its own, This server and Build and test open
    // that page's Library tab. Installed and Catalog have theirs
    // (plugin-installed.spec.ts, catalog.spec.ts).
    for (const [link, address] of [
      ['This server', /\/settings\/plugins\?tab=library&section=this-server$/],
      ['Build and test', /\/settings\/plugins\?tab=library&section=build-and-test$/],
    ] as const) {
      await nav.getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(address);
      await expect(current).toContainText(link);
      await expect(tab).toHaveText('Library');
    }
    // The page is the one page for the two, as before: what is typed
    // in its search stays, and the entry chosen stays marked.
    await page.getByRole('searchbox', { name: 'Search plugins' }).fill('tables');
    await tabs.getByRole('link', { name: 'Library' }).click();
    await expect(current).toContainText('Build and test');
    await expect(page.getByRole('searchbox', { name: 'Search plugins' })).toHaveValue('tables');
    // Its Installed tab is a link to the section that replaced it, as the sidebar's is.
    await tabs.getByRole('link', { name: 'Installed' }).click();
    await expect(page).toHaveURL(/\/settings\/installed$/);
    await expect(current).toContainText('Installed');
    await nav.getByRole('link', { name: 'Build and test' }).click();
    await nav.getByRole('link', { name: 'Installed' }).click();
    await expect(page).toHaveURL(/\/settings\/installed$/);
    await expect(section(page, 'Installed')).toBeVisible();
  });
});

test('on a phone the list of sections is a screen of its own', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page
    .getByRole('dialog', { name: 'Navigation' })
    .getByRole('link', { name: 'Settings' })
    .click();
  const nav = sidebar(page);
  const back = page.getByRole('link', { name: 'Settings', exact: true });

  await test.step('first the list, with nothing marked and no section beside it', async () => {
    await expect(page).toHaveURL(/\/settings$/);
    // Off the row the drawer's link was over, for the picture.
    await page.mouse.move(380, 790);
    await expect(nav.getByRole('link')).toHaveCount(11);
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Account' })).toHaveCount(0);
    await shot(page, 'phone-list');
  });

  await test.step('then a section alone, with the way back', async () => {
    await nav.getByRole('link', { name: 'Vault and keys' }).click();
    await expect(page).toHaveURL(/\/settings\/vault$/);
    await expect(section(page, 'Vault and keys')).toBeVisible();
    await expect(nav).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Remember unlock' })).toBeVisible();
    // The way back names another screen, not this one.
    await expect(back).not.toHaveAttribute('aria-current', 'page');
    // Nothing is wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await shot(page, 'phone-section');
    await back.click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(nav.getByRole('link', { name: 'Vault and keys' })).toBeFocused();
  });

  await test.step('a Plugins entry opens at its top, and the focus goes back to it', async () => {
    // A short phone, with the list scrolled to its end.
    await page.setViewportSize({ width: 390, height: 480 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await nav.getByRole('link', { name: 'Build and test' }).click();
    await expect(page).toHaveURL(/\/settings\/plugins\?tab=library&section=build-and-test$/);
    await expect(page.getByRole('navigation', { name: 'Plugins' })).toBeVisible();
    await expect(back).toBeInViewport();
    await back.click();
    // The focus goes back to the entry, and the list shows it.
    await expect(nav.getByRole('link', { name: 'Build and test' })).toBeFocused();
    await expect(nav.getByRole('link', { name: 'Build and test' })).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 390, height: 800 });
  });

  await test.step('a link straight to a section shows it alone too', async () => {
    await page.goto('/settings#password');
    await expect(page).toHaveURL(/\/settings\/sign-in#password$/);
    await expect(nav).toHaveCount(0);
    await expect(page.getByLabel('Current password')).toBeVisible();
    await back.click();
    await expect(nav.getByRole('link')).toHaveCount(11);
  });

  await test.step('widened, the list and the section sit side by side', async () => {
    await nav.getByRole('link', { name: 'Appearance' }).click();
    await expect(section(page, 'Appearance')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(nav).toBeVisible();
    await expect(section(page, 'Appearance')).toBeVisible();
    await expect(nav.locator('[aria-current="page"]')).toContainText('Appearance');
  });

  await test.step('and widened from the list, Account opens beside it', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await back.click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(section(page, 'Account')).toBeVisible();
    await expect(nav.locator('[aria-current="page"]')).toContainText('Account');
  });
});

test('the sidebar’s search finds a setting and shows its row', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await page.getByRole('link', { name: 'Settings' }).click();
  const nav = sidebar(page);
  const box = nav.getByRole('combobox', { name: 'Search settings' });
  const results = nav.getByRole('listbox', { name: 'Results' }).getByRole('option');
  const row = (id: string) => page.locator(`[data-setting="${id}"]`);
  await expect(section(page, 'Account')).toBeVisible();

  await test.step('typing lists the settings found, each with its section, in place of the sections', async () => {
    await expect(nav.getByRole('link')).toHaveCount(11);
    await box.fill('pass');
    await expect(results).toHaveText([
      'PasswordSign-in',
      'PasskeysSign-in',
      'Remember unlockVault and keys',
      'Replace my keysVault and keys',
    ]);
    await expect(nav.getByRole('link')).toHaveCount(0);
    // A screen reader hears how many, and which one the keys are on.
    await expect(nav.getByRole('status')).toHaveText('4 results');
    await expect(results.first()).toHaveAttribute('aria-selected', 'true');
    await shot(page, 'search');
    // Only the explanations say "passphrase".
    await box.fill('passphrase');
    await expect(results).toHaveText([
      'PasswordSign-in',
      'Remember unlockVault and keys',
      'Replace my keysVault and keys',
    ]);
  });

  await test.step('the arrow keys and Enter open one: its section, with the row in view, marked', async () => {
    // A window too short to show the row with the section at its top.
    await page.setViewportSize({ width: 1280, height: 240 });
    const pane = page.locator('[data-settings-pane]');
    await box.fill('pass');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(results.nth(2)).toHaveAttribute('aria-selected', 'true');
    await expect(box).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/vault$/);
    await expect(section(page, 'Vault and keys')).toBeVisible();
    await expect(row('remember-unlock')).toHaveAttribute('data-found', '');
    await expect(row('remember-unlock')).toBeInViewport({ ratio: 1 });
    expect(await pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    // Its name has the focus, shown as a control's is since the keyboard opened it, and
    // Tab goes on into the row: its info button, then its switch.
    await expect(page.getByRole('heading', { name: 'Remember unlock' })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Remember unlock' })).toHaveCSS(
      'outline-style',
      'solid',
    );
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'About Remember unlock' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('switch', { name: 'Remember unlock' })).toBeFocused();
    // The box is clear, the sections are back, and the mark goes by itself.
    await expect(box).toHaveValue('');
    await expect(nav.locator('[aria-current="page"]')).toContainText('Vault and keys');
    await expect(row('remember-unlock')).not.toHaveAttribute('data-found');
    // The row stays in view once the router has settled.
    await page.waitForTimeout(300);
    await expect(row('remember-unlock')).toBeInViewport({ ratio: 1 });
    expect(await pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('a click opens one too, and leaves its form closed', async () => {
    await box.fill('email');
    await results.filter({ hasText: 'Email' }).first().click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(row('email')).toHaveAttribute('data-found', '');
    await expect(page.getByLabel('New email')).toHaveCount(0);
    // Opened with the pointer, the name holds the focus without showing it.
    await expect(page.getByRole('heading', { name: 'Email' })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Email' })).toHaveCSS('outline-style', 'none');
    // A picture of the mark while it shows: it is an animation.
    const dir = process.env['E2E_SHOTS'];
    if (dir) await page.screenshot({ path: `${dir}/found.png` });
  });

  await test.step('a setting a browser doesn’t show is never found', async () => {
    await box.fill('clipping');
    await expect(results).toHaveCount(0);
    await expect(nav.getByRole('status')).toHaveText('Nothing in Settings matches.');
    await shot(page, 'search-nothing');
    // Escape clears the box and brings the sections back.
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue('');
    await expect(nav.getByRole('link')).toHaveCount(11);
    await box.fill('clipping');
    await nav.getByRole('button', { name: 'Clear search' }).click();
    await expect(nav.getByRole('link')).toHaveCount(11);
    await expect(box).toBeFocused();
  });

  await test.step('a Plugins entry is found by a word for it, and opens as its link does', async () => {
    await box.fill('safe mode');
    await expect(results).toHaveText(['Build and testPlugins']);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/plugins\?tab=library&section=build-and-test$/);
    await expect(nav.getByRole('link', { name: 'Build and test' })).toBeFocused();
    await expect(nav.locator('[aria-current="page"]')).toContainText('Build and test');
  });

  await test.step('on a phone the box is at the top of the list, and a result opens its section alone', async () => {
    // Short, so the row found is below what the section shows at its top.
    await page.setViewportSize({ width: 390, height: 420 });
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(box).toBeVisible();
    const boxTop = (await box.boundingBox())!.y;
    const firstLink = (await nav.getByRole('link').first().boundingBox())!.y;
    expect(boxTop).toBeLessThan(firstLink);
    await box.fill('pass');
    await expect(results).toHaveCount(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await shot(page, 'phone-search');
    await results.filter({ hasText: 'Replace my keys' }).click();
    await expect(page).toHaveURL(/\/settings\/vault$/);
    await expect(nav).toHaveCount(0);
    await expect(row('replace-keys')).toHaveAttribute('data-found', '');
    await expect(row('replace-keys')).toBeInViewport({ ratio: 1 });
    // A phone's window scrolls, not the pane.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await expect(row('replace-keys')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(page.getByRole('heading', { name: 'Replace my keys' })).toBeFocused();
    // Back at the list, the box is empty.
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(box).toHaveValue('');
    await expect(nav.getByRole('link')).toHaveCount(11);
  });

  await test.step('and in a dark palette', async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await nav.getByRole('link', { name: 'Appearance' }).click();
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await box.fill('key');
    // What a name says comes first: the section and its setting, then Passkeys' "security key".
    await expect(results).toHaveText([
      'Vault and keysYou',
      'Replace my keysVault and keys',
      'PasskeysSign-in',
    ]);
    await page.keyboard.press('ArrowDown');
    await expect(results.nth(1)).toHaveAttribute('aria-selected', 'true');
    await shot(page, 'search-dark');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/vault$/);
    await expect(row('replace-keys')).toHaveAttribute('data-found', '');
    const dir = process.env['E2E_SHOTS'];
    if (dir) await page.screenshot({ path: `${dir}/found-dark.png` });
  });
});

test('new backup codes stay while Settings is open, on a phone’s two screens too', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page
    .getByRole('dialog', { name: 'Navigation' })
    .getByRole('link', { name: 'Settings' })
    .click();
  const nav = sidebar(page);
  await nav.getByRole('link', { name: 'Sign-in' }).click();
  await page.getByRole('button', { name: 'Manage two-factor sign-in' }).click();
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Set up two-factor' }).click();
  const key = await page.locator('code').first().textContent();
  await page.getByLabel('Code').fill(totp(secretFromUri(`otpauth://totp/x?secret=${key ?? ''}`)));
  await page.getByRole('button', { name: 'Turn on' }).click();
  const codes = page.getByRole('list', { name: 'Backup codes' });
  await expect(codes).toBeVisible();
  const shown = await codes.getByRole('listitem').allTextContents();
  expect(shown.length).toBeGreaterThan(0);

  // They won't be shown again: the list, another section and back keeps them.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await nav.getByRole('link', { name: 'Vault and keys' }).click();
  await expect(section(page, 'Vault and keys')).toBeVisible();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await nav.getByRole('link', { name: 'Sign-in' }).click();
  await page.getByRole('button', { name: 'Manage two-factor sign-in' }).click();
  await expect(codes.getByRole('listitem')).toHaveText(shown);

  // Leaving Settings drops them.
  await page.goBack();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page
    .getByRole('dialog', { name: 'Navigation' })
    .getByRole('link', { name: 'Shared' })
    .click();
  await expect(page).not.toHaveURL(/\/settings/);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page
    .getByRole('dialog', { name: 'Navigation' })
    .getByRole('link', { name: 'Settings' })
    .click();
  await nav.getByRole('link', { name: 'Sign-in' }).click();
  await page.getByRole('button', { name: 'Manage two-factor sign-in' }).click();
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
  await expect(codes).toHaveCount(0);
});
