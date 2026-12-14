import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { showIn, visual } from './editor';
import { expect, test } from './fixtures';
import { ownCopy } from './plugins';
import { newFolder, openShared, publishedPageIn, shareFolder } from './sharing';
import { expectSource, fillSource, memberWithVault, waitForSave } from './vault';

const LIST = '- [ ] milk\n- [ ] bread\n- [ ] eggs\n- [x] jam\n';

const box = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });

/** Open the page `title` from the sidebar, on its publication. */
async function openPage(page: Page, title: string) {
  await page.getByRole('treeitem', { name: title }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
}

/**
 * Ticking a page's tasks while reading it (#212): the ticks wait for a
 * pause, then go up as one version. Only an editor who can publish ticks,
 * and only while the draft has no changes of its own.
 */
test('ticking tasks while reading publishes them together, only for those who may', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  test.setTimeout(300_000);
  const reader = await freshPage();
  await memberWithVault(owner, admin, 'Tilly Ticker');
  const { email: readerEmail } = await memberWithVault(reader, admin, 'Reggie Reader');
  await newFolder(owner, 'Lists');
  await publishedPageIn(owner, 'Lists', 'Shopping', LIST);

  await test.step('several ticks in a row make one new version', async () => {
    await box(owner, 'milk').check();
    await box(owner, 'bread').check();
    await box(owner, 'eggs').check();
    await box(owner, 'jam').uncheck();
    await expect(
      owner.getByRole('status').filter({ hasText: 'Publishing your changes' }),
    ).toBeVisible();
    await expect(owner.getByText('Published v2')).toBeVisible({ timeout: 30_000 });
    await expect(owner.getByText('Your changes are published.')).toBeVisible();
    // The boxes stay as ticked through the new version, and no other follows.
    for (const name of ['milk', 'bread', 'eggs']) await expect(box(owner, name)).toBeChecked();
    await expect(box(owner, 'jam')).not.toBeChecked();
    // "Your changes are published." shows only once no change waits in the
    // queue, the one thing that publishes a tick: none is left to follow.
    await expect(
      owner.getByRole('status').filter({ hasText: 'Publishing your changes' }),
    ).toHaveCount(0);
    await expect(owner.getByText('Published v2')).toBeVisible();
    await owner.getByRole('button', { name: 'History' }).click();
    const sheet = owner.getByRole('dialog', { name: 'History' });
    await expect(sheet.getByText('Version 2')).toBeVisible();
    await expect(sheet.getByText('Version 3')).toHaveCount(0);
    // The version the ticks replaced, from history: as it was, with nothing to tick.
    await sheet.getByRole('button', { name: 'View' }).click();
    await expect(owner.getByRole('button', { name: /Latest version/ })).toBeVisible();
    await expect(box(owner, 'milk')).not.toBeChecked();
    await expect(box(owner, 'milk')).toBeDisabled();
    await expect(box(owner, 'milk')).toHaveAttribute('data-hint', /older version/);
    await owner.getByRole('button', { name: /Latest version/ }).click();
    await expect(box(owner, 'milk')).toBeChecked();
  });

  await test.step('the published Markdown holds them', async () => {
    await owner.reload();
    await expect(owner.getByText('Published v2')).toBeVisible();
    await expect(box(owner, 'milk')).toBeChecked();
    await expect(box(owner, 'jam')).not.toBeChecked();
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, '- [x] milk\n- [x] bread\n- [x] eggs\n- [ ] jam\n');
    await owner.getByRole('button', { name: 'Done' }).click();
    await expect(owner.getByText('Published v2')).toBeVisible();
  });

  await test.step('leaving the page publishes a tick at once, not after the pause', async () => {
    await publishedPageIn(owner, 'Lists', 'Chores', '- [ ] dishes\n');
    const saved = owner.waitForRequest(
      (request) =>
        request.method() === 'POST' && /\/api\/pages\/[^/]+\/drafts$/.test(request.url()),
    );
    // The page's clock held still (#1187), so the three-second pause after
    // the tick never ends: the save is the one leaving made.
    // From a time of its own, a minute before the pause, so the page can't
    // have gone past it first.
    const at = Date.now();
    await owner.clock.install({ time: at });
    await owner.clock.pauseAt(at + 60_000);
    await box(owner, 'dishes').check();
    await openPage(owner, 'Shopping');
    await saved;
    await owner.clock.resume();
    await openPage(owner, 'Chores');
    await expect(owner.getByText('Published v2')).toBeVisible({ timeout: 15_000 });
    await expect(box(owner, 'dishes')).toBeChecked();
    // Back on the page, it says how the flush made on leaving it went.
    await expect(owner.getByText('Your changes are published.')).toBeVisible();
  });

  await test.step('the draft of a page left, opened straight from a link, has its ticks', async () => {
    await publishedPageIn(owner, 'Lists', 'Errands', '- [ ] post\n');
    const errands = new URL(owner.url());
    const published = owner.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes(`${errands.pathname.split('/p/')[1]}/publications`),
    );
    await box(owner, 'post').check();
    await openPage(owner, 'Shopping');
    await published;
    // Settled, with nothing showing the page any more. A wait: the flush
    // goes on after its publish answers, and nothing on screen shows it.
    await owner.waitForTimeout(1000);
    // In the app, as a link to the draft goes there, not a fresh load.
    await owner.evaluate((path) => {
      history.pushState(history.state, '', path);
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    }, `${errands.pathname}?view=draft`);
    await expectSource(owner, '- [x] post\n');
    // A wait, as a notice that must not come has no signal.
    await owner.waitForTimeout(2000);
    await expect(owner.getByText(/Someone else saved/)).toHaveCount(0);
    await expectSource(owner, '- [x] post\n');
    await owner.getByRole('button', { name: 'Done' }).click();
    await expect(owner.getByText('Published v2')).toBeVisible();
    await openPage(owner, 'Chores');
  });

  await test.step('opening the draft right after a tick waits for it, then opens on top of it', async () => {
    await box(owner, 'dishes').uncheck();
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, '- [ ] dishes\n');
    await expect(owner.getByText('Your changes are published.')).toBeVisible();
    await owner.locator('#page-source').press('End');
    await owner.keyboard.type(' and pans');
    await waitForSave(owner);
    await expect(owner.getByText(/Someone else saved/)).toHaveCount(0);
    await owner.getByRole('button', { name: 'Done' }).click();
    await expect(owner.getByText('Published v3')).toBeVisible();
  });

  await test.step('a tick published keeps the reader where they were, on the same box', async () => {
    const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');
    const long = `## Start\n\n${paragraphs}\n\n- [ ] another\n- [ ] last one\n`;
    await publishedPageIn(owner, 'Lists', 'Long list', long);
    // From a link to its first heading, which ticks mustn't scroll back to.
    await owner.goto(`${owner.url()}#heading-start`);
    await expect(owner.getByText('Published v1')).toBeVisible();
    const card = owner.locator('article[data-region="page"]');
    await box(owner, 'last one').scrollIntoViewIfNeeded();
    const scrolled = await card.evaluate((element) => element.scrollTop);
    expect(scrolled).toBeGreaterThan(500);
    await box(owner, 'last one').focus();
    await owner.keyboard.press('Space');
    await expect(box(owner, 'last one')).toBeChecked();
    await expect(owner.getByText('Published v2')).toBeVisible({ timeout: 30_000 });
    await expect(box(owner, 'last one')).toBeFocused();
    await expect(box(owner, 'last one')).toBeChecked();
    const now = await card.evaluate((element) => element.scrollTop);
    expect(Math.abs(now - scrolled)).toBeLessThan(40);
  });

  await test.step('opening the draft just after coming back waits for the flush leaving made', async () => {
    await box(owner, 'another').check();
    await openPage(owner, 'Shopping');
    await openPage(owner, 'Long list');
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, /- \[x\] another\n- \[x\] last one\n$/);
    await owner.locator('#page-source').press('ControlOrMeta+End');
    await owner.keyboard.type('\nMore.');
    await waitForSave(owner);
    await expect(owner.getByText(/Someone else saved/)).toHaveCount(0);
    await owner.getByRole('button', { name: 'Done' }).click();
    await expect(owner.getByText('Published v3')).toBeVisible();
  });

  await test.step('a reader’s boxes are read-only', async () => {
    await shareFolder(owner, 'Lists', readerEmail, 'reader');
    await owner.keyboard.press('Escape');
    await openShared(reader, 'Lists', 'Shopping');
    await expect(box(reader, 'milk')).toBeChecked();
    await expect(box(reader, 'bread')).toBeDisabled();
    await expect(box(reader, 'jam')).toBeDisabled();
    await expect(box(reader, 'jam')).not.toHaveAttribute('data-hint');
  });

  await test.step('with unpublished changes in the draft, the boxes wait for it', async () => {
    await openPage(owner, 'Shopping');
    await owner.getByRole('button', { name: 'Edit' }).click();
    await fillSource(owner, `${LIST}\nMy own edit, not published yet.\n`);
    await waitForSave(owner);
    await owner.getByRole('button', { name: 'Done' }).click();
    await expect(owner.getByRole('button', { name: /Draft has changes/ })).toBeVisible();
    await expect(box(owner, 'milk')).toBeDisabled();
    await expect(box(owner, 'milk')).toHaveAttribute(
      'data-hint',
      'Open the draft to tick this: it has unpublished changes',
    );
    await owner.mouse.move(10, 10);
    await box(owner, 'milk').hover();
    await expect(owner.locator('[data-slot="tooltip-content"]')).toHaveText(
      'Open the draft to tick this: it has unpublished changes',
    );
    await expect(owner.getByText('Published v2')).toBeVisible();
  });
});

