import { CommonActions, useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AttachmentRef, ShownCover } from '@wikistow/client';
import { pageRoutes, type PageId, type RevisionId, type SpaceId } from '@wikistow/contracts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewProps } from 'react-native-webview';
import { coverImages, coverShown } from '../cover';
import { symbolWords } from '@wikistow/client/symbols';
import { symbolMarkup } from './Picture';
import { shownImages } from '../page-images';
import { pictureTapped } from '../picture';
import { filled } from '../words';
import { pageAddress, shown } from '../pages';
import {
  linkedPages,
  outsideLink,
  ownLink,
  pageDocument,
  pageLink,
  readPage,
  type Listed,
  type ReadPage,
} from '../reader';
import { space, themed, themeStyle, useColors } from '../theme';
import { openVersion, type VersionShown } from '../version';
import { checkedNow, checkedUnder } from '../trust-checked';
import { useTrustNow } from './trust-now';
import { useFileSheet } from './FileSheet';
import { live, Loaded, refusal, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import { usePictureView } from './PictureView';
import { Problem } from './parts';
import { followReaderLink } from './reader-links';
import { usePartsIn, useReaderParts, useReaderScript } from './reader-parts';
import { useReaderHeading } from './reader-heading';
import { SmallButton } from './sheet-parts';
import { useShowProperties } from './ShowPropertiesCard';

/** A version as the screen draws it: read for the reader, with its images. */
type VersionBody = {
  title: string;
  read: ReadPage;
  cover: ShownCover;
  images: Map<string, string>;
  attachments: Listed[];
  files: AttachmentRef[];
  extensions: Record<string, unknown>;
};

/** The published version `revisionId`, read for the reader; null where a newer app saved it. */
async function versionBody(
  { ctx, library }: PagesTools,
  ref: { spaceId: SpaceId; pageId: PageId },
  revisionId: RevisionId,
  signal: AbortSignal,
): Promise<VersionBody | null> {
  const revision = await library.openRevisionOf(ctx, ref, 'published', revisionId);
  if (revision.opened.kind !== 'current') return null;
  const { payload } = revision.opened;
  const attachments = payload.attachments.map(({ id, name, mediaType }) => ({
    id,
    name,
    mediaType,
  }));
  const read = readPage(payload.markdown, attachments, library.reader);
  const cover = library.reader.coverOf(payload);
  const images = await shownImages({
    attachments: payload.attachments,
    shown: read.images,
    cover,
    read: (attachment) => library.readAttachment(ctx, ref, 'published', attachment),
    signal,
  });
  return {
    title: payload.title,
    read,
    cover,
    images,
    attachments,
    files: payload.attachments,
    extensions: payload.extensions,
  };
}

/**
 * One older version of a page, as History's **View** opens it (#1336), the
 * web's `?rev=`: read-only, on a screen of its own pushed over the page, so
 * the page's own state never names it. It opens online only, once the
 * server's History lists it for this person, and shows exactly that
 * version or why it can't (`openVersion`). Who may read it is asked again
 * with this screen's own load only: as it comes back in front, and with
 * the space's changes, which load everything under the page's key again
 * (`useFollowing`). It hides only on that load's refusal, never on what
 * other screens of the page noted meanwhile (`takenAway`), where every
 * answer to a reader is noted. Back returns to the page;
 * **Latest version** goes back to it on what readers see. Restoring a
 * version as the draft is History's, on the page.
 */
export function VersionScreen({
  route,
  navigation,
  tools,
}: NativeStackScreenProps<PagesParams, 'Version'> & { tools: PagesTools }) {
  const styles = useStyles();
  const colors = useColors();
  const { palette } = colors;
  // And a plugin's theme over it (#1270), as the reader's page takes it.
  const theme = themeStyle(colors);
  const { ctx, library, words, server, openInBrowser } = tools;
  const said = words.pageHistory;
  const { spaceId, pageId, revisionId } = route.params;
  // Its own for each opening: never another screen's, maybe with other
  // access. Under the page's key, so the space's changes ask again.
  const queryKey = ['page', spaceId, pageId, 'version', revisionId, route.key];
  useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  const query = useQuery({
    queryKey,
    queryFn: ({ signal, client }) =>
      // What it shows now, the server's last word on it: a load that
      // merely fails changes nothing, and a version's body is kept, while
      // the phone trusts what it did as it was checked (#1348).
      checkedNow(
        () => ctx.trust,
        (trustAt) =>
          openVersion(
            { spaceId, revisionId },
            {
              live: () => live(tools),
              info: () => library.loadPage(ctx, pageId),
              // As the server lists it, before anything else is asked: whether
              // it lists the version is the answer, and the publishers' keys
              // History checks too could fail after it, losing it. The body
              // shown is checked as every version is (`openRevisionOf`).
              history: () =>
                ctx.api
                  .call(pageRoutes.history, { params: { pageId } })
                  .then(({ versions }) => versions),
              body: () => versionBody(tools, { spaceId, pageId }, revisionId, signal),
              offline: () => new library.NotKept(),
              refused: refusal,
            },
            client.getQueryData<VersionShown<VersionBody>>(queryKey),
            trustAt,
          ),
      ),
    gcTime: 0,
    retry: false,
  });
  // Back in front, asked again: access may have changed while it was
  // under another screen. Not as it first opens, which its load does. A
  // load still under way is given up first: a refetch alone would join a
  // first load, whose answer may be from before.
  const queries = useQueryClient();
  const { refetch } = query;
  const again = useRef<() => Promise<unknown>>(() => Promise.resolve());
  again.current = () => queries.cancelQueries({ queryKey, exact: true }).then(() => refetch());
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focused.current) void again.current();
      focused.current = true;
    }, []),
  );
  // Its body checked before whom the phone trusts narrowed isn't shown
  // till it is checked again (#1348): the queries load again as it narrows
  // (`recheckOnNarrowing`).
  const trustNow = useTrustNow(ctx);
  const unchecked = query.data?.kind === 'version' && !checkedUnder(query.data.trustAt, trustNow);
  const opened = query.data?.kind === 'version' && !unchecked ? query.data : undefined;
  // Its number as the server's History lists it now, which a change of role renumbers.
  const seq = opened?.seq;
  useEffect(() => {
    if (seq !== undefined)
      navigation.setOptions({ title: filled(said.version, { n: String(seq) }) });
  }, [navigation, seq, said]);
  const body = opened?.body ?? null;

  const tree = useQuery(treeOptions(tools, spaceId));
  const pages = useMemo(
    () => (tree.data ? library.reader.linkablePages(tree.data) : null),
    [tree.data, library],
  );
  const table = useMemo(
    () => (body ? library.reader.linkTableOf({ extensions: body.extensions as never }) : new Map()),
    [body, library],
  );
  const linked = useMemo(
    () =>
      body
        ? linkedPages(
            body.read,
            { tree: tree.data ?? null, selfId: pageId, extensions: body.extensions },
            library.reader,
          )
        : [],
    [body, tree.data, pageId, library],
  );
  const script = useReaderScript();
  const showProperties = useShowProperties();
  const document = useMemo(
    () =>
      body
        ? pageDocument(
            body.read,
            {
              spaceId,
              pageId,
              server,
              title: shown(body.title.trim() || words.pages.untitled),
              emoji: body.cover.emoji ? shown(body.cover.emoji) : null,
              cover: {
                ...coverShown(body.cover, body.images, body.attachments),
                // As the page's: an image beside the icon shows in its place.
                symbol: symbolMarkup(
                  body.cover.icon ? null : (body.cover.symbol?.name ?? null),
                  (name) => filled(words.symbols.badge, { name: symbolWords(name) }),
                ),
              },
              // Only those it shows: one it couldn't load stays listed.
              coverFiles: coverImages(body.cover).filter((id) => body.images.has(id)),
              linked,
              images: body.images,
              attachments: body.attachments,
              pages,
              table,
              showProperties,
              palette,
              theme,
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
          )
        : null,
    [
      body,
      spaceId,
      pageId,
      server,
      words,
      linked,
      pages,
      table,
      showProperties,
      palette,
      theme,
      library,
    ],
  );
  const parts = useReaderParts(tools, {
    document,
    read: body?.read ?? null,
    spaceId,
    pageId,
    pages,
    table,
    tree: tree.data ?? (tree.isError ? undefined : null),
  });
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const aim = useReaderHeading(view, `${pageId}:${revisionId}`, null);
  const [drawn, setDrawn] = useState(0);
  const { onMessage } = usePartsIn(view, parts, document?.html ?? null, drawn, {
    read: body?.read.mark ?? null,
    ready: () => aim.drawn(),
    said: (message) => {
      if (aim.said(message) || !body) return;
      const picture = pictureTapped(message, body.images);
      if (picture) pictures.open(picture);
    },
  });
  // A picture tapped, alone over the version (#1527), while it shows.
  const pictures = usePictureView(words, body !== null);
  const fileSheet = useFileSheet(
    tools,
    body ? { spaceId, pageId, audience: 'published', files: body.files } : null,
  );

  /** **Latest version**: back to the page under this screen, on its publication; the page afresh where that isn't it. */
  const toLatest = () => {
    const pageView = 'published';
    const state = navigation.getState();
    const below = state.routes[state.index - 1];
    if (below?.name === 'Page' && (below.params as PagesParams['Page']).pageId === pageId) {
      navigation.dispatch({ ...CommonActions.setParams({ view: pageView }), source: below.key });
      navigation.goBack();
    } else {
      navigation.replace('Page', { spaceId, pageId, title: '', emoji: null, view: pageView });
    }
  };

  /** Where a tap in the version goes: only the version itself loads in the WebView. */
  const follow: NonNullable<WebViewProps['onShouldStartLoadWithRequest']> = ({ url }) => {
    if (url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:')) {
      return true;
    }
    if (
      followReaderLink(url, {
        tools,
        view,
        codes: document?.codes ?? [],
        file: fileSheet.open,
        search: (query) =>
          navigation.getParent()?.navigate('Search', { query, asked: Date.now() } as never),
      })
    ) {
      return false;
    }
    const link = pageLink(url);
    if (link) {
      let heading = link.heading ?? '';
      try {
        heading = decodeURIComponent(heading);
      } catch {
        // As written.
      }
      // A heading of this version: there, without leaving it.
      if (link.spaceId === spaceId && link.pageId === pageId && heading) {
        aim.go(heading);
        return false;
      }
      navigation.push('Page', {
        spaceId: link.spaceId as SpaceId,
        pageId: link.pageId as PageId,
        title: '',
        emoji: null,
        ...(link.draft && { view: 'draft' as const }),
        ...(heading && { heading }),
      });
      return false;
    }
    const away = document ? outsideLink(url, document.outside) : null;
    if (away) void openInBrowser(away).catch(() => {});
    return false;
  };

  const inBrowser = () =>
    void openInBrowser(
      `${pageAddress(server, spaceId, pageId)}?rev=${encodeURIComponent(revisionId)}`,
    ).catch(() => {});

  return (
    <View style={styles.grow}>
      <Loaded query={query} unchecked={unchecked}>
        {(shownVersion) =>
          shownVersion.kind === 'refused' ? (
            // The server's word that it isn't this person's to read now.
            <View style={styles.page} testID="version-refused">
              {/* A later load that failed says so, with its own Try again, above (`Loaded`). */}
              {!(query.isError && !query.isFetching) && <Problem>{words.pages.failed}</Problem>}
              {!query.isError && (
                <SmallButton
                  testID="version-retry"
                  label={words.account.retry}
                  // Offline, the server is asked first, as the page's Try again does.
                  onPress={() =>
                    void (async () => {
                      if (!tools.connection.get().online) await tools.connection.check();
                      void refetch();
                    })()
                  }
                />
              )}
            </View>
          ) : (
            <View style={styles.grow}>
              <View style={styles.top}>
                <View style={styles.pills} testID="version-pills">
                  <View style={[styles.pill, styles.current]} accessible>
                    <Text style={styles.currentLabel}>{said.olderVersion}</Text>
                  </View>
                  {shownVersion.actions.latest && (
                    <Pressable
                      testID="version-latest"
                      accessibilityRole="button"
                      onPress={toLatest}
                      style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
                    >
                      <Text style={styles.pillLabel}>{said.latestVersion} ›</Text>
                    </Pressable>
                  )}
                </View>
              </View>
              {shownVersion.body === null ? (
                <View style={styles.page}>
                  <Text style={styles.hint}>{words.pages.newerFormat}</Text>
                  {/* Only where the web's ?rev= shows it: an unpublished page opens its draft there. */}
                  {shownVersion.actions.latest && (
                    <SmallButton
                      testID="version-open-browser"
                      label={words.unlock.openBrowser}
                      onPress={inBrowser}
                    />
                  )}
                </View>
              ) : document !== null && script !== null ? (
                <WebView
                  key={drawn}
                  ref={view}
                  testID="version-body"
                  style={styles.reader}
                  source={{ html: document.html }}
                  originWhitelist={['*']}
                  // Only for the reader's own script: the page's policy lets nothing in it run.
                  javaScriptEnabled
                  injectedJavaScript={script}
                  onMessage={onMessage}
                  onShouldStartLoadWithRequest={follow}
                  // As the page's: a link Android let load itself draws the version again.
                  onError={({ nativeEvent }) => {
                    if (ownLink(nativeEvent.url)) setDrawn((count) => count + 1);
                  }}
                  setSupportMultipleWindows={false}
                  // iOS's own: Android's renderer refuses props it doesn't have.
                  {...(Platform.OS === 'ios' && {
                    allowsLinkPreview: false,
                    dataDetectorTypes: 'none' as const,
                  })}
                />
              ) : (
                <View style={styles.middle}>
                  <ActivityIndicator accessibilityLabel={words.pages.loading} />
                </View>
              )}
            </View>
          )
        }
      </Loaded>
      {fileSheet.sheet}
      {pictures.view}
    </View>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  top: { paddingHorizontal: space.medium, paddingVertical: space.small, gap: space.small },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: 16,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  current: { backgroundColor: colors.foreground, borderColor: colors.foreground },
  currentLabel: { fontSize: 14, color: colors.background, fontWeight: '600' },
  pillLabel: { fontSize: 14, color: colors.muted },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  reader: { flex: 1, backgroundColor: colors.background },
  page: { padding: space.medium, gap: space.small },
  hint: { fontSize: 15, color: colors.muted },
}));
