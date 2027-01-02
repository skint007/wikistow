// Two changes typed offline to one page, one soon after the other, the page
// opened in between (#1905, #1994): the queue sends both, and the live session the
// page left and joins again takes each in. Runs in the `live` project, whose
// server answers over HTTP/2, which browsers need to join; what went wrong
// was between the queue, the session the server keeps and the page.
import { expect, test } from './fixtures';
import {
  expectSource,
  lockVault,
  memberWithVault,
  newPage,
  saveStatus,
  typeAtEnd,
  unlockVault,
  waitForSave,
} from './vault';

test('two changes typed offline in a row are the person’s own, never theirs to merge', async ({
  page,
  admin,
}) => {
  test.setTimeout(120_000);
  await memberWithVault(page, admin);
  // The unlock screen's code, loaded while online: nothing serves it offline here.
  await lockVault(page);
  await unlockVault(page);
  const stream = /\/api\/live\/[^/]+\/stream/;
  const joined = page.waitForRequest(stream);
  await newPage(page, 'Notes');
  await joined;
  await typeAtEnd(page, 'One.');
  await waitForSave(page);

  await page.context().setOffline(true);
  await typeAtEnd(page, ' Two.');
  await lockVault(page);
  await page.context().setOffline(false);
  const again = page.waitForRequest(stream);
  await unlockVault(page);
  await expectSource(page, 'One. Two.');
  // The session is joined again, and lacks that change until it is folded in:
  // the page shows it all the same, and the connection goes at just this point.
  await again;
  await page.context().setOffline(true);
  await expectSource(page, 'One. Two.');
  await typeAtEnd(page, ' Three.');
  await expectSource(page, 'One. Two. Three.');
  await lockVault(page);
  await page.context().setOffline(false);
  await unlockVault(page);

  await expectSource(page, 'One. Two. Three.');
  // Joined again, and everything on the server: still the newer text, with nothing to choose.
  await expect(page.getByRole('treeitem', { name: 'Notes' })).not.toContainText(
    'Saved on this device',
    { timeout: 30_000 },
  );
  await typeAtEnd(page, ' Four.');
  await expect(saveStatus(page)).toHaveText('All changes saved', { timeout: 40_000 });
  await expectSource(page, 'One. Two. Three. Four.');
  await expect(page.getByRole('button', { name: /^(Merge…|Review)$/ })).toHaveCount(0);
});
