// The reader's plugins (#1270), as the page's screen gives them to its
// WebView: the reader's plugin script (`apps/mobile-editor/src/plugins/
// reader-plugins.ts`), given to a page wherever a running plugin has code,
// which may draw its blocks or spans or register commands, once its own
// script says it's there; the session's plugins with it, again as they
// change; each call they make answered, as the version shown gives it; and
// the commands they register, which the page's "…" menu lists and runs;
// and the panels they register, which it lists too, and opens over the
// page, Back closing the one shown first.
import type { PropertyData } from '@wikistow/client';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { BackHandler } from 'react-native';
import type { WebView } from 'react-native-webview';
import {
  commandsOf,
  panelsOf,
  PluginRefusal,
  refusalOf,
  runsCode,
  type CallPlace,
  type PhonePlugins,
  type PluginCommand,
  type PluginPanel,
} from '../plugins';
import type { PluginParts } from '../reader';
import { pluginCallOf } from './page-plugins';

/** The reader's plugin script, built by `apps/mobile-editor` as text. */
const SCRIPT = require('../../assets/editor/reader-plugins.txt') as number;

let scriptText: Promise<string> | null = null;
export function readerPluginsText(): Promise<string> {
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
    openView,
    ahead,
  }: {
    view: RefObject<ComponentRef<typeof WebView> | null>;
    shown: ReaderShown | null;
    doc: number | null;
    open: CallPlace['open'];
    /** A plugin moved a page to the trash: the screen goes if it shows it. */
    left: NonNullable<CallPlace['left']>;
    /** Open one of a plugin's own pages, as `host.app.navigate` goes to one. */
    openView: NonNullable<CallPlace['openView']>;
    /**
     * What shows is ahead of the server (a draft waiting on the phone,
     * ticks not saved yet): the page's places wait, as their handles would
     * read the version before it, and so do its panels.
     */
    ahead: boolean;
  },
) {
  const latest = useRef(shown);
  latest.current = shown;
  const aheadNow = useRef(ahead);
  aheadNow.current = ahead;
  const opener = useRef(open);
  opener.current = open;
  const leaving = useRef(left);
  leaving.current = left;
  const viewing = useRef(openView);
  viewing.current = openView;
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
        const sent = {
          set,
          page,
          version,
          revision,
          language,
          properties,
          ...parts,
          ahead: aheadNow.current,
        };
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
    // Given again as they change; first given by the effect below, once.
    const stop = plugins.subscribe(() => give(doc, alive));
    return () => {
      gone = true;
      stop();
    };
  }, [plugins, doc, give]);
  // Given once the document is there, and again as the page shown changes in
  // it, as another version read alike, or read again once back online: told,
  // or given now if a listing failed before, as offline in a fresh session.
  useEffect(() => {
    if (doc === null) return;
    let gone = false;
    give(doc, () => !gone);
    return () => {
      gone = true;
    };
  }, [shown, doc, give, ahead]);
  // The commands the document loaded now registered, as it last said; none for another.
  const [commands, setCommands] = useState<{
    doc: number;
    pageId: string;
    list: PluginCommand[];
  } | null>(null);
  // The panels it registered, as it last said, as its commands are kept.
  const [panels, setPanels] = useState<{
    doc: number;
    pageId: string;
    list: PluginPanel[];
  } | null>(null);
  /** The document showing one of its panels, as it last said; null while none shows. */
  const [panelShown, setPanelShown] = useState<number | null>(null);
  /**
   * The panel the person chose, by the document it was opened in: kept
   * while it shows, so a document drawn afresh for the same page opens it again.
   */
  const chosenPanel = useRef<{ doc: number; pageId: string; pluginId: string; id: string } | null>(
    null,
  );
  const openIn = useCallback(
    (pluginId: string, id: string) =>
      run(
        `window.wikistowOpenPanel && window.wikistowOpenPanel(${JSON.stringify({ pluginId, id })})`,
      ),
    [run],
  );
  /** Open one of the document's panels over the page, as the person chose it in its menu. */
  const openPanel = useCallback(
    (pluginId: string, id: string) => {
      const from = docNow.current;
      const pageId = latest.current?.page.pageId;
      if (from === null || !pageId) return;
      chosenPanel.current = { doc: from, pageId, pluginId, id };
      openIn(pluginId, id);
    },
    [openIn],
  );
  // Back closes the panel shown first, while this screen is in front, as
  // the web's Escape closes its dialog.
  const showingPanel = panelShown !== null && panelShown === doc;
  useFocusEffect(
    useCallback(() => {
      if (!showingPanel) return;
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        run('window.wikistowClosePanel && window.wikistowClosePanel()');
        return true;
      });
      return () => back.remove();
    }, [showingPanel, run]),
  );
  /** Commands run, waiting for the document to say they're done, by number. */
  const running = useRef(
    new Map<number, { doc: number | null; pluginId: string; done: (error?: string) => void }>(),
  );
  const nextRun = useRef(0);
  // A document gone: the commands it ran never say they're done.
  useEffect(() => {
    for (const [id, each] of running.current) {
      if (each.doc === doc) continue;
      running.current.delete(id);
      // Said as the web's "It failed": no plugin's words.
      each.done('');
    }
  }, [doc]);
  /** Run a command the document's plugins registered, on the page it shows: resolves when done. */
  const runCommand = useCallback(
    (pluginId: string, commandId: string) =>
      new Promise<void>((resolve, reject) => {
        // On the version shown now, which its handle reads.
        const now = latest.current;
        if (!now) return reject(new Error(''));
        const id = (nextRun.current += 1);
        running.current.set(id, {
          doc: docNow.current,
          pluginId,
          done: (error) => (error === undefined ? resolve() : reject(new Error(error))),
        });
        run(
          `window.wikistowRunCommand && window.wikistowRunCommand(${JSON.stringify({
            id,
            pluginId,
            commandId,
            shown: { version: now.version, revision: now.revision },
          })})`,
        );
      }),
    [run],
  );
  /** The versions each document showed (`version:revision`), which its handles may read. */
  const showedIn = useRef(new Map<number, Set<string>>());
  useEffect(() => {
    if (doc === null || !shown) return;
    for (const each of showedIn.current.keys()) if (each !== doc) showedIn.current.delete(each);
    const showed = showedIn.current.get(doc) ?? new Set<string>();
    showed.add(keyOf(shown));
    showedIn.current.set(doc, showed);
  }, [doc, shown]);
  /** A plugin's call in what the reader said: answered, and true; false for anything else. */
  const heard = useCallback(
    (message: { type: string } & Record<string, unknown>): boolean => {
      if (message.type === 'commands') {
        const list = commandsOf(message['commands']);
        const from = docNow.current;
        const page = latest.current?.page.pageId;
        if (list && from !== null && page) setCommands({ doc: from, pageId: page, list });
        return true;
      }
      if (message.type === 'panels') {
        const list = panelsOf(message['panels']);
        const from = docNow.current;
        const page = latest.current?.page.pageId;
        if (!list || from === null || !page) return true;
        setPanels({ doc: from, pageId: page, list });
        // The panel open as the page was drawn afresh, as for another
        // version: opened again in this document, if its plugin runs here.
        // Its first list says, once its plugins have started.
        const chosen = chosenPanel.current;
        // Not over a page ahead of the server, whose panels wait.
        if (chosen && chosen.doc !== from && aheadNow.current) chosenPanel.current = null;
        else if (chosen && chosen.doc !== from) {
          const there =
            chosen.pageId === page &&
            list.some(({ pluginId, id }) => pluginId === chosen.pluginId && id === chosen.id);
          chosenPanel.current = there ? { ...chosen, doc: from } : null;
          if (there) openIn(chosen.pluginId, chosen.id);
        }
        return true;
      }
      if (message.type === 'panelShown') {
        const from = docNow.current;
        if (from === null) return true;
        const open = message['open'] === true;
        setPanelShown(open ? from : null);
        // Closed in the document that shows it: by the person, or as its plugin stopped.
        if (!open && chosenPanel.current?.doc === from) chosenPanel.current = null;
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
      // The plugins whose command the person chose runs in this document as
      // this call comes: only they may open their own page, whenever it ends.
      const commanding = new Set(
        [...running.current.values()].flatMap((each) => (each.doc === from ? [each.pluginId] : [])),
      );
      const place: CallPlace = {
        page: now.page,
        read: (pluginId, asked) => {
          // The version the handle was made for, if this document showed it.
          const at = versionOf(asked);
          if (asked !== undefined && (!at || !showedIn.current.get(from ?? -1)?.has(keyOf(at))))
            return Promise.reject(new PluginRefusal('invalid', 'Invalid arguments or ID'));
          const { version, revision } = at ?? now;
          return plugins.readVersion(pluginId, now.page, version, revision);
        },
        open: (page) => opener.current(page),
        left: (page) => leaving.current(page),
        // Only for the plugin whose command the person chose in the page's
        // menu, running as the call came: no plugin opens one by itself,
        // from a block or as it starts, nor in another plugin's command.
        openView: (view) => {
          if (!commanding.has(view.pluginId))
            throw new PluginRefusal('unsupported', 'Open a plugin’s page from its command');
          // Still the document it came from.
          if (docNow.current === from) viewing.current(view);
        },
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
  // Only for the page they were said for: the route reused for another, as
  // from Search, shows none until its own document says its own.
  const shownCommands: readonly PluginCommand[] =
    commands && commands.doc === doc && commands.pageId === shown?.page.pageId
      ? commands.list
      : NO_COMMANDS;

  const shownPanels: readonly PluginPanel[] =
    panels && panels.doc === doc && panels.pageId === shown?.page.pageId ? panels.list : NO_PANELS;

  return { heard, given, commands: shownCommands, runCommand, panels: shownPanels, openPanel };
}

const NO_COMMANDS: readonly PluginCommand[] = [];
const NO_PANELS: readonly PluginPanel[] = [];

/** A version as a page names it. */
const keyOf = ({ version, revision }: { version: string; revision: string }) =>
  `${version}:${revision}`;

/** The version in what a page said, if it names one. */
function versionOf(value: unknown): { version: 'draft' | 'published'; revision: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { version, revision } = value as Record<string, unknown>;
  return (version === 'draft' || version === 'published') && typeof revision === 'string'
    ? { version, revision }
    : null;
}
