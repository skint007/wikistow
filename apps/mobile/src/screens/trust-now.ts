// Whom the phone trusts, as React draws it: drawn again each time it
// narrows (`TrustStore.narrowed`), so a screen hides what it checked
// before (#1348, `trust-checked.ts`).
import type { ClientContext } from '@wikistow/client';
import { useSyncExternalStore } from 'react';

export function useTrustNow(ctx: ClientContext): number {
  return useSyncExternalStore(ctx.trust.subscribe, () => ctx.trust.narrowed);
}
