import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  fillSource,
  memberWithVault,
  newPage,
  PASSPHRASE,
  PNG,
  saveStatus,
  waitForSave,
} from './vault';

/**
 * A file's upload the server stops answering, while it answers everything
 * else (#1700): locking the vault in that tab gives it up, so the browser's
 * other tab sends what waits. Only the real app has two tabs that share the
 * browser's Web Locks, a vault that locks, and an upload the browser itself
 * holds open.
 */
test('a file held up in one tab lets another send it once that tab locks', async ({
  page,
  context,
  admin,
}) => {
  test.setTimeout(180_000);
  await memberWithVault(page, admin);
  await newPage(page, 'Paths');
  await waitForSave(page);
  await newPage(page, 'Beds');
  await fillSource(page, 'Four beds.');
  await waitForSave(page);
  await page.evaluate(() => navigator.serviceWorker.ready);

  await context.setOffline(true);
  // The app finds it is offline on its next request, then keeps the file here.
  await fillSource(page, 'Five beds.');
  const offline = page.getByRole('status').filter({ hasText: 'Offline' });
  await expect(offline).toBeVisible();
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'bed.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('list').filter({ hasText: 'bed.png' })).toBeVisible();
  await expect(saveStatus(page)).toContainText('this device');
  // Left, so the queue sends it, not the open page.
  await page.getByRole('tree').getByRole('treeitem', { name: 'Paths' }).click();
  await expect(page.locator('#page-title')).toHaveValue('Paths');

  // This tab's upload is never answered; everything else is.
  let held = 0;
  await page.route('**/api/pages/*/blobs**', () => void (held += 1));
  await context.setOffline(false);
  await expect(offline).toBeHidden({ timeout: 45_000 });
  await expect.poll(() => held, { timeout: 45_000 }).toBe(1);
  const sending = (tab: Page) =>
    tab.evaluate(async () =>
      (await navigator.locks.query()).held!.some(({ name }) => name === 'wikistow-kept-sending'),
    );
  expect(await sending(page)).toBe(true);

  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Lock vault' }).click();
  await expect(page.getByLabel('Vault passphrase')).toBeVisible();
  await expect.poll(() => sending(page)).toBe(false);

  const other = await context.newPage();
  const uploaded = other.waitForResponse(
    (answer) => answer.url().includes('/blobs') && answer.request().method() === 'PUT',
  );
  await other.goto('/');
  await other.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await other.getByRole('button', { name: 'Unlock', exact: true }).click();
  expect((await uploaded).ok()).toBe(true);
});
