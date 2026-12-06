import { commentRoutes, structureRoutes } from '@wikistow/contracts';
import { expect, test } from './fixtures';
import { memberWithVault } from './vault';

// The streams of changes stay open, and open again after a gap.
const STREAMS: readonly string[] = [
  structureRoutes.treeChanges.path,
  commentRoutes.commentChanges.path,
];

// What opening a vault asks for, the last of it from the pages kept for
// offline: each once, whoever needs it (#943).
const ASKED_FOR = [
  /^\/api\/spaces$/,
  /^\/api\/me\/space-order$/,
  /^\/api\/spaces\/[^/]+\/tree\?order=1$/,
  /^\/api\/spaces\/[^/]+\/owners$/,
  /^\/api\/spaces\/[^/]+\/owner-statements$/,
  /^\/api\/spaces\/[^/]+\/my-envelopes$/,
  /^\/api\/spaces\/[^/]+\/shares$/,
  /^\/api\/shared-with-me$/,
  /^\/api\/me\/waiting$/,
];

// The whole app as it loads, against the real server, unlocked from what
// the browser tab keeps: only here does every part that reads as a vault
// opens run together.
test('opening a vault asks the server for each thing once', async ({ page, admin }) => {
  await memberWithVault(page, admin);
  // Away from the app, so nothing the page before asked for is counted.
  await page.goto('about:blank');
  const asked: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() !== 'GET' || !url.pathname.startsWith('/api/')) return;
    if (STREAMS.includes(url.pathname)) return;
    asked.push(`${url.pathname}${url.search}`);
  });
  await page.goto('/');
  await expect(page.getByRole('tree', { name: 'Pages in Personal' })).toBeVisible();
  await expect
    .poll(() => ASKED_FOR.filter((wanted) => !asked.some((path) => wanted.test(path))))
    .toEqual([]);
  const again = asked.filter((path, at) => asked.indexOf(path) !== at);
  expect(again, `asked for: ${asked.join(', ')}`).toEqual([]);
});
