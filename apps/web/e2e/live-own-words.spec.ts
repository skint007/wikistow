// The connection drops in mid-sentence, then the vault locks (#1988): the
// live session took words no draft holds, and the device sends the whole
// text. Runs in the `live` project, whose server answers over HTTP/2, which
// browsers need to join; only the real server can take a message whose
// answer is then lost, and keep the session for the page opened after.
import { expect, test } from './fixtures';
import {
  expectSource,
  memberWithVault,
  newPage,
  PASSPHRASE,
  saveStatus,
  waitForSave,
} from './vault';

/** What a request to the session says of its messages in the clear. */
type Sent = { messages: { message: { kind: string } }[] };

test('words typed as the connection drops are the person’s own after a lock, never theirs to review', async ({
  page,
  admin,
}) => {
  test.setTimeout(120_000);
  await memberWithVault(page, admin);
  const type = async (text: string) => {
    const source = page.locator('#page-source');
    await source.focus();
    await source.press('ControlOrMeta+End');
    await page.keyboard.type(text, { delay: 15 });
  };
  const lock = async () => {
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Lock vault' }).click();
    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  };
  const unlock = async () => {
    await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
  };
  // The unlock screen's code, loaded while online: nothing serves it offline here.
  await lock();
  await unlock();
  const joined = page.waitForRequest(/\/api\/live\/[^/]+\/stream/);
  await newPage(page, 'Notes');
  await joined;
  await type('One.');
  await waitForSave(page);

  // The server takes the next message, and its answer never comes.
  const messages = /\/api\/live\/[^/]+\/messages/;
  const taken = Promise.withResolvers<void>();
  await page.route(messages, async (route) => {
    const { messages: sent } = route.request().postDataJSON() as Sent;
    const answer = await route.fetch().catch(() => null);
    // Words, not where the cursor is.
    if (answer?.ok() && sent.some(({ message }) => message.kind === 'update')) taken.resolve();
    await route.abort('internetdisconnected').catch(() => {});
  });
  // At once, as a phone's keyboard puts in a word: typed by letter, the first
  // message holds only the space before it.
  await page.keyboard.insertText(' Mid');
  await taken.promise;
  await page.context().setOffline(true);
  await page.unroute(messages);
  await type(' sentence.');
  await lock();
  // Until the page is back in the session and the text sent is folded into it,
  // it shows that text whatever the fold then makes of it.
  const folded = page.waitForRequest((request) => {
    if (!messages.test(request.url())) return false;
    const { messages: sent } = request.postDataJSON() as Sent;
    return sent.some(({ message }) => message.kind === 'saved');
  });
  await page.context().setOffline(false);
  await unlock();
  await folded;

  await expect(page.getByRole('button', { name: /^(Merge…|Review)$/ })).toHaveCount(0);
  await expectSource(page, 'One. Mid sentence.');
  await expect(page.getByRole('treeitem', { name: 'Notes' })).not.toContainText(
    'Saved on this device',
    { timeout: 30_000 },
  );
  await type(' Two.');
  await expect(saveStatus(page)).toHaveText('All changes saved', { timeout: 40_000 });
  await expectSource(page, 'One. Mid sentence. Two.');
  await expect(page.getByRole('button', { name: /^(Merge…|Review)$/ })).toHaveCount(0);
});
