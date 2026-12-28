import { IdentityId, type ClientContext, type UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { PersonFinder, type GroupChoice } from '../src/sharing/person-finder.tsx';
import { vaultStore } from '../src/vault/store.ts';

// Finding someone who isn't in the list of people, by their whole name (#1732).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const person = (id: string, name: string) => {
  const email = `${id}@example.test`;
  return { identity: { id: IdentityId.parse(id) }, name, email, foundBy: email };
};
const LEESON = person('i-leeson', 'Ann Leeson');
const LEE = person('i-lee', 'Ann Lee');

const fake = vi.hoisted(() => ({ asked: [] as string[], hidden: [] as { name: string }[] }));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    sharingOperations: {
      ...actual.sharingOperations,
      listPeople: async () => ({ people: [LEESON], withoutVault: [] }),
      findPersonNamed: async (_ctx: unknown, name: string) => {
        fake.asked.push(name);
        return fake.hidden.find((one) => one.name.toLowerCase() === name.toLowerCase()) ?? null;
      },
    },
  };
});

const ctx = {
  identity: { public: { id: 'i-me' } },
  contacts: { book: { payloads: { shared: { contacts: [] }, private: { labels: {} } } } },
  trust: { check: () => ({ kind: 'unknown' }) },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

let cleanup = () => {};
beforeEach(() => {
  fake.asked = [];
  fake.hidden = [LEE];
});
afterEach(() => cleanup());

/** Draw the finder, type `text` and press Enter; what was picked, and what it said. */
async function enter(text: string, groups: GroupChoice[] = []) {
  const picked: string[] = [];
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <PersonFinder
          submitLabel="Next"
          review={async () => 'confirmed'}
          onFound={(found) => picked.push(found.person.name)}
          groups={groups}
          onGroup={(id) => picked.push(id)}
        />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
    queryClient.clear();
  };
  await expect.poll(() => container.textContent).toContain('Ann Leeson');
  await userEvent.fill(container.querySelector('input[name="query"]')!, text);
  await userEvent.keyboard('{Enter}');
  return { picked, said: () => container.textContent };
}

it('finds someone hidden by their whole name, not the listed person it is part of', async () => {
  const { picked } = await enter('ann lee');
  await expect.poll(() => picked).toEqual(['Ann Lee']);
});

it('takes a listed person by their whole name without asking the server', async () => {
  const { picked } = await enter('Ann  Leeson');
  await expect.poll(() => picked).toEqual(['Ann Leeson']);
  expect(fake.asked).toEqual([]);
});

it('takes the one person part of a name matches, once nobody has it whole', async () => {
  const { picked } = await enter('leeso');
  await expect.poll(() => picked).toEqual(['Ann Leeson']);
  expect(fake.asked).toEqual(['leeso']);
});

it('says the same for part of a hidden name as for nobody', async () => {
  for (const text of ['Ann Lex', 'Zed']) {
    const { picked, said } = await enter(text);
    await expect.poll(said).toContain('No one here matches that.');
    expect(picked).toEqual([]);
    cleanup();
    cleanup = () => {};
  }
});

it('takes a group by its name, and asks about a person before part of one', async () => {
  const groups = [{ groupId: 'g-family', name: 'Family', people: 2 }] as unknown as GroupChoice[];
  const whole = await enter('family', groups);
  await expect.poll(() => whole.picked).toEqual(['g-family']);
  expect(fake.asked).toEqual([]);
  cleanup();
  fake.hidden = [person('i-fam', 'Fam')];
  const hidden = await enter('Fam', groups);
  await expect.poll(() => hidden.picked).toEqual(['Fam']);
  cleanup();
  fake.hidden = [];
  const part = await enter('Fam', groups);
  await expect.poll(() => part.picked).toEqual(['g-family']);
});
