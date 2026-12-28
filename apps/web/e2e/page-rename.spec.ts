import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { editDraft, newFolder, publishedPageIn } from './sharing';
import { expectSource, memberWithVault, waitForSave } from './vault';

/** The sidebar row of the page titled `title`, whose name its menu button adds to. */
const row = (page: Page, title: string) =>
  page.getByRole('tree').getByRole('treeitem', { name: new RegExp(`^${title}`) });

/** Choose Rename… in the sidebar menu of the page titled `title`. */
async function renameFromSidebar(page: Page, title: string) {
  await row(page, title).hover();
  await page
    .getByRole('tree')
    .getByRole('button', { name: `Actions for ${title}` })
    .click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  return page.getByRole('dialog', { name: `Rename “${title}”` });
}

/**
 * Rename… in a page's menus (#816): it publishes the new title where the
 * draft is the publication, and a link from another page still leads to
 * the page; a draft with changes nobody published takes it in the draft
 * only; in the draft view, the title changes in the editor.
 */
test('a page renamed from its menu publishes its new title, and links still lead to it', async ({
  page,
  admin,
}) => {
  test.setTimeout(240_000);
  await memberWithVault(page, admin);
  await newFolder(page, 'Kitchen');
  await publishedPageIn(page, 'Kitchen', 'Bread', 'Flour and rye.');
  await publishedPageIn(page, 'Kitchen', 'Menu', 'Start with [[Bread]].');
  const heading = (name: string) => page.getByRole('heading', { level: 1, name });

  await test.step('renamed from the sidebar, it publishes', async () => {
    const dialog = await renameFromSidebar(page, 'Bread');
    await expect(dialog).toContainText('Renaming publishes the page');
    await expect(dialog.getByLabel('Title')).toHaveValue('Bread');
    await dialog.getByLabel('Title').fill('  Rye bread ');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(row(page, 'Rye bread')).toBeVisible();
  });

  await test.step('a link from another page still leads to it', async () => {
    await row(page, 'Menu').click();
    await expect(heading('Menu')).toBeVisible();
    // `[[Bread]]` still names the page, and shows it by its title now.
    await page
      .locator('[data-region="page.content"]')
      .getByRole('link', { name: 'Rye bread' })
      .click();
    await expect(heading('Rye bread')).toBeVisible();
    await expect(page.getByText('Published v2')).toBeVisible();
    await expect(page.getByText('Flour and rye.')).toBeVisible();
  });

  await test.step('a draft with unpublished changes takes the title in the draft only', async () => {
    await editDraft(page, 'Flour, rye and seeds.');
    await row(page, 'Menu').click();
    await expect(heading('Menu')).toBeVisible();
    const dialog = await renameFromSidebar(page, 'Rye bread');
    await expect(dialog).toContainText('The draft has changes nobody has published yet');
    await dialog.getByLabel('Title').fill('Seeded bread');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    // The sidebar shows its editors the draft's title; readers still see the publication as it was.
    await row(page, 'Seeded bread').click();
    await expect(heading('Rye bread')).toBeVisible();
    await expect(page.getByText('Flour and rye.')).toBeVisible();
    await page.getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#page-title')).toHaveValue('Seeded bread');
    await expectSource(page, 'Flour, rye and seeds.');
  });

  await test.step('in the draft view, the title changes in the editor', async () => {
    await page.getByRole('button', { name: 'Page actions' }).click();
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename “Seeded bread”' });
    await dialog.getByLabel('Title').fill('Seed loaf');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#page-title')).toHaveValue('Seed loaf');
    await waitForSave(page);
  });

  await test.step('in the draft view of a draft that is the publication, it publishes', async () => {
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Published v3')).toBeVisible();
    await page.getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#page-title')).toHaveValue('Seed loaf');
    await page.getByRole('button', { name: 'Page actions' }).click();
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename “Seed loaf”' });
    await expect(dialog).toContainText('Renaming publishes the page');
    await dialog.getByLabel('Title').fill('Loaf');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#page-title')).toHaveValue('Loaf');
    // Loaded afresh, as readers see it.
    await page.goto(new URL(page.url()).pathname);
    await expect(heading('Loaf')).toBeVisible();
    await expect(page.getByText('Published v4')).toBeVisible();
    await expect(page.getByText('Flour, rye and seeds.')).toBeVisible();
  });
});
