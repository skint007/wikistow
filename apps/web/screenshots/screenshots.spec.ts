import type { Locator, Page } from '@playwright/test';
import { expect, expectSignedIn, pick, signIn, swapKey, test } from '../e2e/fixtures';
import {
  addPerson,
  folderMenu,
  newFolder,
  newSpace,
  openShared,
  publishedPageIn,
  shareDialog,
  shareFolder,
} from '../e2e/sharing';
import { showIn, typeAtEnd } from '../e2e/editor';
import { shooter as bothPalettes } from './shots';
import {
  adminTab,
  expectSource,
  fillSource,
  memberThroughSetup,
  newPage,
  PASSPHRASE,
  sourceOf,
  waitForSave,
} from '../e2e/vault';

// Pictures for pull requests, not tests: `pnpm screenshots` in apps/web (see playwright.config.ts here).
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to capture');

test.use({ viewport: { width: 1280, height: 800 } });

const PALETTES = [
  ['light', 'Light'],
  ['slate', 'Midnight slate'],
  ['warm', 'Warm charcoal'],
  ['oled', 'OLED black'],
] as const;

const shooter = (page: Page) => (name: string) =>
  page.screenshot({ path: `screenshots/${name}.png`, animations: 'disabled' });

test('capture the sign-in, admin, and settings pages in every palette', async ({ page, admin }) => {
  const shoot = shooter(page);
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await shoot('sign-in-light');

  await signIn(page, admin.email);
  await expectSignedIn(page);
  await page.goto('/admin');
  await expect(page.getByRole('table')).toBeVisible();
  await shoot('admin-accounts');
  await bothPalettes(page)('admin-accounts');

  await page.goto('/settings/appearance');
  for (const [palette, label] of PALETTES) {
    await page.getByRole('button', { name: label }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', palette);
    await shoot(`settings-${palette}`);
  }
  await page.getByRole('button', { name: 'System' }).click();
});

const PAGE = `Our router sits in the hall cupboard. Restart it before calling the provider.

## Wi-Fi

- **Network:** Home
- **Guests:** use the guest network, never the main one

## Checklist

| Step | Done |
| --- | --- |
| Restart the router | ✓ |
| Check the lights | ✓ |
`;

test('capture the vault: a page published, its draft, history, palettes, and the phone drawer', async ({
  page,
  freshPage,
  admin,
}) => {
  const shoot = shooter(page);
  // A fixed clock in the browser; dates the server records still vary.
  await page.clock.setFixedTime(new Date('2026-10-01T09:30:00Z'));
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Household');
  await page.getByRole('button', { name: 'Create folder' }).click();
  await page.getByRole('treeitem', { name: /Household/ }).hover();
  await page.getByRole('button', { name: 'Actions for Household' }).click();
  await page.getByRole('menuitem', { name: 'New page here' }).click();
  await page.getByRole('dialog').getByLabel('Title').fill('Network notes');
  await page.getByRole('button', { name: 'Create page' }).click();
  await expect(page.locator('#page-title')).toHaveValue('Network notes');
  await page.locator('#page-source').fill(PAGE);
  await waitForSave(page);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.locator('#page-source').fill(`${PAGE}\nAsk before changing the password.\n`);
  await waitForSave(page);
  await shoot('vault-draft');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: /Draft has changes/ })).toBeVisible();
  await shoot('vault-published');
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('dialog', { name: 'History' }).getByText('Version 1')).toBeVisible();
  await shoot('vault-history');
  await page.keyboard.press('Escape');

  // Settings is reached inside the app: a reload would lock the vault.
  for (const [palette, label] of PALETTES) {
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: 'Appearance' }).click();
    await page.getByRole('button', { name: label }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', palette);
    // Back past Appearance, then Settings.
    await page.goBack();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Network notes', level: 1 })).toBeVisible();
    await shoot(`vault-published-${palette}`);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
  await shoot('vault-phone-drawer');
});

