import {
  IdentityId,
  SpaceId,
  type ClientContext,
  type DirectoryEntry,
  type PublicIdentity,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// Adding again a co-owner who replaced their keys (protocol section 4.6,
// #327) is an owner action, and whether this person may take one here is
// checked as the dialog opens. A click before that check answered failed
// with "Something went wrong" (#1144): adding waits for it now.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = SpaceId.parse('s-house');
const ALICE = IdentityId.parse('i-alice');
const ME = IdentityId.parse('i-me');

const fake = vi.hoisted(() => {
  let answer!: () => void;
  return {
    /** The owner check's read of the space's keys, answered by `answer()`. */
    keysRead: new Promise<void>((resolve) => (answer = resolve)),
    answer: () => answer(),
    added: [] as unknown[],
    done: 0,
  };
});

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    // Nobody to confirm, once the server answers.
    spaceKeys: async () => {
      await fake.keysRead;
      return { owners: { adderToConfirm: null, adder: null }, listed: [] };
    },
    fingerprint: () => '8b22 24a3',
    ownerOperations: {
      ...actual.ownerOperations,
      addCoOwner: async (_ctx: unknown, input: unknown) => {
        fake.added.push(input);
      },
    },
  };
});
vi.mock(import('../src/data/queries.ts'), async (actual) => ({
  ...(await actual()),
  refreshAccess: async () => {},
}));

const { AddAgainDialog } = await import('../src/sharing/add-again-dialog.tsx');
const { vaultStore } = await import('../src/vault/store.ts');
const { spacesQuery } = await import('../src/data/queries.ts');

const ctx = {
  identity: { public: { id: ME } },
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as never);

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(spacesQuery(ctx).queryKey, [{ id: SPACE, role: 'owner' }] as never);
  const owner = { identity: { id: ALICE } as PublicIdentity, name: 'Alice' } as DirectoryEntry;
  const container = document.createElement('div');
  document.body.append(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <AddAgainDialog
          spaceId={SPACE}
          spaceName="Shared house"
          owner={owner}
          name="Alice"
          onRemove={() => {}}
          onClose={() => {}}
          onDone={() => fake.done++}
        />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
}

const dialog = () => document.querySelector<HTMLElement>('dialog[open]')!;
const button = (name: string) =>
  [...dialog().querySelectorAll('button')].find((each) => each.textContent === name)!;

it('adds again only once the owner check answers, and then without an error', async () => {
  await draw();
  await expect.poll(() => dialog()?.textContent ?? '').toContain('Add Alice again as an owner?');
  // The fingerprint shows at once; adding waits for the check.
  expect(dialog().textContent).toContain('8b22 24a3');
  expect(button('Add again').disabled).toBe(true);
  fake.answer();
  await expect.poll(() => button('Add again').disabled).toBe(false);
  await userEvent.click(button('Add again'));
  await expect.poll(() => fake.done).toBe(1);
  expect(fake.added).toMatchObject([{ spaceId: SPACE, person: { identity: { id: ALICE } } }]);
  expect(dialog()?.querySelector('[role="alert"]') ?? null).toBeNull();
});
