// The reader's plugins (#1270), as the page's screen gives them to its
// WebView: the reader's plugin script (`apps/mobile-editor/src/plugins/
// reader-plugins.ts`), given to a page wherever a running plugin has code,
// which may draw its blocks or spans or register commands, once its own
// script says it's there; the session's plugins with it, again as they
// change; each call they make answered, as the version shown gives it; and
// the commands they register, which the page's "…" menu lists and runs.
import type { PropertyData } from '@wikistow/client';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import type { WebView } from 'react-native-webview';
import {
  commandsOf,
  refusalOf,
  runsCode,
  type CallPlace,
  type PhonePlugins,
  type PluginCommand,
} from '../plugins';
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
 * Give the reader in `view` its plugins for `shown`, if a running plugin
 * claims something in it, once its own script is there: `doc` counts each
 * document loaded, which says so once, null until one has. Each takes the
 * script once, and the plugins again as they or `shown` change; answers go
 * only to the document that asked.
 */
export function useReaderPlugins(
  plugins: PhonePlugins | undefined,
  {
    view,
    shown,
    doc,
    open,
    left,
  }: {
    view: RefObject<ComponentRef<typeof WebView> | null>;
    shown: ReaderShown | null;
    doc: number | null;
    open: CallPlace['open'];
    /** A plugin moved a page to the trash: the screen goes if it shows it. */
    left: NonNullable<CallPlace['left']>;
  },
) {
  const latest = useRef(shown);
  latest.current = shown;
  const opener = useRef(open);
  opener.current = open;
  const leaving = useRef(left);
  leaving.current = left;
  /** The document loaded now, which answers and links go by. */
  const docNow = useRef(doc);
  docNow.current = doc;
  /** The document that was given the plugins' script, whose links come as messages. */
  const givenIn = useRef<number | null>(null);
  const run = useCallback(
    (code: string) => view.current?.injectJavaScript(`${code}; true;`),
    [view],
  );
  /** Gives, one after another: one can't miss the script another is still sending. */
  const giving = useRef<Promise<void>>(Promise.resolve());
  /** Give the document `doc` its plugins as they are, and its script if it has none yet. */
  const give = useCallback(
    (doc: number, alive: () => boolean) => {
      const next = async () => {
        if (!plugins) return;
        const set = await plugins.set();
        const now = latest.current;
        const given = givenIn.current === doc;
        if (!alive() || !now || (!given && !runsCode(set))) return;
        const script = given ? '' : await readerPluginsText();
        if (!alive() || docNow.current !== doc) return;
        // From now, the page's own links reach the app only as its script's messages.
        givenIn.current = doc;
        const { page, version, revision, properties, parts, language } = now;
        const sent = { set, page, version, revision, language, properties, ...parts };
        run(`${script};window.wikistowPlugins && window.wikistowPlugins(${JSON.stringify(sent)})`);
      };
      giving.current = giving.current.then(next).catch(() => {});
    },
    [plugins, run],
  );
  useEffect(() => {
    if (!plugins || doc === null) return;
    let gone = false;
    const alive = () => !gone;
    give(doc, alive);
    const stop = plugins.subscribe(() => give(doc, alive));
    return () => {
      gone = true;
      stop();
    };
  }, [plugins, doc, give]);
  // The page shown changed in the same document, as another version read alike: told.
  useEffect(() => {
    if (doc === null || givenIn.current !== doc) return;
    let gone = false;
    give(doc, () => !gone);
    return () => {
      gone = true;
    };
  }, [shown, doc, give]);
  // The commands the document loaded now registered, as it last said; none for another.
  const [commands, setCommands] = useState<{ doc: number; list: PluginCommand[] } | null>(null);
  /** Commands run, waiting for the document to say they're done, by number. */
  const running = useRef(new Map<number, { doc: number | null; done: (error?: string) => void }>());
  const nextRun = useRef(0);
  // A document gone: the commands it ran never say they're done.
  useEffect(() => {
    for (const [id, each] of running.current) {
      if (each.doc === doc) continue;
      running.current.delete(id);
      each.done('The page was drawn again');
    }
  }, [doc]);
  /** Run a command the document's plugins registered, on the page it shows: resolves when done. */
  const runCommand = useCallback(
    (pluginId: string, commandId: string) =>
      new Promise<void>((resolve, reject) => {
        const id = (nextRun.current += 1);
        running.current.set(id, {
          doc: docNow.current,
          done: (error) => (error === undefined ? resolve() : reject(new Error(error))),
        });
        run(
          `window.wikistowRunCommand && window.wikistowRunCommand(${JSON.stringify({ id, pluginId, commandId })})`,
        );
      }),
    [run],
  );
  /** A plugin's call in what the reader said: answered, and true; false for anything else. */
  const heard = useCallback(
    (message: { type: string } & Record<string, unknown>): boolean => {
      if (message.type === 'commands') {
        const list = commandsOf(message['commands']);
        const from = docNow.current;
        if (list && from !== null) setCommands({ doc: from, list });
        return true;
      }
      if (message.type === 'commandDone') {
        const { id, error } = message;
        const each = typeof id === 'number' ? running.current.get(id) : undefined;
        if (!each || each.doc !== docNow.current) return true;
        running.current.delete(id as number);
        each.done(typeof error === 'string' ? error : undefined);
        return true;
      }
      if (message.type !== 'plugin') return false;
      const call = pluginCallOf(message);
      const now = latest.current;
      if (!call || !plugins || !now) return true;
      // Answered to the document that asked: one loaded since asks again.
      const from = docNow.current;
      const place: CallPlace = {
        page: now.page,
        read: (pluginId) => plugins.readVersion(pluginId, now.page, now.version, now.revision),
        open: (page) => opener.current(page),
        left: (page) => leaving.current(page),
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
  /** Whether the document loaded now was given the plugins' script: its links come as messages. */
  const given = useCallback(
    () => givenIn.current !== null && givenIn.current === docNow.current,
    [],
  );
  const shownCommands: readonly PluginCommand[] =
    commands && commands.doc === doc ? commands.list : NO_COMMANDS;

  return { heard, given, commands: shownCommands, runCommand };
}

const NO_COMMANDS: readonly PluginCommand[] = [];