/** Switch palettes from inside the app: a reload would lock the vault. */
async function usePalette(page: Page, [value, label]: (typeof PALETTES)[number]) {
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Appearance' }).click();
  await page.getByRole('button', { name: label }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', value);
  await page.goBack();
  await page.goBack();
}

async function unlock(page: Page) {
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Lock vault' }).click();
  await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

test('capture sharing: the Share dialog, removal, a key change, Shared with me, members, and a new owner', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  test.setTimeout(300_000);
  const adminPage = await adminTab(freshPage, admin.email);
  const reader = await freshPage();
  const editor = await freshPage();
  for (const person of [owner, reader, editor]) {
    await person.setViewportSize({ width: 1280, height: 800 });
    await person.clock.setFixedTime(new Date('2026-10-01T09:30:00Z'));
  }
  await memberThroughSetup(owner, adminPage, 'Olive Owner');
  const { email: readerEmail } = await memberThroughSetup(reader, adminPage, 'Rita Reader');
  const { email: editorEmail } = await memberThroughSetup(editor, adminPage, 'Eddie Editor');
  await newSpace(owner, 'Family');
  await newFolder(owner, 'Garden');
  await publishedPageIn(owner, 'Garden', 'Planting plan', PAGE);
  await newFolder(owner, 'Recipes');
  await publishedPageIn(owner, 'Recipes', 'Lentil soup', 'Lentils, carrots, cumin.');
  await publishedPageIn(owner, 'Recipes', 'Sourdough', 'Flour, water, salt, time.');
  const garden = await shareFolder(owner, 'Garden', editorEmail, 'publisher');
  await addPerson(garden, readerEmail, 'reader', 'Rita Reader');
  await owner.keyboard.press('Escape');
  await owner.getByRole('button', { name: 'Space menu' }).click();
  await owner.getByRole('menuitem', { name: 'Members and owners' }).click();
  await expect(owner.getByRole('heading', { name: 'Members and owners' })).toBeVisible();

  const palettes = [PALETTES[0], PALETTES[1]] as const;
  for (const palette of palettes) {
    const [name] = palette;
    await usePalette(reader, palette);
    await reader.getByRole('link', { name: 'Shared', exact: true }).click();
    await expect(reader.getByRole('link', { name: /Garden/ })).toContainText('Olive Owner');
    await shooter(reader)(`shared-with-me-${name}`);

    const shoot = shooter(owner);
    await usePalette(owner, palette);
    await expect(owner.getByRole('region', { name: 'Shared folders' })).toContainText('Garden');
    await shoot(`space-members-${name}`);

    // The first share of a folder: what goes, and the history that comes with it.
    await folderMenu(owner, 'Recipes', 'Share…');
    const recipes = shareDialog(owner, 'Recipes');
    await recipes.getByLabel('Email').fill(readerEmail);
    await pick(recipes.getByLabel('Access'), 'Editor');
    await recipes.getByRole('button', { name: 'Next' }).click();
    await expect(recipes.getByRole('region', { name: 'What will be shared' })).toContainText(
      'Sourdough',
    );
    await shoot(`sharing-preview-${name}`);
    await owner.keyboard.press('Escape');

    // Who has access, and what removing someone keeps.
    await owner
      .getByRole('region', { name: 'Shared folders' })
      .getByRole('button', { name: 'Manage' })
      .click();
    const dialog = shareDialog(owner, 'Garden');
    await expect(dialog.getByLabel('Access for Rita Reader')).toBeVisible();
    await shoot(`sharing-access-${name}`);
    await dialog.getByRole('button', { name: 'More for Rita Reader' }).click();
    await owner.getByRole('menuitem', { name: 'Remove from this folder' }).click();
    await expect(dialog).toContainText('Loses access');
    await shoot(`sharing-remove-${name}`);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await owner.keyboard.press('Escape');
  }

  // A changed key, held back until the owner checks it.
  await swapKey(readerEmail);
  for (const palette of palettes) {
    await usePalette(owner, palette);
    await owner
      .getByRole('region', { name: 'Shared folders' })
      .getByRole('button', { name: 'Manage' })
      .click();
    await shareDialog(owner, 'Garden').getByRole('button', { name: 'Key changed' }).click();
    await expect(owner.getByRole('region', { name: 'Rita Reader’s key changed' })).toBeVisible();
    await shooter(owner)(`sharing-key-change-${palette[0]}`);
    await owner.getByRole('button', { name: 'Not now' }).click();
    await owner.keyboard.press('Escape');
  }

  // A new owner is asked who added them after their next unlock. They wait
  // on Shared with me, outside the space, so the question can't open under
  // the account menu; the note after unlocking leads to it.
  await openShared(editor, 'Garden', 'Planting plan');
  await editor.getByRole('link', { name: 'Shared', exact: true }).click();
  await owner.getByRole('button', { name: 'Add co-owner' }).click();
  const adding = owner.getByRole('dialog', { name: 'Add a co-owner' });
  await adding.getByLabel('Email').fill(editorEmail);
  await adding.getByRole('button', { name: 'Next' }).click();
  await adding.getByRole('button', { name: 'Make owner' }).click();
  await expect(adding).toBeHidden({ timeout: 30_000 });
  for (const palette of palettes) {
    await usePalette(editor, palette);
    await expect(editor.getByRole('heading', { name: 'Shared with me' })).toBeVisible();
    await unlock(editor);
    const waiting = editor.locator('aside[aria-label="Waiting for you"]');
    await waiting.getByRole('link', { name: 'Family' }).click();
    const confirming = editor.getByRole('dialog', { name: /added you as an owner of “Family”/ });
    await expect(confirming).toBeVisible({ timeout: 30_000 });
    await shooter(editor)(`owner-confirm-${palette[0]}`);
    // Put off, so the next unlock asks again.
    await confirming.getByRole('button', { name: 'Not now' }).click();
    await expect(editor.getByRole('button', { name: 'Confirm who added you' })).toBeVisible();
    await shooter(editor)(`owner-put-off-${palette[0]}`);
    await editor.getByRole('link', { name: 'Shared', exact: true }).click();

    // Leaving shows who keeps each folder before any keys change.
    await usePalette(owner, palette);
    const owners = owner.getByRole('region', { name: 'Owners' });
    await owners.getByRole('button', { name: 'Leave' }).click();
    const leaving = owner.getByRole('dialog', { name: 'Leave this space' });
    await expect(leaving.getByText(/^Keeps access \(\d+\)$/)).toBeVisible();
    await shooter(owner)(`owner-leave-review-${palette[0]}`);
    await leaving.getByRole('button', { name: 'Cancel' }).click();
  }
});

test('capture deleting a shared space, and someone viewing it sent to their home space', async ({
  page: owner,
  freshPage,
  admin,
}) => {
  test.setTimeout(180_000);
  const adminPage = await adminTab(freshPage, admin.email);
  const member = await freshPage();
  await member.setViewportSize({ width: 1280, height: 800 });
  await memberThroughSetup(owner, adminPage, 'Dana Deleter');
  const { email } = await memberThroughSetup(member, adminPage, 'Milo Member');
  await newSpace(owner, 'Book club');
  await newFolder(owner, 'Reading list');
  await publishedPageIn(owner, 'Reading list', 'October', 'Two novels and a short story.');
  await shareFolder(owner, 'Reading list', email, 'editor');
  await owner.keyboard.press('Escape');
  await openShared(member, 'Reading list', 'October');
  // Changes to a busy space gather for a few seconds before anyone hears of
  // them. Let the member's app hear of the share before the space goes.
  await member.waitForTimeout(4_000);

  await owner.getByRole('button', { name: 'Space menu' }).click();
  await owner.getByRole('menuitem', { name: 'Delete space…' }).click();
  const deleting = owner.getByRole('dialog', { name: 'Delete this space' });
  await expect(deleting.getByText('Milo Member')).toBeVisible();
  await deleting.getByLabel(/Type the space’s name/).fill('Book club');
  await shooter(owner)('delete-space');
  await deleting.getByRole('button', { name: 'Delete for good' }).click();
  await expect(owner.getByRole('heading', { name: 'Personal', level: 2 })).toBeVisible();
  // The member's app hears the space is gone and goes home.
  await expect(member.getByRole('heading', { name: 'Personal', level: 2 })).toBeVisible({
    timeout: 30_000,
  });
});

test('capture the message for an account that has made as many spaces as the server allows', async ({
  page,
  freshPage,
  admin,
}) => {
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  // The real refusal's body; reaching the real cap would take a hundred spaces.
  await page.route('**/api/spaces', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 409,
          json: { error: { code: 'space-limit', message: 'Too many spaces.' } },
        })
      : route.fallback(),
  );
  await page.getByRole('button', { name: 'New space' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('One too many');
  await page.getByRole('button', { name: 'Create space' }).click();
  await expect(
    page.getByText('Your account has made as many spaces as this server allows.'),
  ).toBeVisible();
  await shooter(page)('space-limit');
});

const GARDEN = `## Beds

| Bed | Rows |
| :-- | ---: |
| A   |    3 |

- [ ] Water the beans
- [x] Sow the peas

See [[Watering]] before you start.
`;

test('capture the editors, [[ completion, search, the cover pickers and publication, in light and Midnight slate', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const shoot = bothPalettes(page, 'm3-');
  await page.clock.setFixedTime(new Date('2026-10-01T09:30:00Z'));
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Club');
  await newSpace(page, 'Garden');
  await newPage(page, 'Watering');
  await fillSource(page, '## Mornings\n\nBefore nine.\n\n## Evenings\n\nAfter six.');
  await waitForSave(page);
  await newPage(page, 'Spring beds');
  await fillSource(page, GARDEN);
  await waitForSave(page);
  await shoot('editor-source');

  // [[ in the source editor: titles, then a page's headings.
  const source = page.locator('#page-source');
  await source.focus();
  await source.press('ControlOrMeta+End');
  await page.keyboard.type('Then [[Wat');
  await expect(page.getByRole('option', { name: 'Watering' })).toBeVisible();
  await shoot('completion-source');
  await page.keyboard.press('Enter');
  await expectSource(page, /Then \[\[Watering\]\]$/);
  await waitForSave(page);

  await showIn(page, 'Visual');
  await shoot('editor-visual');
  await typeAtEnd(page, ' and [[Watering#');
  await expect(page.getByRole('option', { name: 'Evenings' })).toBeVisible();
  await shoot('completion-visual');
  await page.keyboard.press('Enter');
  await waitForSave(page);

  // The cover pickers, on the draft view.
  await page.getByRole('button', { name: 'Banner' }).click();
  const banner = page.getByRole('dialog', { name: 'Banner' });
  await banner.getByRole('button', { name: 'Meadow' }).click();
  await expect(banner.getByRole('button', { name: 'Meadow' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await waitForSave(page);
  await shoot('cover-banner');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Add emoji' }).click();
  const emoji = page.getByLabel('Search emoji');
  await emoji.fill('seedling');
  await expect(page.getByRole('button', { name: 'seedling', exact: true })).toBeVisible();
  await shoot('cover-emoji');
  await emoji.press('Enter');
  await waitForSave(page);

  // Published, and on its way to another space.
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  await shoot('published');
  await page.getByRole('button', { name: 'Page actions' }).click();
  await page.getByRole('menuitem', { name: 'Publish to another space…' }).click();
  const publishing = page.getByRole('dialog', { name: 'Publish “Spring beds” to another space' });
  await pick(publishing.getByLabel('Space'), 'Club');
  await publishing.getByRole('button', { name: 'Next' }).click();
  await expect(publishing.getByRole('region', { name: 'Who can read it there' })).toBeVisible();
  await shoot('publication-preview');
  await page.keyboard.press('Escape');

  // Search, from the rail.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Search' });
  await search.getByRole('combobox', { name: 'Search pages' }).fill('water');
  await expect(search.getByRole('option')).toHaveCount(2);
  await shoot('search');
});

const PLANTING = (
  image: string,
) => `Spring is the busy season. Here is the plan for the **front beds**, with a few _notes_ on timing.

## What goes where

- Peas along the fence, sown in March
- Lettuce in the shady corner
- Beans once the soil is warm

${image}

## Setting up the timer

\`\`\`sh
timer set --zone front --start 06:30 --minutes 20
\`\`\`

Water as [[Watering]] says, and check the beds every Saturday.
`;

/** A small drawing of a garden, as a PNG, so the public page shows a real image. */
async function gardenPicture(page: Page) {
  const base64 = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(480, 240);
    const draw = canvas.getContext('2d');
    if (!draw) throw new Error('No 2D context');
    const sky = draw.createLinearGradient(0, 0, 0, 240);
    sky.addColorStop(0, '#9fd3f5');
    sky.addColorStop(1, '#e6f4fb');
    draw.fillStyle = sky;
    draw.fillRect(0, 0, 480, 240);
    draw.fillStyle = '#f7c948';
    draw.beginPath();
    draw.arc(390, 60, 30, 0, Math.PI * 2);
    draw.fill();
    draw.fillStyle = '#6aa84f';
    draw.fillRect(0, 160, 480, 80);
    draw.fillStyle = '#8b5a2b';
    for (const x of [40, 180, 320]) draw.fillRect(x, 175, 120, 40);
    draw.fillStyle = '#2e7d32';
    for (const x of [60, 100, 140, 200, 240, 280, 340, 380, 420]) {
      draw.beginPath();
      draw.arc(x, 180, 12, Math.PI, 0);
      draw.fill();
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    return btoa(String.fromCharCode(...bytes));
  });
  return Buffer.from(base64, 'base64');
}

/** A small drawing of a seedling, as a PNG, for a page's image in place of its emoji. */
async function seedlingPicture(page: Page) {
  const base64 = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(144, 144);
    const draw = canvas.getContext('2d');
    if (!draw) throw new Error('No 2D context');
    draw.fillStyle = '#fff4d6';
    draw.fillRect(0, 0, 144, 144);
    draw.fillStyle = '#8b5a2b';
    draw.fillRect(0, 104, 144, 40);
    draw.strokeStyle = '#3f8f3a';
    draw.lineWidth = 8;
    draw.beginPath();
    draw.moveTo(72, 108);
    draw.lineTo(72, 56);
    draw.stroke();
    draw.fillStyle = '#5bb450';
    for (const [x, turn] of [
      [50, -0.5],
      [94, 0.5],
    ] as const) {
      draw.beginPath();
      draw.ellipse(x, 58, 24, 12, turn, 0, Math.PI * 2);
      draw.fill();
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    return btoa(String.fromCharCode(...bytes));
  });
  return Buffer.from(base64, 'base64');
}

/** Open a page's public link dialog from its right-click menu in the tree. */
async function openLinkDialog(page: Page, title: string) {
  await page.getByRole('treeitem', { name: new RegExp(title) }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Share public link…' }).click();
}

test('capture public links: the dialog, the markers, the Publish prompt and the public page', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const shoot = bothPalettes(page, 'public-link-');
  await page.clock.setFixedTime(new Date('2026-10-01T09:30:00Z'));
  const picture = await gardenPicture(page);
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Garden club');

  // A page to link to, with a link of its own, a preset banner and an icon from the set.
  await newPage(page, 'Watering');
  await fillSource(page, '## Mornings\n\nWater before nine, at the roots.');
  await waitForSave(page);
  await page.getByRole('button', { name: 'Banner' }).click();
  await page.getByRole('dialog', { name: 'Banner' }).getByRole('button', { name: 'Ocean' }).click();
  await waitForSave(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Add emoji' }).click();
  await page.getByRole('button', { name: 'Icons', exact: true }).click();
  await page.getByLabel('Search icons').fill('droplets');
  await page
    .getByRole('button', { name: /^droplets/i })
    .first()
    .click();
  await waitForSave(page);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  await openLinkDialog(page, 'Watering');
  let dialog = page.getByRole('dialog', { name: 'Share “Watering” with a public link?' });
  await expect(dialog.getByText('The server keeps a readable copy.')).toBeVisible();
  await shoot('dialog-first');
  await dialog.getByRole('button', { name: 'Turn on public link' }).click();
  dialog = page.getByRole('dialog', { name: 'Public link for “Watering”' });
  await expect(dialog.getByLabel('Public link')).toHaveValue(/\/p\/[\w-]{22}$/);
  await shoot('dialog-on');
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The page itself: formatting, an image, code, and a link to the public page above.
  await newPage(page, 'Spring planting');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'beds.png', mimeType: 'image/png', buffer: picture });
  await expectSource(page, /attachment:/);
  const image = (await sourceOf(page)).trim();
  await fillSource(page, PLANTING(image));
  await waitForSave(page);
  // Its cover: the garden as its banner, and a seedling in place of its emoji.
  await page.getByRole('button', { name: 'Banner' }).click();
  await page
    .getByRole('dialog', { name: 'Banner' })
    .locator('input[type=file]')
    .setInputFiles({ name: 'garden.png', mimeType: 'image/png', buffer: picture });
  await expect(page.locator('[data-region="page.cover"]')).toHaveAttribute('data-banner', 'image');
  await waitForSave(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Add emoji' }).click();
  await page.getByRole('button', { name: 'Image', exact: true }).click();
  await page.locator('input[type=file][accept*="svg"]').setInputFiles({
    name: 'seedling.png',
    mimeType: 'image/png',
    buffer: await seedlingPicture(page),
  });
  await expect(page.getByRole('button', { name: 'Change image' })).toBeVisible();
  await waitForSave(page);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();

  // Its first upload fails, so the link is on and the public page out of date.
  await page.route('**/api/pages/*/public-copies', (route) => route.abort());
  await page.getByRole('button', { name: 'Page actions' }).click();
  await page.getByRole('menuitem', { name: 'Share public link…' }).click();
  await page.getByRole('button', { name: 'Turn on public link' }).click();
  dialog = page.getByRole('dialog', { name: 'Public link for “Spring planting”' });
  await expect(dialog.getByText('The public page is out of date.')).toBeVisible();
  await page.unroute('**/api/pages/*/public-copies');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Public link ›' }).click();
  await expect(dialog.getByText('The public page is out of date.')).toBeVisible();
  await shoot('dialog-out-of-date');
  await dialog.getByRole('button', { name: 'Update public page' }).click();
  await expect(dialog.getByText('The public page is out of date.')).toBeHidden();
  const url = await dialog.getByLabel('Public link').inputValue();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('treeitem', { name: /Spring planting/ })).toContainText(
    'Public link',
  );
  await shoot('markers');

  // Publish asks first on a page with a link.
  await page.getByRole('button', { name: 'Edit' }).click();
  await fillSource(page, `${PLANTING(image)}\nSow the second row of peas in April.\n`);
  await waitForSave(page);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const asking = page.getByRole('dialog', { name: 'Publish “Spring planting”?' });
  await expect(asking.getByText('This page has a public link.')).toBeVisible();
  await shoot('publish-prompt');
  await asking.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published v2')).toBeVisible();

  // The public page, as anyone with the link sees it: wide in both palettes, and on a phone.
  const visitor = await freshPage();
  await visitor.setViewportSize({ width: 1280, height: 800 });
  // The new version's copy goes up after Publish, with its files.
  await expect(async () => {
    await visitor.goto(url);
    await expect(visitor.getByText('Sow the second row of peas in April.')).toBeVisible({
      timeout: 1000,
    });
  }).toPass();
  await expect(visitor.getByRole('img', { name: 'Page image' })).toBeVisible();
  await expect(visitor.getByRole('navigation', { name: 'On this page' })).toBeVisible();
  await visitor.evaluate(() => document.fonts.ready);
  await visitor.screenshot({ path: 'screenshots/public-link-page.png', fullPage: true });
  await visitor.emulateMedia({ colorScheme: 'dark' });
  await visitor.screenshot({ path: 'screenshots/public-link-page-dark.png', fullPage: true });
  await visitor.emulateMedia({ colorScheme: 'light' });
  await visitor.setViewportSize({ width: 390, height: 844 });
  await visitor.screenshot({ path: 'screenshots/public-link-page-phone.png' });
  // The page it links to, with its preset banner and icon.
  await visitor.setViewportSize({ width: 1280, height: 800 });
  await visitor.getByRole('link', { name: 'Watering' }).click();
  await expect(visitor.getByRole('img', { name: 'Page icon droplets' })).toBeVisible();
  await visitor.screenshot({ path: 'screenshots/public-link-page-linked.png' });
});

