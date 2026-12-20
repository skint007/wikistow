// A plugin's own page (`app.view`, #1270), as the web's plugin route
// (`/plugin/$pluginId/$viewId`) shows it: opened by `host.app.navigate`
// to one of the plugin's views, drawn in a document of its own
// (`viewDocument`) by the plugins' script, in a sandboxed frame, as a page's
// blocks are. Its title is the view's; its `openPage` opens a page of the
// app. Only the document's own script, which knows its read mark, is
// heard; a frame's messages, which the WebView hands on as the page's, are
// not.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { PageId, SpaceId } from '@wikistow/contracts';
import { z } from 'zod';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { mayOpenView, notOpened, refusalOf, type CallPlace } from '../plugins';
import { viewDocument } from '../reader';
import { space, useColors } from '../theme';
import { useShownLanguage } from '../words';
import { pluginCallOf } from './page-plugins';
import { leavePage } from './plugin-pages';
import { readerPluginsText } from './reader-plugins';
import type { PagesParams, PagesTools } from './PagesTab';

type Props = NativeStackScreenProps<PagesParams, 'PluginView'> & { tools: PagesTools };

export function PluginViewScreen({ route, navigation, tools }: Props) {
  const { pluginId, viewId } = route.params;
  const { plugins, words } = tools;
  const colors = useColors();
  const language = useShownLanguage();
  // A document of its own for each palette and language: drawn afresh as
  // either changes, so one document never runs the plugins twice.
  const doc = useMemo(
    () => ({ ...viewDocument(colors.palette), language }),
    [colors.palette, language],
  );
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const [missing, setMissing] = useState(false);
  // How many times the document loaded: what is given goes to the one loaded now.
  const [loads, setLoads] = useState(0);
  const run = useCallback((code: string) => view.current?.injectJavaScript(`${code}; true;`), []);

  // The plugins, given once the document is there, with the script the
  // first time for each load, and again as they change: one after another,
  // so the script never goes twice to one document.
  useEffect(() => {
    if (!plugins || loads === 0) return;
    let gone = false;
    let scripted = false;
    let giving: Promise<void> = Promise.resolve();
    const give = () => {
      giving = giving
        .then(async () => {
          const set = await plugins.set().catch(() => null);
          const script = scripted ? '' : await readerPluginsText();
          if (gone) return;
          scripted = true;
          const given = { set, language: doc.language, pluginId, viewId };
          run(
            `${script};window.wikistowPluginView && window.wikistowPluginView(${JSON.stringify(given)})`,
          );
        })
        .catch(() => {
          if (!gone) setMissing(true);
        });
    };
    give();
    const stop = plugins.subscribe(give);
    return () => {
      gone = true;
      stop();
    };
    // The document's own language: a new one comes with a new document.
  }, [plugins, loads, pluginId, viewId, run]);

  // What its calls are answered with: no page is shown here.
  const place = useMemo<CallPlace>(
    () => ({
      page: null,
      read: () => Promise.reject(new Error('No page is shown here')),
      // Only while it is the screen in front: one beneath, drawn afresh,
      // never pushes over what the person went on to.
      open: (page) =>
        navigation.isFocused() &&
        navigation.push('Page', {
          spaceId: page.spaceId as SpaceId,
          pageId: page.pageId as PageId,
          title: '',
          emoji: null,
          ...(page.version && { view: page.version }),
        }),
      // A plugin moved a page to the trash: every screen reading it goes.
      left: (page) => leavePage(navigation, page.pageId),
      // Another of its pages, on a tap in this one or as it starts (#1401);
      // this one again stays where it is.
      openView: (view, why) => {
        if (!mayOpenView(why)) throw notOpened();
        if (!navigation.isFocused()) return false;
        if (view.pluginId !== pluginId || view.viewId !== viewId)
          navigation.push('PluginView', view);
        return true;
      },
    }),
    [navigation, pluginId, viewId],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let message: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(event.nativeEvent.data);
        if (typeof parsed !== 'object' || parsed === null) return;
        message = parsed as Record<string, unknown>;
      } catch {
        return;
      }
      // Only the document's own script knows its read mark.
      if (message['read'] !== doc.mark) return;
      const from = loads;
      switch (message['type']) {
        case 'plugin': {
          const call = pluginCallOf(message);
          if (!call || !plugins) return;
          const answer = (reply: object) => {
            if (from === loadsNow.current)
              run(
                `window.wikistowPluginAnswer && window.wikistowPluginAnswer(${JSON.stringify(reply)})`,
              );
          };
          plugins.answer(call.pluginId, call.call, call.args, place).then(
            (value) => answer({ id: call.id, value: value ?? null }),
            (error: unknown) => answer({ id: call.id, error: refusalOf(error) }),
          );
          return;
        }
        case 'openPage': {
          const page = message['page'];
          if (typeof page !== 'object' || page === null) return;
          // Checked as the web's route checks them.
          const ref = z.object({ spaceId: SpaceId, pageId: PageId }).safeParse(page);
          if (ref.success) place.open(ref.data);
          return;
        }
        case 'viewShown':
          setMissing(false);
          if (typeof message['title'] === 'string')
            navigation.setOptions({ title: message['title'] });
          return;
        case 'viewMissing':
          setMissing(true);
          navigation.setOptions({ title: '' });
          return;
      }
    },
    [doc.mark, loads, plugins, place, navigation, run],
  );
  const loadsNow = useRef(loads);
  loadsNow.current = loads;

  // Nothing loads but its own document, and a plugin's frame its own.
  const follow = (
    request: Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0],
  ): boolean => {
    const { url } = request;
    if (request.isTopFrame === false) return url === 'about:srcdoc' || url === 'about:blank';
    return url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:');
  };

  if (!plugins) return <Missing />;
  return (
    <View style={styles.fill}>
      <WebView
        key={doc.mark}
        ref={view}
        testID="plugin-view"
        style={{ backgroundColor: colors.background }}
        source={{ html: doc.html }}
        originWhitelist={['*']}
        javaScriptEnabled
        onLoadEnd={() => setLoads((count) => count + 1)}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={follow}
        setSupportMultipleWindows={false}
        {...(Platform.OS === 'ios' && { allowsLinkPreview: false })}
      />
      {/* Over the page, which stays: a view registered late, or its plugin
          turned on again, still shows there and takes the note away. */}
      {missing && <Missing />}
    </View>
  );

  function Missing() {
    return (
      <View style={[styles.note, { backgroundColor: colors.background }]}>
        <Text style={[styles.title, { color: colors.foreground }]}>
          {words.pluginView.notAvailable}
        </Text>
        <Text style={{ color: colors.muted }}>{words.pluginView.notRunning}</Text>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  note: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    padding: space.edge,
    gap: space.small,
  },
  title: { fontSize: 24, fontWeight: '800' },
});
