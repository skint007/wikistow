// What a page offers, as Navigation B lays it out (#1013): a bar at the
// bottom of the page with History, Comment, Share and Edit, and Publish
// where the web puts it, beside Edit; and a "…" menu after them that
// gathers the rest, as the web page's own "…" menu does (`$pageId.tsx`).
// Each issue that brings an action adds one entry; until then nothing
// shows for it, so the bar holds only what works.

/** Where an action shows: on the bar itself, or in its "…" menu. */
export type Place = 'bar' | 'menu';

/** An Ionicons name (`@expo/vector-icons`), kept a string so this file runs in Node's tests. */
export type IconName = string;

export type PageAction = {
  /** Unique on the page; its testID is `page-<id>`. */
  id: string;
  label: string;
  /** Drawn on the bar; the menu lists by label. */
  icon: IconName;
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
  /** The bar's main action, drawn filled, as the web's Publish is. */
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
  publish: 50,
  // The "…" menu, top to bottom, as the web's menu lists them.
  // The assistant (#1274), which the web's page header has: first, as it is there.
  assistant: 95,
  contents: 100,
  find: 105,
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
