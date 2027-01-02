import type { Page } from '@playwright/test';
import { expect, pick, shot, signIn, test } from './fixtures';
import { newFolder, newSpace } from './sharing';
import { memberWithVault, newPage, PASSPHRASE, sameAccountElsewhere, waitForSave } from './vault';

/** The Favorites or Recent page, opened from the rail. */
async function openList(page: Page, name: 'Favorites' | 'Recent') {
  await page
    .getByRole('navigation', { name: 'Spaces and navigation' })
    .getByRole('link', { name, exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}
const list = (page: Page, name: 'Favorites' | 'Recent') => page.getByRole('list', { name });
const rowsOf = (page: Page, name: 'Favorites' | 'Recent') =>
  list(page, name).getByRole('link').locator('.flex-1 bdi');

async function pageAction(page: Page, item: string) {
  await page.getByRole('button', { name: 'Page actions' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/**
 * Whether a change to the account's settings still waits on this device: an
 * item of the queue's named `s…` (`queued-names.ts`), as signing out counts
 * it. A favorite whose page moved is changed on its own, and sent a moment later.
 */
const settingsWait = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<boolean>((resolve, reject) => {
        const opening = indexedDB.open('wikistow-kept');
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const db = opening.result;
          const read = db.transaction('queue').objectStore('queue').getAllKeys();
          read.onsuccess = () => {
            db.close();
            resolve(read.result.some((name) => String(name).startsWith('s')));
          };
          read.onerror = () => reject(read.error);
        };
      }),
  );

/**
 * Favorites and recent pages (#1733), as only two real browsers and the
 * server show them: a page starred offline is sent once back online, and
 * shows in the person's other browser at its next load; one moved to another
 * space is found there in both; the pages opened stay in the browser they
 * were opened in, across a reload, and go when it signs out.
 */
test('favorites follow the person, and recent pages stay in the browser', async ({
  page,
  context,
  freshPage,
  admin,
}) => {
  test.setTimeout(180_000);
  const { email } = await memberWithVault(page, admin);
  await newFolder(page, 'Recipes');
  for (const title of ['Bread', 'Bean soup']) {
    await newPage(page, title);
    await waitForSave(page);
  }
  const soup = page.url();
  const home = soup.replace(/\/p\/.*$/, '');
  await openList(page, 'Favorites');
  await expect(page.getByText('No favorites yet.')).toBeVisible();
  await openList(page, 'Recent');
  await expect(rowsOf(page, 'Recent')).toHaveText(['Bean soup', 'Bread']);
  await shot(page, 'recent');
  await rowsOf(page, 'Recent').getByText('Bean soup').click();
  await expect(page).toHaveURL(soup);

  await test.step('star a page from its menu, and offline, a folder from its row’s', async () => {
    await pageAction(page, 'Add to favorites');
    await context.setOffline(true);
    await page.getByRole('treeitem', { name: 'Recipes' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Add to favorites' }).click();
    await openList(page, 'Favorites');
    // Whether the page made a moment ago is kept to be shown offline yet is the keeper's.
    await expect(rowsOf(page, 'Favorites').last()).toHaveText('Recipes');
    const sent = page.waitForResponse(
      (res) =>
        res.request().method() === 'PUT' && res.url().endsWith('/api/me/contacts') && res.ok(),
    );
    await context.setOffline(false);
    await sent;
    await expect(rowsOf(page, 'Favorites')).toHaveText(['Bean soup', 'Recipes']);
  });
  await shot(page, 'favorites');

  const other = await sameAccountElsewhere(freshPage, email, home);
  await test.step('the other browser has the favorites, and no recent pages', async () => {
    await openList(other, 'Recent');
    await expect(other.getByText('The pages you open show here.')).toBeVisible();
    await openList(other, 'Favorites');
    await expect(rowsOf(other, 'Favorites')).toHaveText(['Bean soup', 'Recipes']);
  });

  await test.step('a page moved to another space is a favorite there, in both', async () => {
    await newSpace(page, 'Family');
    await openList(page, 'Favorites');
    await rowsOf(page, 'Favorites').getByText('Bean soup').click();
    await expect(page.locator('#page-title')).toHaveValue('Bean soup');
    await pageAction(page, 'Move to…');
    const dialog = page.getByRole('dialog', { name: 'Move “Bean soup”' });
    await pick(dialog.getByLabel('Space'), 'Family');
    await dialog.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    // Its row is at its new address, in the place it had; Move to… opened it there.
    await expect(page).not.toHaveURL(new RegExp(`${home}|/favorites`));
    const there = new URL(page.url()).pathname;
    await openList(page, 'Favorites');
    const first = list(page, 'Favorites').getByRole('link').first();
    await expect(first).toHaveText('Bean soupFamily');
    await expect(first).toHaveAttribute('href', there);
    await openList(page, 'Recent');
    await expect(rowsOf(page, 'Recent')).toHaveText(['Bean soup', 'Bread']);
    await other.reload();
    await expect(list(other, 'Favorites').getByRole('link').first()).toHaveText('Bean soupFamily');
    await list(other, 'Favorites').getByRole('link').first().click();
    await expect(other.locator('#page-title')).toHaveValue('Bean soup');
  });

  await test.step('search lists both before anything is typed', async () => {
    await page.keyboard.press('ControlOrMeta+k');
    const search = page.getByRole('dialog', { name: 'Search' });
    await expect(search.getByRole('group', { name: 'Favorites' }).getByRole('option')).toHaveText([
      /Bean soup/,
      /Recipes/,
    ]);
    await expect(search.getByRole('group', { name: 'Recent' }).getByRole('option')).toHaveText([
      /Bean soup/,
      /Bread/,
    ]);
    await shot(page, 'search');
    await page.keyboard.press('Escape');
  });

  await test.step('recent pages outlast a reload, and go at sign-out', async () => {
    await page.reload();
    await expect(rowsOf(page, 'Recent')).toHaveText(['Bean soup', 'Bread']);
    // Signing out asks first while one waits.
    await expect.poll(() => settingsWait(page), { timeout: 15_000 }).toBe(false);
    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForURL(/\/sign-in/);
    // Signed in again, here where they were kept.
    await signIn(page, email);
    await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await openList(page, 'Favorites');
    await expect(rowsOf(page, 'Favorites')).toHaveText(['Bean soup', 'Recipes']);
    await openList(page, 'Recent');
    await expect(page.getByText('The pages you open show here.')).toBeVisible();
  });
});
