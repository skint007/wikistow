import {
  generateIdentity,
  IdentityId,
  InstallationId,
  memoryKeptStore,
  newId,
  openSession,
  PageId,
  SpaceId,
  type AccountSettingsNow,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { ApiError, type ApiClient } from '@wikistow/client/api';
import { contactsRoutes, systemRoutes, type SealedContacts } from '@wikistow/contracts';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vite-plus/test';
import {
  changeAccountSettings,
  useAccountSettings,
  useSendAccountSettings,
} from '../src/data/account-settings';

const favourite = {
  kind: 'page',
  id: newId(PageId),
  spaceId: newId(SpaceId),
} as const;

/** A server with one person's record, and two tabs of theirs, which share what the browser keeps. */
async function twoTabs() {
  const installationId = newId(InstallationId);
  const versions: SealedContacts[] = [];
  const call = async (
    route: unknown,
    input: {
      query?: { after?: number };
      body?: { expectedVersion: number; record: SealedContacts };
    },
  ) => {
    if (route === systemRoutes.installation) return { installationId, restore: null };
    if (route === contactsRoutes.getContacts) {
      const chain = versions.slice(input.query?.after ?? versions.length);
      return {
        record: versions.at(-1) ?? null,
        chain: chain.map(({ record, signature }) => ({ record, signature })),
      };
    }
    if (route !== contactsRoutes.putContacts) throw new Error('Not served here');
    if (input.body!.expectedVersion !== versions.length) {
      throw new ApiError(409, 'stale-head', 'Changed');
    }
    versions.push(input.body!.record);
    return { version: versions.length };
  };
  const api = { call } as unknown as ApiClient;
  const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const vault = { identity, retired: [], accountId: 'account' } as unknown as UnlockedVault;
  const content = memoryKeptStore();
  const open = () => openSession(api, vault, { content });
  return { versions, tabs: [await open(), await open()] as const };
}

function Tab({ ctx, name, confirmed }: { ctx: ClientContext; name: string; confirmed: boolean }) {
  useSendAccountSettings(ctx, confirmed);
  const { favourites, waiting }: AccountSettingsNow = useAccountSettings(ctx);
  return (
    <output aria-label={name}>
      {`${favourites.map(({ id }) => id).join()} ${waiting ? 'waiting' : 'sent'}`}
    </output>
  );
}

it('shows a change in the other tab, and sends it only once the session is confirmed', async () => {
  const { versions, tabs } = await twoTabs();
  const shown = (confirmed: boolean) => (
    <>
      <Tab ctx={tabs[0]} name="One" confirmed={confirmed} />
      <Tab ctx={tabs[1]} name="Two" confirmed={false} />
    </>
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const text = (name: string) => () =>
    host.querySelector(`output[aria-label="${name}"]`)?.textContent;
  root.render(shown(false));
  // Both listen by then.
  await expect.poll(text('Two')).toBe(' sent');
  await changeAccountSettings(tabs[0], { kind: 'favourite-add', favourite });
  await expect.poll(text('One')).toBe(`${favourite.id} waiting`);
  await expect.poll(text('Two')).toBe(`${favourite.id} waiting`);
  expect(versions).toHaveLength(0);
  root.render(shown(true));
  await expect.poll(text('One')).toBe(`${favourite.id} sent`);
  // The tab that didn't send it goes on showing it, read from the server.
  await expect.poll(text('Two')).toBe(`${favourite.id} sent`);
  expect(versions).toHaveLength(1);
  root.unmount();
  host.remove();
});
