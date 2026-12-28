import type { Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAgain, inFrontOf } from './deploy';
import { expect, shot, test } from './fixtures';
import { expectSource, fillSource, memberWithVault, newPage, PASSPHRASE } from './vault';

/**
 * A tab open over a deploy says a new version is ready, and Reload brings
 * it with what was typed kept (#1753). Here for what only a browser has: a
 * real service worker going from one build to another, in more than one
 * tab, and the vault opening again after the reload.
 */
const READY = 'A new version of WikiStow is ready';

/** The version the tab runs, as its account menu says. */
async function version(page: Page): Promise<string> {
  await page.getByRole('button', { name: /^Account/ }).click();
  const shown = await page.getByText(/^Version \d/).textContent();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  return shown ?? '';
}

test.describe('a new version', () => {
  let folder: string;
  test.beforeAll(async () => {
    // It builds the app, which takes some 10 s alone and longer beside other work.
    test.setTimeout(180_000);
    folder = await mkdtemp(join(tmpdir(), 'wikistow-e2e-build-'));
    await buildAgain(folder);
  });
  test.afterAll(() => rm(folder, { recursive: true, force: true }));

  test('is said in a tab left open, and Reload loads it with the typing kept', async ({
    page,
    context,
    admin,
    baseURL,
  }) => {
    // Sign-up, two unlocks at the real key-derivation cost, and a worker's install of a whole build.
    test.setTimeout(120_000);
    await memberWithVault(page, admin);
    const site = await inFrontOf(baseURL!);
    try {
      // Through an address the test can deploy to. Cookies are for any port of the host.
      await page.goto(site.url);
      await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
      await page.getByRole('button', { name: 'Unlock' }).click();
      await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
      const notice = page.getByRole('region', { name: READY });
      const account = page.getByRole('button', { name: /^Account/ });

      await test.step('not on a first visit, whose worker takes the page over', async () => {
        await page.evaluate(() => navigator.serviceWorker.ready);
        await expect
          .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
          .toBe('activated');
        await expect(account).toHaveAccessibleName('Account');
        await expect(notice).toBeHidden();
      });

      const other = await context.newPage();
      await other.goto(site.url);
      await expect(other.getByRole('button', { name: 'Unlock' })).toBeVisible();
      const before = await version(page);
      await newPage(page, 'Over a deploy');

      // The app has long looked at the worker by now.
      await expect(notice).toBeHidden();
      site.deploy(folder);
      // As the app asks every so often, and as the tab is looked at again. More
      // than once, as it does: the browser checks by itself as a tab loads, and
      // one that asks meanwhile gets that check's answer, from before the deploy.
      // It shows once the worker has fetched every file of the new build.
      await expect(async () => {
        await page.evaluate(async () =>
          (await navigator.serviceWorker.getRegistration())!.update(),
        );
        await expect(notice).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      await shot(page, 'notice');
      await fillSource(page, 'Typed just before the reload.');

      await test.step('put off, it stays in the account menu', async () => {
        await notice.getByRole('button', { name: 'Not now' }).click();
        await expect(notice).toBeHidden();
        await expect(account).toHaveAccessibleName('Account, update available');
      });

      const loaded = page.waitForEvent('load');
      await account.click();
      await page.getByRole('menuitem', { name: 'Reload' }).click();
      await loaded;
      await expectSource(page, 'Typed just before the reload.');
      expect(await version(page)).not.toBe(before);
      expect(await version(page)).toContain('+bbbbbbbb');
      await expect(account).toHaveAccessibleName('Account');
      await expect(notice).toBeHidden();

      // The other tab is still on the old build, and says so itself.
      await expect(other.getByRole('region', { name: READY })).toBeVisible();
    } finally {
      await site.close();
    }
  });
});
