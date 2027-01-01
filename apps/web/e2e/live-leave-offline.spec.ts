// Leaving a page offline, in its live session, with text the server never
// answered for (#1906). Runs in the `live` project, whose server answers over
// HTTP/2, which browsers need to join; only the real server can take a
// message whose answer is then lost, and keep the join for its 30 s.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { expectSource, memberWithVault, newPage, saveStatus, waitForSave } from './vault';

async function type(page: Page, text: string) {
  const source = page.locator('#page-source');
  await source.focus();
  await source.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 15 });
}

/** The server takes what the app posts to `url` next, and its answer never comes: once one was taken. */
async function loseAnswers(page: Page, url: RegExp) {
  const taken = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    const answer = await route.fetch().catch(() => null);
    if (answer?.ok()) taken.resolve();
    await route.abort('internetdisconnected').catch(() => {});
  });
  return { taken: taken.promise, stop: () => page.unroute(url) };
}

const MESSAGES = /\/api\/live\/[^/]+\/messages/;
const DRAFTS = /\/api\/pages\/[^/]+\/drafts/;

for (const { name, lost, back } of [
  { name: 'opened again offline', lost: null, back: 'offline' },
  { name: 'and back online before it is opened again', lost: null, back: 'online' },
  { name: 'the answer to its last message lost', lost: MESSAGES, back: 'online' },
  { name: 'the answer to its last save lost', lost: DRAFTS, back: 'online' },
  { name: 'that answer lost, and back only once its join went', lost: MESSAGES, back: 'late' },
] as const) {
  test(`a page edited live is left at once offline, its text kept, ${name}`, async ({
    page,
    admin,
  }) => {
    test.setTimeout(150_000);
    await memberWithVault(page, admin);
    await newPage(page, 'Other');
    const joined = page.waitForRequest(/\/api\/live\/[^/]+\/stream/);
    await newPage(page, 'Notes');
    await joined;
    await type(page, 'One.');
    await waitForSave(page);
    if (lost) {
      const answers = await loseAnswers(page, lost);
      await type(page, ' Mid.');
      await answers.taken;
      await page.context().setOffline(true);
      await answers.stop();
    } else await page.context().setOffline(true);
    await type(page, ' Two.');
    const before = lost ? 'One. Mid. Two.' : 'One. Two.';
    // The session gives up 25 s after its stream broke: long after this.
    await page.getByRole('treeitem', { name: 'Other' }).click();
    await expect(page.locator('#page-title')).toHaveValue('Other', { timeout: 10_000 });

    if (back === 'late') {
      // The server lists the join as gone 30 s after its stream broke. A wait,
      // as nothing says so to an app offline.
      await page.waitForTimeout(35_000);
    }
    if (back !== 'offline') await page.context().setOffline(false);
    await page.goBack();
    await expect(page.locator('#page-title')).toHaveValue('Notes');
    await expectSource(page, before);
    await type(page, ' Three.');
    if (back === 'offline') await page.context().setOffline(false);
    await expect(saveStatus(page)).toHaveText('All changes saved', { timeout: 60_000 });
    await expectSource(page, `${before} Three.`);
    // Alone, the person is never asked about their own words, now or once it is all on the server.
    const asked = page.getByRole('button', { name: /^(Merge…|Review)$/ });
    await expect(asked).toHaveCount(0);
    await page.reload();
    await expectSource(page, `${before} Three.`);
    await expect(saveStatus(page)).toHaveText('All changes saved', { timeout: 30_000 });
    await expect(asked).toHaveCount(0);
  });
}
