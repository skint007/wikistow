// The text of the desktop app's own menus, and the clip refusals it sends
// the web clipper, in the language the pages show (`setLanguage` on the
// bridge). The pages' text is the web app's; this is only what main says. Roles such as Undo and Hide on a Mac's menu are
// the system's, in the system's language. See docs/translating.md.
import de from './locales/de.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import fr from './locales/fr.json' with { type: 'json' };
import it from './locales/it.json' with { type: 'json' };
import ja from './locales/ja.json' with { type: 'json' };
import ko from './locales/ko.json' with { type: 'json' };
import nb from './locales/nb.json' with { type: 'json' };
import ptBR from './locales/pt-BR.json' with { type: 'json' };
import ru from './locales/ru.json' with { type: 'json' };
import zhHans from './locales/zh-Hans.json' with { type: 'json' };

export type Words = typeof en;

type Partial2<T> = { [K in keyof T]?: { [L in keyof T[K]]?: string } };

const CATALOGS: Record<string, Partial2<Words>> = {
  en,
  es,
  fr,
  de,
  'pt-BR': ptBR,
  it,
  'zh-Hans': zhHans,
  ja,
  ko,
  ru,
  nb,
};

/** Main's text in `language`, with English for any it lacks, or for a language it doesn't have. */
export function wordsFor(language: string): Words {
  const catalog = CATALOGS[language] ?? {};
  return {
    menu: { ...en.menu, ...catalog.menu },
    context: { ...en.context, ...catalog.context },
    clip: { ...en.clip, ...catalog.clip },
    accounts: { ...en.accounts, ...catalog.accounts },
  };
}

export const ENGLISH: Words = en;
