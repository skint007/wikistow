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
function session() {
  const asked: { path: string; shared: boolean }[] = [];
  const ctx = {
    api: {
      call: (route: RouteDef, _input?: unknown, options?: CallOptions) => {
        asked.push({ path: route.path, shared: options?.shared ?? false });
        return new Promise(() => {});
      },
    },
    spaces: new Map(),
    marks: { pending: () => [] },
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

  it('shares a tree’s read only when asked, and never a read of its keys (#943)', async () => {
    const { ctx, asked } = session();
    const shared = async (load: () => unknown) => {
      asked.length = 0;
      ctx.spaces.clear();
      void load();
      await Promise.resolve();
      return Object.fromEntries(asked.map((a) => [a.path, a.shared]));
    };
    const keys = Object.fromEntries(KEYS.map((path) => [path, false]));
    expect(await shared(() => spaceOperations.loadTree(ctx, spaceId, { shared: true }))).toEqual({
      [structureRoutes.tree.path]: true,
      ...keys,
    });
    expect(await shared(() => spaceOperations.loadTree(ctx, spaceId))).toEqual({
      [structureRoutes.tree.path]: false,
      ...keys,
    });
    // The session's keys, which it seals with, always come from the server.
    expect(await shared(() => spaceKeys(ctx, spaceId))).toEqual(keys);
    expect(await shared(() => spaceKeys(ctx, spaceId, { refresh: true }))).toEqual(keys);
  });
});
