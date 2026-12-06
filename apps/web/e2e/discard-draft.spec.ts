// Discard changes (#945): a draft's changes thrown away from the page, its
// publication put back as the draft, after a confirmation that says what goes.
// The sidebar's draft dot goes with them, and comes back with the next change (#978).
import { expect, test } from './fixtures';
import { expectSource, fillSource, memberWithVault, newPage, waitForSave } from './vault';

test('discarding a draft’s changes puts the published text back', async ({ page, admin }) => {
  await memberWithVault(page, admin);
  const discard = page.getByRole('button', { name: 'Discard changes' });
  const dot = page
    .getByRole('treeitem', { name: /Seed swaps/ })
    .getByText('Unpublished changes', { exact: true });

  await test.step('a page never published has nothing to go back to', async () => {
    await newPage(page, 'Seed swaps');
    await fillSource(page, 'Tomatoes for beans.');
    await waitForSave(page);
    await expect(discard).toHaveCount(0);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Published v1')).toBeVisible();
    await expect(dot).toHaveCount(0);
  });

  await test.step('once the draft has changes, Discard changes says what goes', async () => {
    await page.getByRole('button', { name: 'Edit' }).click();
    await expect(discard).toHaveCount(0);
    await fillSource(page, 'Tomatoes for squash, and nothing else.');
    await waitForSave(page);
    await expect(dot).toHaveCount(1);
    await discard.click();
    const dialog = page.getByRole('dialog', { name: 'Discard the draft’s changes?' });
    await expect(dialog).toContainText('The draft goes back to version 1, as readers see it');
    await expect(dialog).toContainText('discarded changes can’t be brought back');
    // Only this person changed it.
    await expect(dialog).not.toContainText('includes changes by');
    await dialog.getByRole('button', { name: 'Discard changes' }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step('the draft is the publication again', async () => {
    await expectSource(page, 'Tomatoes for beans.');
    await waitForSave(page);
    await expect(discard).toHaveCount(0);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('Tomatoes for beans.')).toBeVisible();
    await expect(page.getByText('Published v1')).toBeVisible();
    await expect(page.getByRole('button', { name: /Draft has changes/ })).toHaveCount(0);
    await expect(dot).toHaveCount(0);
  });

  await test.step('the next change shows in the sidebar again', async () => {
    await page.getByRole('button', { name: 'Edit' }).click();
    await fillSource(page, 'Tomatoes for peas.');
    await waitForSave(page);
    await expect(dot).toHaveCount(1);
  });
});
