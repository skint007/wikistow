import { expect, pick, shot, test } from './fixtures';
import { newFolder, newPageIn } from './sharing';
import { fillSource, memberWithVault, newPage, waitForSave } from './vault';

// A page referred to with `@` in the assistant chat (#1982), which only the
// real app shows whole: the list comes from the assistant's own session on
// the real server, which holds one folder of the person's space, the badge
// draws under the app's Content Security Policy, and the ID that goes with
// the message opens the page through the assistant's own tool. Only the AI
// provider is faked.
test('a page chosen with @ goes to the assistant as that page, by its own access', async ({
  page,
  admin,
}) => {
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
  type Sent = { messages: { role: string; text?: string; results?: { output: string }[] }[] };
  const sent: Sent['messages'][] = [];
  await page.route('**/api/ai/stream', (route) => {
    const { messages } = route.request().postDataJSON() as Sent;
    sent.push(messages);
    // The model reads the page it was pointed at, by the ID in the message.
    const ref = /<ref>(.*?)<\/ref>/.exec(messages[0]?.text ?? '')?.[1] ?? '{}';
    const { pageId } = JSON.parse(ref) as { pageId?: string };
    const events =
      messages.at(-1)?.role === 'user'
        ? [
            { type: 'tool-call', call: { id: 'call-1', name: 'read_page', input: { pageId } } },
            { type: 'finish', reason: 'tool-calls' },
          ]
        : [
            { type: 'text', text: 'It simmers for an hour.' },
            { type: 'finish', reason: 'stop' },
          ];
    return route.fulfill({
      contentType: 'application/x-ndjson',
      body: events.map((event) => `${JSON.stringify(event)}\n`).join(''),
    });
  });
  await memberWithVault(page, admin);
  await newPage(page, 'Soup secrets');
  await newFolder(page, 'Recipes');
  await newPageIn(page, 'Recipes', 'Onion soup');
  await fillSource(page, 'Simmer the onions for an hour.');
  await waitForSave(page);

  await page.getByRole('button', { name: 'Assistant', exact: true }).click();
  const chat = page.getByRole('complementary', { name: 'Assistant' });
  await chat.getByRole('button', { name: 'Add an assistant' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name the agent').fill('Helper');
  await dialog.getByRole('button', { name: 'Add a folder' }).click();
  await pick(dialog.getByLabel('Folder'), 'Personal › Recipes — not shared yet');
  await pick(dialog.getByLabel('Access'), 'Editor');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog.getByRole('button', { name: 'Add assistant' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();

  const box = chat.getByLabel('Message');
  await box.click();
  await page.keyboard.type('How long does @');
  const list = page.getByRole('listbox', { name: 'Pages and folders' });
  // Only its folder and what is in it, though the person can read more.
  await expect(list.getByRole('option')).toHaveText([/Recipes/, /Onion soup/]);
  await shot(page, 'list');
  await page.keyboard.type('soup');
  await expect(list.getByRole('option')).toHaveText([/Onion soup/]);
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await page.keyboard.type('take?');
  const badge = box.getByRole('img', { name: 'Personal / Recipes / Onion soup' });
  // The pointer may rest where the badge came: a hint shows as it comes onto one.
  await page.mouse.move(0, 0);
  await badge.hover();
  const hint = page.locator('[data-slot="tooltip-content"]');
  await expect(hint).toHaveText('Personal / Recipes / Onion soup');
  await shot(page, 'badge');
  await page.keyboard.press('Enter');

  await expect(chat.getByText('It simmers for an hour.')).toBeVisible();
  // What went names the page as the assistant may: its folder, not the space above it.
  const ref = /<ref>(.*?)<\/ref>/.exec(sent[0]?.[0]?.text ?? '')?.[1] ?? '{}';
  expect(JSON.parse(ref)).toMatchObject({ kind: 'page', name: 'Onion soup', path: ['Recipes'] });
  // Its own tool opened that page from it.
  expect(sent[1]?.at(-1)?.results?.[0]?.output).toContain('Simmer the onions');
  // From another page, the badge in the message sent opens it.
  await page.getByRole('treeitem', { name: 'Soup secrets' }).click();
  await expect(page.locator('#page-title')).toHaveValue('Soup secrets');
  await chat.getByRole('link', { name: 'Onion soup' }).first().click();
  await expect(page.locator('#page-title')).toHaveValue('Onion soup');
  await shot(page, 'sent');
});
