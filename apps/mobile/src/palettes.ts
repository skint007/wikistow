// The web app's palettes (`packages/ui/src/styles/theme.css`), by the
// same names, as the phone draws them (#1263): its native screens' colours
// (`Colors`), and the tokens a page in a WebView takes. Plain data, with no
// React Native in it, so the reader's page and Node's tests use it too.
import { themeTokens } from '@wikistow/client/plugin-themes';
import type { accountRoutes } from '@wikistow/contracts';

/** A palette's choice, as the account keeps it: `system` follows the phone. */
export type ThemeChoice = (typeof accountRoutes.THEMES)[number];
/** A palette drawn: the choice, with `system` worked out. */
export type Palette = Exclude<ThemeChoice, 'system'>;

/**
 * The web's tokens the phone draws with, as theme.css sets them for each
 * palette (scripts/test/phone-palettes.test.ts holds them to it). `line` is the phone's own:
 * the edge of a card or field, darker than the web's border in Light, as
 * the phone's rows have no hover to show where they are.
 */
const TOKENS = {
  light: {
    background: '#f4f1ec',
    foreground: '#2d2a26',
    card: '#ffffff',
    border: '#ece6dc',
    muted: '#f4f1ec',
    'muted-foreground': '#71695f',
    'subtle-foreground': '#6b645a',
    primary: '#c8461a',
    'primary-foreground': '#ffffff',
    'primary-soft': '#fff0ea',
    'primary-ink': '#c2410c',
    destructive: '#c92a2a',
    highlight: '#fff3a3',
    'highlight-red': '#ffe0e0',
    'highlight-orange': '#ffe5cc',
    'highlight-yellow': '#fff3a3',
    'highlight-green': '#dcf5e1',
    'highlight-blue': '#dde9ff',
    'highlight-purple': '#ece3ff',
    'text-red': '#b42323',
    'text-orange': '#a8390b',
    'text-yellow': '#8f5b00',
    'text-green': '#1f7a45',
    'text-blue': '#2b5fb4',
    'text-purple': '#6d3fc0',
    'alert-note': '#2b5fb4',
    'alert-important': '#6d3fc0',
    'alert-caution': '#b02525',
    'status-published': '#e3f6e9',
    'status-published-foreground': '#1f7a45',
    'status-draft': '#fff3d6',
    'status-draft-foreground': '#9a6200',
    'code-title': '#2b5fb4',
    table: '#faf8f4',
    'table-head': '#f1ece4',
    note: '#fff7c2',
    'note-foreground': '#5c4a00',
    strong: '#2d2a26',
    'strong-foreground': '#ffffff',
    'update-dot': '#2563eb',
    'draft-dot': '#d97706',
    'folder-green': '#e3f6e9',
    'folder-orange': '#ffeedd',
    'folder-blue': '#e4eeff',
    'folder-pink': '#fde6ef',
    'folder-purple': '#efe8ff',
    cover:
      'radial-gradient(circle at 20% 30%, #ffd8a8 0, transparent 55%), radial-gradient(circle at 80% 20%, #ffc9c9 0, transparent 50%), linear-gradient(120deg, #ffe8cc, #fff4e6)',
    line: '#d9d1c4',
  },
  slate: {
    background: '#0a0f1c',
    foreground: '#e2e8f0',
    card: '#111a2b',
    border: '#1f2a3d',
    muted: '#1a2436',
    'muted-foreground': '#8a98b0',
    'subtle-foreground': '#a3b0c6',
    primary: '#2dd4bf',
    'primary-foreground': '#04201c',
    'primary-soft': 'rgba(45, 212, 191, 0.13)',
    'primary-ink': '#5eead4',
    destructive: '#f87171',
    highlight: 'rgba(250, 204, 21, 0.26)',
    'highlight-red': 'rgba(248, 113, 113, 0.26)',
    'highlight-orange': 'rgba(251, 146, 60, 0.26)',
    'highlight-yellow': 'rgba(250, 204, 21, 0.26)',
    'highlight-green': 'rgba(74, 222, 128, 0.22)',
    'highlight-blue': 'rgba(96, 165, 250, 0.28)',
    'highlight-purple': 'rgba(167, 139, 250, 0.3)',
    'text-red': '#fca5a5',
    'text-orange': '#fdba74',
    'text-yellow': '#fde047',
    'text-green': '#86efac',
    'text-blue': '#93c5fd',
    'text-purple': '#c4b5fd',
    'alert-note': '#8ab4f8',
    'alert-important': '#c4b5fd',
    'alert-caution': 'var(--destructive)',
    'status-published': 'rgba(74, 222, 128, 0.12)',
    'status-published-foreground': '#86efac',
    'status-draft': 'rgba(251, 191, 36, 0.12)',
    'status-draft-foreground': '#fcd34d',
    'code-title': '#8ab4f8',
    table: '#0f1727',
    'table-head': '#1a2436',
    note: '#2b2a17',
    'note-foreground': '#efe2a0',
    strong: '#e2e8f0',
    'strong-foreground': '#0a0f1c',
    'update-dot': '#60a5fa',
    'draft-dot': '#f59e0b',
    'folder-green': 'rgba(74, 222, 128, 0.14)',
    'folder-orange': 'rgba(251, 146, 60, 0.16)',
    'folder-blue': 'rgba(96, 165, 250, 0.17)',
    'folder-pink': 'rgba(244, 114, 182, 0.16)',
    'folder-purple': 'rgba(167, 139, 250, 0.18)',
    cover:
      'radial-gradient(circle at 20% 35%, rgba(45, 212, 191, 0.35) 0, transparent 55%), radial-gradient(circle at 80% 15%, rgba(99, 102, 241, 0.35) 0, transparent 50%), linear-gradient(120deg, #10213a, #0f1a2c)',
    line: '#1f2a3d',
  },
  warm: {
    background: '#131110',
    foreground: '#eee7df',
    card: '#1d1a18',
    border: '#2c2825',
    muted: '#272320',
    'muted-foreground': '#a39990',
    'subtle-foreground': '#b8aea4',
    primary: '#ff7a50',
    'primary-foreground': '#1c0d06',
    'primary-soft': 'rgba(255, 122, 80, 0.14)',
    'primary-ink': '#ffa384',
    destructive: '#f87171',
    highlight: 'rgba(250, 204, 21, 0.26)',
    'highlight-red': 'rgba(248, 113, 113, 0.26)',
    'highlight-orange': 'rgba(251, 146, 60, 0.26)',
    'highlight-yellow': 'rgba(250, 204, 21, 0.26)',
    'highlight-green': 'rgba(74, 222, 128, 0.22)',
    'highlight-blue': 'rgba(96, 165, 250, 0.28)',
    'highlight-purple': 'rgba(167, 139, 250, 0.3)',
    'text-red': '#fca5a5',
    'text-orange': '#fdba74',
    'text-yellow': '#fde047',
    'text-green': '#86efac',
    'text-blue': '#93c5fd',
    'text-purple': '#c4b5fd',
    'alert-note': '#8ab4f8',
    'alert-important': '#c4b5fd',
    'alert-caution': 'var(--destructive)',
    'status-published': 'rgba(74, 222, 128, 0.12)',
    'status-published-foreground': '#86efac',
    'status-draft': 'rgba(251, 191, 36, 0.13)',
    'status-draft-foreground': '#fcd34d',
    'code-title': '#8ab4f8',
    table: '#211e1b',
    'table-head': '#272320',
    note: '#352d13',
    'note-foreground': '#f3e3a3',
    strong: '#eee7df',
    'strong-foreground': '#131110',
    'update-dot': '#60a5fa',
    'draft-dot': '#f59e0b',
    'folder-green': 'rgba(74, 222, 128, 0.15)',
    'folder-orange': 'rgba(251, 146, 60, 0.17)',
    'folder-blue': 'rgba(96, 165, 250, 0.17)',
    'folder-pink': 'rgba(244, 114, 182, 0.17)',
    'folder-purple': 'rgba(167, 139, 250, 0.18)',
    cover:
      'radial-gradient(circle at 18% 35%, rgba(255, 150, 80, 0.42) 0, transparent 55%), radial-gradient(circle at 82% 20%, rgba(255, 95, 110, 0.28) 0, transparent 50%), linear-gradient(120deg, #2d2119, #211a16)',
    line: '#2c2825',
  },
  oled: {
    background: '#000000',
    foreground: '#f4f4f5',
    card: '#0e0e10',
    border: '#1f1f23',
    muted: '#1a1a1e',
    'muted-foreground': '#93939c',
    'subtle-foreground': '#b0b0b8',
    primary: '#a78bfa',
    'primary-foreground': '#140b2b',
    'primary-soft': 'rgba(167, 139, 250, 0.14)',
    'primary-ink': '#c4b5fd',
    destructive: '#f87171',
    highlight: 'rgba(250, 204, 21, 0.26)',
    'highlight-red': 'rgba(248, 113, 113, 0.26)',
    'highlight-orange': 'rgba(251, 146, 60, 0.26)',
    'highlight-yellow': 'rgba(250, 204, 21, 0.26)',
    'highlight-green': 'rgba(74, 222, 128, 0.22)',
    'highlight-blue': 'rgba(96, 165, 250, 0.28)',
    'highlight-purple': 'rgba(167, 139, 250, 0.3)',
    'text-red': '#fca5a5',
    'text-orange': '#fdba74',
    'text-yellow': '#fde047',
    'text-green': '#86efac',
    'text-blue': '#93c5fd',
    'text-purple': '#c4b5fd',
    'alert-note': '#8ab4f8',
    'alert-important': '#c4b5fd',
    'alert-caution': 'var(--destructive)',
    'status-published': 'rgba(74, 222, 128, 0.12)',
    'status-published-foreground': '#86efac',
    'status-draft': 'rgba(251, 191, 36, 0.12)',
    'status-draft-foreground': '#fcd34d',
    'code-title': '#8ab4f8',
    table: '#0b0b0d',
    'table-head': '#18181b',
    note: '#2a2614',
    'note-foreground': '#efe2a0',
    strong: '#f4f4f5',
    'strong-foreground': '#000000',
    'update-dot': '#60a5fa',
    'draft-dot': '#f59e0b',
    'folder-green': 'rgba(74, 222, 128, 0.14)',
    'folder-orange': 'rgba(251, 146, 60, 0.16)',
    'folder-blue': 'rgba(96, 165, 250, 0.17)',
    'folder-pink': 'rgba(244, 114, 182, 0.16)',
    'folder-purple': 'rgba(167, 139, 250, 0.2)',
    cover:
      'radial-gradient(circle at 22% 40%, rgba(167, 139, 250, 0.38) 0, transparent 55%), radial-gradient(circle at 80% 20%, rgba(236, 72, 153, 0.25) 0, transparent 50%), linear-gradient(120deg, #16102a, #0c0a14)',
    line: '#1f1f23',
  },
} as const satisfies Record<Palette, Record<string, string>>;

