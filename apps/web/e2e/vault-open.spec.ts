import type { Request } from '@playwright/test';
import { commentRoutes, structureRoutes } from '@wikistow/contracts';
import { expect, test } from './fixtures';
import { memberWithVault, watchKeeping } from './vault';

// The streams of changes stay open, and open again after a gap.
const STREAMS: readonly string[] = [
  structureRoutes.treeChanges.path,
  commentRoutes.commentChanges.path,
];

// How often opening a vault, at home in the one space the person owns, may
// ask for each of these at most (#943), whatever the timing. The list and
// its order load as the space opens, and once more by the keeper, which
// lists them itself; the order is read once more to go home. The tree
// loads twice: for the sidebar, and by the keeper. The space's keys
// are read three times: to open its names, for the owner check and the
// member count, which share one read, and afresh by the owner work, which
// decides; that reads the shares afresh too.
const AT_MOST: readonly [RegExp, number][] = [
  [/^\/api\/spaces$/, 2],
  [/^\/api\/me\/space-order$/, 3],
  [/^\/api\/spaces\/[^/]+\/tree\?order=1&restored=1$/, 2],
  [/^\/api\/spaces\/[^/]+\/owners$/, 3],
  [/^\/api\/spaces\/[^/]+\/owner-statements$/, 3],
  [/^\/api\/spaces\/[^/]+\/my-envelopes$/, 3],
  [/^\/api\/spaces\/[^/]+\/shares$/, 2],
];

// The whole app as it loads, against the real server, unlocked from what
// the browser tab keeps: only here does every part that reads as a vault
// opens run together.
test('opening a vault asks for the space list, keys and tree no more than it needs', async ({
  page,
  admin,
}) => {
  await watchKeeping(page);
  await memberWithVault(page, admin);
  // The first opening pins the space's owners, for good, once the keeper has run.
  await expect(page.locator('html')).toHaveAttribute('data-keeping', 'done');
  // Away from the app, so nothing the page before asked for is counted.
  await page.goto('about:blank');
  const asked: string[] = [];
  const answered: string[] = [];
  const counted = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() !== 'GET' || !url.pathname.startsWith('/api/')) return null;
    return STREAMS.includes(url.pathname) ? null : `${url.pathname}${url.search}`;
  };
  page.on('request', (request) => {
    const path = counted(request);
    if (path) asked.push(path);
  });
  page.on('requestfinished', (request) => {
    const path = counted(request);
    if (path) answered.push(path);
  });
  await page.goto('/');
  await expect(page.getByRole('tree', { name: 'Pages in Personal' })).toBeVisible();
  const times = (list: readonly string[], wanted: RegExp) =>
    list.filter((path) => wanted.test(path)).length;
  // Done: each answered as often as this opening needs it, and the keeper let go.
  await expect
    .poll(() => AT_MOST.filter(([wanted, most]) => times(answered, wanted) < most).map(String))
    .toEqual([]);
  await expect(page.locator('html')).toHaveAttribute('data-keeping', 'done');
  const over = AT_MOST.filter(([wanted, most]) => times(asked, wanted) > most).map(
    ([wanted, most]) => `${String(wanted)}: ${times(asked, wanted)} > ${most}`,
  );
  expect(over).toEqual([]);
});

// Home goes by the space order's home space (#943). A proxy's error on that
// read says nothing of the server as a whole: the app doesn't go offline,
// and home still opens the space, on a device that kept nothing yet.
test('home opens the space when the space order meets a proxy error', async ({ page, admin }) => {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const statuses = document.querySelectorAll('[role="status"]');
      if ([...statuses].some((status) => status.textContent?.includes('Offline'))) {
        document.documentElement.dataset['wentOffline'] = 'yes';
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  let failed = 0;
  await page.route('**/api/me/space-order', async (route) => {
    if (route.request().method() !== 'GET' || failed > 0) return route.fallback();
    failed += 1;
    await route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' });
  });
  // Its first opening, which nothing was kept before, lands on the space.
  await memberWithVault(page, admin);
  expect(failed).toBe(1);
  await expect(page.getByRole('tree', { name: 'Pages in Personal' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-went-offline', 'yes');
});