const RECIPE_PROPERTIES = `# From Obsidian
title: Garlic bread
tags: [recipe, bread, sides]
cook_time: 25 # minutes
servings: 4
vegetarian: true
created: 2026-10-12
source: https://example.com/garlic-bread
goes_with: "[[Tomato soup]]"
notes: |
  Use fresh garlic.`;

test('capture the property rows, on the published and the draft view, wide and on a phone', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(180_000);
  const shoot = bothPalettes(page, 'properties-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Kitchen');
  await newPage(page, 'Tomato soup');
  await fillSource(page, 'Simmer for an hour.');
  await waitForSave(page);
  await newPage(page, 'Garlic bread');
  await page.getByRole('button', { name: 'Add properties' }).click();
  await page.getByLabel('New property’s name').press('Escape');
  await page.getByRole('button', { name: 'Edit as text' }).click();
  await page.getByLabel('Properties as text').fill(RECIPE_PROPERTIES);
  await page.getByRole('button', { name: 'Show as rows' }).click();
  await fillSource(page, 'Slice the loaf, butter it, and bake.');
  await waitForSave(page);
  const rows = page.getByRole('region', { name: 'Properties' });
  await rows.getByRole('button', { name: /^Cook time/ }).hover();
  await shoot('draft', rows);
  await shoot('draft-phone', page, true);
  await rows.getByRole('button', { name: 'Actions for Servings' }).click();
  await page.getByRole('menuitem', { name: 'Type' }).click();
  await shoot('menu', page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  // The reader starts with them collapsed to one line.
  await shoot('reader-collapsed', rows);
  await rows.getByRole('button', { name: 'Properties · 9' }).click();
  await page.getByRole('button', { name: 'Show 3 more' }).waitFor();
  await shoot('reader', rows);
  await shoot('reader-phone', page, true);
  await page.getByRole('button', { name: 'Show 3 more' }).click();
  await shoot('reader-all', rows);
});

