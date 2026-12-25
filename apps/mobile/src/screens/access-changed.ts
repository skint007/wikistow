// What the open app does once whom the phone trusts changed, as after
// declining someone's new key (#1265), as the web's `refreshAccess`
// (`packages/ui/src/data/queries.ts`): the revisions read go, the keeper
// runs again for what's kept, and the tabs load their lists again. Given by
// the tabs (`SignedInTabs`), which hold the keeper, to the settings under
// You, which they draw.
import type { QueryClient } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import { createContext, useContext } from 'react';

export const AccessChanged = createContext<(() => void) | null>(null);

/**
 * The open app's `refreshAccess`. Not Search's index: that is built afresh as
 * trust narrows (`recheckOnNarrowing`), which every decline does before this
 * is called, one landed in an unlock before as the session takes the record.
 * Reset again here, the build under way would be given up, and pages the
 * phone doesn't keep downloaded twice (#1561). It follows the trees and the
 * keeper's run this asks for, as after any change.
 */
export function refreshAccess(
  ctx: ClientContext,
  keeper: { changed: (ctx: ClientContext) => void },
  queries: QueryClient,
): void {
  ctx.revisions.clear();
  // A keeper run under way ends with the revisions it read; this runs it again.
  keeper.changed(ctx);
  // A page not on screen goes, as the web drops revisions not shown: reopened, it is read again
  // under the changed pins. One on screen loads again, and shows nothing it checked before
  // till then (#1348, `trust-checked.ts`).
  // Not one a screen still reads, as its page's basis (#1298), which no fetch brings back.
  queries.removeQueries({
    queryKey: ['page'],
    type: 'inactive',
    predicate: (query) => query.getObserversCount() === 0,
  });
  void queries.cancelQueries().then(() => queries.invalidateQueries());
}

/** The open app's `refreshAccess`; null outside the tabs. */
export const useAccessChanged = () => useContext(AccessChanged);