export type PaletteTokens = (typeof TOKENS)[Palette];

/** The web's tokens for `palette`, by the web's names, for the pages drawn in a WebView. */
export const tokensOf = (palette: Palette): PaletteTokens => TOKENS[palette];

/** `palette` as CSS: its tokens as custom properties, for a page drawn in a WebView. */
export function tokensCss(palette: Palette): string {
  const set = Object.entries(TOKENS[palette]).map(([name, value]) => `--${name}: ${value};`);
  const scheme = palette === 'light' ? 'light' : 'dark';
  return `:root { color-scheme: ${scheme}; ${set.join(' ')} }`;
}

/**
 * The colours a Mermaid diagram is drawn in, in `palette`, as the web's
 * `diagramLook` (`packages/ui/src/page/diagrams.ts`) works them out: its
 * theme variables from the palette's tokens, each painted over the code
 * block's ground as one plain colour, which is all Mermaid reads.
 */
export function diagramLook(look: Palette | Colors): DiagramLook {
  const palette = typeof look === 'string' ? look : look.palette;
  const t: PaletteTokens = typeof look === 'string' ? TOKENS[look] : look.tokens;
  const ground = [t.card, t.muted];
  const paint = (token: string) => painted([...ground, token]);
  return {
    dark: palette !== 'light',
    variables: {
      background: paint(t.muted),
      primaryColor: paint(t['primary-soft']),
      primaryBorderColor: paint(t.primary),
      primaryTextColor: paint(t.foreground),
      secondaryColor: paint(t.card),
      tertiaryColor: paint(t.background),
      textColor: paint(t.foreground),
      lineColor: paint(t['muted-foreground']),
      noteBkgColor: paint(t.note),
      noteTextColor: paint(t['note-foreground']),
      noteBorderColor: paint(t.border),
    },
  };
}

