// Checks the translations against English (docs/translating.md):
//
//   node scripts/locales.ts check              CI: fails on a broken translation
//   node scripts/locales.ts check --complete   before a release: fails on a missing one too
//   node scripts/locales.ts missing nb         lists the English keys nb has no text for
//
// The app's catalogs are packages/ui/src/locales/<language>/<namespace>.json,
// the desktop menus' apps/desktop/src/locales/<language>.json. English is
// the source. Every other language's text must:
//
// - be at a key English has (a plural form at a key whose English is plural);
// - keep English's {{placeholders}}, $t(nesting) and <tags>, no more and no fewer
//   (a plural's `one` form may leave out {{count}}, as "One page" does);
// - have each plural form its language needs (`Intl.PluralRules`);
// - not be empty.
//
// A language listed as shipped in packages/ui/src/locales/languages.json may
// miss no key; one not shipped yet may, and shows English there, unless
// `--complete` is given.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const UI = 'packages/ui/src/locales';
const DESKTOP = 'apps/desktop/src/locales';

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
): { problems: string[]; missing: string[] } {
  const problems: string[] = [];
  // English's plural keys by base, with the union of what its forms keep.
  const englishPlurals = new Map<string, string[]>();
  for (const [key, text] of english) {
    const p = plural(key);
    if (!p) continue;
    const before = englishPlurals.get(p.base) ?? [];
    englishPlurals.set(p.base, [...new Set([...before, ...kept(text)])].sort());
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
      const has = kept(text);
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
    const wanted = kept(source);
    const has = kept(text);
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

/** Every catalog pair to compare: its name, English and the language's (empty where it has none). */
async function* catalogs(languages: readonly Language[]) {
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
    const desktop = `${DESKTOP}/${language.code}.json`;
    yield {
      language,
      name: `desktop ${language.code}`,
      english: flatten(await readJson(`${DESKTOP}/en.json`)),
      translated: (await exists(desktop))
        ? flatten(await readJson(desktop))
        : new Map<string, string>(),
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
  const desktop = (await readdir(join(root, DESKTOP)))
    .filter((name) => name.endsWith('.json') && !codes.has(name.slice(0, -'.json'.length)))
    .map((name) => `${DESKTOP}/${name}`);
  return [...ui, ...desktop];
}

async function main(args: readonly string[]) {
  const languages = (await readJson(`${UI}/languages.json`)) as unknown as Language[];
  const [command, ...rest] = args;
  if (command === 'missing') {
    const code = rest[0];
    const language = languages.find((each) => each.code === code);
    if (!language) throw new Error(`No such language: ${code ?? '(none given)'}`);
    for await (const pair of catalogs([language]))
      for (const key of compare(code!, pair.english, pair.translated).missing)
        process.stdout.write(`${pair.name}: ${key}\n`);
    return;
  }
  if (command !== 'check')
    throw new Error('Usage: node scripts/locales.ts check [--complete] | missing <language>');
  const complete = rest.includes('--complete');
  const problems = (await strays(languages)).map(
    (path) => `${path} isn't a listed language or an English namespace`,
  );
  const unfinished = new Map<string, number>();
  for await (const pair of catalogs(languages)) {
    const found = compare(pair.language.code, pair.english, pair.translated);
    problems.push(...found.problems);
    if (found.missing.length === 0) continue;
    if (pair.language.shipped || complete)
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
