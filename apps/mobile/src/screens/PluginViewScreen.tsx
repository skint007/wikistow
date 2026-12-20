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
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { mayOpenView, notOpened, type CallPlace } from '../plugins';
import { space, useColors } from '../theme';
import { leavePage } from './plugin-pages';
import { PluginSurface } from './PluginSurface';
import type { PagesParams, PagesTools } from './PagesTab';

type Props = NativeStackScreenProps<PagesParams, 'PluginView'> & { tools: PagesTools };

export function PluginViewScreen({ route, navigation, tools }: Props) {
  const { pluginId, viewId } = route.params;
  const { plugins, words } = tools;
  const colors = useColors();
  const [missing, setMissing] = useState(false);
  const payload = useMemo(() => ({ pluginId, viewId }), [pluginId, viewId]);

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

  const heard = useCallback(
    (message: Record<string, unknown>) => {
      switch (message['type']) {
        case 'openPage': {
          // Checked as the web's route checks them.
          const ref = z.object({ spaceId: SpaceId, pageId: PageId }).safeParse(message['page']);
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
        // Gone while its plugins start again (#1470): no title, nor a note yet.
        case 'viewGone':
          navigation.setOptions({ title: '' });
          return;
      }
    },
    [place, navigation],
  );

  if (!plugins) return <Missing />;
  return (
    <View style={styles.fill}>
      <PluginSurface
        plugins={plugins}
        entry="wikistowPluginView"
        payload={payload}
        place={place}
        heard={heard}
        failed={() => setMissing(true)}
        testID="plugin-view"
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
