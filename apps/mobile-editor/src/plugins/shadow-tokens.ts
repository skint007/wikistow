// The app's palettes in the reader's plugins' styles (#1402). Their
// stylesheet (`reader-plugins.css`) is kept in each plugin view's shadow
// root, its `:root` rules on the root's host too. Its palettes' rules, set
// again there, would put Light's tokens over the palette shown, and over a
// plugin's theme. So they go on the reader's document instead, as the
// web's page has them, under `data-theme` (`html[data-theme]`, which the
// app sets to the palette shown), before a plugin theme's stylesheet; every
// shadow root inherits them. The reader's own tokens are only some of the
// web's: a menu's `--popover` is the web's alone.

/**
 * A palette's rule in the app's theme, as written or as built:
 * `[data-theme="…"]`, the first with `:root`.
 */
const PALETTE_RULE = /(?::root,\s*)?\[data-theme=(?:"[a-z]+"|[a-z]+)\]\s*\{[^}]*\}/g;

/**
 * The app's styles (`packages/ui/src/styles/theme.css`, or styles built
 * from it) apart: its palettes' rules, and everything else.
 */
export function splitPalettes(css: string): { rest: string; palettes: string } {
  const palettes = css.match(PALETTE_RULE) ?? [];
  if (palettes.length === 0) throw new Error('theme.css no longer sets its palettes as expected');
  return { rest: css.replace(PALETTE_RULE, ''), palettes: palettes.join('') };
}
