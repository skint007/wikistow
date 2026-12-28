import type { Page } from '@playwright/test';
import { expect, shot, test } from './fixtures';
import { newFolder, newPageIn, openFolder } from './sharing';
import {
  fillSource,
  memberWithVault,
  PASSPHRASE,
  sameAccountElsewhere,
  saveStatus,
  waitForSave,
  watchKeeping,
} from './vault';

const today = '2026-12-27';
const button = (page: Page) => page.getByRole('button', { name: 'Today’s note' }).first();
const notesFor = (page: Page, day: string) => page.getByRole('treeitem', { name: day });

/** The picture in light and dark, wide and as a phone shows it. */
async function shots(page: Page, name: string) {
  if (!process.env['E2E_SHOTS']) return;
  const size = page.viewportSize();
  for (const [width, height, on] of [
    [1280, 800, 'wide'],
    [390, 780, 'phone'],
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

/** A folder for daily notes, chosen on the first press, which then opens today's. */
async function setUpDaily(page: Page) {
  await newFolder(page, 'Daily');
  await button(page).click();
  const asked = page.getByRole('dialog', { name: 'Where do daily notes go?' });
  await asked.getByText('Personal › Daily').click();
  await shots(page, 'first-use');
  await asked.getByRole('button', { name: 'Save and open today’s note' }).click();
  await expect(page.locator('#page-title')).toHaveValue(today);
  await expect(asked).toBeHidden();
}

/**
 * Two tabs of one browser pressing Today's note at once make one note, by the
 * browser's own locks and the storage they share (#1734).
 */
test('two tabs pressing at once open one note', async ({ page, context, admin }) => {
  await page.clock.setFixedTime(new Date(`${today}T09:30:00Z`));
  await memberWithVault(page, admin);
  await setUpDaily(page);

  // The next day, with none yet, in both tabs.
  const other = await context.newPage();
  const next = new Date('2026-12-28T09:30:00Z');
  await other.clock.setFixedTime(next);
  await other.goto(page.url());
  await other.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await other.getByRole('button', { name: 'Unlock' }).click();
  await expect(notesFor(other, today)).toBeVisible();
  // Past midnight in a tab left open.
  await page.clock.setFixedTime(next);
  await Promise.all([button(page).click(), button(other).click()]);
  for (const tab of [page, other]) {
    await expect(tab.locator('#page-title')).toHaveValue('2026-12-28');
    await expect(notesFor(tab, '2026-12-28')).toHaveCount(1);
  }
  expect(new URL(other.url()).pathname).toBe(new URL(page.url()).pathname);

  await test.step('yesterday’s and tomorrow’s are a click away', async () => {
    await page.getByRole('link', { name: `Day before: ${today}` }).click();
    await expect(page.locator('#page-title')).toHaveValue(today);
    await newPageIn(page, 'Daily', '2026-12-26');
    await notesFor(page, today).click();
    await expect(page.locator('#page-title')).toHaveValue(today);
    await fillSource(page, 'Bread rose well overnight. Call the garage about the van.');
    await waitForSave(page);
    await expect(page.getByRole('link', { name: 'Day before: 2026-12-26' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Day after: 2026-12-28' })).toBeVisible();
    await shots(page, 'neighbours');
  });

  await test.step('Settings shows the folder', async () => {
    await page.goto('/settings/pages');
    await expect(page.getByText('Personal › Daily')).toBeVisible();
    await shots(page, 'settings');
    await page.getByRole('button', { name: 'Change where daily notes go' }).click();
    await expect(page.getByRole('radio', { name: 'Personal › Daily' })).toBeChecked();
    await shots(page, 'settings-open');
  });
});

/**
 * A note made offline is found again after a reload, from the browser's
 * storage, and two devices that were both offline are offered both (#1734).
 */
test('a note made offline is found again, and two devices’ are both offered', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(120_000);
  await page.clock.setFixedTime(new Date(`${today}T09:30:00Z`));
  const { email } = await memberWithVault(page, admin);
  await setUpDaily(page);
  const laptop = await sameAccountElsewhere(freshPage, email, page.url());
  await openFolder(laptop, 'Daily');

  const next = '2026-12-28';
  for (const [device, words] of [
    [page, 'Written on the train: ideas for the garden.'],
    [laptop, 'Shopping: flour, rye, salt.'],
  ] as const) {
    await device.clock.setFixedTime(new Date(`${next}T09:30:00Z`));
    // Loaded afresh, the keeper keeps the folder as it is now.
    await watchKeeping(device);
    await device.reload();
    await expect(device.locator('html')).toHaveAttribute('data-keeping', 'done', {
      timeout: 30_000,
    });
    await device.evaluate(() => navigator.serviceWorker.ready);
    await device.context().setOffline(true);
    await button(device).click();
    await expect(device.locator('#page-title')).toHaveValue(next);
    await fillSource(device, words);
    await expect(saveStatus(device)).toHaveText('Saved on this device');
    await device.reload();
    await button(device).click();
    await expect(device.locator('#page-title')).toHaveValue(next);
    await expect(notesFor(device, next)).toHaveCount(1);
  }
  for (const device of [page, laptop]) {
    await device.context().setOffline(false);
    await expect(device.getByText('Offline', { exact: true })).toHaveCount(0);
  }
  for (const device of [page, laptop]) {
    await expect(notesFor(device, next)).toHaveCount(2, { timeout: 60_000 });
    await button(device).click();
    const both = device.getByRole('dialog', { name: `More than one note for ${next}` });
    await expect(both.getByText('Written on the train')).toBeVisible();
    await expect(both.getByText('Shopping: flour')).toBeVisible();
    if (device === page) await shots(page, 'two-notes');
    await both.getByText('Shopping: flour').click();
    await expect(device.locator('#page-source')).toContainText('Shopping: flour, rye, salt.');
    await expect(device.getByText('There is another note for this day.')).toBeVisible();
  }
});
