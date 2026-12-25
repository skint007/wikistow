// After a decline here, Search's index downloads pages once (#1561), with
// the client's own indexer and cache: clearing the cache gives up a build
// under way, and so does the index's reset.
import { QueryClient } from '@tanstack/react-query';
import {
  FolderKeyring,
  generateIdentity,
  IdentityId,
  InstallationId,
  keyHash,
  MemoryKeyVersionMarks,
  newContactsPayloads,
  newId,
  RevisionCache,
  searchOperations,
  TrustStore,
  type ClientContext,
} from '@wikistow/client';
import { PageId, pageRoutes, RevisionId, SpaceId, structureRoutes } from '@wikistow/contracts';
import { describe, expect, it, vi } from 'vite-plus/test';
import { declineAndRefresh } from '../src/declined.ts';
import { recheckOnNarrowing } from '../src/trust-checked.ts';

// The hook is React Navigation's, which Node doesn't load; the index itself needs none of it.
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {} }));

const { PhoneIndex } = await import('../src/screens/page-index.ts');

const task = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A session with one space of one page, whose server answers a task later, and never a page. */
function session() {
  const downloads: unknown[] = [];
  const page = {
    id: newId(PageId),
    parentId: null,
    permissionVersion: 1,
    draftHead: newId(RevisionId),
    publishedHead: null,
    draftChanges: true,
    position: null,
  };
  const call = async (route: unknown) => {
    if (route === pageRoutes.fetchRevisions) {
      downloads.push(route);
      return new Promise(() => {});
    }
    await task();
    if (route === structureRoutes.listSpaces) return { spaces: [{ id: newId(SpaceId) }] };
    if (route === structureRoutes.tree) {
      return { space: null, shares: [], folders: [], pages: [page], agentActivity: null };
    }
    return { shares: [] };
  };
  const identity = generateIdentity({ kind: 'human', id: IdentityId.parse('me') });
  const installationId = newId(InstallationId);
  const ctx = {
    api: { call },
    identity,
    installationId,
    trust: new TrustStore(installationId),
    revisions: new RevisionCache(),
    keyring: new FolderKeyring(),
    marks: new MemoryKeyVersionMarks(),
    spaces: new Map(),
  } as unknown as ClientContext;
  const library = {
    indexSpaces: searchOperations.indexSpaces,
    keptPages: searchOperations.keptPages,
    asQueued: (index: unknown) => index,
  };
  const connection = { get: () => ({ online: true }), subscribe: () => () => {} };
  const queries = new QueryClient();
  const index = new PhoneIndex(() => ({ ctx, library, connection }) as never, queries);
  recheckOnNarrowing(
    () => ctx.trust,
    queries,
    () => index.reset(),
  );
  /** The contacts record is saved with a key removed, which narrows trust. */
  const save = () => {
    const { public: someone } = generateIdentity({ kind: 'human', id: IdentityId.parse('them') });
    const payloads = newContactsPayloads();
    payloads.shared.removed.push({
      id: someone.id,
      keyHash: keyHash(someone),
      removedAt: '2026-12-25T08:00:00.000Z',
    });
    ctx.trust.load(payloads);
  };
  // As the open app's (`accessChanged` in SignedInTabs).
  const refresh = vi.fn(() => {
    ctx.revisions.clear();
    index.reset();
  });
  return { index, downloads, save, refresh };
}

describe('a decline made here', () => {
  it('downloads the index’s pages once, though its warnings take a while to read', async () => {
    const { index, downloads, save, refresh } = session();
    const release = index.want();
    await vi.waitFor(() => expect(downloads).toHaveLength(1));

    const warnings = await declineAndRefresh({
      decline: async (landed) => {
        await task();
        save();
        await Promise.resolve();
        landed();
        // Reading them takes longer than the index takes to ask for pages.
        await vi.waitFor(() => expect(downloads).toHaveLength(2));
        for (let i = 0; i < 5; i += 1) await task();
        return ['a space'];
      },
      landed: () => true,
      refresh,
    });
    for (let i = 0; i < 10; i += 1) await task();
    expect(warnings).toEqual(['a space']);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(downloads).toHaveLength(2);
    expect(index.get().indexing).toEqual({ state: 'building' });
    release();
    index.end();
  });

  it('refreshes once when only reading its warnings fails, and not when it didn’t land', async () => {
    const refresh = vi.fn();
    const failing = (saved: boolean) =>
      declineAndRefresh({
        decline: async (landed) => {
          if (saved) landed();
          throw new Error('No answer');
        },
        landed: () => saved,
        refresh,
      });
    expect(await failing(true)).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    await expect(failing(false)).rejects.toThrow('No answer');
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
