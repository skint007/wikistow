import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { PLAIN, vaultStore } from '../src/vault/store.ts';

// What the web does once an offline unlock is confirmed (`useConfirmSession`).

const client = vi.hoisted(() => ({
  confirm: async (_ctx: unknown): Promise<string> => 'confirmed',
}));
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<object>()),
  confirmSession: (ctx: unknown) => client.confirm(ctx),
}));

const { generateIdentity, IdentityId, InstallationId, TrustStore } =
  await import('@wikistow/client');
const { useConfirmSession } = await import('../src/vault/confirm.ts');

const vault = {
  identity: generateIdentity({ kind: 'human', id: IdentityId.parse('me') }),
  retired: [],
  vaultKey: new Uint8Array(32),
} as unknown as UnlockedVault;

let unmount = () => {};
afterEach(() => {
  unmount();
  vaultStore.lock();
});

for (const outdated of [true, false]) {
  it(`loads the trees and Trash again if others’ pages waited for it (${outdated}) (#1560)`, async () => {
    const trust = new TrustStore(InstallationId.parse('test'));
    if (outdated) trust.goByOwn([]);
    const ctx = {
      trust,
      keyring: { wipe() {} },
      revisions: { close() {} },
      spaces: new Map(),
      unconfirmed: { vaultVersion: 1 },
    } as unknown as ClientContext;
    let confirmed = false;
    client.confirm = async () => {
      // As `confirmSession`: the store goes, and the session is confirmed.
      ctx.trust = new TrustStore(InstallationId.parse('test'));
      delete ctx.unconfirmed;
      confirmed = true;
      return 'confirmed';
    };
    const loads: string[] = [];
    const titled = (kind: string) => ({
      queryKey: [PLAIN, kind],
      queryFn: () => {
        loads.push(`${kind} ${ctx.trust.byOwnOnly ? 'waiting' : 'confirmed'}`);
        return 'Recipes';
      },
      staleTime: Infinity,
    });
    function Shown() {
      useConfirmSession();
      useQuery(titled('tree'));
      useQuery(titled('trash'));
      return null;
    }
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Loaded before the connection was back.
    for (const kind of ['tree', 'trash']) queries.setQueryData([PLAIN, kind], 'Untitled');
    vaultStore.unlock(ctx, vault);
    const root = createRoot(document.createElement('div'));
    unmount = () => act(() => root.unmount());
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Shown />
        </QueryClientProvider>,
      ),
    );
    await expect.poll(() => confirmed).toBe(true);
    await act(async () => {});
    expect(loads).toEqual(outdated ? ['tree confirmed', 'trash confirmed'] : []);
  });
}
