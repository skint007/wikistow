// Settings → Vault and keys → Passphrase (#817): a new passphrase for the
// same vault, after a recent sign-in. The keys and the recovery key stay,
// this browser stops remembering the unlock, and other devices sign out.
import type { Page } from '@playwright/test';
import { expect, PASSWORD, shot, test } from './fixtures';
import { choosePassphrase, memberWithVault, PASSPHRASE, sameAccountElsewhere } from './vault';

const NEW_PASSPHRASE = 'a brand new vault passphrase';

const openForm = async (page: Page) => {
  await page.goto('/settings/vault');
  await page.getByRole('button', { name: 'Change passphrase' }).click();
  await expect(page.getByLabel('Vault passphrase')).toBeFocused();
};

const lockAndUnlock = async (page: Page, passphrase: string) => {
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Lock vault' }).click();
  // Locked from Settings, the unlock page shows at the app's start.
  await page.goto('/');
  await page.getByLabel('Vault passphrase').fill(passphrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
};

test('a new passphrase opens the same vault, and other devices are signed out', async ({
  page,
  freshPage,
  admin,
}) => {
  const { email } = await memberWithVault(page, admin);
  const other = await sameAccountElsewhere(freshPage, email, '/');

  await page.goto('/settings/vault');
  const remember = page.getByRole('switch', { name: 'Remember unlock' });
  await remember.click();
  await expect(remember).toBeChecked();

  await openForm(page);
  await expect(page.getByText('Your keys and your recovery key stay the same')).toBeVisible();
  await expect(page.getByText('This signs you out on your other devices.')).toBeVisible();
  await expect(page.getByText('This browser stops remembering your unlock.')).toBeVisible();
  await shot(page, 'change-passphrase');

  await test.step('the same checks as when the vault was made', async () => {
    // Too short, the browser keeps the form from being sent, as on vault setup.
    await page.getByLabel('Vault passphrase').fill('too short');
    await page.getByLabel('Repeat passphrase').fill('too short');
    await page.getByLabel('Account password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
    expect(
      await page
        .getByLabel('Vault passphrase')
        .evaluate((field: HTMLInputElement) => field.validity.tooShort),
    ).toBe(true);
    // Repeated wrong, or the account password, the app says so.
    await page.getByLabel('Vault passphrase').fill(NEW_PASSPHRASE);
    await page.getByLabel('Repeat passphrase').fill(`${NEW_PASSPHRASE}!`);
    await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
    await expect(page.getByText('The passphrases don’t match.')).toBeVisible();
    await page.getByLabel('Vault passphrase').fill(PASSWORD);
    await page.getByLabel('Repeat passphrase').fill(PASSWORD);
    await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
    await expect(
      page.getByText('Choose a passphrase that is not your account password.'),
    ).toBeVisible();
  });

  await choosePassphrase(page, NEW_PASSPHRASE);
  await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
  await expect(
    page.getByText('Your passphrase is changed, and your other devices are signed out.'),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('This browser no longer remembers your unlock')).toBeVisible();
  await expect(remember).not.toBeChecked();
  await shot(page, 'passphrase-changed');

  await test.step('the other device is signed out', async () => {
    await other.reload();
    await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  await test.step('the old passphrase no longer opens it, the new one does', async () => {
    await lockAndUnlock(page, PASSPHRASE);
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByLabel('Vault passphrase').fill(NEW_PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
  });

  await test.step('in a dark palette, and on a phone', async () => {
    await page.goto('/settings/appearance');
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await openForm(page);
    await shot(page, 'change-passphrase-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'change-passphrase-phone');
  });
});

test('a vault changed on another device meanwhile changes nothing, and says so', async ({
  page,
  admin,
}) => {
  await memberWithVault(page, admin);
  await page.route('**/api/vault', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 409,
          json: { error: { code: 'stale-vault-version', message: 'Stale vault version' } },
        })
      : route.fallback(),
  );
  await openForm(page);
  await choosePassphrase(page, NEW_PASSPHRASE);
  await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
  await expect(
    page.getByText(
      'Your vault changed on another device meanwhile, so your passphrase didn’t change.',
    ),
  ).toBeVisible({ timeout: 30_000 });
  await page.unroute('**/api/vault');
  // The passphrase it had still opens it.
  await lockAndUnlock(page, PASSPHRASE);
  await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
});

test('a passphrase changed on another device meanwhile signs this one out, and it says so', async ({
  page,
  freshPage,
  admin,
}) => {
  const { email } = await memberWithVault(page, admin);
  const other = await sameAccountElsewhere(freshPage, email, '/');
  await openForm(page);
  await choosePassphrase(page, 'a passphrase typed on this device');

  await openForm(other);
  await choosePassphrase(other, NEW_PASSPHRASE);
  await other.getByRole('button', { name: 'Change passphrase', exact: true }).click();
  await expect(other.getByText('Your passphrase is changed')).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
  await expect(
    page.getByText('You were signed out, so your passphrase didn’t change here.'),
  ).toBeVisible({ timeout: 30_000 });
});

test('with no answer to the change, it says it can’t tell, and stops remembering the unlock', async ({
  page,
  admin,
}) => {
  await memberWithVault(page, admin);
  await page.goto('/settings/vault');
  const remember = page.getByRole('switch', { name: 'Remember unlock' });
  await remember.click();
  await expect(remember).toBeChecked();
  // The change lands, but its answer never comes back.
  await page.route('**/api/vault', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    await route.fetch();
    await route.abort('failed');
  });
  await openForm(page);
  await choosePassphrase(page, NEW_PASSPHRASE);
  await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
  await expect(
    page.getByText(
      'The server didn’t answer, so WikiStow can’t tell whether your passphrase changed.',
    ),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('This browser no longer remembers your unlock.')).toBeVisible();
  await expect(remember).not.toBeChecked();
  await page.unroute('**/api/vault');
  await lockAndUnlock(page, NEW_PASSPHRASE);
  await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
});

// The outcome goes from one screen to another through a lock and a reload,
// which only the whole app has.
test('an outcome nobody saw is said on the locked screen (#1323)', async ({ page, admin }) => {
  await memberWithVault(page, admin);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  let asked = () => {};
  const sent = new Promise<void>((resolve) => (asked = resolve));
  await page.route('**/api/vault', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    await route.fetch();
    asked();
    await held;
    await route.abort('failed');
  });
  await openForm(page);
  await choosePassphrase(page, NEW_PASSPHRASE);
  await page.getByRole('button', { name: 'Change passphrase', exact: true }).click();
  await sent;
  // Gone from Settings before the answer is lost.
  await page.getByRole('link', { name: 'Personal' }).first().click();
  await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Lock vault' }).click();
  // The lock waits for the write on its way.
  answer();
  const said = page.getByText('Try the new one, then the old one.');
  await expect(said).toBeVisible();
  await shot(page, 'locked-unknown');
  await page.reload();
  await expect(said).toBeVisible();
  await page.unroute('**/api/vault');
  await page.getByLabel('Vault passphrase').fill(NEW_PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();

  await test.step('it is known now, so the next lock says nothing', async () => {
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Lock vault' }).click();
    await expect(page.getByLabel('Vault passphrase')).toBeVisible();
    await expect(said).toBeHidden();
  });
});
