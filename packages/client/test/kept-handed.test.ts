import { describe, expect, it } from 'vite-plus/test';
import type { ClientContext, SpaceId } from '../src/index.ts';
import { serverSource } from '../src/operations/kept.ts';

// The keeper takes a tree the app listed just now rather than list it again
// (#943), unless something kept on this device, by another tab's keeper
// say, was listed after that read started: then it may be newer, and the
// keeper lists the tree itself.

const SPACE = 'space-one' as SpaceId;
const tree = (pageId: string) => ({
  space: null,
  shares: [],
  folders: [],
  pages: [{ id: pageId, parentId: null, position: null }],
  agentActivity: null,
});

function session(lastListed: number) {
  const asked: string[] = [];
  const ctx = {
    keptContent: { lastListed: () => lastListed },
    api: {
      call: async (route: { path: string }) => {
        asked.push(route.path);
        return tree('listed-again');
      },
    },
  } as unknown as ClientContext;
  return { ctx, asked };
}

const handed = (since: number) => ({
  trees: new Map([[SPACE, Promise.resolve(tree('handed') as never)]]),
  since,
});

describe('a keeper source given reads the app made', () => {
  it('takes the tree handed when nothing kept is newer', async () => {
    const { ctx, asked } = session(1000);
    const kept = await serverSource(ctx, handed(2000)).tree(SPACE);
    expect(kept?.pages.map((page) => page.id)).toEqual(['handed']);
    expect(asked).toEqual([]);
  });

  it('lists the tree again when something was kept since the read started', async () => {
    const { ctx, asked } = session(3000);
    const kept = await serverSource(ctx, handed(2000)).tree(SPACE);
    expect(kept?.pages.map((page) => page.id)).toEqual(['listed-again']);
    expect(asked).toHaveLength(1);
  });
});
