// Whom the phone trusts, as React draws it: drawn again each time it
// narrows (`TrustStore.narrowed`), so a screen hides what it checked
// before (#1348, `trust-checked.ts`).
import type { ClientContext } from '@wikistow/client';
import { useRef, useSyncExternalStore } from 'react';
import { checkedUnder } from '../trust-checked';

export function useTrustNow(ctx: ClientContext): number {
  return useSyncExternalStore(ctx.trust.subscribe, () => ctx.trust.narrowed);
}

/**
 * `title`, a page's title a screen was given (in its route), while the
 * phone trusts what it did as the title was checked (`trustAt`); null once
 * that narrowed (#1479), as after a decline under You, the screen staying.
 * Without a note, while it trusts what it did as the screen opened.
 */
export function useTitleUnder(
  ctx: ClientContext,
  title: string,
  trustAt: number | undefined,
): string | null {
  const trustNow = useTrustNow(ctx);
  const opened = useRef(trustNow);
  return checkedUnder(trustAt ?? opened.current, trustNow) ? title : null;
}
