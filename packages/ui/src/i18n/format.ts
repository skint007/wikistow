/**
 * The locale the app writes dates, numbers and lists for, set by the
 * `LanguageProvider`: undefined, the device's own, under `System`; else the
 * language chosen. Pass it to `toLocaleString` and `Intl` wherever they
 * took `undefined`. Text drawn already keeps its old format until it next
 * draws.
 */
let locale: string | undefined;

export const formatLocale = (): string | undefined => locale;

export function setFormatLocale(next: string | undefined) {
  locale = next;
}

/**
 * One `Intl` formatter per locale, made the first time it's asked for, for
 * formatters kept for a module's life, as a sort's collator.
 */
export function perLocale<T>(make: (locale: string | undefined) => T): () => T {
  const made = new Map<string | undefined, T>();
  return () => {
    const at = locale;
    let formatter = made.get(at);
    if (formatter === undefined) {
      formatter = make(at);
      made.set(at, formatter);
    }
    return formatter;
  };
}
