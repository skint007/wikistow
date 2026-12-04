// Settings in two panes (#791): the sections in a sidebar, one shown at a
// time, each at an address of its own, with the links from before still
// landing where they did. On a phone the list is a screen of its own.
import type { Page } from '@playwright/test';
import { secretFromUri, totp } from '@wikistow/server-app/testing/totp';
import { expect, PASSWORD, test } from './fixtures';
import { memberWithVault } from './vault';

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
    rows: ['Lock when idle', 'Remember unlock', 'Passphrase', 'Replace my keys'],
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

/**
 * The app's own wiring of Settings, which the ui-browser tests draw with a
 * router of their own: its routes, the redirects from the old links, the
 * rail's link, the router's scrolling and focus, and a search result opening
 * its row. What each part does alone is `settings-shell`, `settings-search`,
 * `settings-rows` (ui-browser) and `settings-sections` (unit).
 */
test('Settings’ addresses, old links and search land on their sections in the app', async ({
  page,
  admin,
}) => {
  await memberWithVault(page, admin);
  const nav = sidebar(page);
  const current = nav.locator('[aria-current="page"]');

  await test.step('the Change theme command opens Appearance, from Settings too', async () => {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').fill('>Change theme');
    await page.getByRole('option', { name: /Change theme/ }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await expect(section(page, 'Appearance')).toBeVisible();
    await expect(current).toContainText('Appearance');
    await nav.getByRole('link', { name: 'Pages' }).click();
    await page.keyboard.press('Control+k');
    // The dialog's own box: Settings' sidebar has a search box too.
    await page.getByRole('dialog').getByRole('combobox').fill('>Change theme');
    await page.getByRole('option', { name: /Change theme/ }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await expect(current).toContainText('Appearance');
  });

  await test.step('with no section, Settings opens on Account; each section has its address and rows', async () => {
    await page
      .getByRole('navigation', { name: 'Spaces and navigation' })
      .getByRole('link', { name: 'Settings' })
      .click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(current).toHaveText('Account');
    for (const { link, path, rows } of SECTIONS) {
      await nav.getByRole('link', { name: link, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(section(page, link).getByRole('heading', { level: 3 })).toHaveText([...rows]);
      await expect(current).toContainText(link);
    }
    for (const [link, address] of [
      ['AI assistant', /\/settings\/ai$/],
      ['Installed', /\/settings\/installed$/],
      ['Catalog', /\/settings\/catalog$/],
      ['This server', /\/settings\/this-server$/],
      ['Build and test', /\/settings\/build-and-test$/],
    ] as const) {
      await nav.getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(address);
      await expect(section(page, link)).toBeVisible();
      await expect(current).toContainText(link);
    }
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
    // Back from another section, it is closed.
    await nav.getByRole('link', { name: 'Sign-in' }).click();
    await page.goBack();
    await expect(section(page, 'Account')).toBeVisible();
    await expect(page.getByLabel('New email')).toHaveCount(0);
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
  });

  await test.step('a search result opens its section with the row in view, after the router settles', async () => {
    // A window too short to show the row with the section at its top.
    await page.setViewportSize({ width: 1280, height: 240 });
    const pane = page.locator('[data-settings-pane]');
    const row = page.locator('[data-setting="remember-unlock"]');
    await nav.getByRole('combobox', { name: 'Search settings' }).fill('remember');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\/vault$/);
    await expect(row).toHaveAttribute('data-found', '');
    const name = page.getByRole('heading', { name: 'Remember unlock' });
    await expect(name).toBeFocused();
    // The router puts the pane at its top first: the row is still in view
    // after, before anything else could scroll it there.
    await page.waitForTimeout(300);
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    // The real row: kept on this browser, its warning under its name, and Tab
    // goes on into it, its info button and then its switch.
    await expect(
      page.getByRole('group', { name: 'On this browser' }).getByRole('heading', { level: 3 }),
    ).toHaveText(['Lock when idle', 'Remember unlock']);
    await expect(name).toHaveAccessibleDescription(
      'Skips the passphrase on later visits. Anyone using this browser profile can read your vault.',
    );
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'About Remember unlock' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('switch', { name: 'Remember unlock' })).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('old links land: a group’s name on its section, a row’s with its form open', async () => {
    await page.goto('/settings#security');
    await expect(page).toHaveURL(/\/settings\/sign-in$/);
    await expect(current).toContainText('Sign-in');
    await page.goto('/settings#password');
    await expect(page).toHaveURL(/\/settings\/sign-in#password$/);
    await expect(page.getByLabel('Current password')).toBeFocused();
  });

  await test.step('the old Plugins page’s addresses lead to the section that holds what they showed', async () => {
    for (const old of ['/settings#plugins', '/settings/plugins']) {
      await page.goto(old);
      await expect(page).toHaveURL(/\/settings\/installed$/);
      await expect(section(page, 'Installed')).toBeVisible();
    }
    await page.goto('/settings/plugins?tab=library');
    await expect(page).toHaveURL(/\/settings\/catalog$/);
    await expect(section(page, 'Catalog')).toBeVisible();
  });
});

test('on a phone the list of sections is a screen of its own', async ({ page, admin }) => {
  await memberWithVault(page, admin);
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
    await expect(page).toHaveURL(/\/settings\/build-and-test$/);
    await expect(section(page, 'Build and test')).toBeVisible();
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

  await test.step('the search box tops the list, and a result opens its section alone, the window scrolled to its row', async () => {
    // Short, so the row found is below what the section shows at its top.
    await page.setViewportSize({ width: 390, height: 420 });
    const box = nav.getByRole('combobox', { name: 'Search settings' });
    const results = nav.getByRole('listbox', { name: 'Results' }).getByRole('option');
    const row = page.locator('[data-setting="replace-keys"]');
    await expect(box).toBeVisible();
    const boxTop = (await box.boundingBox())!.y;
    const firstLink = (await nav.getByRole('link').first().boundingBox())!.y;
    expect(boxTop).toBeLessThan(firstLink);
    await box.fill('pass');
    await expect(results).toHaveCount(5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await results.filter({ hasText: 'Replace my keys' }).click();
    await expect(page).toHaveURL(/\/settings\/vault$/);
    await expect(nav).toHaveCount(0);
    await expect(row).toHaveAttribute('data-found', '');
    await expect(page.getByRole('heading', { name: 'Replace my keys' })).toBeFocused();
    // A phone's window scrolls, not the pane, and stays once the router has settled.
    await page.waitForTimeout(300);
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    // Back at the list, the box is empty.
    await back.click();
    await expect(box).toHaveValue('');
    await expect(nav.getByRole('link')).toHaveCount(11);
    await page.setViewportSize({ width: 390, height: 800 });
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

test('new backup codes stay while Settings is open, on a phone’s two screens too', async ({
  page,
  admin,
}) => {
  await memberWithVault(page, admin);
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
