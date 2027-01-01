import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  expectSource,
  fillSource,
  holdKeeper,
  memberWithVault,
  newPage,
  sameAccountElsewhere,
  saveStatus,
  secondTab,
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
  // The service worker has kept the app, so it loads offline too.
  await page.evaluate(() => navigator.serviceWorker.ready);
}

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

const conflict = (page: Page) => page.getByText('Not saved: someone else changed this draft');

async function backOnline(page: Page) {
  await page.context().setOffline(false);
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeHidden({
    timeout: 15_000,
  });
}

/**
 * Going offline before the device has kept the last saves (#1844): only a
 * browser has the page's own route over what it keeps. Which drafts are the
 * older is tested in the client's `draft-order.test.ts`.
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
  await typeOffline(page, 'One. Two. Three. Four.');
  await awayAndBack(page);
  await expectSource(page, 'One. Two. Three. Four.');
  await typeOffline(page, 'One. Two. Three. Four. Five.');
  await awayAndBack(page);
  await expectSource(page, 'One. Two. Three. Four. Five.');
  await expect(conflict(page)).toBeHidden();

  // Back online with nothing newer elsewhere, it goes, and so does what is typed after.
  await backOnline(page);
  await waitForSave(page);
  const other = await sameAccountElsewhere(freshPage, email, page.url());
  await expectSource(other, 'One. Two. Three. Four. Five.', { timeout: 30_000 });
  await fillSource(page, 'One. Two. Three. Four. Five. Six.');
  await waitForSave(page);
  await expect(page.getByRole('region', { name: 'Changes made offline' })).toBeHidden();

  // Offline again, and someone else saves meanwhile: back online, that is told.
  await context.setOffline(true);
  await typeOffline(page, 'Mine.');
  await awayAndBack(page);
  await typeOffline(page, 'Mine, typed on.');
  await other.reload();
  await expectSource(other, 'One. Two. Three. Four. Five. Six.');
  await fillSource(other, 'Theirs.');
  await waitForSave(other);
  await backOnline(page);
  await expect(conflict(page)).toBeVisible({ timeout: 30_000 });
  await expectSource(page, 'Mine, typed on.');
});

/**
 * The other way round: what someone else saved, told while online, is told
 * again offline, though the device kept neither their draft nor the one the
 * change waiting here is on. Whether the server refused that change, never
 * answered it, or took it with its answer lost.
 */
for (const sent of ['refused', 'not answered', 'taken, its answer lost'] as const) {
  test(`a draft someone else saved is still a conflict once offline again, the change waiting here ${sent}`, async ({
    page,
    context,
    freshPage,
    admin,
  }) => {
    test.setTimeout(120_000);
    const { email } = await memberWithVault(page, admin);
    await keptNotes(page, 'One.');
    await holdKeeper(page);
    await fillSource(page, 'One. Two.');
    await waitForSave(page);
    const other = await sameAccountElsewhere(freshPage, email, page.url());
    await expectSource(other, 'One. Two.');
    await context.setOffline(true);
    await typeOffline(page, 'One. Two. Mine.');
    const theirs = async () => {
      for (const text of ['Theirs.', 'Theirs too.']) {
        await fillSource(other, text);
        await waitForSave(other);
      }
    };
    if (sent === 'taken, its answer lost') {
      // The server takes it, and a proxy's error is all this device hears.
      let landed = () => {};
      const landing = new Promise<void>((resolve) => (landed = resolve));
      await page.route('**/api/pages/*/drafts', async (route) => {
        await route.fetch();
        landed();
        await route.fulfill({ status: 502, json: { error: 'Bad gateway' } });
      });
      await backOnline(page);
      await landing;
      await other.reload();
      await expectSource(other, 'One. Two. Mine.');
      await theirs();
      await awayAndBack(page);
    } else {
      await theirs();
      // As a proxy's error, which leaves the app online.
      if (sent === 'not answered') {
        await page.route('**/api/pages/*/drafts', (route) =>
          route.fulfill({ status: 502, json: { error: 'Bad gateway' } }),
        );
      }
      await backOnline(page);
    }
    await expect(conflict(page)).toBeVisible({ timeout: 30_000 });
    await context.setOffline(true);
    await awayAndBack(page);
    await expectSource(page, 'One. Two. Mine.');
    await expect(conflict(page)).toBeVisible();
    // Loaded again, still offline, with nothing in memory (#1868).
    await page.reload();
    await expectSource(page, 'One. Two. Mine.');
    await expect(conflict(page)).toBeVisible();
  });
}

/**
 * Loading the app again offline before the device's keeper followed the last
 * save (#1868): only a browser loads the app from its service worker, with
 * nothing in memory. What lets go of that save is tested in the server's
 * `landed-drafts.integration.test.ts`.
 */
test('loaded again offline, a draft shows its last save, and goes on from it', async ({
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
  await page.reload();
  await expectSource(page, 'One. Two. Three.');
  await typeOffline(page, 'One. Two. Three. Four.');
  await awayAndBack(page);
  await expectSource(page, 'One. Two. Three. Four.');
  // Loaded again with the change waiting too.
  await page.reload();
  await expectSource(page, 'One. Two. Three. Four.');
  await typeOffline(page, 'One. Two. Three. Four. Five.');
  await expect(conflict(page)).toBeHidden();

  await backOnline(page);
  await waitForSave(page);
  await expect(conflict(page)).toBeHidden();
  const other = await sameAccountElsewhere(freshPage, email, page.url());
  await expectSource(other, 'One. Two. Three. Four. Five.', { timeout: 30_000 });
});

/**
 * Two tabs of one browser, one loaded again offline after saves the device's
 * keeper hadn't followed (#1903): only real tabs share what the device keeps,
 * and only a browser loads the app with nothing in memory. Which draft each of
 * those saves was on is tested in the server's `landed-drafts.integration.test.ts`.
 */
test('loaded again offline two saves on, a draft still merges with another tab’s change', async ({
  page,
  context,
  admin,
}) => {
  test.setTimeout(120_000);
  await memberWithVault(page, admin);
  await keptNotes(page, 'Top.\n\nMiddle.\n\nEnd.');
  const other = await secondTab(context, page);
  await expectSource(other, 'Top.\n\nMiddle.\n\nEnd.');
  // The other tab hears of neither save, and holds the keeper while this one loads again.
  await holdKeeper(other);
  await other.route('**/api/**', (route) => route.abort());
  for (const text of ['Top, one.\n\nMiddle.\n\nEnd.', 'Top, two.\n\nMiddle.\n\nEnd.']) {
    await fillSource(page, text);
    await waitForSave(page);
  }
  await context.setOffline(true);
  await page.reload();
  await expectSource(page, 'Top, two.\n\nMiddle.\n\nEnd.');
  await typeOffline(other, 'Top.\n\nMiddle.\n\nEnd, by the other.');
  await fillSource(page, 'Top, two.\n\nMiddle, by this.\n\nEnd.');
  await page.getByRole('button', { name: 'Merge…' }).click();
  const save = page.getByRole('button', { name: 'Save merged draft' });
  await save.click();
  await expect(save).toBeHidden();
  await expectSource(page, 'Top, two.\n\nMiddle, by this.\n\nEnd, by the other.');
});
