import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  adminTab,
  expectSource,
  fillSource,
  memberWithVault,
  newPage,
  PNG,
  saveStatus,
  waitForSave,
} from './vault';
import { caretAtEndOf, reloadPage, showIn, toggle, typeAtEnd, visual } from './editor';

/** Every request a page makes to a host other than the app's own. */
function thirdParty(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'blob:' || url.protocol === 'data:') return;
    if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') seen.push(url.href);
  });
  return seen;
}

// What Markdown writes differently from how it's read: a setext heading,
// `*` bullets, a padded table, no final line break.
const BODY = [
  'Beds',
  '====',
  '',
  '* Tomatoes',
  '* Beans',
  '',
  '| Bed | Rows |',
  '|:----|-----:|',
  '| A   |    3 |',
  '',
  '- [ ] Water the beans',
  '',
  'See [[Watering]].',
  '',
  '![Neighbour’s photo](https://example.test/garden.png)',
].join('\n');

test('switching editors changes no byte, and visual edits save as Markdown', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const outside = thirdParty(page);
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await newPage(page, 'Garden');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'bed.png', mimeType: 'image/png', buffer: PNG });
  await expectSource(page, /^!\[bed\.png\]\(attachment:[\w-]+\)$/);
  const picture = (await page.locator('#page-source').innerText()).trim();
  const body = `${BODY}\n\n${picture}`;
  await fillSource(page, body);
  await waitForSave(page);

  await test.step('opened in the visual editor and back to source, every byte as it was, with nothing to save', async () => {
    await showIn(page, 'Visual');
    await expect(visual(page).getByRole('img', { name: 'bed.png' })).toBeVisible();
    await showIn(page, 'Source');
    await expectSource(page, body);
    await expect(saveStatus(page)).toHaveText('All changes saved');
  });

  await test.step('an edit in the visual editor saves as Markdown, rewriting only the blocks it touched', async () => {
    await showIn(page, 'Visual');
    await visual(page).getByRole('checkbox', { name: 'Done' }).check();
    await caretAtEndOf(visual(page).getByText('Beans', { exact: true }));
    await page.keyboard.type(' and peas');
    await waitForSave(page);
    await reloadPage(page);
    await expect(visual(page)).toContainText('Beans and peas');
    await showIn(page, 'Source');
    await expectSource(
      page,
      [
        // The heading and the table weren't edited, so they keep their source.
        'Beds',
        '====',
        '',
        '- Tomatoes',
        '- Beans and peas',
        '',
        '| Bed | Rows |',
        '|:----|-----:|',
        '| A   |    3 |',
        '',
        '- [x] Water the beans',
        '',
        'See [[Watering]].',
        '',
        '![Neighbour’s photo](https://example.test/garden.png)',
        '',
        picture,
      ].join('\n'),
    );
  });

  expect(outside).toEqual([]);
});

test('split mode edits the source and the visual editor side by side, as one draft', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await newPage(page, 'Seeds');
  await fillSource(page, '# Seeds\n\nSow in spring.');
  await waitForSave(page);
  await showIn(page, 'Split');
  const source = page.locator('#page-source');

  await test.step('typing in the source reaches the visual side, the focus staying', async () => {
    await source.focus();
    await source.press('ControlOrMeta+End');
    await page.keyboard.type('\n\n- Beans');
    await expect(visual(page).getByRole('listitem')).toHaveText('Beans');
    await expect(source).toBeFocused();
    await page.keyboard.type(' and peas');
    await expect(visual(page).getByRole('listitem')).toHaveText('Beans and peas');
    await expectSource(page, '# Seeds\n\nSow in spring.\n\n- Beans and peas');
  });

  await test.step('typing in the visual side reaches the source, the focus staying', async () => {
    await caretAtEndOf(visual(page).getByText('Sow in spring.'));
    await page.keyboard.type(' Water daily.');
    await expectSource(page, '# Seeds\n\nSow in spring. Water daily.\n\n- Beans and peas');
    await expect(visual(page)).toBeFocused();
    await page.keyboard.type(' Twice.');
    await expect(visual(page)).toContainText('Water daily. Twice.');
    await waitForSave(page);
  });

  const page1 = '# Seeds\n\nSow in spring. Water daily. Twice.\n\n- Beans and peas';
  await test.step('switching modes and reloading keep both sides’ edits', async () => {
    await expectSource(page, page1);
    await showIn(page, 'Visual');
    await expect(visual(page)).toContainText('Twice.');
    await showIn(page, 'Split');
    await showIn(page, 'Source');
    await expectSource(page, page1);
    await showIn(page, 'Split');
    await reloadPage(page);
    await expect(toggle(page, 'Split')).toHaveAttribute('aria-pressed', 'true');
    await expect(visual(page)).toContainText('Water daily. Twice.');
    await expectSource(page, page1);
    await expect(saveStatus(page)).toHaveText('All changes saved');
  });
});

