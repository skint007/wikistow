/**
 * A built page or script as the phone can take it: with no NUL in it. The
 * app hands each to its WebView as a string, which Android cuts at the
 * first NUL, so a page would load only up to there. The minifier writes
 * the `\0` of a template literal as the character itself, so it is written
 * as an escape again, which means the same in a string, a template literal
 * and a regular expression, but not in `String.raw` or after a backslash,
 * where the minifier has written none.
 */
export const withoutNul = (built: string): string => built.replaceAll('\0', '\\x00');

/**
 * A built script with no preload placeholders: where a lazy module was, the
 * build leaves `__VITE_PRELOAD__`, since Vite 8.4 with a hash after it, for
 * the files to preload. In one file there are none.
 */
export const withoutPreloads = (code: string): string =>
  code.replaceAll(/__VITE_PRELOAD__(?:[\da-f]{32})?/g, 'void 0');

/** The scripts in a built page, and whether each is a module. */
export const scriptsOf = (page: string): { code: string; module: boolean }[] =>
  [...page.matchAll(/<script( type="module")?>([\s\S]*?)<\/script>/g)].map((found) => ({
    module: found[1] !== undefined,
    code: found[2] ?? '',
  }));
