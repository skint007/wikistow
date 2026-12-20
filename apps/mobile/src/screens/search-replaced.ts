// What a plugin replacing Search's results (`search.results`, #1270) draws,
// decided by the app alone. The page drawing it says which plugin's view
// replaces the results there (`replacer`); from that, the results Search
// shows now (found again as the index, the access or what was taken away
// changes) and the plugin's page access as set now, this works out what it
// may be given, as the web does (`searchResultsProps`), and numbers each
// change. The page draws only the latest it was given, or nothing, and
// says for which number its view holds something.
//
// It follows the query as it is typed (#1421), as the web's does (deferred):
// the query it is given is the one in the field once the typing pauses
// (`usePausedQuery`), so each pause, not each key, checks the results again.
// While each new query is checked and drawn, the view drawn for the one
// before stays, as the web keeps it (#1467), but only while nothing else it
// was checked against changed (`replaceShows`).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SearchResultsProps } from '@wikistow/client/plugin-host';
import type { PhonePlugins } from '../plugins';

/**
 * What the page is to draw: the plugin's view, given `props`, numbered
 * `gen`, with the version and access it was checked for (`binding`).
 */
export type ReplaceDraw = {
  pluginId: string;
  binding: string;
  props: SearchResultsProps;
  gen: number;
};

/** How long the field rests before the plugin is given what it holds. */
export const TYPING_PAUSE_MS = 300;

/**
 * `query` once the typing pauses (`TYPING_PAUSE_MS`), as the web defers
 * it: at once for a search asked for (`asked`, the keyboard's search key,
 * a tag's shortcut or link), each time it changes.
 */
