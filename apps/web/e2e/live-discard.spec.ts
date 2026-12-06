// Discard changes (#945) while the draft is open in a live session: with
// others there it is refused, as their typing would go too; alone, it goes
// through the session, and says whose changes go. This project's server
// answers over HTTP/2, which browsers need to join.
import { expect, test } from './fixtures';
import { newFolder, newSpace, openShared, publishedPageIn, shareFolder } from './sharing';
import { expectSource, fillSource, memberWithVault, saveStatus } from './vault';

test('discarding in a live session waits for the others, and names their changes', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  // Steps below wait up to 30 s each, past the default test timeout.
  test.setTimeout(300_000);
  const editor = await freshPage();
  await memberWithVault(owner, admin, 'Dagny Discarder');
  const { email: editorEmail, name: editorName } = await memberWithVault(
    editor,
    admin,
    'Tove Typist',
  );
  const discard = owner.getByRole('button', { name: 'Discard changes' });
  const dot = owner
    .getByRole('treeitem', { name: /Watering rota/ })
    .getByText('Unpublished changes', { exact: true });

  await test.step('both open the draft, and the other one changes it', async () => {
    await newSpace(owner, 'Allotment');
    await newFolder(owner, 'Plots');
    await publishedPageIn(owner, 'Plots', 'Watering rota', 'Mondays and Thursdays.');
    await shareFolder(owner, 'Plots', editorEmail, 'editor');
    await owner.keyboard.press('Escape');
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, 'Mondays and Thursdays.');
    await openShared(editor, 'Plots', 'Watering rota');
    await editor.getByRole('button', { name: 'Edit' }).click();
    await expectSource(editor, 'Mondays and Thursdays.');
    await expect(owner.getByRole('img', { name: `${editorName} is editing` })).toBeVisible();
    await fillSource(editor, 'Every day in August.');
    await expectSource(owner, 'Every day in August.', { timeout: 30_000 });
    await expect(saveStatus(owner)).toHaveText('All changes saved', { timeout: 30_000 });
    await expect(dot).toHaveCount(1);
  });

  await test.step('with someone else there, Discard changes waits', async () => {
    await expect(discard).toHaveAttribute('aria-disabled', 'true');
    await expect(discard).toHaveAttribute(
      'aria-description',
      /Others are editing this page with you/,
    );
  });

  await test.step('alone, it names their changes and puts the publication back', async () => {
    await editor.getByRole('link', { name: 'Trash' }).click();
    await expect(owner.getByRole('img', { name: `${editorName} is editing` })).toBeHidden({
      timeout: 30_000,
    });
    await expect(discard).not.toHaveAttribute('aria-disabled', 'true');
    await discard.click();
    const dialog = owner.getByRole('dialog', { name: 'Discard the draft’s changes?' });
    await expect(dialog).toContainText(`This includes changes by ${editorName}.`, {
      timeout: 30_000,
    });
    await dialog.getByRole('button', { name: 'Discard changes' }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expectSource(owner, 'Mondays and Thursdays.');
    await expect(saveStatus(owner)).toHaveText('All changes saved', { timeout: 30_000 });
    await expect(discard).toHaveCount(0);
    // Nor does the sidebar show it as a draft any more (#978).
    await expect(dot).toHaveCount(0);
  });
});