/** What the diagram frame draws with: whether it is dark, and Mermaid's theme variables. */
export type DiagramLook = { dark: boolean; variables: Record<string, string> };

/** `colours` painted in turn over white, as one colour in hex. One it can't read paints nothing. */
export function painted(colours: string[]): string {
  let [r, g, b] = [255, 255, 255];
  for (const colour of colours) {
    const read = rgba(colour);
    if (!read) continue;
    const [cr, cg, cb, a] = read;
    r = cr * a + r * (1 - a);
    g = cg * a + g * (1 - a);
    b = cb * a + b * (1 - a);
  }
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** A colour's parts as `rgba(r, g, b, a)`, whole numbers, which React Native and `rgba` both read. */
const canonical = ([r, g, b, a]: [number, number, number, number]) =>
  `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;

/**
 * A colour's parts (0–255, and alpha 0–1), or null for anything else: hex
 * (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()` and
 * `hsl()`/`hsla()` with commas, and `transparent`. What the phone's own
 * screens draw from a theme, and what a diagram's colours are painted from.
 */
export function rgba(colour: string): [number, number, number, number] | null {
  // A channel within 0–255, as CSS clamps one out of range.
  const clamp = (channel: number) => Math.max(0, Math.min(255, channel));
  const text = colour.trim();
  if (/^transparent$/i.test(text)) return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)?.[1];
  if (hex) {
    const long = hex.length <= 4 ? hex.replace(/./g, (digit) => digit + digit) : hex;
    const part = (at: number) => parseInt(long.slice(at, at + 2), 16);
    return [part(0), part(2), part(4), long.length === 8 ? part(6) / 255 : 1];
  }
  const fn = /^(rgba?|hsla?)\(\s*([^)]*)\)$/i.exec(text);
  if (!fn) return null;
  const parts = fn[2]!.split(',').map((each) => each.trim());
  if (parts.length !== 3 && parts.length !== 4) return null;
  const number = (part: string, percentOf: number) => {
    const read = /^([+-]?\d*\.?\d+)(%?)$/.exec(part);
    if (!read) return null;
    const value = Number(read[1]);
    return read[2] ? (value / 100) * percentOf : value;
  };
  const given = parts[3] === undefined ? 1 : number(parts[3], 1);
  if (given === null) return null;
  const alpha = Math.max(0, Math.min(1, given));
  if (fn[1]!.toLowerCase().startsWith('rgb')) {
    const [r, g, b] = parts.slice(0, 3).map((part) => number(part, 255));
    if (r == null || g == null || b == null) return null;
    return [clamp(r), clamp(g), clamp(b), Math.min(alpha, 1)];
  }
  // A hue in degrees, or any of CSS's angle units.
  const angle = /^([+-]?\d*\.?\d+)(deg|grad|rad|turn)?$/i.exec(parts[0]!);
  const turns = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 } as const;
  const unit = (angle?.[2]?.toLowerCase() ?? 'deg') as keyof typeof turns;
  const hue = angle ? (((Number(angle[1]) * turns[unit]) % 360) + 360) % 360 : null;
  const [sat, light] = parts
    .slice(1, 3)
    .map((part) => (part.endsWith('%') ? number(part, 1) : null));
  if (hue === null || sat == null || light == null) return null;
  // Out of range, as CSS clamps it.
  const [s1, l1] = [Math.max(0, Math.min(1, sat)), Math.max(0, Math.min(1, light))];
  // As CSS works hsl() out.
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s1 * Math.min(l1, 1 - l1);
  const f = (n: number) => 255 * (l1 - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
  return [clamp(f(0)), clamp(f(8)), clamp(f(4)), Math.min(alpha, 1)];
}