test('capture property references: in the reader, the visual editor and its completion', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(180_000);
  const shoot = bothPalettes(page, 'references-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Kitchen');
  await newPage(page, 'Tomato soup');
  await fillSource(page, 'Simmer for an hour.');
  await waitForSave(page);
  await newPage(page, 'Garlic bread');
  await page.getByRole('button', { name: 'Add properties' }).click();
  await page.getByLabel('New property’s name').press('Escape');
  await page.getByRole('button', { name: 'Edit as text' }).click();
  await page.getByLabel('Properties as text').fill(RECIPE_PROPERTIES);
  await page.getByRole('button', { name: 'Show as rows' }).click();
  await fillSource(
    page,
    'Serves `=servings`, ready in `=cook time` minutes. Tagged `= this.tags`, written `=created`, and best with `=goes_with`.\n\nNot a property: `=oven`.',
  );
  await waitForSave(page);
  await showIn(page, 'Visual');
  const visual = page.locator('#page-visual');
  await expect(visual.locator('[data-hint="servings · property"]')).toHaveText('4');
  await shoot('visual', visual);
  await typeAtEnd(page, ' Bake at `=se');
  await expect(page.getByRole('listbox', { name: 'Property' })).toBeVisible();
  await shoot('completion', page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await waitForSave(page);

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  const body = page.locator('.page-body').first();
  await expect(body.getByText('4', { exact: true })).toBeVisible();
  await body.getByText('4', { exact: true }).hover();
  await shoot('reader', page);
  await shoot('reader-phone', page, true);
});

