// The app's palettes in the reader's plugins' styles (#1402). Their
// stylesheet (`reader-plugins.css`) is kept in each plugin view's shadow
// root, its `:root` rules on the root's host too. Its palettes' rules, set
// again there, would put Light's tokens over the palette shown, and the
// tokens every palette shares over a plugin theme's. So they go on the reader's document instead, as the
// web's page has them, under `data-theme` (`html[data-theme]`, which the
// app sets to the palette shown), before a plugin theme's stylesheet; every
// shadow root inherits them. The reader's own tokens are only some of the
// web's: a menu's `--popover` is the web's alone.

/**
 * A rule of the app's theme that sets tokens, as written or as built: a
 * palette's (`[data-theme="…"]`, the first with `:root`), the tokens every
 * palette shares (`:root, [data-theme]`), the banners' (`:root`), and
 * Tailwind's (`:root, :host`: type, spacing and corners, which a theme sets
 * too). None stays in a shadow root, where it would be set over the page's.
 */
const PALETTE_RULE =
  /(?:(?::root,\s*)?\[data-theme=(?:"[a-z]+"|[a-z]+)\]|:root,\s*\[data-theme\]|:root,\s*:host|:root)\s*\{[^}]*\}/g;

/**
 * The app's styles (`packages/ui/src/styles/theme.css`, or styles built
 * from it) apart: its rules that set tokens, for the document, and
 * everything else.
 */
export function splitPalettes(css: string): { rest: string; palettes: string } {
  const palettes = css.match(PALETTE_RULE) ?? [];
  // Its palettes', above all: without them, the document would have the reader's tokens only.
  if (!palettes.some((rule) => rule.includes('[data-theme=') && !rule.includes('[data-theme]')))
    throw new Error('theme.css no longer sets its palettes as expected');
  return { rest: css.replace(PALETTE_RULE, ''), palettes: palettes.join('') };
}
