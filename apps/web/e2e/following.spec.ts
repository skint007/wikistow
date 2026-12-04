// Following someone who replaced their keys (protocol sections 4.6 and 8.4,
// #327), with the server setting on as the e2e server has it: the person
// still opens what they wrote before, and a contact's app follows the chain
// to their new key and says so once.
import { expect, keepFollowNotice, shot, test } from './fixtures';
import { newFolder, newSpace, openShared, publishedPageIn, shareFolder } from './sharing';
import { memberWithVault, replaceKeys, waitForSave } from './vault';

const TEXT = {
  diary: 'Written before the keys were replaced.',
  plan: 'Plant the beans after the last frost.',
};

test('a contact follows replaced keys with a notice, and the person still opens what they wrote', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  test.slow();
  const reader = await freshPage();
  // The reader looks at the notice that the owner replaced their keys.
  await keepFollowNotice(reader);
  const { name: ownerName } = await memberWithVault(owner, admin, 'Olive Owner');
  const { email: readerEmail } = await memberWithVault(reader, admin, 'Rita Reader');

  let space = '';
  await test.step('the owner writes a private page and shares a folder', async () => {
    await newSpace(owner, 'Family');
    space = owner.url();
    await newFolder(owner, 'Private');
    await owner.getByRole('treeitem', { name: /Private/ }).hover();
    await owner.getByRole('button', { name: 'Actions for Private' }).click();
    await owner.getByRole('menuitem', { name: 'New page here' }).click();
    await owner.getByRole('dialog').getByLabel('Title').fill('Diary');
    await owner.getByRole('button', { name: 'Create page' }).click();
    await owner.locator('#page-source').fill(TEXT.diary);
    await waitForSave(owner);
    await newFolder(owner, 'Garden');
    await publishedPageIn(owner, 'Garden', 'Planting plan', TEXT.plan);
    await shareFolder(owner, 'Garden', readerEmail, 'reader');
    await owner.keyboard.press('Escape');
    await openShared(reader, 'Garden', 'Planting plan');
    await expect(reader.getByText(TEXT.plan)).toBeVisible();
  });

  await test.step('the owner replaces their keys, and opens what they wrote before', async () => {
    await replaceKeys(owner);
    // A page load at once opens the new vault, and asks nothing (#764).
    await owner.goto(space);
    await expect(owner.getByRole('heading', { name: 'Did you replace your keys?' })).toBeHidden();
    await owner.getByRole('treeitem', { name: 'Diary' }).click();
    await expect(owner.getByText(TEXT.diary)).toBeVisible({ timeout: 30_000 });
    await shot(owner, 'opens-earlier');
  });

  await test.step('the reader’s app follows the new key and says so once', async () => {
    await reader.goto('/');
    await openShared(reader, 'Garden', 'Planting plan');
    const notice = reader.getByRole('dialog', { name: `${ownerName} replaced their keys` });
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(notice.getByTestId('earlier-fingerprint')).toBeVisible();
    await expect(notice.getByTestId('new-fingerprint')).toBeVisible();
    await expect(notice.getByTestId('earlier-fingerprint')).not.toHaveText(
      (await notice.getByTestId('new-fingerprint').textContent()) ?? '',
    );
    await shot(reader, 'follow-notice');
    // Closed without OK, it isn't seen: the next page load shows it again (#771).
    await reader.keyboard.press('Escape');
    await expect(notice).toBeHidden();
    await reader.reload();
    await expect(notice).toBeVisible({ timeout: 30_000 });
    // Not them? says what declining does, and Back changes nothing.
    await notice.getByRole('button', { name: 'Not them?' }).click();
    await expect(
      reader.getByRole('dialog', { name: `Decline ${ownerName}’s new key` }),
    ).toBeVisible();
    await shot(reader, 'not-them');
    await reader.getByRole('button', { name: 'Back' }).click();
    await notice.getByRole('button', { name: 'OK' }).click();
    await expect(notice).toBeHidden();
    // What the owner shared before still reads, and the notice doesn't come back.
    await expect(reader.getByText(TEXT.plan)).toBeVisible();
    await reader.reload();
    await expect(reader.getByText(TEXT.plan)).toBeVisible({ timeout: 30_000 });
    // A wait, as a notice that must not come back has no signal.
    await reader.waitForTimeout(4_000);
    await expect(notice).toBeHidden();
  });

  await test.step('Settings shows both keys again, and declining goes back to the key it had', async () => {
    await reader.goto('/settings/vault');
    const row = reader.getByRole('heading', { name: 'People who replaced their keys' });
    await expect(row).toHaveAccessibleDescription('1 new fingerprint to check');
    await reader.getByRole('button', { name: 'Review people who replaced their keys' }).click();
    const people = reader.getByRole('list', { name: 'People who replaced their keys' });
    await people.getByRole('button', { name: 'Details' }).click();
    const notice = reader.getByRole('dialog', { name: `${ownerName} replaced their keys` });
    await expect(notice.getByTestId('earlier-fingerprint')).toBeVisible();
    await notice.getByRole('button', { name: 'Not them?' }).click();
    await reader.getByRole('button', { name: 'Decline new key' }).click();
    const declined = reader.getByRole('dialog', { name: `You declined ${ownerName}’s new key` });
    await expect(declined).toBeVisible({ timeout: 30_000 });
    await shot(reader, 'declined');
    await declined.getByRole('button', { name: 'Done' }).click();
    await expect(people).toBeHidden();
    await expect(row).toBeHidden();
  });
});
