import i18next, { type BackendModule, type ResourceKey } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import editor from '../locales/en/editor.json';
import page from '../locales/en/page.json';
import plugins from '../locales/en/plugins.json';
import routes from '../locales/en/routes.json';
import settings from '../locales/en/settings.json';
import sharing from '../locales/en/sharing.json';
import shell from '../locales/en/shell.json';
import { PSEUDO, type ShownLanguage } from './languages';
import { pseudo } from './pseudo';

/**
 * The English catalogs, one namespace per area of the app, bundled so the
 * app draws in English with nothing to load. They are the source every
 * other language translates, and the keys' types come from them
 * (`i18next.d.ts`). Each namespace belongs to one area of the app, listed
 * in docs/translating.md.
 */
export const ENGLISH = { shell, settings, page, editor, sharing, plugins, routes } as const;
export type Namespace = keyof typeof ENGLISH;
export const NAMESPACES = Object.keys(ENGLISH) as Namespace[];

/** Every other language's catalogs, each loaded the first time that language is shown. */
const CATALOGS = import.meta.glob<{ default: ResourceKey }>([
  '../locales/*/*.json',
  '!../locales/en/*.json',
]);

/** `<language> <namespace>` of each catalog whose last load failed. */
const unloaded = new Set<string>();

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
    const at = `${language} ${namespace}`;
    load().then(
      (module) => {
        unloaded.delete(at);
        callback(null, module.default);
      },
      (error: unknown) => {
        unloaded.add(at);
        callback(error instanceof Error ? error : new Error(String(error)), null);
      },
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

/** The language the latest `showLanguage` asked for. */
let wanted: ShownLanguage = 'en';

/**
 * Switch the text shown to `language`, once every namespace of it has
 * loaded. Says which language shows then: English if one of its catalogs
 * won't load, and `latest: false` if a later call asked for another
 * language, whose call then decides.
 */
export async function showLanguage(
  language: ShownLanguage,
): Promise<{ shown: ShownLanguage; latest: boolean }> {
  wanted = language;
  // Always asked, even for the language i18next has now: it may be on its
  // way to another, and only the latest call's language shows.
  await i18n.changeLanguage(language);
  if (wanted !== language) return { shown: language, latest: false };
  if (![...unloaded].some((at) => at.startsWith(`${language} `)))
    return { shown: language, latest: true };
  await i18n.changeLanguage('en');
  return { shown: 'en', latest: wanted === language };
}