/**
 * A page someone else changes (#820): others reading it see the new version
 * within seconds, staying where they were with a menu still open, and their
 * own tick still being sent goes on top of it; someone with the draft open
 * hears that someone else saved it.
 */
test('a page someone else ticks follows for others who have it open', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  test.setTimeout(300_000);
  const partner = await freshPage();
  await memberWithVault(owner, admin, 'Nina Neighbour');
  const { email } = await memberWithVault(partner, admin, 'Wes Watcher');
  await newFolder(owner, 'Lists');
  const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');
  await publishedPageIn(
    owner,
    'Lists',
    'Shared list',
    `${LIST}\n${paragraphs}\n\n- [ ] last one\n`,
  );
  await shareFolder(owner, 'Lists', email, 'publisher');
  await owner.keyboard.press('Escape');
  await openShared(partner, 'Lists', 'Shared list');
  const card = partner.locator('article[data-region="page"]');

  await test.step('a tick by one shows for the other, who stays where they were', async () => {
    await box(partner, 'last one').scrollIntoViewIfNeeded();
    const scrolled = await card.evaluate((element) => element.scrollTop);
    expect(scrolled).toBeGreaterThan(500);
    await box(partner, 'last one').focus();
    // Some text selected, as for a comment on it.
    const selected = () => partner.evaluate(() => getSelection()?.toString() ?? '');
    await partner.getByText('Paragraph 59.').evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    });
    expect(await selected()).toBe('Paragraph 59.');
    await box(owner, 'milk').check();
    await expect(owner.getByText('Published v2')).toBeVisible({ timeout: 30_000 });
    await expect(box(partner, 'milk')).toBeChecked({ timeout: 15_000 });
    await expect(partner.getByText('Published v2')).toBeVisible();
    await expect(box(partner, 'last one')).toBeFocused();
    expect(await selected()).toBe('Paragraph 59.');
    const now = await card.evaluate((element) => element.scrollTop);
    expect(Math.abs(now - scrolled)).toBeLessThan(40);
  });

  await test.step('a tick of their own still being sent stays, and goes on top', async () => {
    // Their save waits until the other person has published.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const drafts = /\/api\/pages\/[^/]+\/drafts$/;
    await partner.route(drafts, async (route) => {
      if (route.request().method() === 'POST') await held;
      await route.fallback();
    });
    await box(partner, 'last one').check();
    await expect(
      partner.getByRole('status').filter({ hasText: 'Publishing your changes' }),
    ).toBeVisible();
    await box(owner, 'bread').check();
    await expect(owner.getByText('Published v3')).toBeVisible({ timeout: 30_000 });
    // A wait: the partner's page doesn't follow v3 while its own flush is
    // held, and a change that must not show has no signal.
    await partner.waitForTimeout(3000);
    await expect(box(partner, 'last one')).toBeChecked();
    release();
    await partner.unroute(drafts);
    await expect(partner.getByText('Your changes are published.')).toBeVisible({
      timeout: 30_000,
    });
    await expect(partner.getByText('Published v4')).toBeVisible();
    for (const name of ['milk', 'bread', 'last one']) {
      await expect(box(partner, name)).toBeChecked();
      await expect(box(owner, name)).toBeChecked({ timeout: 15_000 });
    }
    await expect(owner.getByText('Published v4')).toBeVisible();
  });

  await test.step('a menu open meanwhile stays open', async () => {
    await partner.getByRole('button', { name: 'Page actions' }).click();
    const menu = partner.getByRole('menu');
    await expect(menu).toBeVisible();
    await box(owner, 'jam').uncheck();
    await expect(owner.getByText('Published v5')).toBeVisible({ timeout: 30_000 });
    await expect(box(partner, 'jam')).not.toBeChecked({ timeout: 15_000 });
    await expect(partner.getByText('Published v5')).toBeVisible();
    await expect(menu).toBeVisible();
    await partner.keyboard.press('Escape');
  });

  await test.step('paragraphs published above where they read leave them on what they read', async () => {
    const lastOne = box(partner, 'last one');
    await lastOne.scrollIntoViewIfNeeded();
    const place = () =>
      lastOne.evaluate(
        (element) =>
          element.getBoundingClientRect().top -
          element.closest('article')!.getBoundingClientRect().top,
      );
    const before = await place();
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, /^- \[x\] milk\n/);
    await owner.locator('#page-source').press('ControlOrMeta+Home');
    await owner.keyboard.type('First new paragraph.\n\nSecond new paragraph.\n\n');
    await waitForSave(owner);
    await owner.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(owner.getByText('Published v6')).toBeVisible();
    await expect(partner.getByText('Second new paragraph.')).toBeAttached({ timeout: 15_000 });
    await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThan(40);
  });

  await test.step('with the draft open, they hear someone else saved', async () => {
    await owner.getByRole('button', { name: 'Edit' }).click();
    await expectSource(owner, /- \[x\] milk\n- \[x\] bread\n/);
    await box(partner, 'eggs').check();
    await expect(partner.getByText('Published v7')).toBeVisible({ timeout: 30_000 });
    await expect(owner.getByText('Someone else saved a newer version of this draft.')).toBeVisible({
      timeout: 15_000,
    });
  });

  await test.step('moved to the trash, it says so, as opening it would', async () => {
    await owner.getByRole('button', { name: 'Page actions' }).click();
    await owner.getByRole('menuitem', { name: 'Delete page' }).click();
    await owner.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click();
    await expect(
      partner.getByText('This page doesn’t exist, or it hasn’t been shared with you.'),
    ).toBeVisible({ timeout: 15_000 });
  });
});

