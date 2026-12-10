// Checks the translations against English (docs/translating.md):
//
//   node scripts/locales.ts check              CI: fails on a broken translation
//   node scripts/locales.ts check --complete   before a release: fails on a missing one too
//   node scripts/locales.ts missing nb         lists the English keys nb has no text for
//
// The app's catalogs are packages/ui/src/locales/<language>/<namespace>.json,
// the desktop menus' apps/desktop/src/locales/<language>.json, the phone
// app's apps/mobile/src/locales/<language>.json, and the web
// clipper's apps/clipper/src/_locales/<language>/messages.json, the
// browser's own format, under Chrome's names for the languages (pt_BR,
// zh_CN). English is the source. Every other language's text must:
//
// - be at a key English has (a plural form at a key whose English is plural);
// - keep English's {{placeholders}}, $t(nesting) and <tags>, no more and no fewer
//   (a plural's `one` form may leave out {{count}}, as "One page" does), or
//   in the clipper's, its $1 and $NAME$ placeholders, each defined as
//   English defines it, in every plural form;
// - have each plural form its language needs (`Intl.PluralRules`);
// - not be empty.
//
// A language listed as shipped in packages/ui/src/locales/languages.json may
// miss no key; one not shipped yet may, and shows English there, unless
// `--complete` is given. Each listed language's clipper catalog must be
// there, whole, its `language` message the language's code: the browser
// shows whatever languages the extension has.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const UI = 'packages/ui/src/locales';
const DESKTOP = 'apps/desktop/src/locales';
const MOBILE = 'apps/mobile/src/locales';
const CLIPPER = 'apps/clipper/src/_locales';

export type Catalog = { [key: string]: string | Catalog };
type Language = { code: string; english: string; shipped: boolean };

const PLURAL = /_(zero|one|two|few|many|other)$/;
const KEPT = /\{\{([^}]*)\}\}|\$t\(([^)]*)\)|<(\/?)([\w-]*)\s*(\/?)>/g;

/** Every string of a catalog by its dotted key. */
export function flatten(catalog: Catalog, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(path, value);
    else for (const [inner, text] of flatten(value, path)) out.set(inner, text);
  }
  return out;
}

/** A placeholder's name and formatter, spaced alike: `{{ n, number }}` is `{{n,number}}`. */
const placeholder = (inner: string) => {
  const comma = inner.indexOf(',');
  return comma < 0
    ? inner.trim()
    : `${inner.slice(0, comma).trim()},${inner.slice(comma + 1).trim()}`;
};

/**
 * What a string must keep as it is, sorted: placeholders with their
 * formatters (`placeholder`: only the spaces around the name and its first
 * comma may differ), nesting and tags.
 */
export function kept(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(KEPT)) {
    if (match[1] !== undefined) found.push(`{{${placeholder(match[1])}}}`);
    else if (match[2] !== undefined) found.push(`$t(${match[2]})`);
    else found.push(`<${match[3]}${match[4]}${match[5]}>`);
  }
  return found.sort();
}

/**
 * Whether a string's tags nest: each closing tag closes the latest one
 * still open, and none is left open. `<br/>` closes itself.
 */
export function nests(text: string): boolean {
  const open: string[] = [];
  for (const match of text.matchAll(KEPT)) {
    const [, , , closing, name, self] = match;
    if (name === undefined || self === '/') continue;
    if (closing === '/') {
      if (open.pop() !== name) return false;
    } else open.push(name);
  }
  return open.length === 0;
}

/**
 * What a clipper message must keep as it is, sorted: its named
 * placeholders (`$NAME$`, named alike in any case) and its numbered ones
 * (`$1`, read whole: `$10` isn't `$1`). `$$` is a dollar sign.
 */
export function keptMessage(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\$\$|\$([\w@]+)\$|\$(\d+)/g)) {
    if (match[1] !== undefined) found.push(`$${match[1].toLowerCase()}$`);
    else if (match[2] !== undefined) found.push(`$${match[2]}`);
  }
  return found.sort();
}

/** A clipper catalog: each message by its name (`_locales/<language>/messages.json`). */
export type Messages = Record<
  string,
  {
    message: string;
    description?: string;
    placeholders?: Record<string, { content: string; example?: string }>;
  }
>;

/** Every message of a clipper catalog by its name. */
export const messageTexts = (messages: Messages) =>
  new Map(Object.entries(messages).map(([key, value]) => [key, value.message] as const));

