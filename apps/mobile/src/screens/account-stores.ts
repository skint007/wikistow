// The stores of the account open now (`AccountStores`), for whatever the
// signed-in screens draw. Given by the account's own screen, so a screen of
// one account never reads another's, whichever opens next.
import { createContext, use } from 'react';
import type { AccountStores } from '../accounts';

const Stores = createContext<AccountStores | null>(null);
export const AccountStoresProvider = Stores.Provider;

export function useAccountStores(): AccountStores {
  const stores = use(Stores);
  if (!stores) throw new Error('No account is open');
  return stores;
}
