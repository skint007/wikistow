import { expect, test } from './fixtures';
import {
  expectSource,
  fillSource,
  memberWithVault,
  newPage,
  saveStatus,
  waitForSave,
  watchKeeping,
} from './vault';

/**
 * A page picked offline for a link several pages have the title of (#1765),
 * kept through its draft opening again from this device. Only a browser has
 * the page's own route over the queue it keeps on the device; every other way
 * a waiting change is taken up is in `packages/ui/test/two-windows.test.ts`
 * and `draft-session-live.test.ts`.
 */
test('a page picked offline for a link stays picked as its draft opens again, and once sent', async ({
  page,
  context,
  admin,
}) => {
  test.setTimeout(120_000);
  await memberWithVault(page, admin);
  await newPage(page, 'Plan');
  await newPage(page, 'Plan');
  await newPage(page, 'Notes');
  await fillSource(page, 'See [[Plan]].');
  await waitForSave(page);
  const choose = page.getByRole('button', { name: /^Choose .*Plan/ });
  const change = page.getByRole('button', { name: /^Change .*Plan/ });
  await expect(choose).toBeVisible();
  // Loaded again, until the device has kept the draft as last saved, which it opens on offline.
  await watchKeeping(page);
  await page.reload();
  await expectSource(page, 'See [[Plan]].');
  await expect(page.locator('html')).toHaveAttribute('data-keeping', 'done', { timeout: 30_000 });

  await context.setOffline(true);
  await fillSource(page, 'See [[Plan]] offline.');
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });
  await choose.click();
  const pages = page.getByRole('dialog').getByRole('listitem').getByRole('button');
  await expect(pages).toHaveCount(2);
  await pages.nth(1).click();
  await expect(change).toBeVisible();
  await expect(saveStatus(page)).toHaveText('Saved on this device');

  // Away and back: the draft opens on what waits here.
  await page.getByRole('treeitem', { name: 'Plan' }).first().click();
  await expect(page.locator('#page-title')).toHaveValue('Plan');
  await page.goBack();
  await expect(page.locator('#page-title')).toHaveValue('Notes');
  await expectSource(page, 'See [[Plan]] offline.');
  await expect(change).toBeVisible();
  await fillSource(page, 'See [[Plan]] offline, and more.');
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });

  await context.setOffline(false);
  await waitForSave(page);
  await page.reload();
  await expectSource(page, 'See [[Plan]] offline, and more.');
  await change.click();
  await expect(pages.nth(1)).toHaveAttribute('aria-pressed', 'true');
});