export function usePausedQuery(query: string, asked: number): string {
  const [paused, setPaused] = useState(query);
  // A search asked for: what the field holds, at once.
  const [askedSeen, setAskedSeen] = useState(asked);
  if (askedSeen !== asked) {
    setAskedSeen(asked);
    setPaused(query);
  }
  useEffect(() => {
    if (paused === query) return;
    const timer = setTimeout(() => setPaused(query), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query, paused]);
  return paused;
}

/** What decides what is drawn: the plugins, what to give, and whose view replaces them there. */
export type ReplaceAsk = {
  plugins: PhonePlugins;
  inputs: SearchResultsProps;
  replacer: string;
};

/**
 * Work out what to draw for `ask`, after `before`: the same draw (and its
 * number) if nothing it gives changed, a new one numbered by `next`, or
 * null where nothing may be drawn.
 */
export async function replaceDrawFor(
  ask: ReplaceAsk | null,
  before: ReplaceDraw | null,
  next: () => number,
): Promise<ReplaceDraw | null> {
  if (!ask) return null;
  const checked = await ask.plugins.searchResultsFor(ask.replacer, ask.inputs).catch(() => null);
  if (!checked) return null;
  const { props, binding } = checked;
  if (
    before?.pluginId === ask.replacer &&
    before.binding === binding &&
    JSON.stringify(before.props) === JSON.stringify(props)
  )
    return before;
  return { pluginId: ask.replacer, binding, props, gen: next() };
}

/** How many draws are kept, by number, for what the page says shows (`checkedIn`). */
export const KEPT_DRAWS = 8;

/**
 * The draws worked out lately, by number, each with the epoch it was last
 * checked in (`useReplaceDraw`): what a drawing the page says is in view is
 * judged by while a newer query is worked out.
 */
export class CheckedDraws {
  readonly #kept = new Map<number, { draw: ReplaceDraw; epoch: string }>();
  /**
   * The last number made when a working out settled on nothing to draw:
   * none up to it may show again, for a later query either.
   */
  #floor = 0;

  /**
   * A working out settled on `draw` in `epoch`, the last number made being
   * `made`. The oldest beyond `KEPT_DRAWS` go, but never `shown`, the one in view.
   */
  settled(draw: ReplaceDraw | null, epoch: string, made: number, shown: number | null) {
    if (!draw) {
      this.#floor = made;
      this.#kept.clear();
      return;
    }
    this.#kept.delete(draw.gen);
    this.#kept.set(draw.gen, { draw, epoch });
    for (const gen of this.#kept.keys())
      if (this.#kept.size > KEPT_DRAWS && gen !== shown) this.#kept.delete(gen);
  }

  /** The draw numbered `gen`, with the epoch it was last checked in; null if none may show. */
  checkedIn = (gen: number): { draw: ReplaceDraw; epoch: string } | null =>
    gen <= this.#floor ? null : (this.#kept.get(gen) ?? null);
}

/**
 * What the page is to draw for Search's results now, and whether it is
 * being worked out again (`settled` false). Worked out again as the
 * inputs, the replacer or the plugins change, and as `again` does (a
 * search asked for, a query typed again); only the latest working out
 * holds.
 *
 * `checks` counts what else a draw was checked against: the index built
 * again, which may have moved a result where the plugin can't read it, and
 * what the keeper took away. With the plugins' changes and the replacer, it
 * makes the `epoch` each draw was last checked in (`checkedIn`): a draw
 * shown for an earlier query may stay while the next is worked out only in
 * the same epoch (`replaceShows`).
 */
export function useReplaceDraw(
  plugins: PhonePlugins | undefined,
  inputs: SearchResultsProps | null,
  replacer: string | null,
  again: number,
  checks: number,
  /** The number the page says is in view: never forgotten while it is. */
  shown: number | null,
): {
  draw: ReplaceDraw | null;
  settled: boolean;
  epoch: string;
  checkedIn: (gen: number) => { draw: ReplaceDraw; epoch: string } | null;
} {
  const changes = useSyncExternalStore(
    plugins?.subscribe ?? noSubscribe,
    plugins?.changes ?? noChanges,
  );
  const epoch = JSON.stringify([replacer, changes, checks]);
  const key = JSON.stringify([inputs, epoch, again]);
  const [state, setState] = useState<{ draw: ReplaceDraw | null; for: string }>({
    draw: null,
    for: '',
  });
  const latest = useRef(state.draw);
  latest.current = state.draw;
  const gens = useRef(0);
  /** Each draw worked out lately, by number, with the epoch it was last checked in. */
  const checked = useRef(new CheckedDraws());
  const shownNow = useRef(shown);
  shownNow.current = shown;
  const inputsText = JSON.stringify(inputs);
  useEffect(() => {
    let current = true;
    const ask =
      plugins && replacer !== null && inputsText !== 'null'
        ? { plugins, replacer, inputs: JSON.parse(inputsText) as SearchResultsProps }
        : null;
    void replaceDrawFor(ask, latest.current, () => (gens.current += 1)).then((draw) => {
      if (!current) return;
      checked.current.settled(draw, epoch, gens.current, shownNow.current);
      setState({ draw, for: key });
    });
    return () => {
      current = false;
    };
  }, [plugins, replacer, inputsText, key, epoch]);
  return {
    draw: state.draw,
    settled: state.for === key,
    epoch,
    checkedIn: checked.current.checkedIn,
  };
}

/** What decides whether a number's drawing may show (`mayShowDrawn`). */
export type ReplaceSeen = {
  draw: ReplaceDraw | null;
  settled: boolean;
  epoch: string;
  checkedIn: (gen: number) => { draw: ReplaceDraw; epoch: string } | null;
  mayShow: (results: SearchResultsProps['results']) => boolean;
};

/**
 * Whether the drawing for `gen` may be in view now (#1421, #1467): every
 * result of its draw may still be shown (`mayShow`), as one the keeper took
 * away during a pass covers it at once; and either it is the draw settled
 * for what is given now, or a newer query is being worked out and it was
 * checked in the same `epoch` as now (`checkedIn`), so nothing but the
 * query changed since: it stays, as the web keeps the view before while the
 * next draws. Settled on nothing to draw, none may.
 */
export function mayShowDrawn(
  gen: number,
  { draw, settled, epoch, checkedIn, mayShow }: ReplaceSeen,
): boolean {
  if (settled && !draw) return false;
  if (settled && draw?.gen === gen) return mayShow(draw.props.results);
  const kept = checkedIn(gen);
  return kept !== null && kept.epoch === epoch && mayShow(kept.draw.props.results);
}

/**
 * Whether the ready drawing for `gen`, still hidden in its page
 * (`replaceReady`), may take the place of the one in view: it is the draw
 * settled for what is given now, every result of which may be shown.
 */
export function maySwap(gen: number, seen: ReplaceSeen): boolean {
  return seen.settled && seen.draw?.gen === gen && mayShowDrawn(gen, seen);
}

/**
 * Whether the plugin's view shows, over Search's own list: the page says a
 * drawing is in view (`shown`), and every drawing that may be in view may
 * show (`mayShowDrawn`): that one, and one the app let take its place
 * (`swapped`) that the page hasn't said it took yet.
 */
export function replaceShows(
  shown: number | null,
  swapped: number | null,
  seen: ReplaceSeen,
): boolean {
  // Nothing the page said it shows: covered, whatever it may be taking in.
  if (shown === null) return false;
  if (!mayShowDrawn(shown, seen)) return false;
  return swapped === null || swapped === shown || mayShowDrawn(swapped, seen);
}

const noSubscribe = () => () => {};
const noChanges = () => 0;