const CALCULATOR = fileURLToPath(new URL('../../../examples/plugins/calculator', import.meta.url));

/**
 * A page with a recipe block of the plugin `id`, and a query table listing
 * the recipes with their servings, which follows the index (#408).
 */
const recipe = (id: string) =>
  [
    '---',
    'servings: 4',
    '---',
    'Serves `=servings`.',
    '',
    `\`\`\`plugin:${id}/recipe`,
    'serves: 4',
    'amount: 500',
    '```',
    '',
    '```wikistow-query',
    'from: Recipes',
    'show: servings',
    '```',
    '',
  ].join('\n');

/**
 * Install the calculator example, under an ID of its own (`ownCopy`), from
 * a copy of its folder through the plugin workshop, as `workshop.spec.ts`
 * does, which needs only the server to say AI is set up. Returns the ID.
 */
async function installCalculator(page: Page): Promise<string> {
  const { folder, id } = await ownCopy(CALCULATOR);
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
  const status = page.getByRole('status', { name: 'Preview status' });
  await page.goto('/workshop');
  await page.getByLabel('Project folder').setInputFiles(folder);
  await expect(status).toContainText('Previewing v1', { timeout: 60_000 });
  await status.getByRole('button', { name: 'Publish…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(status).toContainText('installed it on all your devices.');
  await page.goto('/');
  return id;
}

/**
 * A plugin block's field tied to a property (#212): in the reader it sets
 * the frontmatter through the same queue as ticks, making one version, and
 * in the visual editor it changes the draft's frontmatter, with `=servings`
 * and a query table following it both times.
 */
test('a block field tied to a property changes the frontmatter in the reader and the editor', async ({
  page,
  admin,
}) => {
  test.setTimeout(240_000);
  await memberWithVault(page, admin);
  const plugin = await installCalculator(page);
  await newFolder(page, 'Recipes');
  await publishedPageIn(page, 'Recipes', 'Bread', recipe(plugin));
  const block = page.locator('[data-plugin-block="recipe"]');
  const servings = block.getByLabel('Servings');

  await test.step('in the reader, one new version', async () => {
    await expect(servings).toHaveValue('4');
    await expect(page.getByText('Serves 4.')).toBeVisible();
    await expect(block.locator('output[data-output="scaled"]')).toHaveText('500');
    await servings.fill('6');
    // Calculated with what's typed, but not set until it's committed.
    await expect(block.locator('output[data-output="scaled"]')).toHaveText('750');
    await expect(page.getByText('Serves 4.')).toBeVisible();
    await servings.press('Enter');
    await expect(page.getByText('Serves 6.')).toBeVisible();
    await expect(block.locator('output[data-output="scaled"]')).toHaveText('750');
    await expect(page.getByText('Published v2')).toBeVisible({ timeout: 30_000 });
    // The open reader's table follows it, without a reload.
    await expect(page.locator('figure.query-table tbody tr')).toHaveText(['Bread6'], {
      timeout: 15_000,
    });
    // A wait, as a version that must not follow has no signal.
    await page.waitForTimeout(4000);
    await expect(page.getByText('Published v2')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Serves 6.')).toBeVisible();
    await expect(servings).toHaveValue('6');
  });

  await test.step('in the visual editor, the draft’s frontmatter', async () => {
    await page.getByRole('button', { name: 'Edit' }).click();
    await showIn(page, 'Visual');
    const field = visual(page).locator('.plugin-block').getByLabel('Servings');
    await expect(field).toHaveValue('6');
    await field.fill('8');
    await field.press('Enter');
    await waitForSave(page);
    // The table in the editor follows the draft saved here, without a reload.
    await expect(visual(page).locator('figure.query-table tbody tr')).toHaveText(['Bread8'], {
      timeout: 15_000,
    });
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Published v3')).toBeVisible();
    await expect(page.getByText('Serves 8.')).toBeVisible();
    await expect(servings).toHaveValue('8');
  });
});
