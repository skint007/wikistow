// What the open app does once whom the phone trusts changed, as after
// declining someone's new key (#1265), as the web's `refreshAccess`
// (`packages/ui/src/data/queries.ts`): the revisions read go, Search's index
// is built afresh (`PhoneIndex.reset`, #1332), the keeper runs again for
// what's kept, and the tabs load their lists again. Given by the tabs
// (`SignedInTabs`), which hold the index and the keeper, to the settings
// under You, which they draw.
import { createContext, useContext } from 'react';

export const AccessChanged = createContext<(() => void) | null>(null);

/** The open app's `refreshAccess`; null outside the tabs. */
export const useAccessChanged = () => useContext(AccessChanged);
