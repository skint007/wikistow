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
// Meanwhile, and while the next draw is worked out, the view drawn before
// keeps showing, where only what it is given changed (`keepShowing`).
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
 * may no longer be what may be shown, so Search shows its own list, unless
 * only what it is given changed (`keepShowing`). Worked out again as the
 * inputs, the replacer or the plugins change, and as `again` does (the
 * index built again, which may have moved a result where the plugin can't
 * read it, the same as before); only the latest working out holds.
 * `context`: all that but the inputs, now; `drawContext`: as it was for
 * the draw given.
 */
export function useReplaceDraw(
  plugins: PhonePlugins | undefined,
  inputs: SearchResultsProps | null,
  replacer: string | null,
  again: number,
): { draw: ReplaceDraw | null; settled: boolean; context: string; drawContext: string } {
  const changes = useSyncExternalStore(
    plugins?.subscribe ?? noSubscribe,
    plugins?.changes ?? noChanges,
  );
  const context = JSON.stringify([replacer, changes, again]);
  const key = JSON.stringify([inputs, context]);
  const [state, setState] = useState<{ draw: ReplaceDraw | null; for: string; context: string }>({
    draw: null,
    for: '',
    context: '',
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
      if (current) setState({ draw, for: key, context });
    });
    return () => {
      current = false;
    };
  }, [plugins, replacer, inputsText, key, context]);
  return { draw: state.draw, settled: state.for === key, context, drawContext: state.context };
}

/** The last draw the page said its view holds something for, with what it was worked out in. */
export type HeldDraw = {
  gen: number;
  pluginId: string;
  binding: string;
  context: string;
  /** What it was given to draw, which must all still be allowed to keep showing. */
  results: SearchResultsProps['results'];
};

/**
 * Whether the plugin's view shows, over Search's own list (#1421). It
 * shows once it drew something for the draw given now (`holding` for its
 * number), once that is settled. Meanwhile, as the query typed changes and
 * the next draw is worked out, or given and not drawn yet, the view keeps
 * showing what it drew before (`held`), as the web's `keep` does, but only
 * where nothing changed but what it is given: the same plugin at the same
 * version and access (`binding`), with the plugins, the index, what was
 * taken away and the searches asked for (`context`) as they were, and no
 * later number said to hold nothing. Either way, only while every result
 * it drew may still be shown now (`mayShow`), as one the keeper took away
 * during a pass. The caller forgets `held` once nothing may be drawn.
 * Anything else covers it with Search's own list until it is checked and
 * drawn again.
 */
export function keepShowing({
  draw,
  settled,
  context,
  drawContext,
  holding,
  held,
  mayShow,
}: {
  draw: ReplaceDraw | null;
  settled: boolean;
  context: string;
  drawContext: string;
  holding: { gen: number; holds: boolean } | null;
  held: HeldDraw | null;
  mayShow: (results: SearchResultsProps['results']) => boolean;
}): boolean {
  if (!draw || !holding?.holds) return false;
  // Drawn for what is given now.
  if (settled && holding.gen === draw.gen) return mayShow(draw.props.results);
  // What it drew before, the last said, while only what it is given changed.
  return (
    held !== null &&
    holding.gen === held.gen &&
    held.pluginId === draw.pluginId &&
    held.binding === draw.binding &&
    held.context === context &&
    drawContext === context &&
    mayShow(held.results)
  );
}

const noSubscribe = () => () => {};
const noChanges = () => 0;
