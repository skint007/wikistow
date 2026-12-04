import {
  OWNER_REGION,
  PageId,
  RevisionId,
  SpaceId,
  newPayload,
  type ClientContext,
  type DraftWriter,
} from '@wikistow/client';
import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vite-plus/test';

// What the editor's draft session tells the app as a save lands (#408): a
// query table on the page, or anywhere, follows the index it tells.

vi.mock(import('../src/data/content-changed.ts'), () => ({
  contentChanged: vi.fn(async () => {}),
}));
// Editing live isn't what this asks about.
vi.mock(import('../src/page/live/live-ports.ts'), () => ({
  livePorts: (() => undefined) as never,
}));

const { contentChanged } = await import('../src/data/content-changed.ts');
const { appPorts } = await import('../src/page/use-draft-session.ts');

it('tells the index of each draft it saves, with what the server holds', async () => {
  const ctx = {} as ClientContext;
  const queryClient = new QueryClient();
  const page = { spaceId: SpaceId.parse('home'), pageId: PageId.parse('menu') };
  const told: string[] = [];
  const ports = appPorts(ctx, page, queryClient, {} as DraftWriter, (_page, revision) =>
    told.push(revision),
  );
  const revisionId = RevisionId.parse('r2');
  const basedOn = RevisionId.parse('r1');
  const written = newPayload({ title: 'Menu', markdown: '---\nservings: 9\n---\n' });
  await ports.saved({ revisionId, basedOn, written, region: OWNER_REGION });
  // `contentChanged` gives it to the index (`content-changed.test.ts`), which the table reads.
  expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, {
    saved: { ...page, basedOn, revisionId, payload: written, region: OWNER_REGION },
  });
  expect(told).toEqual(['r2']);
});