/** A page in `folder` whose draft holds `properties`, then `body`; published if asked. */
async function recipeIn(
  page: Page,
  folder: string,
  title: string,
  properties: string | null,
  body: string,
  publish = true,
) {
  await folderMenu(page, folder, 'New page here');
  await page.getByRole('dialog').getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Create page' }).click();
  await expect(page.locator('#page-title')).toHaveValue(title);
  if (properties !== null) {
    await page.getByRole('button', { name: 'Add properties' }).click();
    await page.getByLabel('New property’s name').press('Escape');
    await page.getByRole('button', { name: 'Edit as text' }).click();
    await page.getByLabel('Properties as text').fill(properties);
    await page.getByRole('button', { name: 'Show as rows' }).click();
  }
  await fillSource(page, body);
  await waitForSave(page);
  if (!publish) return;
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
}

test('capture a folder as a table and a list, a cell edited, a conflict, and on a phone', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const shoot = bothPalettes(page, 'folder-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Kitchen');
  await newFolder(page, 'Recipes');
  await recipeIn(
    page,
    'Recipes',
    'Tomato soup',
    'servings: 4\ncook_time: 60\ntags: [soup, winter]\nvegetarian: true\ngoes_with: "[[Garlic bread]]"',
    'Simmer for an hour.',
  );
  await recipeIn(
    page,
    'Recipes',
    'Garlic bread',
    'servings: 6\ncook_time: 25\ntags: [bread]\nvegetarian: true\nnotes: |\n  Use fresh garlic.',
    'Slice, butter, bake.',
  );
  await recipeIn(
    page,
    'Recipes',
    'Chili',
    'servings: 8\ncook_time: 90\ntags: [stew, spicy]\nvegetarian: false\nsource: https://example.com/chili',
    'Brown, then simmer.',
    false,
  );
  await recipeIn(page, 'Recipes', 'Weeknight pasta', null, 'Boil, toss, serve.');

  await page.getByRole('treeitem', { name: /Recipes/ }).click();
  const table = page.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(5);
  await shoot('table', page);

  await page.getByRole('button', { name: 'Servings of Weeknight pasta: empty. Edit' }).click();
  await page.keyboard.type('2');
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Servings of Weeknight pasta: 2. Edit' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cook time of Chili: 90. Edit' }).click();
  await shoot('editing', table);
  await page.keyboard.press('Escape');

  // The server finds the draft moved on since the table read it.
  await page.route('**/api/pages/*/drafts', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'stale-head', message: 'Someone saved since you loaded the page' } },
    }),
  );
  await page.getByRole('button', { name: 'Servings of Chili: 8. Edit' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('10');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This page changed since the table read it.')).toBeVisible();
  await shoot('conflict', table);
  await page.unroute('**/api/pages/*/drafts');

  await page.getByRole('button', { name: /^Columns/ }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Goes with' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Source' }).click();
  await shoot('columns', page);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'List', exact: true }).click();
  await shoot('list', page);
  await shoot('list-phone', page, true);
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await shoot('table-phone', page, true);
});

