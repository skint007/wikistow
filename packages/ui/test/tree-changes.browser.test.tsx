import { SpaceId, type ClientContext } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// The server's tree changes (`useTreeChanges`): a change saved on another
// device reaches what this one shows, a query table included (#408), through
// `contentChanged`, which tells the search index (`content-changed.test.ts`),
// and a stream refused for want of a session re-checks who is signed in.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const heard = vi.hoisted(() => ({
  onChange: null as null | ((spaceIds: string[]) => void),
  fetch: null as null | ((url: string, init: RequestInit) => Promise<Response>),
}));

vi.mock('@wikistow/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@wikistow/client')>()),
  watchTreeChanges: (options: {
    onChange: (spaceIds: string[]) => void;
    fetch: (url: string, init: RequestInit) => Promise<Response>;
  }) => {
    heard.onChange = options.onChange;
    heard.fetch = options.fetch;
    return new Promise(() => {});
  },
}));
vi.mock(import('../src/data/content-changed.ts'), () => ({
  contentChanged: vi.fn(async () => {}),
}));
vi.mock(import('../src/data/keeper.ts'), async (actual) => ({
  ...(await actual()),
  keepChanged: () => {},
}));

const { contentChanged } = await import('../src/data/content-changed.ts');
const { useTreeChanges } = await import('../src/data/tree-changes.ts');
const { meQuery } = await import('../src/api.ts');

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.unstubAllGlobals();
});

async function listening(ctx: ClientContext, queryClient: QueryClient) {
  function Listening() {
    useTreeChanges(ctx);
    return null;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Listening />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
}

it('tells what changed in each space the server names', async () => {
  const ctx = {} as ClientContext;
  const queryClient = new QueryClient();
  await listening(ctx, queryClient);
  await expect.poll(() => heard.onChange).not.toBeNull();
  const home = SpaceId.parse('home');
  act(() => heard.onChange!([home]));
  expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, [{ spaceId: home }]);
});

// The server ends a stream whose session was revoked on another device
// (#1029); the next try is refused, and the tab asks who is signed in.
it('asks again who is signed in when the stream is refused for want of a session', async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(meQuery.queryKey, null);
  await listening({} as ClientContext, queryClient);
  await expect.poll(() => heard.fetch).not.toBeNull();
  const refused = (status: number) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status })),
    );
  const checked = () => queryClient.getQueryState(meQuery.queryKey)?.isInvalidated;

  refused(503);
  expect((await heard.fetch!('/api/me/tree-changes', {})).status).toBe(503);
  expect(checked()).toBe(false);
  refused(401);
  expect((await heard.fetch!('/api/me/tree-changes', {})).status).toBe(401);
  expect(checked()).toBe(true);
});