// Pictures for a pull request, only when asked for (`E2E_SHOTS=<directory>`).
const shot = async (page: Page, name: string) => {
  const dir = process.env['E2E_SHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
};

test('tables are made and reshaped in the visual editor, by pointer and by keys', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await newPage(page, 'Planting');
  await fillSource(page, 'What goes where.');
  await waitForSave(page);
  await showIn(page, 'Visual');
  const bar = visual(page).getByRole('toolbar', { name: 'Table' });

  await test.step('Insert table asks for a size on a grid, and Tab fills it, adding a row at the end', async () => {
    await typeAtEnd(page, '');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Insert table' }).click();
    const grid = page.getByRole('grid', { name: 'Table size' });
    await expect(grid.getByRole('gridcell', { name: '3 by 2' })).toBeFocused();
    await grid.getByRole('gridcell', { name: '3 by 1' }).hover();
    await expect(page.getByText('3 × 1, and a header row')).toBeVisible();
    await shot(page, 'insert-table');
    await grid.getByRole('gridcell', { name: '3 by 1' }).click();
    await expect(visual(page).locator('table')).toHaveCount(1);
    await page.keyboard.type('Plant');
    for (const text of ['When', 'Bed', 'Beans', 'May', '1', 'Peas', 'June', '2'])
      await page.keyboard.press('Tab').then(() => page.keyboard.type(text));
    // The header, the row asked for, and the row Tab added.
    await expect(visual(page).locator('tr')).toHaveCount(3);
  });

  await test.step('the bar over the table moves a row and aligns a column', async () => {
    await expect(bar).toBeVisible();
    await shot(page, 'bar');
    await caretAtEndOf(visual(page).getByText('Peas', { exact: true }));
    await bar.getByRole('button', { name: 'Row actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Insert row above' })).toBeEnabled();
    await shot(page, 'row-menu');
    await page.getByRole('menuitem', { name: 'Move row up' }).click();
    await expect(visual(page).locator('tr').nth(1)).toContainText('Peas');
    await caretAtEndOf(visual(page).getByText('June', { exact: true }));
    await bar.getByRole('button', { name: 'Align column' }).click();
    await page.getByRole('menuitemradio', { name: 'Centre' }).click();
    await expect(visual(page).locator('td.text-center')).toHaveCount(2);
  });

  await test.step('by keys: Ctrl+F9 reaches the bar, and a column goes in', async () => {
    await caretAtEndOf(visual(page).getByText('Bed', { exact: true }));
    await page.keyboard.press('Control+F9');
    await expect(bar.getByRole('button', { name: 'Row actions' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Insert column right' }).click();
    // The cursor stays where it was; the new column is the next cell.
    await page.keyboard.press('Tab');
    await page.keyboard.type('Notes');
    await waitForSave(page);
    await showIn(page, 'Source');
    await expectSource(
      page,
      [
        'What goes where.',
        '',
        '| Plant | When | Bed | Notes |',
        '| ----- | :--: | --- | ----- |',
        '| Peas  | June | 2   |       |',
        '| Beans |  May | 1   |       |',
      ].join('\n'),
    );
  });

  await test.step('in a dark palette, and on a phone', async () => {
    const at = page.url();
    await page.goto('/settings/appearance');
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await page.goto(at);
    await showIn(page, 'Visual');
    await caretAtEndOf(visual(page).getByText('Beans', { exact: true }));
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Column actions' }).click();
    await shot(page, 'column-menu-dark');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    await caretAtEndOf(visual(page).getByText('Beans', { exact: true }));
    await expect(bar).toBeVisible();
    await expect(bar).toBeInViewport();
    await shot(page, 'bar-phone');
    // No table goes in a table.
    await expect(page.getByRole('button', { name: 'Insert table' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
