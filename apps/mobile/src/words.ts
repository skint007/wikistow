// The phone app's own text, in the language the account chose (`look.ts`),
// or the phone's for System, where the app has it, and in English where it
// doesn't. One catalog a language, as the desktop app's
// menus have (docs/translating.md). `scripts/locales.ts check` holds each to
// English's keys and placeholders.
import { createContext, use } from 'react';
import de from './locales/de.json';
import en from './locales/en.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import it from './locales/it.json';
import ja from './locales/ja.json';
import ko from './locales/ko.json';
import nb from './locales/nb.json';
import ptBR from './locales/pt-BR.json';
import ru from './locales/ru.json';
import zhHans from './locales/zh-Hans.json';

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

/**
 * The catalog for a language as a phone names it, such as `de-AT`,
 * `pt-PT` or `zh-Hans-CN`: its own, or the one for its language, or English.
 */
export function catalogFor(language: string): string {
  if (language in CATALOGS) return language;
  const [base = '', ...rest] = language.split('-');
  // Chinese is written two ways, and the app has the simplified one. The
  // script decides when the phone names it; otherwise the region does, and
  // one that writes the traditional way shouldn't get the simplified.
  if (base === 'zh') {
    if (rest.includes('Hans')) return 'zh-Hans';
    const traditional = rest.some((part) => ['Hant', 'TW', 'HK', 'MO'].includes(part));
    return traditional ? 'en' : 'zh-Hans';
  }
  // Norwegian as phones name it, and Nynorsk, whose readers read Bokmål.
  if (base === 'no' || base === 'nn') return 'nb';
  if (base in CATALOGS) return base;
  const regional = Object.keys(CATALOGS).find((code) => code.startsWith(`${base}-`));
  return regional ?? 'en';
}

/**
 * The catalog the app shows, as `catalogFor` names it: the account's
 * language, or the phone's for System (`look.ts`). The app's root gives it,
 * for what draws the web's words itself, such as the editor's page.
 */
export const ShownLanguage = createContext('en');
export const useShownLanguage = (): string => use(ShownLanguage);

