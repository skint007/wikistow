// Password and passphrase fields show what is typed on request (#819): one
// field at a time, hidden again once the form is sent, and still a password
// field to the browser.
import type { Page } from '@playwright/test';
import { expect, PASSWORD, signIn, test } from './fixtures';
import { adminTab, memberWithVault, PASSPHRASE } from './vault';

// Pictures for a pull request, only when asked for (`E2E_SHOTS=<directory>`).
const shot = async (page: Page, name: string) => {
  const dir = process.env['E2E_SHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
};

test('the sign-in password shows on request, and Enter still signs in', async ({
  page,
  freshPage,
  admin,
}) => {
  const other = await freshPage();
  await other.goto('/sign-in');
  const password = other.getByLabel('Password', { exact: true });
  const show = other.getByRole('button', { name: 'Show password' });
  await other.getByLabel('Email').fill(admin.email);
  await password.fill(PASSWORD);
  await expect(password).toHaveAttribute('type', 'password');
  await expect(show).toHaveAttribute('aria-pressed', 'false');

  await show.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(password).toHaveAttribute('autocomplete', 'current-password');
  await expect(show).toHaveAttribute('aria-pressed', 'true');
  await expect(password).toBeFocused();
  await shot(other, 'sign-in-shown');

  // Enter in the field still signs in.
  await password.press('Enter');
  await other.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
  await other.close();

  // The keyboard: Tab goes from the field to the next control, and
  // Ctrl+Shift+Space in the field shows it.
  await page.goto('/sign-in');
  const field = page.getByLabel('Password', { exact: true });
  await field.focus();
  await page.keyboard.press('Control+Shift+Space');
  await expect(field).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Show password' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
  await signIn(page, admin.email);
});

test('the vault passphrase shows on request, in each palette and on a phone', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberWithVault(page, await adminTab(freshPage, admin.email));

  const lockAndUnlockPage = async () => {
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Lock vault' }).click();
    await expect(page.getByLabel('Vault passphrase')).toBeVisible();
  };

  await test.step('vault unlock', async () => {
    await lockAndUnlockPage();
    const field = page.getByLabel('Vault passphrase');
    await field.fill(PASSPHRASE);
    await page.getByRole('button', { name: 'Show passphrase' }).click();
    await expect(field).toHaveAttribute('type', 'text');
    await shot(page, 'unlock-shown');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
  });

  await test.step('Settings → Sign-in: each field on its own', async () => {
    await page.goto('/settings#password');
    const current = page.getByLabel('Current password');
    const repeat = page.getByLabel('Repeat new password');
    await current.fill(PASSWORD);
    await page.getByLabel('New password', { exact: true }).fill('a brand new password');
    await repeat.fill('a brand new passwort');
    await page.getByRole('button', { name: 'Show password' }).nth(1).click();
    await expect(page.getByLabel('New password', { exact: true })).toHaveAttribute('type', 'text');
    await expect(current).toHaveAttribute('type', 'password');
    await expect(repeat).toHaveAttribute('type', 'password');
    await shot(page, 'settings-password');
  });

  await test.step('in a dark palette, and on a phone', async () => {
    await page.goto('/settings/appearance');
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await page.goto('/');
    const field = page.getByLabel('Vault passphrase');
    const home = page.getByRole('heading', { name: 'Pick a page' });
    await expect(field.or(home)).toBeVisible();
    if (await home.isVisible()) await lockAndUnlockPage();
    await field.fill(PASSPHRASE);
    await page.getByRole('button', { name: 'Show passphrase' }).click();
    await shot(page, 'unlock-dark');
    await page.setViewportSize({ width: 390, height: 760 });
    await shot(page, 'unlock-phone');
  });
});
