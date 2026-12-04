import { SpaceId, type ClientContext } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// The server's tree changes (`useTreeChanges`): a change saved on another
// device reaches what this one shows, a query table included (#408), through
// `contentChanged`, which tells the search index (`content-changed.test.ts`).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const heard = vi.hoisted(() => ({
  onChange: null as null | ((spaceIds: string[]) => void),
}));

vi.mock('@wikistow/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@wikistow/client')>()),
  watchTreeChanges: (options: { onChange: (spaceIds: string[]) => void }) => {
    heard.onChange = options.onChange;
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

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

it('tells what changed in each space the server names', async () => {
  const ctx = {} as ClientContext;
  const queryClient = new QueryClient();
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
  await expect.poll(() => heard.onChange).not.toBeNull();
  const home = SpaceId.parse('home');
  act(() => heard.onChange!([home]));
  expect(contentChanged).toHaveBeenCalledWith(queryClient, ctx, [{ spaceId: home }]);
});