test('capture tag pills, which open tag search, on the draft and the published view', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(180_000);
  const shoot = bothPalettes(page, 'tag-pills-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Kitchen');
  for (const [title, block] of [
    ['Pea soup', 'tags: soup\nservings: 4'],
    ['Bean soup', 'tags: [soup, winter]\nservings: 6'],
  ] as const) {
    await newPage(page, title);
    await page.getByRole('button', { name: 'Add properties' }).click();
    await page.getByLabel('New property’s name').press('Escape');
    await page.getByRole('button', { name: 'Edit as text' }).click();
    await page.getByLabel('Properties as text').fill(block);
    await page.getByRole('button', { name: 'Show as rows' }).click();
    await fillSource(page, `${title}, simmered.`);
    await waitForSave(page);
  }
  const rows = page.getByRole('region', { name: 'Properties' });
  await rows.getByRole('link', { name: 'soup' }).hover();
  await shoot('draft', rows);
  await rows.getByRole('link', { name: 'soup' }).click();
  await expect(page.getByLabel('Search pages')).toHaveValue('tag:soup');
  await expect(page.getByRole('option')).toHaveCount(2);
  await shoot('search', page);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  // The reader starts with them collapsed.
  await rows.getByRole('button', { name: 'Properties · 2' }).click();
  await rows.getByRole('link', { name: 'winter' }).hover();
  await shoot('reader', rows);

  await page.getByRole('treeitem', { name: /Pea soup/ }).click();
  await rows.getByRole('button', { name: 'Properties · 2' }).click();
  const tag = rows.getByRole('link', { name: 'soup' });
  await tag.waitFor();
  const box = await tag.boundingBox();
  if (!box) throw new Error('No pill');
  // Beside the pill, the value's own field opens.
  await page.mouse.move(box.x + box.width + 120, box.y + box.height / 2);
  await shoot('alone-draft', rows);
  await page.mouse.click(box.x + box.width + 120, box.y + box.height / 2);
  await expect(rows.getByLabel('Tags', { exact: true })).toHaveValue('soup');
});

