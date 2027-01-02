import { request, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { accountRoutes, adminRoutes } from '@wikistow/contracts';
import {
  AccountId,
  closeSession,
  createApiClient,
  inlineVaultCrypto,
  openSession,
  prepareVault,
  registerVault,
  spaceOperations,
  type Fetch,
} from '@wikistow/client';
import {
  expect,
  joinWith,
  linkFor,
  nameFor,
  PASSWORD,
  signIn,
  test,
  uniqueEmail,
  uniqueName,
} from './fixtures';

export const PASSPHRASE = 'a separate vault passphrase for tests';

/** Strings that must never reach the server in readable form. */
export const MARKERS = {
  title: 'Network notes PLAINTEXT-TITLE-e2e1',
  published: 'Router admin is on vlan 20. PLAINTEXT-PUBLISHED-e2e2',
  private: 'The wifi password is hunter2. PLAINTEXT-PRIVATE-e2e3',
  folder: 'Household PLAINTEXT-FOLDER-e2e4',
  attachment: 'router PLAINTEXT-FILENAME-e2e5.png',
} as const;

/** A 1×1 PNG, so attachments render as images. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Fill in a new passphrase, with the account password it's compared to. */
export async function choosePassphrase(page: Page, passphrase: string) {
  await page.getByLabel('Vault passphrase').fill(passphrase);
  await page.getByLabel('Repeat passphrase').fill(passphrase);
  await page.getByLabel('Account password').fill(PASSWORD);
}

/** Set up the vault from the setup page, confirming the recovery key; returns the key. */
export async function setUpVault(page: Page, passphrase = PASSPHRASE): Promise<string> {
  await expect(page.getByRole('heading', { name: 'Set up your vault' })).toBeVisible();
  await choosePassphrase(page, passphrase);
  await page.getByRole('button', { name: 'Create vault' }).click();
  return confirmRecoveryKey(page);
}

/** Once the vault is made, type back the groups of the recovery key it asks for; returns the key. */
export async function confirmRecoveryKey(page: Page): Promise<string> {
  const groups = await typeBackRecoveryKey(page, '');
  await page.getByRole('button', { name: 'I saved it' }).click();
  await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
  return groups.join('-');
}

/**
 * Type back the groups of the recovery key shown, as vault setup (`prefix`
 * '') and Replace my keys (`'rotation-'`) ask; returns the groups.
 */
export async function typeBackRecoveryKey(page: Page, prefix: '' | 'rotation-'): Promise<string[]> {
  const shown = page.getByTestId(`${prefix}recovery-key`);
  await expect(shown).toBeVisible({ timeout: 30_000 });
  const groups = (await shown.textContent())?.trim().split(/\s+/) ?? [];
  for (const field of await page.getByLabel(/^Group \d+$/).all()) {
    const index = Number((await field.getAttribute('id'))?.replace(`${prefix}group-`, ''));
    await field.fill(groups[index] ?? '');
  }
  return groups;
}

/** The passphrase `replaceKeys` chooses for the new vault. */
export const NEW_PASSPHRASE = 'a brand new vault passphrase for tests';

/**
 * Replace the keys of the person signed in on `page`, from Settings, keeping
 * no agents. `check` looks at the panel before anything is sent; with `wait`
 * (the default), this returns once the panel says the keys are replaced.
 */
export async function replaceKeys(
  page: Page,
  { check, wait = true }: { check?: () => Promise<void>; wait?: boolean } = {},
) {
  await page.goto('/settings/vault');
  await page.getByRole('button', { name: 'Start replace my keys' }).click();
  await check?.();
  await choosePassphrase(page, NEW_PASSPHRASE);
  await page.getByRole('button', { name: 'Make new keys' }).click();
  await typeBackRecoveryKey(page, 'rotation-');
  await page.getByRole('button', { name: 'Replace my keys', exact: true }).click();
  // Exactly: "once your keys are replaced" is in the panel before it lands.
  if (wait)
    await expect(page.getByText('Your keys are replaced.', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
}

/** The administrator, signed in in a browser of their own. */
export async function adminTab(freshPage: () => Promise<Page>, email: string) {
  const page = await freshPage();
  await signIn(page, email);
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
  return page;
}

/** An invited member, signed in and on the vault setup page, all through the app's screens. */
export async function invitedMember(page: Page, adminPage: Page, name?: string) {
  const email = uniqueEmail('writer');
  await adminPage.goto('/admin/invitations');
  await adminPage.getByLabel('Email (optional)').fill(email);
  await adminPage.getByRole('button', { name: 'Create invitation' }).click();
  await expect(adminPage.getByText(`Invitation sent to ${email}.`)).toBeVisible();
  await joinWith(page, await linkFor(email, /invited you/), email, name);
  return email;
}

/**
 * An invited member with a vault, on their first space, made through the
 * app's screens: invitation, sign-up, email, sign-in, vault setup and the
 * recovery key. One spec takes this journey; the rest use `memberWithVault`.
 */
export async function memberThroughSetup(page: Page, adminPage: Page, name?: string) {
  const email = await invitedMember(page, adminPage, name);
  const recoveryKey = await setUpVault(page);
  return { email, recoveryKey };
}

/**
 * An invited member with a vault, on their first space in `page`, made
 * without the setup screens: `admin` invites them, and they accept, confirm
 * their email, sign in and make their vault from Node, through the client
 * library the app uses, at the real key-derivation cost. The calls go
 * through `page`'s browser context, so it holds the session cookies after.
 *
 * `name` gets a tag of its own (`uniqueName`), so a retry, a repeat or
 * another spec on the same server never collides with it: find the person
 * by the `name` returned.
 */
export async function memberWithVault(page: Page, admin: { email: string }, name?: string) {
  const origin = appOrigin();
  const email = uniqueEmail('writer');
  const invitations = await request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: test.info().project.use.ignoreHTTPSErrors ?? false,
  });
  try {
    await signInFrom(invitations, admin.email);
    await apiOver(invitations).call(adminRoutes.createInvitation, {
      body: { email, role: 'user' },
    });
  } finally {
    await invitations.dispose();
  }
  const invite = new URL(await linkFor(email, /invited you/), origin);
  const token = new URLSearchParams(invite.hash.slice(1)).get('token') ?? '';

  const browser = page.context().request;
  const api = apiOver(browser);
  const named = name === undefined ? nameFor(email) : uniqueName(name);
  const { accountId } = await api.call(accountRoutes.createAccount, {
    body: { token, email, name: named, password: PASSWORD },
  });
  if (!accountId) throw new Error('An email-bound invitation returns the account');
  const confirmed = await browser.get(await linkFor(email, /confirm|verify/i));
  expect(new URL(confirmed.url()).pathname).toBe('/sign-in');
  await signInFrom(browser, email);

  // As the vault setup page does (vault/setup.tsx), with the recovery key
  // taken as confirmed.
  const prepared = await prepareVault({
    crypto: inlineVaultCrypto,
    accountId: AccountId.parse(accountId),
    passphrase: PASSPHRASE,
  });
  await registerVault(api, prepared);
  const ctx = await openSession(api, prepared.vault);
  try {
    await spaceOperations.createSpace(ctx, { name: 'Personal', emoji: '🏠' });
  } finally {
    closeSession(ctx);
  }
  await unlockInTab(page, accountId, prepared.vault.vaultKey);
  prepared.vault.vaultKey.fill(0);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pick a page' })).toBeVisible();
  return { email, name: named, recoveryKey: prepared.recoveryKey };
}

/** The address of the server the running test's project uses. */
function appOrigin(): string {
  const { baseURL } = test.info().project.use;
  if (!baseURL) throw new Error('The project has no baseURL');
  return new URL(baseURL).origin;
}

/**
 * The client library's API client over `context`'s requests, which keep its
 * cookies. Writes carry the app's Origin, as a browser's do.
 */
function apiOver(context: APIRequestContext) {
  const origin = appOrigin();
  const send: Fetch = async (url, init) => {
    const method = init.method ?? 'GET';
    const res = await context.fetch(new URL(url, origin).href, {
      method,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        ...(method === 'GET' || method === 'HEAD' ? {} : { origin }),
      },
      ...(typeof init.body === 'string' && { data: init.body }),
      maxRedirects: 0,
    });
    // A Response can't be made with a body for these.
    const empty = [101, 204, 205, 304].includes(res.status());
    return new Response(empty ? null : new Uint8Array(await res.body()), {
      status: res.status(),
      headers: res.headersArray().map(({ name, value }) => [name, value]),
    });
  };
  return createApiClient({ fetch: send });
}

