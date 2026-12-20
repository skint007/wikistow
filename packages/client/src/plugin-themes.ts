// Plugins' themes (`manifest.themes`), as each app offers and draws them:
// the web's theme picker and `ThemeProvider` (packages/ui/src/theme), and
// the phone's Appearance (#1270). A theme is a stylesheet over a built-in
// palette, Light for a light base and Midnight slate for a dark one, and
// shows on the device it was chosen on while its plugin is turned on. No
// words, no libsodium: the phone's screens import it statically.

/** A theme an enabled plugin offers, by the plugin and its own ID. */
export type ThemeOption = {
  pluginId: string;
  /** The plugin's name, to tell two themes of the same name apart. */
  pluginName: string;
  id: string;
  name: string;
  base: 'light' | 'dark';
  /** Its stylesheet's path in the plugin's files. */
  stylesheet: string;
};

/** What `themeOptions` reads of a plugin. */
type WithThemes = {
  manifest: {
    id: string;
    name: string;
    themes?: readonly { id: string; name: string; base: 'light' | 'dark'; stylesheet: string }[];
  };
};

/** The themes `plugins` offer, in their order, each plugin's in its manifest's. */
export const themeOptions = (plugins: readonly WithThemes[]): ThemeOption[] =>
  plugins.flatMap(({ manifest }) =>
    (manifest.themes ?? []).map(({ id, name, base, stylesheet }) => ({
      pluginId: manifest.id,
      pluginName: manifest.name,
      id,
      name,
      base,
      stylesheet,
    })),
  );

/** A theme chosen on a device, by its plugin and its own ID. */
export type ThemeChoice = { pluginId: string; themeId: string };

/** The chosen theme among those offered now, or null: its plugin is off, or no longer has it. */
export function chosenTheme<T extends Pick<ThemeOption, 'pluginId' | 'id'>>(
  options: readonly T[],
  chosen: ThemeChoice | null,
): T | null {
  if (!chosen) return null;
  return (
    options.find(({ pluginId, id }) => pluginId === chosen.pluginId && id === chosen.themeId) ??
    null
  );
}

/** A choice as kept, if it reads as one. */
export function readThemeChoice(value: unknown): ThemeChoice | null {
  if (typeof value !== 'object' || value === null) return null;
  const { pluginId, themeId } = value as Record<string, unknown>;
  return typeof pluginId === 'string' && typeof themeId === 'string' ? { pluginId, themeId } : null;
}

/** A selector that sets a theme's tokens: `:root` or `[data-theme]`, as the SDK's guide says to, or `[data-theme="…"]`. */
const TOKEN_SELECTOR =
  /^(?::root|\[\s*data-theme\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*))\s*)?\])$/;

/** Whether `selector` applies on a page whose `data-theme` is `palette`, as the web's page sets it. */
function applies(selector: string, palette: string): boolean {
  const match = TOKEN_SELECTOR.exec(selector);
  if (!match) return false;
  const named = match[1] ?? match[2] ?? match[3];
  return named === undefined || named.trim() === palette;
}

/**
 * The tokens a theme's stylesheet sets (`--name: value`), on `:root` or
 * `[data-theme]`, as a later rule overrides an earlier one, for an app that
 * can't draw its stylesheet, as the phone's own screens; a rule for one
 * palette (`[data-theme="slate"]`) only for `palette`, the one the theme is
 * drawn over, whose name the page has as its `data-theme`. Comments, at-rules'
 * blocks and other rules are passed over, and so is a value that reads
 * another (`var(…)`), which only a stylesheet can work out.
 */
export function themeTokens(css: string, palette: string): Record<string, string> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens: Record<string, string> = {};
  /** The tokens set `!important`, which a later rule without it doesn't override. */
  const important = new Set<string>();
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('{', at);
    if (open === -1) break;
    // A statement at-rule (`@charset "UTF-8";`, `@import …;`) before it is passed over.
    const ends = text.indexOf(';', at);
    if (ends !== -1 && ends < open && text.slice(at, ends).trim().startsWith('@')) {
      at = ends + 1;
      continue;
    }
    const selector = text.slice(at, open).trim();
    // A block's end, counting nested blocks, as an at-rule's, but none in a string.
    let depth = 1;
    let end = open + 1;
    let quote: string | null = null;
    for (; end < text.length && depth > 0; end += 1) {
      const char = text[end];
      if (quote) {
        if (char === '\\') end += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    const body = topLevel(text.slice(open + 1, end - 1));
    const selectors = selector.split(',').map((each) => each.trim());
    if (!selector.startsWith('@') && selectors.some((each) => applies(each, palette))) {
      for (const declaration of body.split(';')) {
        const match = /^\s*--([a-zA-Z0-9-]+)\s*:\s*([\s\S]+?)\s*$/.exec(declaration);
        if (!match) continue;
        const [, name, value] = match;
        if (!name || !value) continue;
        const marked = /\s*!\s*important$/i.test(value);
        if (important.has(name) && !marked) continue;
        if (marked) important.add(name);
        tokens[name] = value.replace(/\s*!\s*important$/i, '');
      }
    }
    at = end;
  }
  // The value that holds, as the page works it out; one that reads another
  // token, which only a stylesheet can work out, is left to the palette.
  return Object.fromEntries(Object.entries(tokens).filter(([, value]) => !/var\(/i.test(value)));
}

/**
 * A rule's own declarations, without the blocks nested in it (`@media`,
 * `&:hover`), which hold only where those apply.
 */
function topLevel(body: string): string {
  let out = '';
  let depth = 0;
  /** Where the declaration being read starts in `out`: a nested block's prelude goes with it. */
  let from = 0;
  /** The quote a string read now opened with, and whether the character before was its escape. */
  let quote: string | null = null;
  let escaped = false;
  for (const char of body) {
    if (quote) {
      if (depth === 0) out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      if (depth === 0) out += char;
      continue;
    }
    if (depth > 0) {
      if (char === '{') depth += 1;
      else if (char === '}' && --depth === 0) from = out.length;
      continue;
    }
    if (char === '{') {
      out = out.slice(0, from);
      depth = 1;
      continue;
    }
    out += char;
    if (char === ';') from = out.length;
  }
  return out;
}
