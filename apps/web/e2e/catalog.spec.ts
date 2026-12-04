// Settings' Catalog section (#794): installing a catalog plugin, the one
// journey that needs the real server and the real app. The server here
// follows no catalog, so the two listings the section reads are answered
// by the test; installing itself is the real app against the real server.
// The grid, its filters, the dialog and the approval dialog alone are
// `plugin-catalog.browser.test.tsx`'s.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { memberWithVault } from './vault';

const DAY = 24 * 60 * 60_000;
const hashOf = (n: number) => n.toString(16).padStart(64, '0');

const NAMED = [
  ['whiteboard', 'Whiteboard', 'app', 'An endless canvas for cards, arrows and pages.'],
  ['paper', 'Paper', 'theme', 'A quiet, warm theme with a serif for reading.'],
  ['daily-page', 'Daily page', 'script', 'Opens today’s page from a template.'],
] as const;
const AUTHOR = { login: 'junovale', name: 'Juno Vale' };

/** A few catalog plugins, each received a day before the last. */
function library(now: number) {
  const plugins = NAMED.map(([id, name, kind, description], n) => ({
    id,
    owner: { name: AUTHOR.name },
    mine: false,
    versions: [
      {
        hash: hashOf(n + 1),
        manifest: {
          id,
          name,
          version: '0.4.0',
          api: 1,
          description,
          ...(kind === 'app' && { ui: 'ui.js' }),
          ...(kind === 'script' && { script: 'script.js' }),
          styles: [],
          themes: [],
          access: kind === 'theme' ? 'none' : 'write',
          blocks: [],
        },
        files: [],
        size: 38_000,
        uploadedAt: new Date(now - (n + 1) * DAY).toISOString(),
      },
    ],
  }));
  return {
    plugins,
    catalog: {
      following: true,
      fetchedAt: new Date(now).toISOString(),
      plugins: plugins.map((plugin) => ({
        id: plugin.id,
        author: AUTHOR,
        repo: `${AUTHOR.login}/${plugin.id}`,
        versions: plugin.versions.map(({ hash }) => ({ hash, signedBy: AUTHOR })),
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
}

const grid = (page: Page) => page.getByRole('list', { name: 'Catalog plugins' });
const card = (page: Page, name: string | RegExp) =>
  grid(page).getByRole('button', { name, exact: true });

test('installing from the catalog asks first, then the plugin is under Installed', async ({
  page,
  admin,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await memberWithVault(page, admin);
  await withCatalog(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const nav = page.getByRole('navigation', { name: 'Settings' });
  await nav.getByRole('link', { name: /^Catalog/ }).click();
  await expect(page).toHaveURL(/\/settings\/catalog$/);
  await expect(grid(page).getByRole('listitem')).toHaveCount(NAMED.length);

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
  // Its own pane under Installed (#793).
  await expect(nav.locator('[aria-current="page"]')).toContainText('Installed');
  await expect(page).toHaveURL(/\/settings\/installed\/[a-z0-9-]+$/);
  await expect(page.getByRole('heading', { name: 'Paper', level: 2 })).toBeFocused();
  // Back in the catalog, the search is as it was, and the card says Installed.
  await nav.getByRole('link', { name: /^Catalog/ }).click();
  await expect(page.getByRole('searchbox', { name: 'Search the catalog' })).toHaveValue('paper');
  await expect(card(page, /^Paper ?, Installed$/)).toBeVisible();
});
