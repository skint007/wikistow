// Settings' Catalog section (#794): the public plugin catalog's plugins as
// a grid of small cards, and the dialog that describes one. The server
// here follows no catalog, so the two listings the section reads are
// answered by the test, with a hundred and twenty plugins: everything else,
// installing included, is the real app against the real server.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { adminTab, memberWithVault } from './vault';

// Pictures for a pull request, only when asked for (`E2E_SHOTS=<directory>`).
const shot = async (page: Page, name: string) => {
  const dir = process.env['E2E_SHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
};

const DAY = 24 * 60 * 60_000;
const hashOf = (n: number) => n.toString(16).padStart(64, '0');

const NAMED = [
  ['whiteboard', 'Whiteboard', 'app', 'An endless canvas for cards, arrows and pages.'],
  ['sketchpad', 'Sketchpad', 'app', 'Hand-drawn diagrams inside a page.'],
  [
    'vault-tables',
    'Vault tables',
    'app',
    'Draws query blocks as live tables of the pages they list.',
  ],
  [
    'daily-page',
    'Daily page',
    'script',
    'Opens today’s page from a template, making it if it isn’t there.',
  ],
  ['folder-sync', 'Folder sync', 'app', 'Keeps a folder on this computer in step with a space.'],
  [
    'kanban-boards',
    'Kanban boards',
    'app',
    'Boards kept as plain Markdown lists. Drag cards between columns, and each card can be a page.',
  ],
  ['paper', 'Paper', 'theme', 'A quiet, warm theme with a serif for reading.'],
  [
    'note-refactor',
    'Note refactor',
    'script',
    'Splits the selection into a page of its own, and merges the pages the selection links to into this one.',
  ],
] as const;
const AUTHORS = [
  { login: 'sunniva', name: 'Sunniva Berg' },
  { login: 'hollis', name: 'Hollis Aren' },
  { login: 'junovale', name: 'Juno Vale' },
] as const;
const KINDS = ['theme', 'script', 'app'] as const;

/** 120 catalog plugins, each received a day before the last, and one this server's own. */
function library(now: number) {
  const plugins = Array.from({ length: 120 }, (_, n) => {
    const [id, name, kind, description] = NAMED[n] ?? [
      `plugin-${n}`,
      `Plugin ${n}`,
      KINDS[Math.floor(n / 3) % 3]!,
      `What plugin ${n} does, in a sentence or two, so the card has something to show.`,
    ];
    const author = AUTHORS[n % 3]!;
    const versions = id === 'kanban-boards' ? 3 : 1;
    return {
      author,
      plugin: {
        id,
        owner: { name: author.name },
        mine: false,
        versions: Array.from({ length: versions }, (_, older) => ({
          hash: hashOf(n * 10 + older + 1),
          manifest: {
            id,
            name,
            version: `0.${versions - older + 3}.0`,
            api: 1,
            description,
            ...(kind === 'app' && { ui: 'ui.js' }),
            ...(kind === 'script' && { script: 'script.js' }),
            styles: [],
            themes: [],
            access: kind === 'theme' ? 'none' : 'write',
            blocks: [],
            ...(id === 'folder-sync' && {
              platforms: { desktop: 'full', browser: 'none', phone: 'none' },
            }),
            ...(n % 5 === 1 && { platforms: { desktop: 'full', browser: 'full', phone: 'full' } }),
          },
          files: id === 'kanban-boards' ? ['README.md', 'ui.js', 'wikistow-plugin.json'] : [],
          size: 38_000 + n * 500,
          uploadedAt: new Date(now - (n + 1 + older * 40) * DAY).toISOString(),
        })),
      },
    };
  });
  const own = {
    id: 'our-own',
    owner: { name: 'Someone here' },
    mine: false,
    versions: [
      {
        hash: hashOf(9999),
        manifest: {
          id: 'our-own',
          name: 'Our own plugin',
          version: '1.0.0',
          api: 1,
          styles: [],
          themes: [],
          access: 'none',
          blocks: [],
        },
        files: [],
        size: 1000,
        uploadedAt: new Date(now).toISOString(),
      },
    ],
  };
  return {
    // Oldest first, so the grid's order is its own doing.
    plugins: [...plugins.map(({ plugin }) => plugin).reverse(), own],
    catalog: {
      following: true,
      fetchedAt: new Date(now).toISOString(),
      plugins: plugins.map(({ plugin, author }) => ({
        id: plugin.id,
        author,
        repo: `${author.login}/${plugin.id}`,
        versions: plugin.versions.map(({ hash }) => ({ hash, signedBy: author })),
      })),
      pulled: [],
      conflicts: [],
    },
  };
}

/** Answer the library's listing and its catalog details with `library`'s. */
async function withCatalog(page: Page) {
  const { plugins, catalog } = library(Date.now());
  await page.route('**/api/plugins/catalog', (route) => route.fulfill({ json: catalog }));
  await page.route(/\/api\/plugins(\?.*)?$/, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { plugins } }) : route.fallback(),
  );
  await page.route('**/api/plugins/kanban-boards/versions/*/readme', (route) =>
    route.fulfill({
      json: {
        readme:
          '# Kanban boards\n\nA board is a page with one list per column.\n\n- Drag a card to move it.\n- Press **Enter** on a card to open it as a page.',
        cut: false,
      },
    }),
  );
}

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
const grid = (page: Page) => page.getByRole('list', { name: 'Catalog plugins' });
const cards = (page: Page) => grid(page).getByRole('listitem');
const card = (page: Page, name: string | RegExp) =>
  grid(page).getByRole('button', { name, exact: true });
