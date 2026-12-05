import i18next, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import settings from '../locales/en/settings.json';
import { PSEUDO, type ShownLanguage } from './languages';
import { pseudo } from './pseudo';

/**
 * The English catalogs, one namespace per area of the app, bundled so the
 * app draws in English with nothing to load. They are the source every
 * other language translates, and the keys' types come from them
 * (`i18next.d.ts`). See docs/translating.md.
 */
export const ENGLISH = { settings } as const;
export type Namespace = keyof typeof ENGLISH;
export const NAMESPACES = Object.keys(ENGLISH) as Namespace[];

/** Every other language's catalogs, each loaded the first time that language is shown. */
const CATALOGS = import.meta.glob<{ default: ResourceKey }>([
  '../locales/*/*.json',
  '!../locales/en/*.json',
]);

const backend: BackendModule = {
  type: 'backend',
  init() {},
  read(language, namespace, callback) {
    if (language === PSEUDO) {
      const english = ENGLISH[namespace as Namespace] as ResourceKey | undefined;
      return callback(null, english ? pseudo(english) : {});
    }
    const load = CATALOGS[`../locales/${language}/${namespace}.json`];
    // A language without this namespace yet shows its English (`fallbackLng`).
    if (!load) return callback(null, {});
    load().then(
      (module) => callback(null, module.default),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), null),
    );
  },
};

/**
 * The app's one i18next instance. Components read it through `useT`,
 * never i18next's global, so a test that draws one component gets English
 * without setting anything up. It starts in English, in step; the
 * `LanguageProvider` switches it to the person's language.
 */
export const i18n = i18next.createInstance();
void i18n
  .use(backend)
  .use(initReactI18next)
  .init({
    lng: 'en',
    fallbackLng: 'en',
    ns: NAMESPACES,
    defaultNS: 'settings',
    resources: { en: ENGLISH },
    partialBundledLanguages: true,
    initAsync: false,
    // React escapes what it draws already.
    interpolation: { escapeValue: false },
    returnEmptyString: false,
    // Switching language loads every namespace before it switches, so
    // nothing waits; the first paint waits in `languageReady` instead.
    react: { useSuspense: false },
  });

/** The text of `namespace` in the language shown, redrawing the component when it changes. */
export const useT = <N extends Namespace>(namespace: N) => useTranslation(namespace, { i18n });

/** Switch the text shown, once every namespace of `language` has loaded. */
export const showLanguage = async (language: ShownLanguage) => {
  if (i18n.language !== language) await i18n.changeLanguage(language);
};
