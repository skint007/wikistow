import { useSyncExternalStore } from 'react';
import type { z } from 'zod';
import type { Store } from '../lib/store';

/** `raw` as `schema` reads it from storage, else `fallback`. */
export function parsed<T>(raw: string | null, schema: z.ZodType<T, unknown>, fallback: T): T {
  try {
    const result = schema.safeParse(JSON.parse(raw ?? 'null'));
    return result.success ? result.data : fallback;
  } catch {
    return fallback;
  }
}

/** A `Store` kept on the device, as `keptValue` makes one. */
export type KeptValue<T> = Store<T> & {
  /** The value kept now, read afresh, for a change built on it outside `update`. */
  fresh: () => T;
  /** Set it from the value kept now, read afresh, so what another tab kept meanwhile stays. */
  update: (change: (current: T) => T) => void;
};

/**
 * One value kept on the device in `localStorage` under `key`, for every
 * account, like the idle lock. What doesn't read as `schema` (unset, or from
 * an older app) is `fallback`, and `fallback` itself is kept as nothing, so a
 * device that never changed it keeps nothing; nothing kept reads as `fallback`. Stored as JSON. A change made
 * in another tab shows here too.
 */
export function keptValue<T>(
  key: string,
  schema: z.ZodType<T, unknown>,
  fallback: T,
): KeptValue<T> {
  const none = JSON.stringify(fallback);
  // What storage held when last read or written, `undefined` before the
  // first read: a module made where there is no storage, as in a unit test,
  // reads only when asked. A write storage refused leaves it, so this tab's
  // value stands until another tab changes the stored one.
  let raw: string | null | undefined;
  let value = fallback;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  /** Read storage again; whether the value changed. Unreadable storage keeps what this tab has. */
  const reread = () => {
    let now: string | null;
    try {
      now = localStorage.getItem(key);
    } catch {
      if (raw === undefined) raw = null;
      return false;
    }
    if (now === raw) return false;
    raw = now;
    value = now === null ? fallback : parsed(now, schema, fallback);
    return true;
  };
  const get = () => {
    if (raw === undefined) reread();
    return value;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const set = (next: T) => {
    if (raw === undefined) reread();
    value = next;
    const text = JSON.stringify(next);
    const kept = text === none ? null : text;
    try {
      if (kept === null) localStorage.removeItem(key);
      else localStorage.setItem(key, kept);
      raw = kept;
    } catch {
      // Not kept past this run; it still applies now.
    }
    emit();
  };
  // What changed is told now: its storage event, when it comes, finds nothing new.
  const fresh = () => {
    if (reread()) emit();
    return value;
  };
  if (typeof window !== 'undefined')
    window.addEventListener('storage', (event) => {
      if ((event.key === key || event.key === null) && reread()) emit();
    });
  return {
    get,
    set,
    fresh,
    update: (change) => {
      reread();
      set(change(value));
    },
    subscribe,
    use: () => useSyncExternalStore(subscribe, get),
  };
}
