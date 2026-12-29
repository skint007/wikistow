import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  expectSource,
  fillSource,
  memberWithVault,
  newPage,
  PASSPHRASE,
  saveStatus,
  sourceOf,
  waitForSave,
} from './vault';

/** The page open in a second tab of the same browser, which shares its queue of changes. */
async function secondTab(context: BrowserContext, page: Page) {
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await other.getByRole('button', { name: 'Unlock' }).click();
  return other;
}

/** What a tab's draft view shows, and says: a conflict, or old text with nothing said, read apart in a failure. */
const shownIn = async (page: Page) => ({
  text: await sourceOf(page),
  said: await page.getByRole('alert').allInnerTexts(),
});

/**
 * One draft open in two tabs (#1784). What one tab wrote offline goes to
 * the server once back online, and the other tab hears of it from the
 * browser's own channel: it shows that text where nothing was typed in it,
 * and otherwise stops, so Merge… keeps both. Only real tabs share the
 * browser's storage, locks and channel, so this needs a browser; every
 * order of events is `packages/ui/test/two-windows.test.ts`'s.
 */
test('a tab shows what another wrote once it lands, or merges with it, never saving over it', async ({
  page,
  context,
  admin,
}) => {
  test.setTimeout(120_000);
  await memberWithVault(page, admin);
  await newPage(page, 'Packing list');
  const base = '- tent\n- stove\n\nBring water.\n\nLeave at nine.\n';
  await fillSource(page, base);
  await waitForSave(page);
  const other = await secondTab(context, page);
  await expectSource(other, base);

  // Nothing typed in the other tab: it shows what this one wrote.
  await context.setOffline(true);
  const first = base.replace('- stove', '- stove\n- matches');
  await fillSource(page, first);
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });
  await expectSource(other, base);
  await context.setOffline(false);
  await expect.poll(() => shownIn(other), { timeout: 15_000 }).toEqual({ text: first, said: [] });
  await waitForSave(page);

  // Typed in both, offline: the second to save stops, its text as typed.
  await context.setOffline(true);
  await fillSource(page, first.replace('water', 'water and salt'));
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });
  const theirs = first.replace('nine', 'ten');
  await fillSource(other, theirs);
  const alert = other.getByRole('alert');
  await expect(alert).toContainText('You saved this page in another window');
  // The merge is open while what it read lands.
  await other.getByRole('button', { name: 'Merge…' }).click();
  await expect(other.getByRole('button', { name: 'Save merged draft' })).toBeVisible();
  await context.setOffline(false);
  await waitForSave(page);
  await other.getByRole('button', { name: 'Save merged draft' }).click();
  const merged = first.replace('water', 'water and salt').replace('nine', 'ten');
  await expectSource(other, merged);
  await waitForSave(other);
  await expect(alert).toBeHidden();
  await other.reload();
  await expectSource(other, merged);
});