/** What the native screens draw with. */
export interface Colors {
  /** The palette drawn, or under a plugin's theme, the one it is drawn over. */
  palette: Palette;
  /**
   * The web's tokens as drawn, by the web's names: the palette's, with a
   * plugin theme's over them where the phone can draw them (#1270).
   */
  tokens: PaletteTokens;
  /** A plugin's theme shown over the palette: its stylesheet, for the pages in a WebView. */
  theme: { pluginId: string; id: string; css: string } | null;
  /** Whether it is a light or dark palette, for the phone's own controls and its status bar. */
  scheme: 'light' | 'dark';
  background: string;
  card: string;
  foreground: string;
  muted: string;
  border: string;
  primary: string;
  onPrimary: string;
  problem: string;
  /** Behind a match, as the web's highlight. */
  highlight: string;
  /** An avatar's initials, and the colour behind them. */
  strong: string;
  onStrong: string;
  /** A dot that says something is new, as the web's update dot. */
  dot: string;
  /** A draft's pill and the words on it, and a published one's, as the web's status colours. */
  draft: string;
  onDraft: string;
  published: string;
  onPublished: string;
  /** The tree's mark for unpublished changes, as the web's draft dot. */
  draftDot: string;
  /** A folder's tints, by name, as the web's `--folder-*` (#1244). */
  folder: Record<FolderTint, string>;
  /** The palette's own band (`--cover`) as colours side by side, for a native swatch that can't draw a CSS gradient. */
  cover: readonly string[];
}

/** The design's folder tints, in the web's order (`FOLDER_TINTS`). */
export const FOLDER_TINT_NAMES = ['green', 'orange', 'blue', 'pink', 'purple'] as const;
export type FolderTint = (typeof FOLDER_TINT_NAMES)[number];