/** The app's text in `language`, with English for anything it lacks. */
export function wordsFor(language: string): Words {
  const catalog = CATALOGS[catalogFor(language)] ?? {};
  return {
    signIn: { ...en.signIn, ...catalog.signIn },
    problem: { ...en.problem, ...catalog.problem },
    account: { ...en.account, ...catalog.account },
    accounts: { ...en.accounts, ...catalog.accounts },
    unlock: { ...en.unlock, ...catalog.unlock },
    biometrics: { ...en.biometrics, ...catalog.biometrics },
    pages: { ...en.pages, ...catalog.pages },
    edit: { ...en.edit, ...catalog.edit },
    search: { ...en.search, ...catalog.search },
    keep: { ...en.keep, ...catalog.keep },
    share: { ...en.share, ...catalog.share },
    searchHints: { ...en.searchHints, ...catalog.searchHints },
    favourites: { ...en.favourites, ...catalog.favourites },
    recent: { ...en.recent, ...catalog.recent },
    searchChips: { ...en.searchChips, ...catalog.searchChips },
    treeExtras: { ...en.treeExtras, ...catalog.treeExtras },
    folderTable: { ...en.folderTable, ...catalog.folderTable },
    moveMessages: { ...en.moveMessages, ...catalog.moveMessages },
    moves: { ...en.moves, ...catalog.moves },
    newTab: { ...en.newTab, ...catalog.newTab },
    daily: { ...en.daily, ...catalog.daily },
    offlineChanges: { ...en.offlineChanges, ...catalog.offlineChanges },
    pageRename: { ...en.pageRename, ...catalog.pageRename },
    sharing: { ...en.sharing, ...catalog.sharing },
    pageActions: { ...en.pageActions, ...catalog.pageActions },
    pageScreen: { ...en.pageScreen, ...catalog.pageScreen },
    reader: { ...en.reader, ...catalog.reader },
    trash: { ...en.trash, ...catalog.trash },
    pageView: { ...en.pageView, ...catalog.pageView },
    manage: { ...en.manage, ...catalog.manage },
    pagePublish: { ...en.pagePublish, ...catalog.pagePublish },
    pageLinks: { ...en.pageLinks, ...catalog.pageLinks },
    pageCopies: { ...en.pageCopies, ...catalog.pageCopies },
    pageHistory: { ...en.pageHistory, ...catalog.pageHistory },
    pageDiscard: { ...en.pageDiscard, ...catalog.pageDiscard },
    transfer: { ...en.transfer, ...catalog.transfer },
    whatsNew: { ...en.whatsNew, ...catalog.whatsNew },
    pageDetach: { ...en.pageDetach, ...catalog.pageDetach },
    security: { ...en.security, ...catalog.security },
    authErrors: { ...en.authErrors, ...catalog.authErrors },
    merge: { ...en.merge, ...catalog.merge },
    vaultKeys: { ...en.vaultKeys, ...catalog.vaultKeys },
    vaultSetup: { ...en.vaultSetup, ...catalog.vaultSetup },
    replaceKeys: { ...en.replaceKeys, ...catalog.replaceKeys },
    replacedKeys: { ...en.replacedKeys, ...catalog.replacedKeys },
    files: { ...en.files, ...catalog.files },
    ownerWork: { ...en.ownerWork, ...catalog.ownerWork },
    comments: { ...en.comments, ...catalog.comments },
    aiModels: { ...en.aiModels, ...catalog.aiModels },
    assistant: { ...en.assistant, ...catalog.assistant },
    commentMarkdown: { ...en.commentMarkdown, ...catalog.commentMarkdown },
    publicMarker: { ...en.publicMarker, ...catalog.publicMarker },
    admin: { ...en.admin, ...catalog.admin },
    you: { ...en.you, ...catalog.you },
    look: { ...en.look, ...catalog.look },
    spaces: { ...en.spaces, ...catalog.spaces },
    emoji: { ...en.emoji, ...catalog.emoji },
    agents: { ...en.agents, ...catalog.agents },
    looks: { ...en.looks, ...catalog.looks },
    plugins: { ...en.plugins, ...catalog.plugins },
    pluginChoices: { ...en.pluginChoices, ...catalog.pluginChoices },
    pluginTrash: { ...en.pluginTrash, ...catalog.pluginTrash },
    pluginMenu: { ...en.pluginMenu, ...catalog.pluginMenu },
    pluginView: { ...en.pluginView, ...catalog.pluginView },
    reading: { ...en.reading, ...catalog.reading },
    spaceMoves: { ...en.spaceMoves, ...catalog.spaceMoves },
    agentWork: { ...en.agentWork, ...catalog.agentWork },
    symbols: { ...en.symbols, ...catalog.symbols },
    pictures: { ...en.pictures, ...catalog.pictures },
    workshop: { ...en.workshop, ...catalog.workshop },
    workshopCommands: { ...en.workshopCommands, ...catalog.workshopCommands },
    spaceImages: { ...en.spaceImages, ...catalog.spaceImages },
    pluginThemes: { ...en.pluginThemes, ...catalog.pluginThemes },
    picks: { ...en.picks, ...catalog.picks },
    recovery: { ...en.recovery, ...catalog.recovery },
    spaceHome: { ...en.spaceHome, ...catalog.spaceHome },
    meaning: { ...en.meaning, ...catalog.meaning },
  };
}

/**
 * `text` with each `{{name}}` replaced by its value. Spaces inside the
 * braces are allowed, as the translation check allows them.
 */
export function filled(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => values[name] ?? whole);
}

/** Why the app isn't signed in, said in `words`. `signedOut` is the server having ended the session. */
export function problemText(
  words: Words,
  problem: import('./sign-in').Problem | { why: 'notKept' | 'signedOut' },
): string {
  const text = words.problem[problem.why];
  if (problem.why === 'address') return filled(text, { example: EXAMPLE });
  if ('server' in problem) return filled(text, { server: problem.server });
  if ('address' in problem) return filled(text, { address: problem.address });
  return text;
}

// The same in every language: an address, not a sentence.
const EXAMPLE = 'https://wiki.example.com';
