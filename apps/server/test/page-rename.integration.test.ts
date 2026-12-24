import {
  createApiClient,
  openSession,
  pageOperations,
  renameOperations,
  renamePage,
  spaceOperations,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { draftOf, personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

type Answer = () => Promise<Response>;

/**
 * A page, and its rename to "Recipes" by a session whose requests `via`
 * answers: what failed, if anything, whether `wrote` was told, and the
 * draft's title then. `onOpened` runs once the draft is opened, before its
 * save.
 */
async function renamed(
  via: (method: string, path: string, send: Answer) => Promise<Response>,
  onOpened = () => {},
) {
  const alice = await personWithVault(t);
  const spaceId = await spaceOperations.createSpace(alice.ctx, { name: 'Kitchen' });
  const pageId = await pageOperations.createPage(alice.ctx, {
    spaceId,
    parentId: null,
    title: 'Food',
  });
  const page = { spaceId, pageId };
  await pageOperations.publishPage(alice.ctx, page);
  const api = createApiClient({
    fetch: (url, init) =>
      via(init.method ?? 'GET', new URL(url, 'http://test').pathname, () =>
        alice.browser.fetch(url, init),
      ),
  });
  const ctx = await openSession(api, alice.vault);
  let wrote = false;
  // What `wrote` was as the links were looked up, between the save and the publish.
  let wroteBySave: boolean | null = null;
  const operations = renameOperations(ctx, page, {
    wrote: () => (wrote = true),
    publicLink: async () => {
      wroteBySave = wrote;
      return false;
    },
  });
  const openDraft = async (revisionId: string) => {
    const title = await operations.openDraft(revisionId);
    onOpened();
    return title;
  };
  const failure = await renamePage({ ...operations, openDraft }, 'Recipes').then(
    () => null,
    (error: unknown) => error,
  );
  const { title } = (await draftOf(alice.ctx, page)).payload;
  return { failure, wrote, wroteBySave, title };
}

const dropped = () => Promise.reject(new TypeError('The connection dropped'));
const isSave = (method: string, path: string) => method === 'POST' && path.endsWith('/drafts');

describe('whether a rename that failed may have saved its title (#1350)', () => {
  it('says nothing was written when the connection drops just before the save goes', async () => {
    // Once the draft is opened, nothing gets an answer: where to write is read first.
    let opened = false;
    const requests: string[] = [];
    const { failure, wrote, title } = await renamed(
      (method, path, send) => {
        if (!opened) return send();
        requests.push(`${method} ${path}`);
        return dropped();
      },
      () => (opened = true),
    );
    expect(failure).toMatchObject({ code: 'network' });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.some((request) => request.endsWith('/drafts'))).toBe(false);
    expect(wrote).toBe(false);
    expect(title).toBe('Food');
  });

  it('says it may have been, when the save’s own answer is lost', async () => {
    const { failure, wrote, title } = await renamed(async (method, path, send) => {
      const answer = await send();
      return isSave(method, path) ? dropped() : answer;
    });
    expect(failure).toMatchObject({ code: 'network' });
    expect(wrote).toBe(true);
    expect(title).toBe('Recipes');
  });

  it('says it was, when only the publish after it fails', async () => {
    const { failure, wrote, wroteBySave, title } = await renamed((method, path, send) =>
      method === 'POST' && path.endsWith('/publications') ? dropped() : send(),
    );
    expect(failure).toBeInstanceOf(ApiError);
    expect(wroteBySave).toBe(true);
    expect(wrote).toBe(true);
    expect(title).toBe('Recipes');
  });

  it('says nothing was, when the server refuses the save', async () => {
    const { failure, wrote, title } = await renamed(async (method, path, send) =>
      isSave(method, path)
        ? Response.json({ error: { code: 'rate-limited', message: 'Slow down' } }, { status: 429 })
        : send(),
    );
    expect(failure).toMatchObject({ status: 429 });
    expect(wrote).toBe(false);
    expect(title).toBe('Food');
  });
});
