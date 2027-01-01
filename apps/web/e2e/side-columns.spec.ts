import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { memberWithVault, newPage } from './vault';

/** Drag `splitter` sideways by `dx` with the mouse. */
async function drag(page: Page, splitter: Locator, dx: number) {
  const box = await splitter.boundingBox();
  if (!box) throw new Error('The splitter isn’t shown');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
}

const width = async (region: Locator) => Math.round((await region.boundingBox())?.width ?? 0);

/**
 * The sidebar and the right column are as wide as they're dragged to, and
 * stay so after a reload and through a narrower window; double-clicking a
 * splitter puts back the default (#877).
 */
test('the side columns keep the widths they are dragged to', async ({ page, admin }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  // The server only has to say AI is set up: nothing is asked of it here.
  await page.route('**/api/ai', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        style: 'openai',
        host: 'ai.example.com',
        model: 'model',
        maxOutputTokens: 1000,
      },
    }),
  );
  await memberWithVault(page, admin);
  await newPage(page, 'Window boxes');

  const sidebar = page.locator('[data-region="sidebar"]');
  const sidebarSplitter = page.getByRole('separator', { name: 'Sidebar width' });
  await expect(sidebarSplitter).toHaveAttribute('aria-valuenow', '280');
  await drag(page, sidebarSplitter, 60);
  await expect(sidebarSplitter).toHaveAttribute('aria-valuenow', '340');
  expect(await width(sidebar)).toBe(340);

  await page.getByRole('button', { name: /^Comments/ }).click();
  const comments = page.getByRole('complementary', { name: 'Comments' });
  const commentsSplitter = page.getByRole('separator', { name: 'Comments width' });
  await expect(commentsSplitter).toHaveAttribute('aria-valuenow', '380');
  // Its edge is on its left: dragging left widens it.
  await drag(page, commentsSplitter, -40);
  await expect(commentsSplitter).toHaveAttribute('aria-valuenow', '420');
  expect(await width(comments)).toBe(420);

  await page.reload();
  await expect(page.locator('#page-title')).toHaveValue('Window boxes');
  await expect(sidebarSplitter).toHaveAttribute('aria-valuenow', '340');
  expect(await width(sidebar)).toBe(340);
  if (!(await comments.isVisible())) await page.getByRole('button', { name: /^Comments/ }).click();
  await expect(commentsSplitter).toHaveAttribute('aria-valuenow', '420');

  // A narrower window squeezes the columns to leave the page room. Dragging
  // a squeezed column wider changes nothing, and forgets nothing.
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect.poll(() => width(comments)).toBeLessThan(420);
  await drag(page, commentsSplitter, -40);
  await page.setViewportSize({ width: 1400, height: 800 });
  await expect.poll(() => width(comments)).toBe(420);
  expect(await width(sidebar)).toBe(340);

  // The Assistant takes the column from the comments, and the page stays (#1978).
  await page.getByRole('button', { name: 'Close comments' }).click();
  await page.getByRole('button', { name: 'Assistant', exact: true }).click();
  const assistant = page.getByRole('complementary', { name: 'Assistant' });
  await expect(assistant).toBeVisible();
  await expect(page.locator('#page-title')).toHaveValue('Window boxes');
  expect(await width(assistant)).toBe(420);
  await assistant.getByRole('button', { name: 'Close the assistant' }).click();
  await expect(assistant).toBeHidden();
  await expect(page.locator('#page-title')).toHaveValue('Window boxes');

  await sidebarSplitter.dblclick();
  await expect(sidebarSplitter).toHaveAttribute('aria-valuenow', '280');
  expect(await width(sidebar)).toBe(280);
});
