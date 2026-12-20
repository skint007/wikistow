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

/** Each element a view is drawn in, in a shadow root, which takes the page's `data-theme`. */
const marked = new Set<HTMLElement>();

/**
 * Give `element`, the root of what a shadow root draws, the page's palette
 * name, as its `data-theme`, and again as it changes (`remark`): the app's
 * dark variants (`dark:`) go by an ancestor's, which a shadow root's own
 * elements can't see past their host.
 */
export function markTheme(element: HTMLElement) {
  marked.add(element);
  const theme = document.documentElement.dataset['theme'];
  if (theme) element.dataset['theme'] = theme;
}

/** `element` is drawn no more: let go now, as one of many a document makes in turn. */
export function unmarkTheme(element: HTMLElement) {
  marked.delete(element);
}

/** The page's palette changed: every element marked takes its name; those gone are let go. */
export function remark() {
  const theme = document.documentElement.dataset['theme'];
  for (const element of marked) {
    // Its host left the page, as a view undone: drawn no more.
    const root = element.getRootNode();
    if (root instanceof ShadowRoot && !root.host.isConnected) {
      marked.delete(element);
      continue;
    }
    if (theme) element.dataset['theme'] = theme;
    else delete element.dataset['theme'];
  }
}
