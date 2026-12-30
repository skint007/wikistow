// Leaving a live session as the connection drops, before the device kept its
// last saves (#1844): the page opened again goes on from them, as a draft
// edited outside one does (`offline-own-draft.spec.ts`). Runs in the `live`
// project, whose server answers over HTTP/2, which browsers need to join.
import { expect, test } from './fixtures';
import { expectSource, memberWithVault, newPage, saveStatus, waitForSave } from './vault';

test('a page edited live opens again offline with no conflict with its own saves', async ({
  page,
  admin,
}) => {
  test.setTimeout(180_000);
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
  // Has the keeper's turn from now on, so what's kept stays as it is.
  await page.evaluate(
    () =>
      new Promise<void>((held) => {
        void navigator.locks.request('wikistow-kept', () => {
          held();
          return new Promise(() => {});
        });
      }),
  );
  await type(' Two.');
  await waitForSave(page);
  await type(' Three.');
  await waitForSave(page);

  await page.context().setOffline(true);
  await type(' Four.');
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 60_000 });
  await page.getByRole('treeitem', { name: 'Other' }).click();
  await expect(page.locator('#page-title')).toHaveValue('Other');
  await page.goBack();
  await expect(page.locator('#page-title')).toHaveValue('Notes');
  await expectSource(page, 'One. Two. Three. Four.');
  await type(' Five.');
  await expect(saveStatus(page)).toHaveText('Saved on this device', { timeout: 15_000 });

  await page.context().setOffline(false);
  await waitForSave(page);
  await expectSource(page, 'One. Two. Three. Four. Five.');
  await expect(page.getByText('someone else changed this draft')).toBeHidden();
});
