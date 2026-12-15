// The reader's plugins (#1270), as the page's screen gives them to its
// WebView: the reader's plugin script (`apps/mobile-editor/src/plugins/
// reader-plugins.ts`), given only to a page where a running plugin claims
// a block or a span, once its own script says it's there; the session's
// plugins with it, again as they change; and each call they make answered,
// as the version shown gives it.
import type { PropertyData } from '@wikistow/client';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useCallback, useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import type { WebView } from 'react-native-webview';
import { claimsAny, refusalOf, type CallPlace, type PhonePlugins } from '../plugins';
import type { PluginParts } from '../reader';
import { pluginCallOf } from './page-plugins';

/** The reader's plugin script, built by `apps/mobile-editor` as text. */
const SCRIPT = require('../../assets/editor/reader-plugins.txt') as number;

let scriptText: Promise<string> | null = null;
function readerPluginsText(): Promise<string> {
  scriptText ??= (async () => {
    const asset = Asset.fromModule(SCRIPT);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The reader’s plugins are missing');
    return new File(asset.localUri).text();
  })();
  scriptText.catch(() => {
    scriptText = null;
  });
  return scriptText;
}

/** The page shown, as the reader's plugins are given it. */
export type ReaderShown = {
  page: { spaceId: string; pageId: string };
  version: 'draft' | 'published';
  revision: string;
  properties: PropertyData[] | null;
  parts: PluginParts;
  language: string;
};

/**
 * Give the reader in `view` its plugins once `ready` (its script there),
 * for `shown`, if a running plugin claims something in it, and answer what
 * they ask (`heard`). `doc` names the document drawn (its HTML, and each
 * time it is drawn afresh): each takes the script once, and answers go only
 * to the document that asked.
 */
export function useReaderPlugins(
  plugins: PhonePlugins | undefined,
  {
    view,
    shown,
    doc,
    ready,
    open,
  }: {
    view: RefObject<ComponentRef<typeof WebView> | null>;
    shown: ReaderShown | null;
    doc: string | null;
    ready: boolean;
    open: CallPlace['open'];
  },
) {
  const latest = useRef(shown);
  latest.current = shown;
  const opener = useRef(open);
  opener.current = open;
  /** The document drawn now, which answers and links go by. */
  const docNow = useRef(doc);
  docNow.current = doc;
  /** The document that was given the plugins' script, whose links come as messages. */
  const givenIn = useRef<string | null>(null);
  const run = useCallback(
    (code: string) => view.current?.injectJavaScript(`${code}; true;`),
    [view],
  );
  useEffect(() => {
    if (!plugins || !ready || doc === null) return;
    let gone = false;
    // The script goes once per document; the plugins with it, and again as they change.
    const give = () =>
      void plugins.set().then(
        async (set) => {
          const now = latest.current;
          const given = givenIn.current === doc;
          if (gone || !now || (!given && !claimsAny(set, now.parts))) return;
          const script = given ? '' : await readerPluginsText();
          if (gone || docNow.current !== doc) return;
          // From now, the page's own links reach the app only as its script's messages.
          givenIn.current = doc;
          const { page, version, revision, properties, parts, language } = now;
          const sent = { set, page, version, revision, language, properties, ...parts };
          run(
            `${script};window.wikistowPlugins && window.wikistowPlugins(${JSON.stringify(sent)})`,
          );
        },
        () => {},
      );
    give();
    const stop = plugins.subscribe(give);
    return () => {
      gone = true;
      stop();
    };
  }, [plugins, ready, doc, run]);
  /** A plugin's call in what the reader said: answered, and true; false for anything else. */
  const heard = useCallback(
    (message: { type: string } & Record<string, unknown>): boolean => {
      if (message.type !== 'plugin') return false;
      const call = pluginCallOf(message);
      const now = latest.current;
      if (!call || !plugins || !now) return true;
      // Answered to the document that asked: one drawn since asks again.
      const from = docNow.current;
      const place: CallPlace = {
        page: now.page,
        read: (pluginId) => plugins.readVersion(pluginId, now.page, now.version, now.revision),
        open: (page) => opener.current(page),
      };
      const answer = (reply: object) => {
        if (docNow.current === from)
          run(
            `window.wikistowPluginAnswer && window.wikistowPluginAnswer(${JSON.stringify(reply)})`,
          );
      };
      plugins.answer(call.pluginId, call.call, call.args, place).then(
        (value) => answer({ id: call.id, value: value ?? null }),
        (error: unknown) => answer({ id: call.id, error: refusalOf(error) }),
      );
      return true;
    },
    [plugins, run],
  );
  /** Whether the document drawn now was given the plugins' script: its links come as messages. */
  const given = useCallback(
    () => givenIn.current !== null && givenIn.current === docNow.current,
    [],
  );
  return { heard, given };
}
