/*
 * The language the app shows, for app code that draws its own text. The
 * app sets it as `<html lang>`, a BCP 47 tag such as `en`, `nb` or
 * `zh-Hans`, and changes it there when the person picks another in
 * Settings -> Appearance. App code runs in the app's page, so it reads it
 * there; a script, in its worker, has no page and so no language.
 */
import type { Disposer } from './host.ts';

/** The language the app shows now, or `en` where the page sets none. */
export const appLanguage = (): string => document.documentElement.lang || 'en';

/** Call `listener` with the new language each time the app's changes. Returns what stops it. */
export function onAppLanguageChange(listener: (language: string) => void): Disposer {
  let last = appLanguage();
  const observer = new MutationObserver(() => {
    const now = appLanguage();
    if (now === last) return;
    last = now;
    listener(now);
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return () => observer.disconnect();
}
