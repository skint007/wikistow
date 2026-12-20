// A workshop's sample page (#1272), drawn as the reader draws a page, with
// the version in the preview running in it: its blocks and spans drawn by
// the reader's plugins' script, in the same sandboxed frames as the
// person's own plugins (`useReaderPlugins`), and its commands to run. What
// it asks of the host comes from the workshop's sample pages
// (`WorkshopPlugins`): no page of the person's, and nothing it changes is
// saved anywhere.
import type { Sample } from '@wikistow/client/workshop';
import { useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewProps } from 'react-native-webview';
import { pageDocument, readPage } from '../reader';
import { space, useColors } from '../theme';
import { filled, useShownLanguage } from '../words';
import type { WorkshopPlugins } from '../workshop';
import type { PagesTools } from './PagesTab';
import { Problem } from './parts';
import { usePartsIn, useReaderScript } from './reader-parts';
import { useReaderPlugins, type ReaderShown } from './reader-plugins';
import { Heading, SmallButton, useStyles as useParts } from './sharing-parts';

/** The space the samples are in, as the client names it (`SAMPLE_SPACE`). */
const SAMPLES = 'workshop-samples';

const NO_PARTS: Record<string, string> = {};

export function SamplePreview({
  tools,
  plugins,
  sample: latest,
  onOpen,
  onLeft,
}: {
  tools: PagesTools;
  plugins: WorkshopPlugins;
  sample: Sample;
  /** The plugin opened another sample, as `host.app.navigate` goes to one. */
  onOpen: (pageId: string) => void;
  /** The plugin moved a sample to the trash. */
  onLeft: (pageId: string) => void;
}) {
  const parts = useParts();
  const colors = useColors();
  const language = useShownLanguage();
  const { words, library, server } = tools;
  const w = words.workshop;
  const script = useReaderScript();
  // Commands running in the page shown: it isn't drawn afresh, nor another
  // sample drawn in its place, until each has ended, which would end it
  // with its page.
  const [running, setRunning] = useState(0);
  const held = useRef(latest);
  // Another sample chosen meanwhile, or this one gone, shows once they end too.
  if (running === 0) held.current = latest;
  const sample = held.current;
  const read = useMemo(
    () => readPage(sample.markdown, [], library.reader),
    // Read again only as it changes from outside what the reader shows.
    [sample.markdown, library],
  );
  const document = useMemo(
    () =>
      pageDocument(
        read,
        {
          spaceId: SAMPLES,
          pageId: sample.pageId,
          server,
          title: sample.title,
          emoji: null,
          cover: { banner: { kind: 'theme' }, bannerImage: null, iconImage: null, symbol: null },
          linked: read.wikilinks.map(() => null),
          images: new Map(),
          attachments: [],
          pages: null,
          table: new Map(),
          showProperties: true,
          palette: colors.palette,
          words: {
            imageNotLoaded: words.pages.imageNotLoaded,
            properties: words.pages.properties,
            attachments: words.pages.attachments,
            untitled: words.pages.untitled,
            parts: words.reader,
            cover: { badgeEmoji: words.looks.badgeEmoji, badgeImage: words.looks.badgeImage },
            alerts: {
              note: words.pages.alertNote,
              tip: words.pages.alertTip,
              important: words.pages.alertImportant,
              warning: words.pages.alertWarning,
              caution: words.pages.alertCaution,
            },
          },
        },
        library.reader,
      ),
    [read, sample.pageId, sample.title, server, colors.palette, words, library],
  );
  const body = useRef<ComponentRef<typeof WebView>>(null);
  const [loads, setLoads] = useState(0);
  const [drawn, setDrawn] = useState(0);
  const shown = useMemo<ReaderShown>(
    () => ({
      page: { spaceId: SAMPLES, pageId: sample.pageId },
      // As a reader sees it, as the web's preview's Reader: a handle there edits nothing.
      version: 'published',
      // Changed by the plugin, not by typing here: views keep their place meanwhile.
      revision: String(sample.outside),
      properties: read.box?.kind === 'text' ? null : read.data,
      parts: document.plugins,
      language,
    }),
    [sample.pageId, sample.outside, read, document, language],
  );
  const { heard, commands, runCommand } = useReaderPlugins(plugins, {
    view: body,
    shown,
    doc: loads > 0 ? loads : null,
    open: (page) => onOpen(page.pageId),
    left: (page) => onLeft(page.pageId),
    openView: () => {},
  });
  const [problem, setProblem] = useState<string | null>(null);
  /** What went wrong as the plugin started, as the page last said, for the document it said it of. */
  const [problems, setProblems] = useState<{ doc: number; list: string[] } | null>(null);
  const { onMessage } = usePartsIn(body, NO_PARTS, document.html, drawn, {
    read: read.mark,
    ready: () => setLoads((count) => count + 1),
    said: (message) => {
      // A link tapped in the sample: it goes nowhere, as the samples link to no page.
      if (message.type === 'link') return;
      if (message.type === 'problems') {
        const list = Array.isArray(message['problems'])
          ? message['problems'].flatMap((each: unknown) => {
              const said = (each as { problem?: unknown } | null)?.problem;
              return typeof said === 'string' ? [said] : [];
            })
          : [];
        setProblems({ doc: loads, list });
        return;
      }
      heard(message);
    },
  });
  /** Only the sample itself, and its plugins' frames' own documents, load. */
  const follow: NonNullable<WebViewProps['onShouldStartLoadWithRequest']> = (request) => {
    const { url } = request;
    if (request.isTopFrame === false) return url === 'about:srcdoc' || url === 'about:blank';
    return url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:');
  };
  return (
    <View style={parts.stack} testID="workshop-sample-page">
      <View style={styles.frame}>
        {/* Only with the reader's own script, which says the page is there:
            without it, its plugins would never be given it. */}
        {script !== null && (
          <WebView
            key={`${sample.pageId}:${sample.outside}:${drawn}`}
            ref={body}
            testID="workshop-sample-body"
            style={styles.reader}
            source={{ html: document.html }}
            originWhitelist={['*']}
            javaScriptEnabled
            injectedJavaScript={script ?? ''}
            onMessage={onMessage}
            onShouldStartLoadWithRequest={follow}
            onError={() => setDrawn((count) => count + 1)}
            setSupportMultipleWindows={false}
            nestedScrollEnabled
            {...(Platform.OS === 'ios' && { allowsLinkPreview: false })}
          />
        )}
      </View>
      {problems && problems.doc === loads
        ? problems.list.map((each, index) => <Problem key={index}>{each}</Problem>)
        : null}
      {commands.length > 0 && (
        <View style={parts.stack} testID="workshop-commands">
          <Heading>{w.commands}</Heading>
          <View style={parts.buttons}>
            {commands.map((command) => (
              <SmallButton
                key={`${command.pluginId}/${command.id}`}
                testID={`workshop-command-${command.id}`}
                label={command.title}
                onPress={() => {
                  setProblem(null);
                  setRunning((count) => count + 1);
                  runCommand(command.pluginId, command.id)
                    .catch((error: unknown) =>
                      setProblem(
                        filled(w.commandFailed, {
                          title: command.title,
                          why: (error instanceof Error && error.message) || w.failed,
                        }),
                      ),
                    )
                    .finally(() => setRunning((count) => count - 1));
                }}
              />
            ))}
          </View>
        </View>
      )}
      {problem ? <Problem>{problem}</Problem> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { height: 420, borderRadius: 12, overflow: 'hidden' },
  reader: { flex: 1, backgroundColor: 'transparent' },
  gap: { gap: space.small },
});
