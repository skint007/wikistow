// What a screen shows of text others signed, against whom the phone
// trusts now (#1348). Each such load notes what the phone trusted as it
// began (`TrustStore.narrowed`); once that narrows, as after **Not them?**
// here or a decline another device merged into the contacts record, what
// it showed isn't shown again until a load checks it under the keys
// trusted now: not while that load runs, nor if it fails, whatever the
// failure. Pure but for React Query's client, so Node's tests run it;
// the Page and Version screens use it.
import type { QueryClient } from '@tanstack/react-query';
import type { TrustStore } from '@wikistow/client';

/** The session's trust store as it is now: confirming an offline unlock replaces it whole. */
type Trust = () => Pick<TrustStore, 'narrowed'>;

/**
 * Run `load` until it ends with the phone trusting what it did as it
 * began: one overtaken by a narrowing is run again, so what it gives was
 * checked under the keys trusted when it returns. `load` is told what the
 * phone trusted as it began, to note on what it gives (`trustAt`).
 */
export async function checkedNow<T>(
  trust: Trust,
  load: (trustAt: number) => Promise<T>,
): Promise<T> {
  for (;;) {
    const trustAt = trust().narrowed;
    const loaded = await load(trustAt);
    if (trust().narrowed === trustAt) return loaded;
  }
}

/** Whether what was checked at `trustAt` may show while the phone trusts as at `trustNow`. */
export const checkedUnder = (trustAt: number, trustNow: number): boolean => trustAt === trustNow;

/**
 * Load the pages on screen again each time whom the phone trusts narrows:
 * every query under `['page']`, the Page and Version screens' included,
 * which the screens don't show till it is checked again. `first` runs
 * before, as Search's index built afresh, whose values pages show in their
 * references and tables. Returns the way to stop.
 */
export function recheckOnNarrowing(
  trust: Pick<TrustStore, 'subscribe'>,
  queries: QueryClient,
  first: () => void = () => {},
): () => void {
  return trust.subscribe(() => {
    first();
    void queries.invalidateQueries({ queryKey: ['page'] });
  });
}