const placeholdersOf = (entry: Messages[string]) =>
  Object.entries(entry.placeholders ?? {})
    .map(([name, { content }]) => `${name.toLowerCase()}=${content}`)
    .sort();

/**
 * What is wrong with a clipper catalog beyond its text, which the browser
 * would refuse or show wrong: a name it doesn't take, a `$NAME$` the
 * message doesn't define, and, given English's, a placeholder defined
 * other than as English defines it (a plural form English lacks, such as
 * Russian's `few`, is defined as its base's `other` form is).
 */
export function messageProblems(
  language: string,
  messages: Messages,
  english?: Messages,
): string[] {
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(messages)) {
    const at = `${language}: ${key}`;
    if (!/^[A-Za-z0-9_]+$/.test(key)) problems.push(`${at} isn't a name the browser takes`);
    if (typeof entry?.message !== 'string') {
      problems.push(`${at} has no message`);
      continue;
    }
    // Chrome refuses to load the extension over any of these.
    if (entry.description !== undefined && typeof entry.description !== 'string')
      problems.push(`${at} has a description that isn't text`);
    if (entry.placeholders !== undefined) {
      const isObject = (value: unknown) =>
        typeof value === 'object' && value !== null && !Array.isArray(value);
      if (!isObject(entry.placeholders)) {
        problems.push(`${at} has placeholders that aren't an object`);
        continue;
      }
      const bad = Object.entries(entry.placeholders).filter(
        ([, value]) => !isObject(value) || typeof value.content !== 'string',
      );
      if (bad.length > 0) {
        problems.push(`${at}: placeholder ${bad.map(([name]) => name).join(', ')} has no content`);
        continue;
      }
    }
    const defined = new Set(
      Object.keys(entry.placeholders ?? {}).map((name) => name.toLowerCase()),
    );
    for (const each of keptMessage(entry.message))
      if (each.endsWith('$') && !defined.has(each.slice(1, -1)))
        problems.push(`${at} uses ${each} but doesn't define it`);
    if (!english) continue;
    const p = plural(key);
    const source = english[key] ?? (p ? english[`${p.base}_other`] : undefined);
    if (!source) continue;
    const wanted = placeholdersOf(source);
    const has = placeholdersOf(entry);
    if (!same(has, wanted))
      problems.push(
        `${at} defines ${has.join(' ') || 'no placeholders'}; English defines ${wanted.join(' ') || 'none'}`,
      );
  }
  return problems;
}

/**
 * Whether a clipper catalog's `language` message is its language's code,
 * which the extension picks plural forms by (`Intl.PluralRules` throws on
 * one such as `pt_BR`).
 */
export function taggedAs(name: string, messages: Messages, code: string): string[] {
  const tag = messages['language']?.message;
  if (tag === undefined || tag === code) return [];
  return [`${name}: language is "${tag}", not "${code}"`];
}

/** The clipper's folder for a language: Chrome's name for it. */
export const clipperFolder = (code: string) =>
  code === 'zh-Hans' ? 'zh_CN' : code.replace('-', '_');

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((each, i) => each === b[i]);

/** A key without its plural suffix, and the suffix. */
const plural = (key: string) => {
  const match = PLURAL.exec(key);
  return match ? { base: key.slice(0, match.index), form: match[1]! } : null;
};

/**
 * What is wrong with one language's catalog, given English's. `missing`
 * are English keys it has no text for, plural keys by their base.
 */
