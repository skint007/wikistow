// The icon set, Lucide, as the apps offer it for pages, folders and spaces
// (protocol section 5.5, `SYMBOL_NAMESPACE` and the cover's `symbol`): its
// icons by name and older names, the words a search finds them by, and a
// drawing as SVG markup. Each app gives the set its own way, read from
// Lucide's files, which hold each icon's name and older names beside its
// drawing: the web through Vite, the phone through Metro. Only the data is
// read here, so it runs anywhere.

/**
 * One shape of an icon's drawing: an SVG element's name and its attributes,
 * and in Lucide's format a group's children, which no icon of the set has.
 */
export type IconShape = readonly [tag: string, attrs: object, ...children: unknown[]];

/** An icon as Lucide's files give it (`__iconData`). */
export type SymbolData = {
  /** Missing only for a file of the package that isn't an icon. */
  name?: string | undefined;
  aliases?: readonly string[] | undefined;
  node: readonly IconShape[];
};

/** One icon of the set: its name, the words it's found by, and its data. */
export type SetIcon<D extends SymbolData = SymbolData> = { name: string; words: string; data: D };

/** The set, as `symbolSet` makes it. */
export type SymbolSet<D extends SymbolData = SymbolData> = {
  /** Each icon once, by name. */
  list: readonly SetIcon<D>[];
  /** The icon `name` names, by its name or an older one, if the set has it. */
  get: (name: string) => D | undefined;
  /** The icons whose name or older names hold every word of `query`, in the set's order. */
  find: (query: string) => SetIcon<D>[];
};

/** An icon set name as words, for labels: `square terminal`. */
export const symbolWords = (name: string) => name.replaceAll('-', ' ');

/**
 * The set from Lucide's icons, each once, by name. Anything without a name
 * (a file of the package that isn't an icon) is left out.
 */
export function symbolSet<D extends SymbolData>(
  icons: Iterable<D | null | undefined>,
): SymbolSet<D> {
  const list: SetIcon<D>[] = [];
  for (const data of icons) {
    const name = data?.name;
    if (!data || !name) continue;
    list.push({ name, words: symbolWords([name, ...(data.aliases ?? [])].join(' ')), data });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  // An icon Lucide renamed is found by its old name too.
  const byName = new Map<string, D>();
  for (const icon of list) {
    for (const name of [icon.name, ...(icon.data.aliases ?? [])]) {
      if (!byName.has(name)) byName.set(name, icon.data);
    }
  }
  return {
    list,
    get: (name) => byName.get(name),
    find: (query) => {
      const words = query.toLowerCase().replaceAll('-', ' ').split(/\s+/).filter(Boolean);
      return list.filter((icon) => words.every((word) => icon.words.includes(word)));
    },
  };
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

// The shapes Lucide draws with, and the attributes they take: anything else
// in the data is left out, so a drawing can only ever draw.
const SHAPES = new Set(['path', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'rect']);
const ATTRIBUTES = new Set([
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'width',
  'height',
  'points',
]);

/** One shape to draw: an SVG shape's name and its geometry, as text. */
export type Shape = { tag: string; attrs: Record<string, string> };

/**
 * An icon's shapes as the apps draw them, each with only its geometry, and
 * a fill in the stroke's colour (`currentColor`) where Lucide gives one:
 * Lucide's own keys, any other fill, and anything but a shape, are left out.
 */
export const symbolShapes = (node: readonly IconShape[]): Shape[] =>
  node
    .filter(([tag]) => SHAPES.has(tag))
    .map(([tag, attrs]) => ({
      tag,
      attrs: Object.fromEntries(
        Object.entries(attrs).flatMap(([key, value]) =>
          (ATTRIBUTES.has(key) && (typeof value === 'string' || typeof value === 'number')) ||
          // A few icons fill a dot in the stroke's colour.
          (key === 'fill' && (value === 'currentColor' || value === 'none'))
            ? [[key, String(value)]]
            : [],
        ),
      ),
    }));

/** How the apps stroke an icon: Lucide's 24-unit box, at 1.75, with round ends. */
export const SYMBOL_STROKE = 1.75;

/**
 * An icon's drawing as SVG markup, as the apps draw it (`symbolShapes`),
 * stroked in `colour`, `currentColor` unless given. Decorative unless
 * given `label`.
 */
export function symbolSvg(
  node: readonly IconShape[],
  { colour = 'currentColor', label }: { colour?: string; label?: string } = {},
): string {
  const shapes = symbolShapes(node)
    .map(({ tag, attrs }) => {
      const written = Object.entries(attrs)
        .map(([key, value]) => ` ${key}="${escape(value)}"`)
        .join('');
      return `<${tag}${written}/>`;
    })
    .join('');
  const named = label ? ` role="img" aria-label="${escape(label)}"` : ' aria-hidden="true"';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${escape(colour)}"` +
    ` stroke-width="${SYMBOL_STROKE}" stroke-linecap="round" stroke-linejoin="round"${named}>${shapes}</svg>`
  );
}
