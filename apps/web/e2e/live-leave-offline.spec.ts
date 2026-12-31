// Leaving a page offline, in its live session, with text the server never
// answered for (#1906). Runs in the `live` project, whose server answers over
// HTTP/2, which browsers need to join; the wait was for the real stream's end.
import { expect, test } from './fixtures';
import { expectSource, memberWithVault, newPage, saveStatus, waitForSave } from './vault';

for (const { when, soon } of [
  { when: 'opened again before that', soon: false },
  { when: 'and back online before it is opened again', soon: true },
]) {
  test(`a page edited live is left at once offline, its text kept, ${when}`, async ({
    page,
    admin,
  }) => {
    test.setTimeout(120_000);
    await memberWithVault(page, admin);
    await newPage(page, 'Other');
    const joined = page.waitForRequest(/\/api\/live\/[^/]+\/stream/);
    await newPage(page, 'Notes');
    await joined;
    const source = page.locator('#page-source');
    const type = async (text: string) => {
      await source.focus();
      await source.press('ControlOrMeta+End');
      await page.keyboard.type(text, { delay: 15 });
    };
    await type('One.');
    await waitForSave(page);

    await page.context().setOffline(true);
    await type(' Two.');
    // The session gives up 25 s after its stream broke: long after this.
    await page.getByRole('treeitem', { name: 'Other' }).click();
    await expect(page.locator('#page-title')).toHaveValue('Other', { timeout: 10_000 });

    // Back at once: its text is there, and what is typed goes on from it.
    if (soon) await page.context().setOffline(false);
    await page.goBack();
    await expect(page.locator('#page-title')).toHaveValue('Notes');
    await expectSource(page, 'One. Two.');
    await type(' Three.');
    if (!soon) {
      await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });
      await page.context().setOffline(false);
    }
    // The session left offline couldn't say so: the server lists it, and leaves
    // saving to it, until 30 s after its stream broke. The page doesn't show that.
    await expect(saveStatus(page)).toHaveText('All changes saved', { timeout: 60_000 });
    await expectSource(page, 'One. Two. Three.');
    await expect(page.getByText(/changed (this draft|in another)/)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Merge…' })).toHaveCount(0);
  });
}