export function compare(
  language: string,
  english: Map<string, string>,
  translated: Map<string, string>,
  keep: (text: string) => string[] = kept,
): { problems: string[]; missing: string[] } {
  const problems: string[] = [];
  // English's plural keys by base, with the union of what its forms keep.
  const englishPlurals = new Map<string, string[]>();
  for (const [key, text] of english) {
    const p = plural(key);
    if (!p) continue;
    const before = englishPlurals.get(p.base) ?? [];
    englishPlurals.set(p.base, [...new Set([...before, ...keep(text)])].sort());
  }
  const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories as string[];
  const seenPlurals = new Map<string, Set<string>>();
  for (const [key, text] of translated) {
    const p = plural(key);
    const at = `${language}: ${key}`;
    if (text.trim() === '') problems.push(`${at} is empty`);
    if (!nests(text)) problems.push(`${at}: its tags don't nest`);
    if (p && englishPlurals.has(p.base)) {
      if (!forms.includes(p.form)) problems.push(`${at}: ${language} has no "${p.form}" form`);
      seenPlurals.set(p.base, (seenPlurals.get(p.base) ?? new Set()).add(p.form));
      const wanted = englishPlurals.get(p.base)!;
      const has = keep(text);
      // The app's count. The clipper's `$COUNT$` is kept in every form, as
      // a language's `one` may cover other counts too (Russian's, 21).
      const isCount = (each: string) => each === '{{count}}' || each.startsWith('{{count,');
      const allowed = p.form === 'one' ? wanted.filter((each) => !isCount(each)) : wanted;
      if (!same(has, wanted) && !same(has, allowed))
        problems.push(
          `${at} keeps ${has.join(' ') || 'nothing'}; English keeps ${wanted.join(' ')}`,
        );
      continue;
    }
    const source = english.get(key);
    if (source === undefined) {
      problems.push(`${at} isn't an English key`);
      continue;
    }
    const wanted = keep(source);
    const has = keep(text);
    if (!same(has, wanted))
      problems.push(
        `${at} keeps ${has.join(' ') || 'nothing'}; English keeps ${wanted.join(' ') || 'nothing'}`,
      );
  }
  for (const [base, seen] of seenPlurals) {
    const lacking = forms.filter((form) => !seen.has(form));
    if (lacking.length > 0)
      problems.push(`${language}: ${base} lacks the plural forms ${lacking.join(', ')}`);
  }
  const missing: string[] = [];
  for (const key of english.keys()) {
    const p = plural(key);
    if (p) {
      if (!seenPlurals.has(p.base) && !missing.includes(p.base)) missing.push(p.base);
    } else if (!translated.has(key)) missing.push(key);
  }
  return { problems, missing };
}

const readJson = async (path: string) =>
  JSON.parse(await readFile(join(root, path), 'utf8')) as Catalog;

const exists = async (path: string) =>
  readFile(join(root, path)).then(
    () => true,
    () => false,
  );

const readMessages = async (path: string) => (await readJson(path)) as unknown as Messages;

/**
 * Every catalog pair to compare: its name, English and the language's
 * (empty where it has none), what a string keeps, and what else is wrong
 * with the language's.
 */
async function* catalogs(languages: readonly Language[]): AsyncGenerator<{
  language: Language;
  name: string;
  english: Map<string, string>;
  translated: Map<string, string>;
  keep?: (text: string) => string[];
  problems?: string[];
  /** Whether it may miss no key, though its language isn't shipped. */
  complete?: boolean;
}> {
  const namespaces = (await readdir(join(root, UI, 'en')))
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length));
  for (const language of languages) {
    if (language.code === 'en') continue;
    for (const namespace of namespaces) {
      const path = `${UI}/${language.code}/${namespace}.json`;
      yield {
        language,
        name: `${language.code}/${namespace}`,
        english: flatten(await readJson(`${UI}/en/${namespace}.json`)),
        translated: (await exists(path))
          ? flatten(await readJson(path))
          : new Map<string, string>(),
      };
    }
    // One file a language: the desktop app's menus, and the phone app.
    for (const [app, folder] of [
      ['desktop', DESKTOP],
      ['phone', MOBILE],
    ] as const) {
      const path = `${folder}/${language.code}.json`;
      yield {
        language,
        name: `${app} ${language.code}`,
        english: flatten(await readJson(`${folder}/en.json`)),
        translated: (await exists(path))
          ? flatten(await readJson(path))
          : new Map<string, string>(),
      };
    }
    const english = await readMessages(`${CLIPPER}/en/messages.json`);
    const clipper = `${CLIPPER}/${clipperFolder(language.code)}/messages.json`;
    const messages = (await exists(clipper)) ? await readMessages(clipper) : {};
    yield {
      language,
      name: `clipper ${language.code}`,
      english: messageTexts(english),
      translated: messageTexts(messages),
      keep: keptMessage,
      problems: [
        ...messageProblems(`clipper ${language.code}`, messages, english),
        ...taggedAs(`clipper ${language.code}`, messages, language.code),
      ],
      // The browser shows whatever language the extension has, with no
      // picker to hold one back: each listed language ships whole.
      complete: true,
    };
  }
}

