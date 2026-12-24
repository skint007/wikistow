import type { ClientContext, pageOperations, RevisionId } from '@wikistow/client';
import { useSyncExternalStore } from 'react';
import { revisionQuery } from './queries';

/**
 * Whom this app trusts, as React draws it (`TrustStore.narrowed`): drawn
 * again each time it narrows, as after **Not them?**, so what was checked
 * before goes at once (#1554, `checkedUnder`).
 */
export function useTrustNow(ctx: ClientContext): number {
  return useSyncExternalStore(ctx.trust.subscribe, () => ctx.trust.narrowed);
}

/** `revisionQuery` for what draws the version: opened again once this app trusts less. */
export const useRevisionQuery = (
  ctx: ClientContext,
  page: pageOperations.PageRef,
  audience: 'draft' | 'published',
  revisionId: RevisionId,
) => revisionQuery(ctx, page, audience, revisionId, useTrustNow(ctx));
