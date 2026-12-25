// After a decline here, Search's index is built once (#1561): as trust
// narrows, and not again as the open app loads the rest again.
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  generateIdentity,
  IdentityId,
  InstallationId,
  keyHash,
  newContactsPayloads,
  newId,
  TrustStore,
  type ClientContext,
} from '@wikistow/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { recheckOnNarrowing } from '../src/trust-checked.ts';

// The hook is React Navigation's, which Node doesn't load; the index itself needs none of it.
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {} }));

const { PhoneIndex } = await import('../src/screens/page-index.ts');
const { refreshAccess } = await import('../src/screens/access-changed.ts');

afterEach(() => {
  vi.useRealTimers();
});

type Build = { kept: unknown; signal: AbortSignal; finish: (index: unknown) => void };

it('builds Search’s index once after a decline, and takes it again after', async () => {
  vi.useFakeTimers();
  const builds: Build[] = [];
  const trust = new TrustStore(newId(InstallationId));
  const clear = vi.fn();
  const ctx = { trust, revisions: { clear } } as unknown as ClientContext;
  const library = {
    indexSpaces: (_ctx: unknown, { kept, signal }: Pick<Build, 'kept' | 'signal'>) =>
      new Promise((finish) => builds.push({ kept, signal, finish })),
    keptPages: (index: unknown) => ({ from: index }),
    asQueued: (index: unknown) => index,
  };
  const connection = { get: () => ({ online: true }), subscribe: () => () => {} };
  const queries = new QueryClient();
  const index = new PhoneIndex(() => ({ ctx, library, connection }) as never, queries);
  const tree = new QueryObserver(queries, { queryKey: ['tree', 's'], queryFn: async () => ({}) });
  const stops = [
    tree.subscribe(() => {}),
    recheckOnNarrowing(
      () => ctx.trust,
      queries,
      () => index.reset(),
    ),
    index.want(),
  ];
  const plain = (name: string) => ({ name, readHeadings: async () => 0 });
  await vi.advanceTimersByTimeAsync(0);
  builds[0]!.finish(plain('before'));
  await vi.advanceTimersByTimeAsync(5_000);
  const before = builds.length;

  // Not them? is saved: the record now holds a removed key, which narrows trust.
  const declined = generateIdentity({ kind: 'human', id: IdentityId.parse('someone') });
  const payloads = newContactsPayloads();
  payloads.shared.removed.push({
    id: declined.public.id,
    keyHash: keyHash(declined.public),
    removedAt: '2026-12-25T08:00:00.000Z',
  });
  trust.load(payloads);
  expect(builds).toHaveLength(before + 1);
  const afresh = builds.at(-1)!;
  // From nothing the index held before.
  expect(afresh.kept).toBeNull();

  // Its warnings read, the rest loads again. The build under way goes on.
  const changed = vi.fn();
  refreshAccess(ctx, { changed }, queries);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(changed).toHaveBeenCalledWith(ctx);
  expect(clear).toHaveBeenCalled();
  expect(afresh.signal.aborted).toBe(false);
  expect(builds).toHaveLength(before + 1);
  const after = plain('after');
  afresh.finish(after);
  await vi.advanceTimersByTimeAsync(5_000);
  // Built again for the trees loaded since, reading again only what changed.
  expect(builds).toHaveLength(before + 2);
  expect(builds.at(-1)!.kept).toEqual({ from: after });

  for (const stop of stops) stop();
  index.end();
  queries.clear();
});