/** Catalog folders and files for a language the list doesn't have. */
async function strays(languages: readonly Language[]): Promise<string[]> {
  const codes = new Set(languages.map((each) => each.code));
  const folders = (await readdir(join(root, UI), { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  const ui = folders
    .filter((entry) => !codes.has(entry.name))
    .map((entry) => `${UI}/${entry.name}`);
  // A catalog under a name English has no namespace for never loads.
  const namespaces = new Set(await readdir(join(root, UI, 'en')));
  for (const folder of folders.filter((entry) => codes.has(entry.name)))
    for (const name of await readdir(join(root, UI, folder.name)))
      if (!namespaces.has(name)) ui.push(`${UI}/${folder.name}/${name}`);
  const oneFile: string[] = [];
  for (const folder of [DESKTOP, MOBILE]) {
    for (const name of await readdir(join(root, folder)))
      if (name.endsWith('.json') && !codes.has(name.slice(0, -'.json'.length)))
        oneFile.push(`${folder}/${name}`);
  }
  // The clipper's folders are Chrome's names for the languages.
  const clipperFolders = new Set(languages.map((each) => clipperFolder(each.code)));
  const clipper = (await readdir(join(root, CLIPPER), { withFileTypes: true }))
    .filter((entry) => !entry.isDirectory() || !clipperFolders.has(entry.name))
    .map((entry) => `${CLIPPER}/${entry.name}`);
  return [...ui, ...oneFile, ...clipper];
}

/**
 * What is wrong with the clipper's English, which the browser shows as it
 * is: what the other languages are checked for, but against itself (no
 * empty text, each of English's plural forms), as no picker holds it back.
 */
async function clipperSource(): Promise<string[]> {
  const english = await readMessages(`${CLIPPER}/en/messages.json`);
  const texts = messageTexts(english);
  return [
    ...messageProblems('clipper en', english),
    ...taggedAs('clipper en', english, 'en'),
    ...compare('en', texts, texts, keptMessage).problems.map((each) => `clipper ${each}`),
  ];
}

/** A listed language's clipper folder without its catalog, which stops the browser loading the extension. */
async function clipperFolders(languages: readonly Language[]): Promise<string[]> {
  const listed = new Set(['en', ...languages.map((each) => clipperFolder(each.code))]);
  const problems: string[] = [];
  for (const entry of await readdir(join(root, CLIPPER), { withFileTypes: true })) {
    if (!entry.isDirectory() || !listed.has(entry.name)) continue;
    const path = `${CLIPPER}/${entry.name}/messages.json`;
    if (!(await exists(path)))
      problems.push(`${path} is missing, so the browser won't load the extension`);
  }
  return problems;
}

async function main(args: readonly string[]) {
  const languages = (await readJson(`${UI}/languages.json`)) as unknown as Language[];
  const [command, ...rest] = args;
  if (command === 'missing') {
    const code = rest[0];
    const language = languages.find((each) => each.code === code);
    if (!language) throw new Error(`No such language: ${code ?? '(none given)'}`);
    for await (const pair of catalogs([language]))
      for (const key of compare(code!, pair.english, pair.translated, pair.keep).missing)
        process.stdout.write(`${pair.name}: ${key}\n`);
    return;
  }
  if (command !== 'check')
    throw new Error('Usage: node scripts/locales.ts check [--complete] | missing <language>');
  const complete = rest.includes('--complete');
  const problems = (await strays(languages)).map(
    (path) => `${path} isn't a listed language or an English namespace`,
  );
  problems.push(...(await clipperSource()), ...(await clipperFolders(languages)));
  const unfinished = new Map<string, number>();
  for await (const pair of catalogs(languages)) {
    const found = compare(pair.language.code, pair.english, pair.translated, pair.keep);
    problems.push(...(pair.problems ?? []), ...found.problems);
    if (found.missing.length === 0) continue;
    if (pair.language.shipped || pair.complete || complete)
      problems.push(...found.missing.map((key) => `${pair.name}: missing ${key}`));
    else
      unfinished.set(
        pair.language.code,
        (unfinished.get(pair.language.code) ?? 0) + found.missing.length,
      );
  }
  for (const [code, count] of unfinished)
    process.stdout.write(`note: ${code} isn't shipped and lacks ${count} keys, shown in English\n`);
  for (const problem of problems) process.stdout.write(`${problem}\n`);
  if (problems.length > 0) process.exit(1);
  process.stdout.write('Translations check out.\n');
}

if (import.meta.main) await main(process.argv.slice(2));
