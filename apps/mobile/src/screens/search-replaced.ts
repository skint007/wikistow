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
// While each is checked and drawn, Search's own list shows (`replaceShows`).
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

/**
 * What the page is to draw for Search's results now, and whether it is
 * being worked out again (`settled` false): while it is, what was drawn
 * may no longer be what may be shown, so Search shows its own list.
 * Worked out again as the inputs, the replacer or the plugins change, and
 * as `again` does (the index built again, which may have moved a result
 * where the plugin can't read it, the same as before); only the latest
 * working out holds.
 */
export function useReplaceDraw(
  plugins: PhonePlugins | undefined,
  inputs: SearchResultsProps | null,
  replacer: string | null,
  again: number,
): { draw: ReplaceDraw | null; settled: boolean } {
  const changes = useSyncExternalStore(
    plugins?.subscribe ?? noSubscribe,
    plugins?.changes ?? noChanges,
  );
  const key = JSON.stringify([inputs, replacer, changes, again]);
  const [state, setState] = useState<{ draw: ReplaceDraw | null; for: string }>({
    draw: null,
    for: '',
  });
  const latest = useRef(state.draw);
  latest.current = state.draw;
  const gens = useRef(0);
  const inputsText = JSON.stringify(inputs);
  useEffect(() => {
    let current = true;
    const ask =
      plugins && replacer !== null && inputsText !== 'null'
        ? { plugins, replacer, inputs: JSON.parse(inputsText) as SearchResultsProps }
        : null;
    void replaceDrawFor(ask, latest.current, () => (gens.current += 1)).then((draw) => {
      if (current) setState({ draw, for: key });
    });
    return () => {
      current = false;
    };
  }, [plugins, replacer, inputsText, key]);
  return { draw: state.draw, settled: state.for === key };
}

/**
 * Whether the plugin's view shows, over Search's own list (#1421): once it
 * drew something for the draw given now (`holding` for its number), that
 * draw settled for what is given now, and while every result it drew may
 * still be shown (`mayShow`), as one the keeper took away during a pass.
 * While a new query, or anything else, is checked and drawn, Search's own
 * list shows.
 */
export function replaceShows({
  draw,
  settled,
  holding,
  mayShow,
}: {
  draw: ReplaceDraw | null;
  settled: boolean;
  holding: { gen: number; holds: boolean } | null;
  mayShow: (results: SearchResultsProps['results']) => boolean;
}): boolean {
  if (!draw || !settled || !holding?.holds || holding.gen !== draw.gen) return false;
  return mayShow(draw.props.results);
}

const noSubscribe = () => () => {};
const noChanges = () => 0;
