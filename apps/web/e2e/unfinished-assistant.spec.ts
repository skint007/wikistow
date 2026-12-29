import { expect, test } from './fixtures';
import { memberWithVault, PASSPHRASE } from './vault';

// A chat assistant left half made as its tab closes (#1419), which only a
// real browser shows: the note this browser keeps, the Web Lock the tab
// adding it holds and the browser lets go of, and the record on the server.
// Another tab that unlocks meanwhile leaves it alone; the next unlock after
// takes it back and says so, and its name is free.
test('an assistant whose tab closed while adding it is removed at the next unlock', async ({
  page,
  admin,
}) => {
  await page.context().route('**/api/ai', (route) =>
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
  await memberWithVault(page, admin);
  // The server approves it, and the tab never hears.
  let approved = () => {};
  const made = new Promise<void>((resolve) => (approved = resolve));
  await page.route('**/api/agents/enrollments/*/approve', async (route) => {
    await route.fetch();
    approved();
  });
  await page.goto('/agents');
  const add = async (on: typeof page) => {
    await on.getByRole('button', { name: 'Add a chat assistant' }).click();
    const dialog = on.getByRole('dialog');
    await dialog.getByLabel('Name the agent').fill('Helper');
    await dialog.getByRole('button', { name: 'Add assistant' }).click();
    return dialog;
  };
  await add(page);
  await made;

  // Another tab of this browser unlocks while the first is still adding it.
  const other = await page.context().newPage();
  const worked = other.waitForResponse('**/api/me/agents/*/missing');
  await other.goto('/agents');
  await other.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await other.getByRole('button', { name: 'Unlock' }).click();
  // Its unlock's work on the agents is past taking any back.
  await worked;
  const helper = other.getByRole('list', { name: 'Your agents' }).getByRole('listitem');
  await expect(helper).toContainText('Helper');
  await expect(helper).not.toContainText('Revoked');

  await page.close();
  await other.reload();
  const removed = other.getByText('“Helper” wasn’t finished being added, so it was removed.');
  await expect(removed).toBeVisible();
  await expect(helper).toContainText('Revoked');

  const dialog = await add(other);
  await expect(dialog.getByText('It’s ready to use in the page chat.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  // Added, and so there after the next unlock too.
  await other.reload();
  await expect(helper).toHaveCount(2);
  await expect(helper.first()).not.toContainText('Revoked');
  await expect(removed).toHaveCount(0);
});
