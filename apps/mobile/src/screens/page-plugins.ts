// A page's plugins, as the screen showing it gives them to its WebView
// (#1270): the session's plugins (`PhonePlugins`), sent once the page is
// there to take them and again as they change, and each call a plugin makes
// through the page's runtime answered, or refused, with what the page shown
// gives it. The editor's and the reader's pages both run plugins this way.
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useCallback, useEffect, useRef } from 'react';
import { refusalOf, type CallFrom, type CallPlace, type PhonePlugins } from '../plugins';

/** A plugin's frame's runtime, built by `apps/mobile-editor` (`src/plugins/frame.ts`) as text. */
const FRAME = require('../../assets/editor/plugin-frame.txt') as number;

let frameText: Promise<string> | null = null;
/** The frame's runtime, read once from the app's files. */
export function pluginFrameText(): Promise<string> {
  frameText ??= (async () => {
    const asset = Asset.fromModule(FRAME);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The plugin frame is missing');
    return new File(asset.localUri).text();
  })();
  frameText.catch(() => {
    frameText = null;
  });
  return frameText;
}

/**
 * A plugin's call, as the page's runtime asks it: by the plugin's ID and
 * the version that runs there (#1394), both empty for the page's own call.
 */
export type PluginCall = {
  id: number;
  pluginId: string;
  version: string;
  /** How many of the same write its frame's start made before, while it starts (#1469). */
  startWrite?: number;
  call: string;
  args: unknown[];
};

/** A plugin's call in what the page said, if it is one. */
export function pluginCallOf(message: Record<string, unknown>): PluginCall | null {
  const { id, pluginId, version, startWrite, call, args } = message;
  return typeof id === 'number' &&
    typeof pluginId === 'string' &&
    typeof version === 'string' &&
    (startWrite === undefined ||
      (Number.isSafeInteger(startWrite) && (startWrite as number) >= 0)) &&
    typeof call === 'string' &&
    Array.isArray(args)
    ? {
        id,
        pluginId,
        version,
        ...(startWrite === undefined ? {} : { startWrite: startWrite as number }),
        call,
        args,
      }
    : null;
}

/** Who a call is from, as the app answers it: the plugin, its version, and its start's write if any. */
export const callFromOf = ({ pluginId, version, startWrite }: PluginCall): CallFrom => ({
  pluginId,
  version,
  ...(startWrite === undefined ? {} : { startWrite }),
});

/**
 * Give the page in the WebView its plugins once `ready` (its script there
 * to take them), and again whenever they change, through `post`; and
 * answer each call it makes (`heard`), as `place` answers for the page shown.
 * `drawn` counts the page drawn afresh, which takes them again.
 */
export function usePagePlugins(
  plugins: PhonePlugins | undefined,
  {
    post,
    ready,
    drawn,
    place,
  }: {
    post: (message: unknown) => void;
    ready: boolean;
    drawn: number;
    place: CallPlace;
  },
) {
  const latest = useRef(place);
  latest.current = place;
  useEffect(() => {
    if (!plugins || !ready) return;
    let gone = false;
    // Each listing asked is numbered: only the latest asked is given, so an
    // older one that answers last never puts back what a newer one left out.
    let asked = 0;
    const give = () => {
      const mine = (asked += 1);
      const latest = () => !gone && mine === asked;
      void plugins.set().then(
        (set) => {
          if (latest()) post({ type: 'plugins', set });
        },
        // None this time: the page shows what plugins claim as their source.
        () => {
          if (latest()) post({ type: 'plugins', set: null });
        },
      );
    };
    give();
    const stop = plugins.subscribe(give);
    return () => {
      gone = true;
      stop();
    };
  }, [plugins, ready, drawn, post]);
  // Answered to the page that asked: one drawn afresh since asks again.
  const asked = useRef(drawn);
  asked.current = drawn;
  const heard = useCallback(
    (asking: PluginCall) => {
      const { id, call, args } = asking;
      if (!plugins) return;
      const from = asked.current;
      plugins.answer(callFromOf(asking), call, args, latest.current).then(
        (value) => {
          if (asked.current === from) post({ type: 'pluginAnswer', id, value: value ?? null });
        },
        (error: unknown) => {
          if (asked.current === from) post({ type: 'pluginAnswer', id, error: refusalOf(error) });
        },
      );
    },
    [plugins, post],
  );
  return heard;
}
