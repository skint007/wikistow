import { describe, expect, it } from 'vite-plus/test';
import { ownerRoutes, sharingRoutes, structureRoutes, type RouteDef } from '@wikistow/contracts';
import { SpaceId, spaceOperations, type ClientContext } from '../src/index.ts';

describe('loading a space’s tree', () => {
  it('asks for the space’s owners and keys alongside the tree, not once it came (#943)', async () => {
    const asked: string[] = [];
    // A server that never answers: what is asked before the tree comes.
    const ctx = {
      api: {
        call: (route: RouteDef) => {
          asked.push(route.path);
          return new Promise(() => {});
        },
      },
      spaces: new Map(),
    } as unknown as ClientContext;
    void spaceOperations.loadTree(ctx, SpaceId.parse('space'));
    await Promise.resolve();
    expect(asked.toSorted()).toEqual(
      [
        structureRoutes.tree.path,
        ownerRoutes.owners.path,
        ownerRoutes.statements.path,
        sharingRoutes.myEnvelopes.path,
      ].toSorted(),
    );
  });
});
