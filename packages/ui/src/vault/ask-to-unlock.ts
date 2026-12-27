import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { meQuery } from '../api';

/**
 * For setup and recovery, whose keys a lock wiped once the vault was
 * registered or its passphrase changed: the vault is good, so its passphrase
 * opens it on the unlock page. Who is signed in is read again first, as a
 * vault made just now isn't in the answer. A page left meanwhile, as by
 * signing out, goes nowhere.
 */
export function useAskToUnlock(): () => Promise<void> {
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
    await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    if (here.current) await navigate({ to: '/vault/unlock' });
  };
}
