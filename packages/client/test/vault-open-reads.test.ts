import { describe, expect, it } from 'vite-plus/test';
import { ownerRoutes, sharingRoutes, structureRoutes, type RouteDef } from '@wikistow/contracts';
import {
  SpaceId,
  spaceKeys,
  spaceOperations,
  type CallOptions,
  type ClientContext,
} from '../src/index.ts';

const spaceId = SpaceId.parse('space');

// A session whose server never answers: what it asks, and whether each
// read may be shared (`CallOptions.shared`).
function session(pending: { spaceId: SpaceId }[] = []) {
  const asked: { path: string; shared: boolean }[] = [];
  const ctx = {
    api: {
      call: (route: RouteDef, _input?: unknown, options?: CallOptions) => {
        asked.push({ path: route.path, shared: options?.shared ?? false });
        return new Promise(() => {});
      },
    },
    spaces: new Map(),
    marks: { pending: () => pending },
  } as unknown as ClientContext;
  return { ctx, asked };
}

const KEYS = [ownerRoutes.owners.path, ownerRoutes.statements.path, sharingRoutes.myEnvelopes.path];

describe('opening a vault', () => {
  it('asks for a space’s owners and keys alongside its tree, not once it came (#943)', async () => {
    const { ctx, asked } = session();
    void spaceOperations.loadTree(ctx, spaceId);
    await Promise.resolve();
    expect(asked.map((a) => a.path).toSorted()).toEqual(
      [structureRoutes.tree.path, ...KEYS].toSorted(),
    );
  });

  it('shares the reads of a space’s first load, and of a refresh only when asked', async () => {
    const { ctx, asked } = session();
    const sharing = async (load: () => unknown) => {
      asked.length = 0;
      void load();
      await Promise.resolve();
      expect(asked.map((a) => a.path)).toEqual(KEYS);
      return asked.every((a) => a.shared);
    };
    expect(await sharing(() => spaceKeys(ctx, spaceId))).toBe(true);
    // What acts on keys refreshes them from the server.
    expect(await sharing(() => spaceKeys(ctx, spaceId, { refresh: true }))).toBe(false);
    expect(await sharing(() => spaceKeys(ctx, spaceId, { refresh: true, shared: true }))).toBe(
      true,
    );
  });

  it('shares no read of a space with a change pending, which settling needs afresh', async () => {
    const { ctx, asked } = session([{ spaceId }]);
    void spaceKeys(ctx, spaceId, { refresh: true, shared: true });
    await Promise.resolve();
    expect(asked.map((a) => a.path)).toEqual(KEYS);
    expect(asked.some((a) => a.shared)).toBe(false);
  });
});
