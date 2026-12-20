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
const KEPT_DRAWS = 8;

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
  const checked = useRef(new Map<number, { draw: ReplaceDraw; epoch: string }>());
  const inputsText = JSON.stringify(inputs);
  useEffect(() => {
    let current = true;
    const ask =
      plugins && replacer !== null && inputsText !== 'null'
        ? { plugins, replacer, inputs: JSON.parse(inputsText) as SearchResultsProps }
        : null;
    void replaceDrawFor(ask, latest.current, () => (gens.current += 1)).then((draw) => {
      if (!current) return;
      if (draw) {
        const kept = checked.current;
        kept.delete(draw.gen);
        kept.set(draw.gen, { draw, epoch });
        for (const gen of kept.keys()) if (kept.size > KEPT_DRAWS) kept.delete(gen);
      }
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
    checkedIn: (gen) => checked.current.get(gen) ?? null,
  };
}

/**
 * Whether the plugin's view shows, over Search's own list (#1421, #1467).
 * The page says which number's drawing is in view (`shown`): only ever one
 * that drew something for a draw the app gave. It shows while every result
 * of that draw may still be shown (`mayShow`), as one the keeper took away
 * during a pass covers it at once, and:
 * - it is the draw settled for what is given now; or
 * - a newer query is checked or drawn, and it was checked in the same
 *   `epoch` as now (`checkedIn`): nothing but the query changed since, so
 *   it stays, as the web keeps the view before while the next draws.
 * Settled on nothing to draw, or with anything else changed since it was
 * checked (the plugins, the index, what was taken away), Search's own list
 * shows at once.
 */
export function replaceShows({
  draw,
  settled,
  shown,
  epoch,
  checkedIn,
  mayShow,
}: {
  draw: ReplaceDraw | null;
  settled: boolean;
  shown: number | null;
  epoch: string;
  checkedIn: (gen: number) => { draw: ReplaceDraw; epoch: string } | null;
  mayShow: (results: SearchResultsProps['results']) => boolean;
}): boolean {
  if (shown === null) return false;
  if (settled && !draw) return false;
  if (settled && draw?.gen === shown) return mayShow(draw.props.results);
  const kept = checkedIn(shown);
  return kept !== null && kept.epoch === epoch && mayShow(kept.draw.props.results);
}

const noSubscribe = () => () => {};
const noChanges = () => 0;
