// Renaming a page from its menu while its draft is open in a live session
// (#816): the new title goes into the session's title text, so everyone in
// it sees it at once. With others there it stays in the draft, as a
// publish would take their changes too; alone, it publishes. This
// project's server answers over HTTP/2, which browsers need to join.
import { expect, test } from './fixtures';
import { newFolder, newSpace, openShared, publishedPageIn, shareFolder } from './sharing';
import { expectSource, memberWithVault, saveStatus } from './vault';

test('a rename in a live session reaches everyone in it, and publishes once alone', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  // Steps below wait up to 30 s each, past the default test timeout.
  test.setTimeout(300_000);
  const editor = await freshPage();
  await memberWithVault(owner, admin, 'Rhea Renamer');
  const { email: editorEmail, name: editorName } = await memberWithVault(
    editor,
    admin,
    'Ezra Ellis',
  );

  await test.step('both open the draft, together in its session', async () => {
    await newSpace(owner, 'Family');
    await newFolder(owner, 'Garden');
    await publishedPageIn(owner, 'Garden', 'Planting plan', 'Beans in May.');
    await shareFolder(owner, 'Garden', editorEmail, 'editor');
    await owner.keyboard.press('Escape');
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, 'Beans in May.');
    await openShared(editor, 'Garden', 'Planting plan');
    await editor.getByRole('button', { name: 'Edit' }).click();
    await expectSource(editor, 'Beans in May.');
    await expect(owner.getByRole('img', { name: `${editorName} is editing` })).toBeVisible();
  });

  await test.step('renamed with someone else there, both see it, and it stays in the draft', async () => {
    await owner.getByRole('button', { name: 'Page actions' }).click();
    await owner.getByRole('menuitem', { name: 'Rename…' }).click();
    const dialog = owner.getByRole('dialog', { name: 'Rename “Planting plan”' });
    // Said before Save, as the editor knows who else is there.
    await expect(dialog).toContainText('Others are editing this page with you');
    await dialog.getByLabel('Title').fill('Garden plan');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(owner.locator('#page-title')).toHaveValue('Garden plan');
    await expect(editor.locator('#page-title')).toHaveValue('Garden plan');
    await expect(saveStatus(owner)).toHaveText('All changes saved', { timeout: 30_000 });
    for (const page of [owner, editor]) {
      await expect(page.getByRole('button', { name: 'Merge…' })).toHaveCount(0);
    }
  });

  await test.step('alone in the session, a rename publishes', async () => {
    await editor.getByRole('link', { name: 'Trash' }).click();
    await expect(owner.getByRole('img', { name: `${editorName} is editing` })).toBeHidden({
      timeout: 30_000,
    });
    // What the last rename left in the draft goes out first, as the draft is then the publication.
    await owner.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(owner.getByText('Published v2')).toBeVisible();
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expect(owner.locator('#page-title')).toHaveValue('Garden plan');
    await owner.getByRole('button', { name: 'Page actions' }).click();
    await owner.getByRole('menuitem', { name: 'Rename…' }).click();
    const dialog = owner.getByRole('dialog', { name: 'Rename “Garden plan”' });
    await expect(dialog).toContainText('Renaming publishes the page');
    await dialog.getByLabel('Title').fill('Vegetable plan');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(owner.locator('#page-title')).toHaveValue('Vegetable plan');
    await owner.goto(new URL(owner.url()).pathname);
    await expect(owner.getByRole('heading', { level: 1, name: 'Vegetable plan' })).toBeVisible();
    await expect(owner.getByText('Published v3')).toBeVisible();
    await expect(owner.getByText('Beans in May.')).toBeVisible();
  });
});
