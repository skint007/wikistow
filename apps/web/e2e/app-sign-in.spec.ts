import { createHash } from 'node:crypto';
import { desktopRoutes } from '@wikistow/contracts';
import { expect, PASSWORD, test } from './fixtures';
import { memberWithVault } from './vault';

// End to end for what only a browser has: its one session, which an app's
// sign-in page opens with, ended and replaced without losing the app's link.
test('an app signs in as someone else than the browser is signed in as (#1866)', async ({
  page,
  admin,
  freshPage,
}) => {
  const first = await memberWithVault(page, admin);
  const second = await memberWithVault(await freshPage(), admin);
  const verifier = 'a verifier only the app knows, of 43 letters';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  await page.goto(`/desktop-sign-in?challenge=${challenge}`);
  await expect(page.getByText(first.email)).toBeVisible();

  // Asked first: a no leaves the browser signed in.
  await page.getByRole('button', { name: 'Use another account' }).click();
  await page.getByRole('button', { name: 'Stay signed in' }).click();
  await page.reload();
  await expect(page.getByText(first.email)).toBeVisible();

  await page.getByRole('button', { name: 'Use another account' }).click();
  await page.getByRole('button', { name: 'Sign out and go on' }).click();
  await page.getByLabel('Email').fill(second.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  // Back on the app's own sign-in, as the other account.
  await expect(page.getByText(second.email)).toBeVisible();
  const approved = page.waitForResponse((answer) =>
    answer.url().endsWith(desktopRoutes.approveHandoff.path),
  );
  await page.getByRole('button', { name: 'Sign in to the desktop app' }).click();
  expect((await approved).ok()).toBe(true);
});
