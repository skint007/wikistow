import type { UnlockedVault } from '@wikistow/client';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { meQuery } from '../api';

/**
 * Read who is signed in again once `vault` is registered, as its account had
 * none in the last answer. One that couldn't be read again, or came from
 * before, has the vault noted in it: the app would lead back to setup, and a
 * second vault never registers, so its recovery key would open nothing
 * (#1686). Only in its own account's answer, as another may have signed in.
 */
export async function noteVaultMade(
  queryClient: QueryClient,
  { accountId, identity }: Pick<UnlockedVault, 'accountId' | 'identity'>,
): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
  queryClient.setQueryData(meQuery.queryKey, (me) =>
    me && me.account.id === accountId && !me.identity ? { ...me, identity: identity.public } : me,
  );
}

/**
 * For setup and recovery, whose keys a lock wiped once the vault was
 * registered or its passphrase changed: the vault is good, so its passphrase
 * opens it on the unlock page. A page left meanwhile, as by signing out, goes
 * nowhere, and neither does one where another account than the vault's has
 * signed in since.
 */
export function useAskToUnlock(vault: UnlockedVault): () => Promise<void> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return async () => {
    await noteVaultMade(queryClient, vault);
    const me = queryClient.getQueryData(meQuery.queryKey);
    if (here.current && me?.account.id === vault.accountId) await navigate({ to: '/vault/unlock' });
  };
}
