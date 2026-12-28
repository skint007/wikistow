import type { Page } from '@playwright/test';
import { expect, shot, test } from './fixtures';
import {
  expectSource,
  fillSource,
  memberWithVault,
  newPage,
  sameAccountElsewhere,
  waitForSave,
} from './vault';
import { showIn, typeAtEnd, typeAtEndOfSource, visual } from './editor';

/** The picture in light and dark, wide and as a phone shows it. */
async function shots(page: Page, name: string) {
  if (!process.env['E2E_SHOTS']) return;
  const size = page.viewportSize();
  for (const [on, width, height] of [
    ['wide', 1280, 800],
    ['phone', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await shot(page, `${name}-${on}-${colorScheme}`);
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  if (size) await page.setViewportSize(size);
}

// The regions the expanded editor is in, as its elements say.
const EDITORS = new Set(['none', 'page.content', 'editor.toolbar']);

const expand = (page: Page) => page.getByRole('button', { name: 'Expand editor' });
const shrink = (page: Page) => page.getByRole('button', { name: 'Shrink editor' });
const card = (page: Page) => page.locator('[data-region="page"]');
const box = async (page: Page) => {
  const found = await card(page).boundingBox();
  if (!found) throw new Error('No page');
  return found;
};
/** Whether the line `text` is in sight in the editor `side`, however far the page around it is scrolled. */
const inSight = (page: Page, side: 'source' | 'visual', text: string) =>
  expect.poll(() =>
    page
      .locator(`#page-${side}`)
      .getByText(text)
      .first()
      .evaluate((line) => {
        let scroller = line.parentElement;
        while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
          scroller = scroller.parentElement;
        const [at, box] = [line.getBoundingClientRect(), scroller?.getBoundingClientRect()];
        return !!box && at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
      }),
  );
/** Choose `title` in the command palette. */
async function command(page: Page, title: string) {
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('dialog', { name: 'Search' });
  await search.getByRole('combobox').fill(`>${title}`);
  await search.getByRole('option', { name: title }).first().click();
  await expect(search).toBeHidden();
}

const LINES = Array.from({ length: 60 }, (_, i) => `Line ${i} of a long page.`);

// The whole app around the page is what the editor covers, and only the
// real server has someone else's save to conflict with (#1764).
test('the editor expands over the app and shrinks back, its cursor, undo and conflict kept', async ({
  page,
  freshPage,
  admin,
}) => {
  // Going offline and back is each told within a minute, as the app next asks the server.
  test.setTimeout(180_000);
  const { email } = await memberWithVault(page, admin);
  await newPage(page, 'Room to write');
  await fillSource(page, LINES.join('\n\n'));
  await waitForSave(page);
  await test.step('on a narrow phone, the button is all on the screen', async () => {
    await page.setViewportSize({ width: 360, height: 640 });
    await expect(expand(page)).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 720 });
  });
  const small = await box(page);

  for (const [mode, side, type] of [
    ['Source', 'source', typeAtEndOfSource],
    ['Split', 'source', typeAtEndOfSource],
    ['Visual', 'visual', typeAtEnd],
  ] as const) {
    await test.step(`expanded in ${mode}, typing goes on where it was`, async () => {
      await showIn(page, mode);
      await type(page, ` ${mode}`);
      await expand(page).click();
      expect(await box(page)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
      await expect(page.locator('#page-title')).toBeHidden();
      await expect(page.getByRole('group', { name: 'Editor' })).toBeInViewport();
      // The end stays in sight, and the next key goes in after the last.
      await inSight(page, side, 'Line 59').toBe(true);
      await expect(page.locator(`#page-${side}`).getByText('Line 59')).toBeInViewport();
      await page.locator(`#page-${side}`).focus();
      await page.keyboard.type('!');
      await expect(page.locator(`#page-${side}`)).toContainText(`${mode}!`);
      await page.keyboard.press('ControlOrMeta+z');
      await expect(page.locator(`#page-${side}`)).not.toContainText(`${mode}!`);
      await shrink(page).click();
      expect(await box(page)).toEqual(small);
      await inSight(page, side, 'Line 59').toBe(true);
      await expect(page.locator('#page-title')).toBeVisible();
    });
  }

  // Apart, as the window's other sizes scroll the editors.
  if (process.env['E2E_SHOTS'])
    for (const mode of ['Source', 'Split', 'Visual'] as const) {
      await showIn(page, mode);
      await expand(page).click();
      await shots(page, mode.toLowerCase());
      await shrink(page).click();
    }

  await test.step('what it covers can’t be reached, and the palette, Find and menus open over it', async () => {
    // From the title, which it covers: the editor has the focus then.
    await page.locator('#page-title').focus();
    await command(page, 'Expand editor');
    await expect(shrink(page)).toBeVisible();
    await expect(page.locator('#page-visual')).toBeFocused();
    for (const covered of [
      page.locator('[data-region="sidebar"]'),
      page.locator('[data-region="page.toolbar"]'),
      page.locator('[data-region="rail"]'),
    ])
      expect(await covered.first().evaluate((el) => el.closest('[inert]') !== null)).toBe(true);
    // But the note of owner work waiting, which is in the app and shows over it, can.
    const waiting = page.locator('[data-region="main"] > [aria-live="polite"]');
    expect(await waiting.evaluate((el) => el.closest('[inert]'))).toBeNull();
    // By the keyboard, round everything there is: in the editor, or out of the page.
    const reached = new Set<string | undefined>();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      reached.add(
        await page.evaluate(() => {
          const at = document.activeElement;
          if (!at || at === document.body) return 'none';
          return at.closest('[data-region]')?.getAttribute('data-region') ?? at.outerHTML;
        }),
      );
    }
    // The editor's own places, and no other's: not `page`, `sidebar` or `rail`.
    expect([...reached].filter((region) => !EDITORS.has(region ?? ''))).toEqual([]);
    // Nor scrolled to, as a match brought into view scrolls each box it's in:
    // here as tall as many pages linking to it make it.
    const scrolled = await card(page).evaluate((el) => {
      const body = el.querySelector<HTMLElement>('[data-region="page.body"]');
      if (!body) throw new Error('No body');
      body.style.minHeight = '2000px';
      el.scrollTop = 200;
      const found = [el.scrollHeight > el.clientHeight, el.scrollTop];
      body.style.minHeight = '';
      return found;
    });
    expect(scrolled).toEqual([true, 0]);
    await page.locator('#page-visual').focus();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByRole('search', { name: 'Find on page' });
    await find.getByRole('textbox', { name: 'Find on page' }).fill('Line 7 ');
    await expect(find).toContainText('1 of 1');
    await expect(visual(page).getByText('Line 7 of')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(find).toBeHidden();
    // Escape closed Find, and a second leaves the editor as it is.
    await page.keyboard.press('Escape');
    await expect(shrink(page)).toBeVisible();
    await page.getByRole('toolbar').getByRole('button', { name: 'Text style' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Heading 2' })).toBeInViewport();
    await page.keyboard.press('Escape');
  });

  await test.step('offline, it says so, as the pill is under it', async () => {
    await page.context().setOffline(true);
    await expect(card(page).getByRole('status').filter({ hasText: 'Offline' })).toBeInViewport({
      timeout: 60_000,
    });
    await shots(page, 'offline');
    // Publish, taken now and sent later, says so, and can be taken back.
    await command(page, 'Publish');
    const waits = page.getByText('Publish waits to be sent');
    await expect(waits).toBeInViewport();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(waits).toBeHidden();
    await page.context().setOffline(false);
    await expect(card(page).getByRole('status').filter({ hasText: 'Offline' })).toBeHidden({
      timeout: 60_000,
    });
  });

  await test.step('a conflict is said and answered over it', async () => {
    const other = await sameAccountElsewhere(freshPage, email, page.url());
    await typeAtEndOfSource(other, ' Theirs.');
    await waitForSave(other);
    await typeAtEnd(page, ' Mine.');
    const conflict = page.getByRole('alert').filter({ hasText: 'Someone else saved this draft' });
    await expect(conflict).toBeInViewport();
    await expect(shrink(page)).toBeInViewport();
    await shots(page, 'conflict');
    await conflict.getByRole('button', { name: 'Merge…' }).click();
    await expect(page.getByRole('heading', { name: /Merge/ })).toBeInViewport();
    await shots(page, 'merge');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await conflict.getByRole('button', { name: 'Save mine on top' }).click();
    await waitForSave(page);
    await expect(shrink(page)).toBeVisible();
  });

  await test.step('it ends as the person leaves the draft view', async () => {
    await command(page, 'Publish');
    await expect(page.getByRole('heading', { name: 'Room to write' })).toBeVisible();
    await expect(page.locator('[data-region="sidebar"]')).toBeVisible();
    expect(await page.locator('[inert]').count()).toBe(0);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('#page-title')).toBeVisible();
    await expect(expand(page)).toBeVisible();
    await showIn(page, 'Source');
    await expectSource(page, /Mine\.\s*$/);
  });
});
