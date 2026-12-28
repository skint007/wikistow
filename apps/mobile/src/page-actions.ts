// What a page offers, as Navigation B lays it out (#1013): a bar at the
// bottom of the page, in the tab bar's place, with History, Comment and
// Share as icons and Edit filled, with its label; and a "…" menu in the
// header that gathers the rest, Publish and the Published / Draft switch
// first (#1502), as the web page's own "…" menu does (`$pageId.tsx`).
// Each issue that brings an action adds one entry; until then nothing
// shows for it, so the bar holds only what works.

/** Where an action shows: on the bar itself, or in its "…" menu. */
export type Place = 'bar' | 'menu';

/**
 * The Lucide glyph an action draws (#1508), by its file's name
 * (`lucide-react-native/icons/<name>`), as the web draws the same action:
 * `page-glyphs.ts` gives each its picture. A name rather than the picture,
 * so this file runs in Node's tests.
 */
export type Glyph =
  | 'rotate-ccw-clock'
  | 'message-square'
  | 'share'
  | 'pencil'
  | 'unlink'
  | 'check'
  | 'file-text'
  | 'circle-check'
  | 'undo-2'
  | 'forward'
  | 'files'
  | 'globe'
  | 'eye-off'
  | 'download'
  | 'external-link'
  | 'folder-input'
  | 'copy'
  | 'trash'
  | 'sparkles'
  | 'list'
  | 'search'
  | 'puzzle'
  | 'panel-right'
  | 'star'
  | 'star-off';

export type PageAction = {
  /** Unique on the page; its testID is `page-<id>`. */
  id: string;
  label: string;
  /** Drawn on the bar; the menu lists by label. */
  icon: Glyph;
  place: Place;
  /** Where it goes among the others of its place (`ORDER`). */
  order: number;
  run: () => void;
  /**
   * Why it can't go now, as the web's hints say it (offline, or a change
   * waiting on this phone): shown dimmed, and a press says why.
   */
  waits?: string | null;
  /** Running now: shown working, and not pressed again until it is done. */
  busy?: boolean;
  /** Not to be pressed now, as while another action runs on the page: shown dimmed. */
  disabled?: boolean;
  /**
   * The bar's main action, Edit, drawn filled with its label (#1502); the
   * bar's others are drawn as their icons alone, their label spoken.
   */
  primary?: boolean;
  /** Drawn in the problem colour in the menu, as the web's Delete is. */
  destructive?: boolean;
  /** A count beside its label, as the web's Comments shows its open threads. */
  count?: number;
  /** Something new since last seen: a dot on its icon. */
  fresh?: boolean;
  /** What a screen reader says for it, where its label alone doesn't say it all. */
  spoken?: string;
};

/**
 * Where each action goes, by the order the web's toolbar and menu give
 * them, with room between for those that come later. An action named here
 * may not exist yet; the bar shows only those given.
 */
export const ORDER = {
  // The bar, left to right, as Navigation B drew it.
  history: 10,
  comment: 20,
  share: 30,
  edit: 40,
  // Where Edit is for a copy of another page, which has no draft to edit until detached.
  detach: 45,
  // The menu's first, where the bar's order put them before (#1502).
  publish: 50,
  // The Published / Draft switch, after Publish, as the web's pills sit after its toolbar.
  view: 55,
  // The "…" menu, top to bottom, as the web's menu lists them.
  // The assistant (#1274), which the web's page header has: first, as it is there.
  assistant: 95,
  contents: 100,
  find: 105,
  // Add to or Remove from favourites, after Find, as the web's menu has it (#1733).
  star: 107,
  discard: 110,
  rename: 120,
  move: 130,
  copy: 140,
  publishElsewhere: 150,
  copies: 155,
  shareLink: 160,
  unpublish: 170,
  // Export…, as the web's tree exports a folder (#1273): the page alone, as a zip.
  export: 175,
  // The plugins' panels and then their commands (#1270), as the web's page
  // menu lists them, after the app's own.
  pluginPanels: 176,
  plugins: 177,
  inBrowser: 180,
  delete: 190,
} as const;

/**
 * The actions given, those not offered (false, null) left out, each place's
 * in its order; two with the same order keep the order given. An ID given
 * twice is a mistake in the caller, which would draw two rows one testID.
 */
export function arranged(
  actions: readonly (PageAction | false | null | undefined)[],
): Record<Place, PageAction[]> {
  const given = actions.filter((action): action is PageAction => !!action);
  const ids = new Set<string>();
  for (const { id } of given) {
    if (ids.has(id)) throw new Error(`Page action ${id} is given twice`);
    ids.add(id);
  }
  const of = (place: Place) =>
    given
      .map((action, at) => ({ action, at }))
      .filter(({ action }) => action.place === place)
      .sort((a, b) => a.action.order - b.action.order || a.at - b.at)
      .map(({ action }) => action);
  return { bar: of('bar'), menu: of('menu') };
}

/**
 * The menu in groups, as iOS's menus draw a line between them (#1518):
 * what the bar gave up and the page's state first, then reading, changing
 * it, sending it elsewhere, plugins, and Delete alone at the end.
 */
export function menuSections(menu: readonly PageAction[]): PageAction[][] {
  const starts = [
    ORDER.contents,
    ORDER.discard,
    ORDER.publishElsewhere,
    ORDER.pluginPanels,
    ORDER.delete,
  ];
  const sections = new Map<number, PageAction[]>();
  for (const action of menu) {
    // Open in browser is with the others that take the page elsewhere, above the plugins'.
    const order = action.order === ORDER.inBrowser ? ORDER.export : action.order;
    const at = starts.filter((start) => order >= start).length;
    sections.set(at, [...(sections.get(at) ?? []), action]);
  }
  return [...sections.entries()].sort(([a], [b]) => a - b).map(([, actions]) => actions);
}

