// A tick made while reading (#212) reaches someone with the page's draft
// open in a live session (#820): the reader's save is an outside writer's
// (ADR 0015 decision 8), which the session folds in. Runs in the `live`
// project, over HTTP/2.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { newFolder, openShared, publishedPageIn, shareFolder } from './sharing';
import { adminTab, expectSource, memberWithVault, saveStatus } from './vault';

const box = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });

test('a tick made while reading reaches the draft open in a live session', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  test.setTimeout(300_000);
  const adminPage = await adminTab(freshPage, admin.email);
  const partner = await freshPage();
  await memberWithVault(owner, adminPage, 'Olive Owner');
  const { email } = await memberWithVault(partner, adminPage, 'Pat Partner');
  await newFolder(owner, 'Lists');
  await publishedPageIn(owner, 'Lists', 'Shopping', '- [ ] milk\n- [ ] bread\n');
  await shareFolder(owner, 'Lists', email, 'publisher');
  await owner.keyboard.press('Escape');
  await openShared(partner, 'Lists', 'Shopping');
  await owner.getByRole('button', { name: 'Edit' }).click();
  await expectSource(owner, '- [ ] milk\n- [ ] bread\n');

  await box(partner, 'milk').check();
  await expect(partner.getByText('Your changes are published.')).toBeVisible({ timeout: 30_000 });
  await expect(partner.getByText('Published v2')).toBeVisible();
  await expectSource(owner, '- [x] milk\n- [ ] bread\n', { timeout: 30_000 });
  await expect(saveStatus(owner)).toHaveText('All changes saved', { timeout: 30_000 });
  await expect(owner.getByText(/Someone else saved/)).toHaveCount(0);
});