/**
 * A palette's band as a swatch: its linear gradient's first stop, that
 * stop under the band's first glow, and its last stop, as the light
 * theme's band reads left to right.
 */
export function coverSwatch(cover: string): string[] {
  // Each stop as `rgba` reads it, in a form React Native reads too (as
  // written for `#rrggbb`): one it can't read is left out.
  const colours = (cover.match(/#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/gi) ?? []).flatMap(
    (stop) => {
      if (/^#[0-9a-f]{6}$/i.test(stop)) return [stop];
      const read = rgba(stop);
      return read ? [canonical(read)] : [];
    },
  );
  // One gradient alone, as a theme's band may be: its stops in order.
  if (!/radial-gradient/i.test(cover)) {
    const [first, second, last] = [colours[0], colours[1], colours.at(-1)];
    // One colour alone, as a solid band: one swatch of it.
    if (first && colours.length === 1) return [first];
    if (!first || !second || !last) return [];
    return colours.length > 2 ? [first, second, last] : [first, painted([first, second]), second];
  }
  const glow = colours[0];
  const [start, end] = colours.slice(-2);
  if (!glow || !start || !end) return [];
  return [start, painted([start, glow]), end];
}

const colorsOf = (palette: Palette, t: PaletteTokens = TOKENS[palette]): Colors => {
  return {
    palette,
    tokens: t,
    theme: null,
    scheme: palette === 'light' ? 'light' : 'dark',
    background: t.background,
    card: t.card,
    foreground: t.foreground,
    muted: t['muted-foreground'],
    border: t.line,
    primary: t.primary,
    onPrimary: t['primary-foreground'],
    problem: t.destructive,
    highlight: t.highlight,
    strong: t.strong,
    onStrong: t['strong-foreground'],
    dot: t['update-dot'],
    draft: t['status-draft'],
    onDraft: t['status-draft-foreground'],
    published: t['status-published'],
    onPublished: t['status-published-foreground'],
    draftDot: t['draft-dot'],
    folder: {
      green: t['folder-green'],
      orange: t['folder-orange'],
      blue: t['folder-blue'],
      pink: t['folder-pink'],
      purple: t['folder-purple'],
    },
    cover: coverSwatch(t.cover),
  };
};

/** Each palette's colours, made once, so a sheet made for one is kept for it. */
export const PALETTES: Record<Palette, Colors> = {
  light: colorsOf('light'),
  slate: colorsOf('slate'),
  warm: colorsOf('warm'),
  oled: colorsOf('oled'),
};

/**
 * The palette a choice draws, with the phone's own light or dark for
 * `system`: Light or Midnight slate, as on the web.
 */
export const paletteFor = (choice: ThemeChoice, phone: 'light' | 'dark' | null): Palette =>
  choice === 'system' ? (phone === 'dark' ? 'slate' : 'light') : choice;

/**
 * A plugin's theme (#1270) as the phone draws it, over the built-in palette
 * its base names, as the web's: Light for a light theme, Midnight slate
 * for a dark one. Its stylesheet goes to the pages in a WebView whole; the
 * phone's own screens take the tokens it sets that they can draw. The
 * palette's band takes the theme's (`--cover`) for its swatch.
 */
export function themedColors(theme: {
  pluginId: string;
  id: string;
  base: 'light' | 'dark';
  css: string;
}): Colors {
  const palette: Palette = theme.base === 'light' ? 'light' : 'slate';
  const base: Record<string, string> = TOKENS[palette];
  const set = themeTokens(theme.css, palette);
  const tokens = Object.fromEntries(
    Object.entries(base).map(([name, value]) => {
      const given = set[name];
      // The band is CSS, for its swatch.
      if (name === 'cover') return [name, given ?? value];
      // A colour as `rgba` reads it, given to the phone's own screens and
      // diagrams in one form both read alike; anything else (another colour
      // space, a token that reads another) stays the palette's.
      const read = given === undefined ? null : rgba(given);
      return [name, read ? canonical(read) : value];
    }),
  ) as PaletteTokens;
  return {
    ...colorsOf(palette, tokens),
    theme: { pluginId: theme.pluginId, id: theme.id, css: theme.css },
  };
}

/** A theme's stylesheet as it goes in a page's `<style>`: it can't end the element. */
export const themeStyle = (colors: Pick<Colors, 'theme'>): string =>
  (colors.theme?.css ?? '').replace(/<\/(style)/gi, '<\\/$1');