test('capture other pages’ values: in the reader, the visual editor, its completion and the public link dialog', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const shoot = bothPalettes(page, 'other-values-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Kitchen');
  await newPage(page, 'Tomato soup');
  await fillSource(page, 'Simmer for an hour.');
  await waitForSave(page);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  await newPage(page, 'Garlic bread');
  await page.getByRole('button', { name: 'Add properties' }).click();
  await page.getByLabel('New property’s name').press('Escape');
  await page.getByRole('button', { name: 'Edit as text' }).click();
  await page.getByLabel('Properties as text').fill(RECIPE_PROPERTIES);
  await page.getByRole('button', { name: 'Show as rows' }).click();
  await fillSource(page, 'Slice the loaf, butter it, and bake.');
  await waitForSave(page);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();

  await newPage(page, 'Friday dinner');
  await fillSource(
    page,
    'Start the soup first. The garlic bread takes `=[[Garlic bread]].cook_time` minutes and serves `=[[Garlic bread]].servings`, and goes with `=[[Garlic bread]].goes_with`.\n\nDessert: `=[[Lemon tart]].cook_time` minutes.',
  );
  await waitForSave(page);
  await showIn(page, 'Visual');
  const visual = page.locator('#page-visual');
  await expect(visual.locator('[data-hint="cook_time · Garlic bread"]')).toHaveText('25');
  await shoot('visual', visual);
  await typeAtEnd(page, ' Rest it `=[[Garl');
  await expect(page.getByRole('listbox', { name: 'Link to' })).toBeVisible();
  await shoot('completion-page', page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('.se');
  await expect(page.getByRole('listbox', { name: 'Property' })).toBeVisible();
  await shoot('completion-key', page);
  await page.keyboard.press('Escape');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
  await expect(visual).not.toContainText('Rest it');
  await waitForSave(page);

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  const body = page.locator('.page-body').first();
  await expect(body.getByText('25', { exact: true })).toBeVisible();
  await body.getByText('25', { exact: true }).hover();
  await shoot('reader', page);
  await shoot('reader-phone', page, true);

  await openLinkDialog(page, 'Friday dinner');
  const dialog = page.getByRole('dialog', { name: 'Share “Friday dinner” with a public link?' });
  await expect(dialog.getByText('This page shows values from other pages.')).toBeVisible();
  await shoot('dialog', page);
});

test('capture query tables: in the reader, the visual editor, a block that doesn’t read, and the public page', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(300_000);
  const shoot = bothPalettes(page, 'query-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newSpace(page, 'Kitchen');
  await newFolder(page, 'Recipes');
  await recipeIn(
    page,
    'Recipes',
    'Garlic bread',
    'tried: true\nservings: 4\ncook_time: 25\nlast_made: 2026-10-12\ntags: [bread, sides]',
    'Slice, butter and bake.',
  );
  await recipeIn(
    page,
    'Recipes',
    'Tomato soup',
    'tried: true\nservings: 6\ncook_time: 60\nlast_made: 2026-09-01\ntags: [soup]\ngoes_with: "[[Garlic bread]]"',
    'Simmer for an hour.',
  );
  await recipeIn(
    page,
    'Recipes',
    'Lemon tart',
    'tried: false\nservings: 8\ncook_time: 90\ntags: [dessert]',
    'Not made yet.',
  );
  await newPage(page, 'Tried recipes');
  await fillSource(
    page,
    'What we make again:\n\n```wikistow-query\nfrom: Recipes\nwhere: tried = true, servings >= 2\nshow: servings, cook_time, last_made, goes_with\nsort: last_made desc\n```\n\nAnd one that doesn’t read:\n\n```wikistow-query\nfrom: Recipes\nwhere: servings\n```\n',
  );
  await waitForSave(page);
  await showIn(page, 'Visual');
  const visual = page.locator('#page-visual');
  await expect(visual.locator('.query-result tr')).toHaveCount(3);
  await page.setViewportSize({ width: 1280, height: 1100 });
  await shoot('visual', visual);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  const body = page.locator('.page-body').first();
  await expect(body.locator('.query-table tr')).toHaveCount(3);
  await shoot('reader', page);
  await shoot('reader-phone', page, true);

  await openLinkDialog(page, 'Tried recipes');
  let dialog = page.getByRole('dialog', { name: 'Share “Tried recipes” with a public link?' });
  await expect(dialog.getByText('This page lists other pages.')).toBeVisible();
  await shoot('dialog', page);
  await dialog.getByRole('button', { name: 'Turn on public link' }).click();
  dialog = page.getByRole('dialog', { name: 'Public link for “Tried recipes”' });
  await expect(dialog.getByLabel('Public link')).toHaveValue(/\/p\/[\w-]{22}$/);
  const url = await dialog.getByLabel('Public link').inputValue();
  const visitor = await freshPage();
  await visitor.setViewportSize({ width: 1280, height: 800 });
  await visitor.goto(url);
  await expect(visitor.getByRole('table')).toBeVisible();
  await visitor.screenshot({ path: 'screenshots/query-public-page.png', fullPage: true });
});

test('capture math: inline and block, in the reader, the visual editor, its TeX open, and the public page', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const shoot = bothPalettes(page, 'math-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newPage(page, 'Formulas');
  await fillSource(
    page,
    [
      'Prices like $5 and $10 stay as written.',
      'A body’s kinetic energy is $E_k = \\tfrac{1}{2} m v^2$, and a wave’s speed is $v = f\\lambda$.',
      '$$\n\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$',
      'The roots of $ax^2 + bx + c = 0$ are',
      '$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$',
      '$$\n\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}^{-1} = \\frac{1}{ad - bc} \\begin{pmatrix} d & -b \\\\ -c & a \\end{pmatrix}\n$$',
      '$$\n\\begin{aligned} f(x) &= (x + 1)^2 \\\\ &= x^2 + 2x + 1 \\end{aligned}\n$$',
      'TeX that doesn’t read stays as written: $\\frac{1}{$.',
      '',
    ].join('\n\n'),
  );
  await waitForSave(page);
  await showIn(page, 'Visual');
  const visual = page.locator('#page-visual');
  await expect(visual.locator('math')).toHaveCount(7);
  await page.setViewportSize({ width: 1280, height: 1100 });
  await shoot('visual', visual);
  await visual.locator('.math-inline').first().click();
  await expect(visual.getByRole('textbox', { name: 'Math, as TeX' })).toBeFocused();
  await shoot('visual-inline-open', visual);
  await page.keyboard.press('Escape');
  await visual.locator('.math-display').first().click();
  await expect(visual.getByRole('textbox', { name: 'Math block, as TeX' })).toBeFocused();
  await shoot('visual-block-open', visual);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  await expect(page.locator('.page-body').first().locator('math')).toHaveCount(7);
  await shoot('reader', page);
  await shoot('reader-phone', page, true);

  await openLinkDialog(page, 'Formulas');
  const dialog = page.getByRole('dialog', { name: 'Share “Formulas” with a public link?' });
  await dialog.getByRole('button', { name: 'Turn on public link' }).click();
  const link = page
    .getByRole('dialog', { name: 'Public link for “Formulas”' })
    .getByLabel('Public link');
  await expect(link).toHaveValue(/\/p\/[\w-]{22}$/);
  const url = await link.inputValue();
  const visitor = await freshPage();
  await visitor.setViewportSize({ width: 1280, height: 800 });
  // A visitor sees "being updated" until the copy goes up.
  await expect(async () => {
    await visitor.goto(url);
    await expect(visitor.locator('math')).toHaveCount(7, { timeout: 2_000 });
  }).toPass();
  await visitor.screenshot({ path: 'screenshots/math-public-page.png', fullPage: true });
});

