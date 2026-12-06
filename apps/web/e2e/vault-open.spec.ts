import type { Request } from '@playwright/test';
import { commentRoutes, structureRoutes } from '@wikistow/contracts';
import { expect, test } from './fixtures';
import { memberWithVault, watchKeeping } from './vault';

// The streams of changes stay open, and open again after a gap.
const STREAMS: readonly string[] = [
  structureRoutes.treeChanges.path,
  commentRoutes.commentChanges.path,
];

// What opening a vault asks for, each once, whoever needs it (#943).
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
  await watchKeeping(page);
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
  // Each answered, so what waits on it has asked too.
  await expect
    .poll(() => ASKED_FOR.filter((wanted) => !answered.some((path) => wanted.test(path))))
    .toEqual([]);
  // The keeper asks for the shares shared with the person while it holds
  // the kept store's lock, and reads the rest of what it keeps after: it is
  // done once it lets go.
  await expect(page.locator('html')).toHaveAttribute('data-keeping', 'done');
  // The session reads the installation's restore marker afresh as it
  // opens, and the app then reads its facts to show.
  const again = asked.filter(
    (path, at) => asked.indexOf(path) !== at && path !== '/api/installation',
  );
  expect(again, `asked for: ${asked.join(', ')}`).toEqual([]);
});
