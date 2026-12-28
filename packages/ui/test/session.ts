import {
  generateIdentity,
  IdentityId,
  InstallationId,
  memoryKeptStore,
  newId,
  openSession,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { ApiError, type ApiClient } from '@wikistow/client/api';
import { contactsRoutes, systemRoutes, type SealedContacts } from '@wikistow/contracts';

/** What a test's server answers beside the session's own routes; no answer by default. */
type Answer = (route: unknown, input: { params?: Record<string, string> }) => Promise<unknown>;

/**
 * A person's session as the app opens one, with a server that keeps only
 * their contacts record, and what the device keeps in memory.
 */
export async function testSession(
  answer: Answer = async () => {
    throw new ApiError(0, 'network', 'No answer');
  },
): Promise<{ ctx: ClientContext; vault: UnlockedVault }> {
  const installationId = newId(InstallationId);
  const versions: SealedContacts[] = [];
  const call = async (
    route: unknown,
    input: {
      query?: { after?: number };
      params?: Record<string, string>;
      body?: { expectedVersion: number; record: SealedContacts };
    } = {},
  ) => {
    if (route === systemRoutes.installation) return { installationId, restore: null };
    if (route === contactsRoutes.getContacts) {
      const chain = versions.slice(input.query?.after ?? versions.length);
      return {
        record: versions.at(-1) ?? null,
        chain: chain.map(({ record, signature }) => ({ record, signature })),
      };
    }
    if (route !== contactsRoutes.putContacts) return answer(route, input);
    if (input.body!.expectedVersion !== versions.length) {
      throw new ApiError(409, 'stale-head', 'Changed');
    }
    versions.push(input.body!.record);
    return { version: versions.length };
  };
  const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const vault = {
    identity,
    retired: [],
    accountId: 'account',
    vaultKey: new Uint8Array(32),
  } as unknown as UnlockedVault;
  const ctx = await openSession({ call } as unknown as ApiClient, vault, {
    content: memoryKeptStore(),
  });
  return { ctx, vault };
}
