import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  expectSource,
  fillSource,
  memberWithVault,
  newPage,
  PASSPHRASE,
  sameAccountElsewhere,
  saveStatus,
  waitForSave,
  watchKeeping,
} from './vault';

/** Two pages, "Notes" open in the draft view with `text` in it, kept on the device. */
async function keptNotes(page: Page, text: string) {
  await newPage(page, 'Other');
  await newPage(page, 'Notes');
  await fillSource(page, text);
  await waitForSave(page);
  await watchKeeping(page);
  await page.reload();
  await expectSource(page, text);
  await expect(page.locator('html')).toHaveAttribute('data-keeping', 'done', { timeout: 30_000 });
}

/** Has the keeper's turn from now on, as another tab may, so what's kept stays as it is until the page loads again. */
const holdKeeper = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((held) => {
        void navigator.locks.request('wikistow-kept', () => {
          held();
          return new Promise(() => {});
        });
      }),
  );

async function awayAndBack(page: Page) {
  await page.getByRole('treeitem', { name: 'Other' }).click();
  await expect(page.locator('#page-title')).toHaveValue('Other');
  await page.goBack();
  await expect(page.locator('#page-title')).toHaveValue('Notes');
}

/** Type `text` over the draft, which this device takes. */
async function typeOffline(page: Page, text: string) {
  await fillSource(page, text);
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });
}

/**
 * Going offline before the device has kept the last saves (#1844): only a
 * browser has the page's own route over what it keeps, through loading again
 * and in a second tab. Which draft is the newer is tested in the client's
 * `kept.test.ts`.
 */
test('a draft opened again offline goes on from its last saves, not kept yet', async ({
  page,
  context,
  freshPage,
  admin,
}) => {
  test.setTimeout(120_000);
  const { email } = await memberWithVault(page, admin);
  await keptNotes(page, 'One.');
  await holdKeeper(page);
  for (const text of ['One. Two.', 'One. Two. Three.']) {
    await fillSource(page, text);
    await waitForSave(page);
  }

  await context.setOffline(true);
  // With nothing typed since, it shows what was saved.
  await awayAndBack(page);
  await expectSource(page, 'One. Two. Three.');
  await typeOffline(page, 'One. Two. Three. Four.');
  await awayAndBack(page);
  await expectSource(page, 'One. Two. Three. Four.');
  await typeOffline(page, 'One. Two. Three. Four. Five.');
  // Loaded again, and in another tab, neither of which saved those drafts.
  await page.reload();
  await expectSource(page, 'One. Two. Three. Four. Five.');
  await typeOffline(page, 'One. Two. Three. Four. Five. Six.');
  const tab = await context.newPage();
  await tab.goto(page.url());
  await tab.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await tab.getByRole('button', { name: 'Unlock' }).click();
  await expectSource(tab, 'One. Two. Three. Four. Five. Six.');
  await typeOffline(tab, 'One. Two. Three. Four. Five. Six. Seven.');
  await tab.close();

  await context.setOffline(false);
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeHidden({
    timeout: 15_000,
  });
  const other = await sameAccountElsewhere(freshPage, email, page.url());
  await expectSource(other, 'One. Two. Three. Four. Five. Six. Seven.', { timeout: 30_000 });
  await expect(page.getByRole('region', { name: 'Changes made offline' })).toBeHidden();
});

/** The other way round: what someone else saved, known before going offline, is told offline too. */
test('a draft someone else saved, kept before going offline, is still a conflict', async ({
  page,
  context,
  freshPage,
  admin,
}) => {
  test.setTimeout(120_000);
  const { email } = await memberWithVault(page, admin);
  await keptNotes(page, 'One.');
  const other = await sameAccountElsewhere(freshPage, email, page.url());
  await expectSource(other, 'One.');
  await context.setOffline(true);
  await typeOffline(page, 'One. Mine.');
  await fillSource(other, 'One. Theirs.');
  await waitForSave(other);

  await context.setOffline(false);
  const note = page.getByRole('region', { name: 'Changes made offline' });
  await expect(note).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Your changes are not saved yet');
  await expect(page.locator('html')).toHaveAttribute('data-keeping', 'done', { timeout: 30_000 });
  await context.setOffline(true);
  await page.reload();
  await expectSource(page, 'One. Mine.');
  await expect(page.getByRole('alert')).toContainText('Your changes are not saved yet');
});