const showing = (page: Page) => page.getByRole('status').filter({ hasText: 'Showing' });
const kind = (page: Page, name: RegExp) =>
  page.getByRole('group', { name: 'Kind' }).getByRole('button', { name });

test('the catalog is a grid of small cards, and a card opens its plugin in a dialog', async ({
  page,
  freshPage,
  admin,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await withCatalog(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const nav = sidebar(page);

  await test.step('Catalog has a page of its own, with only the catalog’s plugins', async () => {
    await nav.getByRole('link', { name: /^Catalog/ }).click();
    await expect(page).toHaveURL(/\/settings\/catalog$/);
    await expect(page.getByRole('region', { name: 'Catalog' })).toBeVisible();
    await expect(nav.locator('[aria-current="page"]')).toHaveText(/^Catalog, 120$/);
    await expect(cards(page)).toHaveCount(120);
    await expect(showing(page)).toHaveText('Showing 120 plugins');
    await expect(page.getByText('Our own plugin')).toHaveCount(0);
    // Recently updated first.
    await expect(cards(page).first()).toContainText('Whiteboard');
    await expect(cards(page).first()).toContainText('Updated yesterday');
    // More than one column at this width.
    const [first, second] = [
      await cards(page).nth(0).boundingBox(),
      await cards(page).nth(1).boundingBox(),
    ];
    expect(second!.x).toBeGreaterThan(first!.x);
    expect(second!.y).toBe(first!.y);
    await shot(page, 'catalog');
  });

  await test.step('a card is named by its plugin and described by the rest', async () => {
    const kanban = card(page, 'Kanban boards');
    await expect(kanban).toHaveAccessibleDescription(
      /^By Juno Vale Updated 6 days ago Boards kept as plain Markdown lists\. .* App$/,
    );
    await expect(card(page, 'Folder sync')).toContainText('App · Desktop app only');
  });

  await test.step('searching, a kind, the device switch and the sort narrow and order it', async () => {
    await page.getByRole('searchbox', { name: 'Search the catalog' }).fill('hollis');
    await expect(showing(page)).toHaveText('Showing 40 plugins');
    await expect(cards(page)).toHaveCount(40);
    await expect(kind(page, /^Themes/)).toHaveText('Themes, 13');
    await kind(page, /^Themes/).click();
    await expect(kind(page, /^Themes/)).toHaveAttribute('aria-pressed', 'true');
    await expect(showing(page)).toHaveText('Showing 13 plugins');
    await page.getByRole('switch', { name: 'Works on this browser' }).click();
    // Only those that say so: every fifth of them all.
    await expect(showing(page)).toHaveText('Showing 2 plugins');
    await page.getByRole('switch', { name: 'Works on this browser' }).click();
    await kind(page, /^All/).click();
    await page.getByRole('searchbox', { name: 'Search the catalog' }).fill('');
    await page.getByRole('button', { name: 'Sort: Recently updated' }).click();
    await page.getByRole('menuitemradio', { name: 'Name' }).click();
    await expect(page.getByRole('button', { name: 'Sort: Name' })).toBeVisible();
    await expect(cards(page).first()).toContainText('Daily page');
    await expect(showing(page)).toHaveText('Showing 120 plugins');
    await page.getByRole('searchbox', { name: 'Search the catalog' }).fill('boards columns');
    await expect(cards(page)).toHaveCount(1);
  });

  const dialog = page.getByRole('dialog', { name: 'Kanban boards' });
  await test.step('a card opens the dialog, by the keyboard too', async () => {
    await card(page, 'Kanban boards').focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription(
      'By Juno Vale · Updated 6 days ago · Version 0.6.0',
    );
    await expect(dialog.getByRole('heading', { name: 'Read me' })).toBeVisible();
    await expect(dialog.getByText('A board is a page with one list per column.')).toBeVisible();
    // Kind shows its badge and From the author's login, and no more.
    await expect(dialog.getByText('@junovale', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/WikiStow’s own trust/)).toHaveCount(0);
    await expect(dialog.getByText(/public plugin catalog/)).toHaveCount(0);
    await shot(page, 'plugin-dialog');
  });

  await test.step('the info buttons show the longer text, and hide it again', async () => {
    const aboutKind = dialog.getByRole('button', { name: 'About this kind' });
    await expect(aboutKind).toHaveAttribute('aria-expanded', 'false');
    await aboutKind.click();
    await expect(aboutKind).toHaveAttribute('aria-expanded', 'true');
    await expect(
      dialog.getByText(/Its code runs inside WikiStow with WikiStow’s own trust/),
    ).toBeVisible();
    // The keyboard goes from Kind's button to From's.
    const aboutFrom = dialog.getByRole('button', { name: 'About where it’s from' });
    await aboutFrom.focus();
    await page.keyboard.press('Space');
    await expect(aboutFrom).toHaveAttribute('aria-expanded', 'true');
    await expect(
      dialog.getByText(
        /Juno Vale \(@junovale\) signed this version, and this server checked its files/,
      ),
    ).toBeVisible();
    await expect(
      dialog.getByRole('link', { name: 'Its source, junovale/kanban-boards' }),
    ).toBeVisible();
    await shot(page, 'plugin-dialog-info');
    await page.keyboard.press('Enter');
    await expect(aboutFrom).toHaveAttribute('aria-expanded', 'false');
    await expect(dialog.getByText(/signed this version/)).toHaveCount(0);
    await aboutKind.click();
    await expect(dialog.getByText(/WikiStow’s own trust/)).toHaveCount(0);
    await dialog.getByText('3 versions').click();
    await expect(
      dialog.getByRole('list', { name: 'Kanban boards versions' }).getByRole('listitem'),
    ).toHaveCount(3);
    // Escape closes it, and the card has the focus again.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card(page, 'Kanban boards')).toBeFocused();
  });

  await test.step('installing asks first, with the full trust text, then the card says Installed', async () => {
    await page.getByRole('searchbox', { name: 'Search the catalog' }).fill('paper');
    await card(page, 'Paper').click();
    const paper = page.getByRole('dialog', { name: 'Paper', exact: true });
    await paper.getByRole('button', { name: 'Install…' }).click();
    const approval = page.getByRole('dialog', { name: 'Install Paper 0.4.0?' });
    await expect(approval).toContainText('It changes how WikiStow looks');
    await expect(approval).toContainText('signed this version, and this server checked its files');
    await approval.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(approval).toHaveCount(0);
    await expect(paper.getByText('Installed', { exact: true })).toBeVisible();
    await expect(paper.getByRole('link', { name: 'Manage' })).toBeFocused();
    await paper.getByRole('link', { name: 'Manage' }).click();
    // Its own pane under Installed (#793), which says where it is from.
    await expect(nav.locator('[aria-current="page"]')).toContainText('Installed');
    await expect(page).toHaveURL(/\/settings\/installed\/[a-z0-9-]+$/);
    await expect(page.getByRole('heading', { name: 'Paper', level: 2 })).toBeFocused();
    // Back in the catalog, the search is as it was, and the card says Installed.
    await nav.getByRole('link', { name: /^Catalog/ }).click();
    await expect(page.getByRole('searchbox', { name: 'Search the catalog' })).toHaveValue('paper');
    await expect(card(page, /^Paper ?, Installed$/)).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search the catalog' }).fill('');
  });

  await test.step('in a dark palette', async () => {
    await nav.getByRole('link', { name: 'Appearance' }).click();
    await page.getByRole('button', { name: 'Midnight slate' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'slate');
    await nav.getByRole('link', { name: /^Catalog/ }).click();
    await expect(cards(page)).toHaveCount(120);
    await shot(page, 'catalog-dark');
    await card(page, 'Kanban boards').click();
    await dialog.getByRole('button', { name: 'About this kind' }).click();
    await shot(page, 'plugin-dialog-dark');
    await page.keyboard.press('Escape');
  });
});

test('on a phone the catalog is one column, and the dialog fits', async ({
  page,
  freshPage,
  admin,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await memberWithVault(page, await adminTab(freshPage, admin.email));
  await withCatalog(page);
  await page.goto('/settings/catalog');
  await expect(cards(page)).toHaveCount(120);
  await expect(page.getByRole('switch', { name: 'Works on this phone' })).toBeVisible();
  const boxes = await Promise.all([0, 1, 2].map((n) => cards(page).nth(n).boundingBox()));
  expect(new Set(boxes.map((box) => box!.x)).size).toBe(1);
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y);
  // Nothing wider than the window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, 'catalog-phone');

  await card(page, 'Kanban boards').click();
  const dialog = page.getByRole('dialog', { name: 'Kanban boards' });
  await expect(dialog.getByText('A board is a page with one list per column.')).toBeVisible();
  await dialog.getByRole('button', { name: 'About where it’s from' }).click();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  await shot(page, 'plugin-dialog-phone');
});
