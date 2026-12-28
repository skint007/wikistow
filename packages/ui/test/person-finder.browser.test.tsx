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

const fake = vi.hoisted(() => ({
  asked: [] as string[],
  hidden: [] as { name: string }[],
  withoutVault: [] as { name: string; email: string }[],
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    sharingOperations: {
      ...actual.sharingOperations,
      listPeople: async () => ({ people: [LEESON], withoutVault: fake.withoutVault }),
      findPersonNamed: async (_ctx: unknown, name: string) => {
        fake.asked.push(name);
        // As the server compares names.
        const plain = name.replace(/\s+/g, ' ').toLowerCase();
        return fake.hidden.find((one) => one.name.toLowerCase() === plain) ?? null;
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
  fake.withoutVault = [];
});
afterEach(() => cleanup());

/** Draw the finder, type `text` and press Enter; what was picked, and what it shows. */
async function enter(
  text: string,
  groups: GroupChoice[] = [],
  exclude: () => string | null = () => null,
) {
  cleanup();
  fake.asked = [];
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
          exclude={exclude}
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
    cleanup = () => {};
  };
  await expect.poll(() => container.textContent).toContain('Ann Leeson');
  await userEvent.fill(container.querySelector('input[name="query"]')!, text);
  await userEvent.keyboard('{Enter}');
  return {
    picked,
    said: () => container.querySelector('[role="alert"]')?.textContent ?? '',
    rows: () =>
      [...container.querySelectorAll('ul[aria-label="People"] li')].map((row) => row.textContent),
    row: (name: string) =>
      [...container.querySelectorAll<HTMLElement>('ul[aria-label="People"] button')].find((one) =>
        one.textContent.includes(name),
      )!,
  };
}
const group = (name: string) =>
  ({ groupId: `g-${name}`, name, people: 2 }) as unknown as GroupChoice;

it('shows someone hidden found by their whole name, and picks nobody until they are chosen', async () => {
  const { picked, rows, row } = await enter('ann  lee');
  // First, before the listed person whose name theirs is part of.
  await expect.poll(rows).toHaveLength(2);
  expect(rows()[0]).toContain('i-lee@example.test');
  expect(picked).toEqual([]);
  await userEvent.click(row('i-lee@example.test'));
  await expect.poll(() => picked).toEqual(['Ann Lee']);
});

it('picks nobody on a second press, and forgets whom it found once something else is typed', async () => {
  const { picked, rows } = await enter('Ann Lee');
  await userEvent.keyboard('{Enter}');
  await expect.poll(rows).toHaveLength(2);
  await userEvent.keyboard('{Enter}');
  await userEvent.keyboard('s');
  await expect.poll(rows).toHaveLength(1);
  expect(picked).toEqual([]);
  expect(fake.asked).toEqual(['Ann Lee']);
});

it('shows why someone found can’t be picked, as for one with access already', async () => {
  const { picked, rows, row } = await enter('Ann Lee', [], () => 'Has it already');
  await expect.poll(rows).toHaveLength(2);
  expect(rows()[0]).toContain('Has it already');
  expect((row('i-lee@example.test') as HTMLButtonElement).disabled).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('');
  expect(picked).toEqual([]);
});

it('takes a listed person by their whole name without asking the server', async () => {
  const { picked } = await enter('Ann  Leeson');
  await expect.poll(() => picked).toEqual(['Ann Leeson']);
  expect(fake.asked).toEqual([]);
});

it('never picks someone the text is only part of', async () => {
  fake.hidden = [];
  for (const text of ['leeso', 'Ann Lee']) {
    const { picked, said } = await enter(text);
    await expect.poll(said).toBe('Pick one from the list.');
    expect(picked).toEqual([]);
  }
  // Listed without a vault: their own reason, not someone else.
  fake.withoutVault = [{ name: 'Ann Lee', email: 'lee@example.test' }];
  const { picked, said } = await enter('Ann Lee');
  await expect.poll(said).toMatch(/haven’t set up their vault yet/);
  expect(picked).toEqual([]);
});

it('says the same for part of a hidden name as for nobody', async () => {
  fake.hidden = [person('i-quinn', 'Quiet Quinn')];
  for (const text of ['Quiet Quin', 'Zed']) {
    const { picked, said, rows } = await enter(text);
    await expect.poll(said).toMatch(/^No one here matches that\./);
    expect(rows()).toEqual([]);
    expect(picked).toEqual([]);
  }
});

it('finds a name with an @ in it, which is no email', async () => {
  fake.hidden = [person('i-work', 'Ann @ Work')];
  const { rows } = await enter('Ann @ Work');
  await expect.poll(rows).toHaveLength(1);
  expect(fake.asked).toEqual(['Ann @ Work']);
});

it('takes a group by its exact name, and never sends what matches one', async () => {
  fake.hidden = [person('i-fam', 'Fam'), person('i-family', 'Family')];
  const groups = [group('Family'), group('Family friends')];
  const whole = await enter('family', groups);
  await expect.poll(() => whole.picked).toEqual(['g-Family']);
  expect(fake.asked).toEqual([]);
  const part = await enter('Fam', groups);
  await expect.poll(part.said).toBe('Pick one from the list.');
  expect(part.picked).toEqual([]);
  expect(fake.asked).toEqual([]);
});

it('never sends the name of a group that has the access already, however it is spaced', async () => {
  const had = await enter('Ops  team', [{ ...group('Ops  team'), has: true }]);
  await expect.poll(had.said).toMatch(/Ops {1,2}team.* already/);
  const part = await enter('ops t', [{ ...group('Ops  team'), has: true }]);
  await expect.poll(part.said).toMatch(/^No one here matches that\./);
  expect([had.picked, part.picked, fake.asked]).toEqual([[], [], []]);
  const offered = await enter('ops team', [group('Ops  team')]);
  await expect.poll(() => offered.picked).toEqual(['g-Ops  team']);
});