/** The bar's measures in points, as `PageBar` draws it: they decide what fits (`fitted`). */
export const BAR = {
  /** Between the bar's edge and its first and last item. */
  edge: 12,
  /** Between two items. */
  gap: 8,
  /** Inside the primary item, on each side of its icon and label. */
  inset: 16,
  /** The icon beside the primary item's label. */
  icon: 20,
  /** Between the primary item's icon and its label. */
  between: 6,
  /**
   * The narrowest the primary item is, a compact pill about a third of a
   * phone's bar (#1508): a short label, as Edit, doesn't shrink it to a
   * button that is hard to hit; a long one grows it.
   */
  primary: 120,
  /**
   * An icon-only item's width, and the narrowest any item is, so each stays
   * a whole tap target (Android's 48dp, over iOS's 44pt).
   */
  target: 48,
} as const;

/**
 * The bar on glass (#1518), which floats over the page: the icons in one
 * pill, and the primary item apart in its own.
 */
export const FLOAT = {
  /** A pill's height: what a touch needs, with room around it. */
  height: 52,
  /**
   * From the screen's sides, and its bottom on a phone with a home
   * indicator: as far as the system's tab bar, whose place it takes.
   */
  edge: 21,
  /** Inside a pill, at each end. */
  inset: 4,
  /** An icon's width in its pill, where there is room. */
  icon: 58,
} as const;

/** What the bar takes besides its items, with so many `icons` and `primaries` on it. */
export type Around = (icons: number, primaries: number) => number;

/** The solid bar's: its edges, and a gap between every two items. */
export const aroundSolid: Around = (icons, primaries) =>
  2 * BAR.edge + BAR.gap * Math.max(0, icons + primaries - 1);

/** On glass: the screen's edges, each pill's ends, and a gap between the pills. */
export const aroundGlass: Around = (icons, primaries) => {
  const pills = (icons > 0 ? 1 : 0) + primaries;
  return 2 * FLOAT.edge + 2 * FLOAT.inset * pills + BAR.gap * Math.max(0, pills - 1);
};

/**
 * The bar's actions that go to the "…" menu first when the primary one's
 * label doesn't fit beside them (#1488), by ID. Anything else on the bar
 * goes after them, from the left; the primary action, Edit, never goes.
 */
const GIVES_WAY: readonly string[] = ['history', 'share', 'comment'];

/** What the bar shows, once its labels are measured: each item's own width. */
export type Fitted = {
  bar: PageAction[];
  /** Those moved off the bar first, in the bar's order, then the menu's own. */
  menu: PageAction[];
  /**
   * Each item's width on the bar, by ID: a primary item's its label's, an
   * icon's a tap target and an even share of the room left over. Given as
   * widths, not as flex bases: Yoga splits the bar evenly when items grow
   * from bases of their own.
   */
  widths: Map<string, number>;
};

/**
 * The bar laid out in `room` points, with each primary label's width as
 * drawn (`labelWidth`, undefined while it isn't measured): the others are
 * icons alone, at least a tap target wide (`BAR.target`); a primary item is
 * a compact pill as wide as its icon and label (`BAR.primary` at least),
 * and what still doesn't fit beside it moved to the "…" menu, rather than
 * shrinking its label or cutting it short. Null until the bar and every
 * primary label have been measured: the bar is drawn as before then. A
 * primary action alone too wide for the bar, as at the largest text sizes,
 * stays on it, cut short. The room left over goes to the icons, evenly, so
 * they stand spaced out to the primary's left; never to the primary, which
 * doesn't stretch across the bar (#1508).
 */
export function fitted(
  bar: readonly PageAction[],
  menu: readonly PageAction[],
  labelWidth: (label: string) => number | undefined,
  room: number,
  around: Around = aroundSolid,
): Fitted | null {
  if (!(room > 0)) return null;
  const widths = new Map<string, number>();
  for (const action of bar) {
    if (!action.primary) {
      widths.set(action.id, BAR.target);
      continue;
    }
    const label = labelWidth(action.label);
    if (label === undefined) return null;
    widths.set(action.id, Math.max(BAR.icon + BAR.between + label + 2 * BAR.inset, BAR.primary));
  }
  const staying = [...bar];
  const moved = new Set<string>();
  // The "…" is the header's (#1502): the bar holds its own items alone.
  const needs = () =>
    around(
      staying.filter(({ primary }) => !primary).length,
      staying.filter(({ primary }) => primary).length,
    ) + staying.reduce((sum, { id }) => sum + (widths.get(id) ?? 0), 0);
  const rank = ({ id }: PageAction) => {
    const at = GIVES_WAY.indexOf(id);
    return at === -1 ? GIVES_WAY.length : at;
  };
  while (needs() > room) {
    const next = staying
      .filter((action) => !action.primary)
      .reduce<PageAction | null>(
        (best, action) => (!best || rank(action) < rank(best) ? action : best),
        null,
      );
    if (!next) break;
    staying.splice(staying.indexOf(next), 1);
    moved.add(next.id);
  }
  // What is left over goes to the icons, evenly; with none, the bar keeps it.
  const growing = staying.filter(({ primary }) => !primary);
  const share = growing.length > 0 ? Math.max(0, room - needs()) / growing.length : 0;
  return {
    bar: staying,
    menu: [...bar.filter(({ id }) => moved.has(id)), ...menu],
    widths: new Map(
      staying.map(({ id }) => [
        id,
        (widths.get(id) ?? 0) + (growing.some((each) => each.id === id) ? share : 0),
      ]),
    ),
  };
}