/**
 * Each link's text in a colour is underlined in that colour (#455), as the
 * visual editor, which writes the colour outside the link, shows it: the
 * text's own underline or the link's, whichever is nearer the text.
 */
async function linksUnderlinedInTheirColour(body: Locator) {
  for (const word of ['the drainage table', 'the trial', 'soil']) {
    const colored = body.locator('span[data-color]', { hasText: word });
    const underline = await colored.evaluate((span) => {
      // The text's own element, or the link inside it in the visual editor.
      const text = span.querySelector('a') ?? span;
      const line = (el: Element) => getComputedStyle(el).textDecorationLine;
      const drawn = line(text) === 'underline' ? text : text.closest('a');
      return {
        color: getComputedStyle(span).color,
        underline:
          drawn && line(drawn) === 'underline' && getComputedStyle(drawn).textDecorationColor,
      };
    });
    expect(underline.underline, word).toBe(underline.color);
  }
}

test('capture highlights and colours: in the reader, the visual editor, its colour menu, the source and the public page', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(240_000);
  const shoot = bothPalettes(page, 'highlights-');
  await memberThroughSetup(page, await adminTab(freshPage, admin.email));
  await newPage(page, 'Reading notes');
  await fillSource(
    page,
    [
      '## Chapter 3',
      'The ==main argument== is that soil holds water best with ==**plenty of organic matter**==, not sand.',
      '- <span data-color="red">Disagree:</span> the drainage figures look low.',
      '- <span data-color="green">Agree:</span> <mark data-color="green">mulch twice a year</mark>.',
      '- <span data-color="blue">Look up</span> the <mark data-color="purple">1998 trial</mark> it cites.',
      'Every colour: <mark data-color="red">red</mark> <mark data-color="orange">orange</mark> <mark data-color="yellow">yellow</mark> <mark data-color="green">green</mark> <mark data-color="blue">blue</mark> <mark data-color="purple">purple</mark>, and text in <span data-color="red">red</span> <span data-color="orange">orange</span> <span data-color="yellow">yellow</span> <span data-color="green">green</span> <span data-color="blue">blue</span> <span data-color="purple">purple</span>.',
      'Links take the colour too: <span data-color="red">[the drainage table](https://example.com)</span>, [<span data-color="purple">the trial</span>](https://example.com) and [the <span data-color="green">soil</span> survey](https://example.com).',
      'A comparison like a == b stays as written.',
      '',
    ].join('\n\n'),
  );
  await waitForSave(page);
  // From the page's top.
  await page.keyboard.press('Control+Home');
  await shoot('source', page.locator('.cm-editor').first());
  await showIn(page, 'Visual');
  const visual = page.locator('#page-visual');
  await expect(visual.locator('mark')).toHaveCount(10);
  await linksUnderlinedInTheirColour(visual);
  await shoot('visual', page);
  // The cursor in a highlight, and the colour menu open beside the Highlight button.
  await visual.getByText('plenty of organic matter').click();
  await page.getByRole('button', { name: 'Highlight and text colour' }).click();
  await expect(page.getByRole('group', { name: 'Text colour' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await shoot('visual-menu', page);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByText('Published v1')).toBeVisible();
  await expect(page.locator('.page-body').first().locator('mark')).toHaveCount(10);
  await linksUnderlinedInTheirColour(page.locator('.page-body').first());
  await shoot('reader', page);

  await openLinkDialog(page, 'Reading notes');
  const dialog = page.getByRole('dialog', { name: 'Share “Reading notes” with a public link?' });
  await dialog.getByRole('button', { name: 'Turn on public link' }).click();
  const link = page
    .getByRole('dialog', { name: 'Public link for “Reading notes”' })
    .getByLabel('Public link');
  await expect(link).toHaveValue(/\/p\/[\w-]{22}$/);
  const url = await link.inputValue();
  const visitor = await freshPage();
  await visitor.setViewportSize({ width: 1280, height: 800 });
  await expect(async () => {
    await visitor.goto(url);
    await expect(visitor.locator('mark')).toHaveCount(10, { timeout: 2_000 });
  }).toPass();
  await linksUnderlinedInTheirColour(visitor.locator('.page-body'));
  for (const scheme of ['light', 'dark'] as const) {
    await visitor.emulateMedia({ colorScheme: scheme });
    await visitor.screenshot({
      path: `screenshots/highlights-public-page-${scheme}.png`,
      fullPage: true,
    });
  }
});