/** Sign `email` in on `context` with the shared test password, as the sign-in page does. */
async function signInFrom(context: APIRequestContext, email: string) {
  const res = await context.post('/api/auth/sign-in/email', {
    data: { email, password: PASSWORD },
    headers: { origin: appOrigin() },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/**
 * Keep `vaultKey` in `page`'s tab as the app keeps an unlock across a
 * refresh (packages/ui/src/vault/tab-unlock.ts): sealed with AES-GCM, the
 * account as associated data, in sessionStorage, under a non-extractable
 * key in IndexedDB. The app's next load in this tab opens the vault with it,
 * as after a refresh, through its own unlock path. A new tab asks for the
 * passphrase, as always.
 */
async function unlockInTab(page: Page, accountId: string, vaultKey: Uint8Array) {
  // The app's origin, before the app itself loads.
  await page.goto('/api/health');
  await page.evaluate(
    async ({ accountId, vaultKey }) => {
      const base64url = (bytes: Uint8Array) =>
        btoa(String.fromCharCode(...bytes))
          .replaceAll('+', '-')
          .replaceAll('/', '_')
          .replace(/=+$/, '');
      const done = <T>(req: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const open = indexedDB.open('wikistow-vault', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      const db = await done(open);
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      try {
        await done(
          db
            .transaction('keys', 'readwrite')
            .objectStore('keys')
            .put(key, `tab-unlock ${accountId}`),
        );
      } finally {
        db.close();
      }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(accountId) },
        key,
        new Uint8Array(vaultKey),
      );
      sessionStorage.setItem(
        'wikistow.vault',
        JSON.stringify({
          accountId,
          iv: base64url(iv),
          sealed: base64url(new Uint8Array(sealed)),
        }),
      );
    },
    { accountId, vaultKey: [...vaultKey] },
  );
}

/** Lock the vault from a page; ends on the page that asks for the passphrase. */
export async function lockVault(page: Page) {
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Lock vault' }).click();
  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
}

/** Unlock the vault where the passphrase is asked for; ends in the app. */
export async function unlockVault(page: Page, passphrase = PASSPHRASE) {
  await page.getByLabel('Vault passphrase').fill(passphrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
}

/** Make a page from the sidebar; ends on its draft view. */
export async function newPage(page: Page, title: string) {
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByRole('dialog').getByLabel('Title').fill(title);
  await page.getByRole('button', { name: 'Create page' }).click();
  // The title, not just an editor: the page open before may still be showing.
  await expect(page.locator('#page-title')).toHaveValue(title);
  await expect(page.locator('#page-source')).toBeVisible();
  await newPageDialogClosed(page);
}

/**
 * Wait for the New page dialog to close. The new page opens behind it
 * while the space's tree loads again, and until it closes the page is
 * inert: text filled into its editor is dropped without an error (#984).
 */
export async function newPageDialogClosed(page: Page) {
  await expect(page.getByRole('dialog', { name: 'New page' })).toBeHidden();
}

/**
 * The text in the page's source editor, exactly, each line break as the
 * page writes it. The lines on screen don't show which break ends each, so
 * this asks CodeMirror's view for the text, through the content element as
 * `EditorView.findFromDOM` does.
 */
export const sourceOf = (page: Page) =>
  page.locator('#page-source').evaluate((editor) => {
    type Found = { cmTile?: { root?: { view?: { state: { sliceDoc(): string } } } } };
    const view = (editor as Found).cmTile?.root?.view;
    if (!view) throw new Error('No CodeMirror view found from #page-source');
    return view.state.sliceDoc();
  });

/**
 * The same person in a second browser, on `url`. Loading a page's address
 * asks for the passphrase first (a new tab keeps no unlock), then returns
 * there.
 */
export async function sameAccountElsewhere(
  freshPage: () => Promise<Page>,
  email: string,
  url: string,
) {
  const other = await freshPage();
  await signIn(other, email);
  await other.getByRole('heading', { name: 'Unlock your vault' }).waitFor();
  await other.goto(url);
  await other.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await other.getByRole('button', { name: 'Unlock' }).click();
  await other.waitForURL(url);
  return other;
}

/**
 * Type `text` over everything in the page's source editor. `fill` selects
 * the text in the DOM, then types; but CodeMirror redraws its own selection
 * a moment after it gains focus, which can collapse that selection first
 * and leave the old text after the new. Selecting through the editor
 * doesn't race it.
 *
 * A page with properties keeps them out of the source editor, in
 * **Properties**, so frontmatter typed there would be body text, and its
 * properties unchanged (#408): change them with `setProperty`.
 */
export async function fillSource(page: Page, text: string) {
  const source = page.locator('#page-source');
  // Properties draw with the source editor, so once it shows they would too.
  await source.waitFor();
  if (FRONTMATTER.test(text) && (await properties(page).count()) > 0) {
    throw new Error(
      'This page has Properties, so frontmatter typed here is body text: use setProperty',
    );
  }
  await source.focus();
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText(text);
}

/** Type `text` at the end of the page's source editor, letter by letter. */
export async function typeAtEnd(page: Page, text: string) {
  const source = page.locator('#page-source');
  await source.focus();
  await source.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 15 });
}

// A first line of `---` closed by a later `---` or `...` line, as the app splits it off.
const FRONTMATTER = /^---\r?\n(?:[^\n]*\n)*?(?:---|\.\.\.)\r?(?:\n|$)/;

const properties = (page: Page) => page.getByRole('region', { name: 'Properties' });

/**
 * Change a property of the draft in view to `value`, as typed in its field
 * in **Properties**, opening the box first if it's closed. `label` is the
 * row's, as the box shows the key (`Servings` for `servings`).
 */
export async function setProperty(page: Page, label: string, value: string) {
  const box = properties(page);
  const opener = box.getByRole('button', { name: /^Properties/ });
  if ((await opener.getAttribute('aria-expanded')) === 'false') await opener.click();
  await box.getByRole('button', { name: new RegExp(`^${label}: .*\\. Edit$`) }).click();
  const field = box.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press('Enter');
}

/** Wait for the source editor to hold `expected`, as `toHaveValue` waits for a field. */
export async function expectSource(
  page: Page,
  expected: string | RegExp,
  { timeout = 15_000 }: { timeout?: number } = {},
) {
  const poll = expect.poll(() => sourceOf(page), { timeout });
  await (typeof expected === 'string' ? poll.toBe(expected) : poll.toMatch(expected));
}

/**
 * The draft's save status, apart from the editor's own (why a page stays in
 * source mode). Offline it says "Saved on this device".
 */
export const saveStatus = (page: Page) =>
  page.getByRole('status').filter({ hasText: /saved|Saving|Saved on this device/ });

export async function waitForSave(page: Page) {
  await expect(saveStatus(page)).toHaveText('All changes saved', { timeout: 15_000 });
}

/**
 * Marks `html[data-keeping]` running while the keeper holds the kept
 * store's lock, and done once it lets go, from the next load on. It wraps
 * the lock itself, so a short hold is seen too, which a poll of
 * `navigator.locks.query()` could miss.
 */
export async function watchKeeping(page: Page) {
  await page.addInitScript(() => {
    const locks = navigator.locks;
    const request = locks.request.bind(locks) as (
      name: string,
      ...rest: unknown[]
    ) => Promise<unknown>;
    const mark = (state: string) => {
      document.documentElement.dataset['keeping'] = state;
    };
    Object.defineProperty(locks, 'request', {
      value: (name: string, ...rest: unknown[]) => {
        const work = rest.pop();
        if (name !== 'wikistow-kept' || typeof work !== 'function') {
          return request(name, ...rest, work);
        }
        return request(name, ...rest, async (lock: unknown) => {
          mark('running');
          try {
            return await work(lock);
          } finally {
            mark('done');
          }
        });
      },
    });
  });
}

/** The page open in a second tab of the same browser, which shares its queue of changes. */
export async function secondTab(context: BrowserContext, page: Page) {
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await other.getByRole('button', { name: 'Unlock' }).click();
  return other;
}

/** Has the keeper's turn from now on, as another tab may, so what's kept stays as it is. */
export const holdKeeper = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((held) => {
        void navigator.locks.request('wikistow-kept', () => {
          held();
          return new Promise(() => {});
        });
      }),
  );
