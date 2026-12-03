// The change feeds (`routes/change-feed.ts`) as the comment changes stream
// uses them: who hears of a comment, and how a stream ends with its session.
// The tree changes stream has its own tests (tree-changes.integration.test.ts).
import { pageOperations as pages, watchCommentChanges, type PageId } from '@wikistow/client';
import { commentRoutes } from '@wikistow/contracts';
import { listenForTreeChanges, schema } from '@wikistow/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { PASSWORD } from './support/accounts.ts';
import { postComment } from './support/comments.ts';
import { personWithVault } from './support/content.ts';
import { Browser, createTestApp, type TestApp } from './support/harness.ts';
import { invite, library, shareFolder, type Person } from './support/sharing.ts';

let t: TestApp;
let listening: Awaited<ReturnType<typeof listenForTreeChanges>>;
beforeAll(async () => {
  t = await createTestApp();
  listening = await listenForTreeChanges(t.config.databaseUrl, t.treeChanges.changed, {
    onComment: t.commentChanges.changed,
  });
});
afterAll(async () => {
  t.treeChanges.close();
  t.commentChanges.close();
  await listening.close();
  await t.drop();
});

const SOON = { timeout: 5_000 };

// What `promise` gives, or `otherwise` if it takes longer than `SOON`.
const soonOr = <T, U>(promise: Promise<T>, otherwise: U) =>
  Promise.race([
    promise,
    new Promise<U>((resolve) => setTimeout(resolve, SOON.timeout, otherwise)),
  ]);

// The pages `person`'s app hears of, in order, once its stream is open.
async function hearing(person: Person, signal: AbortSignal) {
  const heard: PageId[] = [];
  const { promise: open, resolve } = Promise.withResolvers<void>();
  void watchCommentChanges({
    fetch: async (url, init) => {
      const response = await person.browser.fetch(url, init);
      if (response.ok) resolve();
      return response;
    },
    signal,
    onChange: (pageIds) => heard.push(...pageIds),
    onMissed: () => {},
  });
  await open;
  return heard;
}

// One comment changes stream, opened once and never again. Resolves once
// it is open, with what it will have sent by the time it ends.
async function oneStream(browser: Browser, signal: AbortSignal) {
  const response = await browser.fetch(commentRoutes.commentChanges.path, {
    method: 'GET',
    signal,
  });
  expect(response.status).toBe(200);
  const sent = response.text().then((text) =>
    text
      .split('\n')
      .filter((line) => line !== '')
      .map((line): unknown => JSON.parse(line)),
  );
  return { sent };
}

/** A library whose `Shared` folder has a reader and an editor. */
async function sharedLibrary() {
  const [owner, reader, editor] = await Promise.all([
    personWithVault(t),
    personWithVault(t),
    personWithVault(t),
  ]);
  const lib = await library(owner);
  await shareFolder(owner.ctx, {
    spaceId: lib.spaceId,
    rootId: lib.shared,
    people: [await invite(owner, reader, 'reader'), await invite(owner, editor, 'editor')],
  });
  return { owner, reader, editor, lib };
}

// A second published page in the library's `Shared` folder.
async function secondPage(owner: Person, lib: Awaited<ReturnType<typeof library>>) {
  const page = {
    spaceId: lib.spaceId,
    pageId: await pages.createPage(owner.ctx, {
      spaceId: lib.spaceId,
      parentId: lib.shared,
      title: 'Second',
      markdown: 'more words',
    }),
  };
  await pages.publishPage(owner.ctx, page);
  return page.pageId;
}

it('tells each person of a comment they can read, and nobody else', async () => {
  const { owner, reader, editor, lib } = await sharedLibrary();
  const outsider = await personWithVault(t);
  const elsewhere = await library(outsider);
  const other = { spaceId: lib.spaceId, pageId: await secondPage(owner, lib) };
  const stop = new AbortController();
  try {
    const [byOwner, byReader, byEditor, byOutsider] = await Promise.all([
      hearing(owner, stop.signal),
      hearing(reader, stop.signal),
      hearing(editor, stop.signal),
      hearing(outsider, stop.signal),
    ]);
    const { pageId } = lib.page;

    // A comment for editors is heard by the editors, not the reader. On a
    // page of its own, so a leak shows as that page.
    await postComment(editor.ctx, other, { audience: 'draft', text: 'Drop the intro?' });
    await expect.poll(() => byEditor, SOON).toEqual([other.pageId]);
    await expect.poll(() => byOwner, SOON).toEqual([other.pageId]);
    // One for readers is heard by all three.
    await postComment(reader.ctx, lib.page, { audience: 'published', text: 'Which oven?' });
    await expect.poll(() => byReader, SOON).toEqual([pageId]);
    await expect.poll(() => byEditor, SOON).toEqual([other.pageId, pageId]);
    await expect.poll(() => byOwner, SOON).toEqual([other.pageId, pageId]);

    // Heard in order, so the outsider's own comment comes after anything
    // they could have heard of the others'.
    await postComment(outsider.ctx, elsewhere.page, { audience: 'published', text: 'Mine' });
    await expect.poll(() => byOutsider, SOON).toEqual([elsewhere.page.pageId]);
    expect([...byOwner, ...byReader, ...byEditor]).not.toContain(elsewhere.page.pageId);
    expect(byReader).toEqual([pageId]);
  } finally {
    stop.abort();
  }
});

it('ends a stream whose session ended or was suspended, before it hears anything', async () => {
  const { owner, reader, lib } = await sharedLibrary();
  const other = new Browser(t.app);
  const signIn = { email: owner.email, password: PASSWORD };
  expect(
    (await other.request('/api/auth/sign-in/email', { method: 'POST', json: signIn })).status,
  ).toBe(200);
  const stop = new AbortController();
  try {
    const byOwner = await hearing(owner, stop.signal);
    const [signedOut, suspended] = await Promise.all([
      oneStream(other, stop.signal),
      oneStream(reader.browser, stop.signal),
    ]);
    expect((await other.request('/api/auth/sign-out', { method: 'POST', json: {} })).status).toBe(
      200,
    );
    // Set directly, without deleting sessions, so only the feed's check ends it.
    await t.db
      .update(schema.users)
      .set({ suspendedAt: new Date() })
      .where(eq(schema.users.id, reader.id));

    await postComment(owner.ctx, lib.page, { audience: 'published', text: 'Fan, 170 °C' });
    await expect.poll(() => byOwner, SOON).toEqual([lib.page.pageId]);
    // Both ended as the comment was told, and heard nothing of it.
    expect(await soonOr(signedOut.sent, 'still open')).toEqual([]);
    expect(await soonOr(suspended.sent, 'still open')).toEqual([]);
  } finally {
    stop.abort();
  }
});
