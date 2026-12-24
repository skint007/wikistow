// What an app shows of text others signed, against whom it trusts now
// (section 8.4, #1348, #1554): the one rule the phone's screens and the
// web's go by. Each load is checked under what the app trusted as it ran
// (`TrustStore.narrowed`). Once that narrows, as after **Not them?** here
// or a decline another device merged into the contacts record, what the
// load gave isn't shown again until a load checks it under the keys
// trusted now: not while that load runs, nor if it fails, whatever the
// failure.
import type { TrustStore } from './trust.ts';

/** The session's trust store as it is now: confirming an offline unlock replaces it whole. */
type Trust = () => Pick<TrustStore, 'narrowed'>;

/**
 * Run `load` until it ends with the app trusting what it did as it
 * began: one overtaken by a narrowing is run again, so what it gives was
 * checked under the keys trusted when it returns. `load` is told what the
 * app trusted as it began, to note on what it gives (`trustAt`).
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

/** Whether what was checked at `trustAt` may show while the app trusts as at `trustNow`. */
export const checkedUnder = (trustAt: number, trustNow: number): boolean => trustAt === trustNow;
