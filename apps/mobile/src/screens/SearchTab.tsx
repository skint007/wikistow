import type { NavigationProp, ParamListBase } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { isolated } from '../pages';
import { found, looksFor, runs, tagShortcuts, type Found } from '../search';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { Button, Problem } from './parts';
import type { PagesTools } from './PagesTab';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { notOpened, type CallPlace } from '../plugins';
import { PluginSurface, useReplacer } from './PluginSurface';
import { leavePageFromTab } from './plugin-pages';
import { maySwap, replaceShows, usePausedQuery, useReplaceDraw } from './search-replaced';
import { editorOpen } from '../unsaved';
import { onWithdrawn, withdrawnCount } from '../withdrawals';
import { usePhoneIndex } from './page-index';
import { noteActivity } from '../activity';

/** The words around a result's match, worked out as it is drawn. */
function Snippet({ hit }: { hit: Found }) {
  const styles = useStyles();
  const marked = useMemo(() => hit.snippet(), [hit]);
  return marked.text === '' ? null : <MarkedText marked={marked} style={styles.snippet} />;
}

/** A result's text, bold where it matched. */
function MarkedText({ marked, style }: { marked: Found['title']; style: object }) {
  const styles = useStyles();
  return (
    <Text style={style} numberOfLines={3}>
      {runs(marked).map((run, at) => (
        <Text key={at} style={run.match ? styles.match : undefined}>
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

/**
 * The Search tab: the titles, text and properties of every page this
 * person can read, searched on the phone (the client library's
 * `PageIndex`), as the web searches them. Online and confirmed, the index
 * is built from the server, taking again what the last build read;
 * offline, from what the phone keeps (every page, or those opened on it,
 * as Keep for offline chooses; ADR 0009). The
 * drafts waiting on this phone go into it. The session's one index
 * (`PhoneIndex`), built when the tab is first shown, and again after what
 * it holds changed. A result opens its page
 * in the Pages tab, unless an editor is open.
 */
export function SearchTab({
  tools,
  navigation,
  asked,
}: {
  tools: PagesTools;
  navigation: NavigationProp<ParamListBase>;
  /** A search asked for elsewhere, as a tag's (`reader-links.ts`), each by when. */
  asked?: { query: string; asked: number } | undefined;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words } = tools;
  const [query, setQuery] = useState(asked?.query ?? '');
  // Each search asked for, the same again too: the keyboard's search key, a
  // tag's shortcut or link. Its plugins are listed, checked and given again.
  const [submissions, setSubmissions] = useState(0);
  const submit = () => setSubmissions((count) => count + 1);
  // A plugin replacing the results follows the query as it is typed, as the
  // web's does (#1421): given what the field holds once the typing pauses,
  // or at once for a search asked for, so its access is checked once a pause.
  const paused = usePausedQuery(query, submissions);
  // Each one asked for afresh, the same tag again too.
  const askedAt = asked?.asked;
  const askedQuery = asked?.query;
  useEffect(() => {
    if (askedQuery === undefined) return;
    setQuery(askedQuery);
    setSubmissions((count) => count + 1);
  }, [askedQuery, askedAt]);
  // The session's index, built while the tab is shown and kept current (`PhoneIndex`).
  const { indexing, keptRuns } = usePhoneIndex(tools.index);
  // What the server took away isn't found (`PhoneIndex.allowed`), found
  // again at once when something is taken away.
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);
  const hints = tools.library.searchHints;
  // Nothing to look for yet, as with a filter half typed (`tag:`): the hints show.
  const looking = looksFor(query, hints);
  const results = useMemo(() => {
    if (indexing?.state !== 'ready' || !looking) return [];
    return found(indexing.index, query, words.pages, tools.index.allowed(indexing));
    // `withdrawals` and `keptRuns`: found again when something is taken
    // away, or the keeper kept what changed.
  }, [indexing, query, looking, words.pages, withdrawals, keptRuns, tools.index]);
  // The tags of the pages this person can see now, each a shortcut to its search (#1268).
  const tags = useMemo(() => {
    if (indexing?.state !== 'ready' || looking) return [];
    return tagShortcuts(indexing.index, hints, tools.index.allowed(indexing));
  }, [indexing, looking, hints, withdrawals, keptRuns, tools.index]);
  const open = (
    hit: Pick<Found, 'spaceId' | 'pageId' | 'inDraft'> & { title: { text: string } },
  ) => {
    // One editor at a time: one open stays where it is, and is left first.
    if (editorOpen()) {
      navigation.navigate('Pages');
      Alert.alert(words.search.leaveEditor);
      return;
    }
    navigation.navigate('Pages', {
      screen: 'Page',
      params: {
        spaceId: hit.spaceId,
        pageId: hit.pageId,
        title: hit.title.text,
        emoji: null,
        // Found in a draft readers don't see: opened on it, as the web's search does.
        ...(hit.inDraft && { view: 'draft' as const }),
      },
      initial: false,
    });
  };

  // A running plugin that replaces the results (`search.results`, #1270), as
  // its manifest says: Search then holds a document for its view.
  const mayReplace = useReplacer(tools.plugins, 'search.results', submissions);
  // Only for a query found in an index with pages, as the web's search asks.
  const indexReady = indexing?.state === 'ready' && indexing.index.size > 0;
  const surface = mayReplace && tools.plugins !== undefined && indexReady;
  // What it would be given: the query as the typing paused, and the results
  // Search finds for it now, as the web gives them.
  const lookingPaused = looksFor(paused, hints);
  const inputs = useMemo(() => {
    if (!surface || !lookingPaused || indexing?.state !== 'ready') return null;
    const hits =
      paused === query
        ? results
        : found(indexing.index, paused, words.pages, tools.index.allowed(indexing));
    return {
      query: paused,
      results: hits.map((hit) => ({
        spaceId: hit.spaceId,
        pageId: hit.pageId,
        title: hit.indexedTitle,
        draft: hit.inDraft,
      })),
    };
    // `withdrawals` and `keptRuns`: found again as the results are.
  }, [
    surface,
    lookingPaused,
    paused,
    query,
    results,
    indexing,
    words.pages,
    tools.index,
    withdrawals,
    keptRuns,
  ]);
  // Whose view replaces them in its document, as it says.
  const [replacer, setReplacer] = useState<string | null>(null);
  // What it may draw, decided here alone, numbered.
  // Checked again each time the index is built or what was taken away
  // changes, as a page moved where the plugin can't read it.
  const indexBuilt = useRef(0);
  // And at each search asked for, as after a check that failed for a while,
  // and each query the typing paused on, so one typed again is checked
  // afresh rather than taken as the one settled before it.
  const again = useMemo(
    () => (indexBuilt.current += 1),
    [indexing, keptRuns, withdrawals, submissions, paused],
  );
  // What else than the query a draw was checked against: a view drawn for
  // the query before stays while the next is checked only while these
  // didn't change (#1467).
  const checksMade = useRef(0);
  const checks = useMemo(() => (checksMade.current += 1), [indexing, keptRuns, withdrawals]);
  // Which number's drawing its document says is in view, if any; the one it
  // says is drawn and ready, hidden; and the one the app let take the place
  // of the one in view (#1467).
  const [shown, setShown] = useState<number | null>(null);
  const [ready, setReady] = useState<number | null>(null);
  const [swapped, setSwapped] = useState<number | null>(null);
  const { draw, settled, epoch, checkedIn } = useReplaceDraw(
    tools.plugins,
    inputs,
    replacer,
    again,
    checks,
    shown,
  );
  // Whether every result a view drew may still be shown now, as what the
  // keeper took away during a pass: one no longer covers it at once.
  const mayShow = (shown: readonly { spaceId: string; pageId: string }[]) => {
    if (indexing?.state !== 'ready') return false;
    const allowed = tools.index.allowed(indexing);
    return shown.every(({ spaceId, pageId }) => {
      const entry = indexing.index.page(spaceId as SpaceId, pageId as PageId);
      return entry !== undefined && allowed(entry);
    });
  };
  const seen = { draw, settled, epoch, checkedIn, mayShow };
  // Its view shows only once it drew something for a draw checked now, or
  // for the query before while only the query changed (#1467).
  const replaced = inputs !== null && replaceShows(shown, swapped, seen);
  // A drawing ready in its document takes the place of the one in view only
  // once checked here: the draw settled now, every result allowed.
  const swapNow = ready !== null && ready !== swapped && maySwap(ready, seen);
  useEffect(() => {
    if (swapNow) setSwapped(ready);
  }, [swapNow, ready]);
  // Given again at each search asked for, with the plugins as listed then:
  // a listing renewed since, as one plugin's version taken out, reaches it.
  const replacePayload = useMemo(
    () => ({ region: 'search.results', draw, asked: submissions, swap: swapped }),
    [draw, submissions, swapped],
  );
  // What its calls are answered with: no page is shown here; a page it opens
  // opens as a result does, in the Pages tab, only while Search is in front.
  const openRef = useRef(open);
  openRef.current = open;
  const replacePlace = useMemo<CallPlace>(
    () => ({
      page: null,
      read: () => Promise.reject(new Error('No page is shown here')),
      open: (page) =>
        navigation.isFocused() &&
        openRef.current({
          spaceId: page.spaceId as SpaceId,
          pageId: page.pageId as PageId,
          title: { text: '' },
          inDraft: page.version === 'draft',
        }),
      // A page it moved to the trash leaves the Pages tab's stack.
      left: (page) => leavePageFromTab(navigation, page.pageId),
      // One of its own pages, on a tap in its view (#1401), in the Pages tab,
      // as a result opens. Never for its start, which would leave Search as
      // it opens: that waits for another page, and isn't used up here.
      openView: (view, why) => {
        if (!why.activated) {
          if (why.starting) return false;
          throw notOpened();
        }
        if (!navigation.isFocused()) return false;
        // One editor at a time: one open stays where it is, as for a result.
        if (editorOpen()) {
          navigation.navigate('Pages');
          Alert.alert(words.search.leaveEditor);
          return true;
        }
        navigation.navigate('Pages', { screen: 'PluginView', params: view, initial: false });
        return true;
      },
    }),
    [navigation, words],
  );

  return (
    <View style={styles.screen}>
      <TextInput
        testID="search-field"
        style={styles.field}
        value={query}
        onChangeText={(text) => {
          noteActivity();
          setQuery(text);
        }}
        onSubmitEditing={submit}
        placeholder={words.search.searchPages}
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        accessibilityLabel={words.search.searchPages}
      />
      <View style={styles.fill}>
        {surface && tools.plugins && (
          // A plugin replaces the results (`search.results`, #1270): its view,
          // under Search's own, which shows until it drew something for
          // what may be drawn now.
          <View
            style={StyleSheet.absoluteFill}
            // Covered, as Search's own shows: not reached by touch nor a screen reader.
            pointerEvents={replaced ? 'auto' : 'none'}
            importantForAccessibility={replaced ? 'auto' : 'no-hide-descendants'}
            accessibilityElementsHidden={!replaced}
          >
            <PluginSurface
              plugins={tools.plugins}
              entry="wikistowPluginReplace"
              payload={replacePayload}
              place={replacePlace}
              heard={(message) => {
                if (message['type'] === 'replacer') {
                  const pluginId = message['pluginId'];
                  setReplacer(typeof pluginId === 'string' ? pluginId : null);
                } else if (message['type'] === 'replaceShown') {
                  const { gen } = message;
                  setShown(typeof gen === 'number' ? gen : null);
                } else if (message['type'] === 'replaceReady') {
                  const { gen } = message;
                  if (typeof gen === 'number') setReady(gen);
                }
              }}
              failed={() => {
                setShown(null);
                setReady(null);
                setSwapped(null);
              }}
              reset={() => {
                setReplacer(null);
                setShown(null);
                setReady(null);
                setSwapped(null);
              }}
              padded
              testID="search-replaced"
            />
          </View>
        )}
        {!replaced && (
          <View style={[styles.fill, surface && styles.over]}>
            {indexing?.state === 'failed' ? (
              <View style={styles.note}>
                <Problem>
                  {filled(words.search.indexFailed, { error: isolated(indexing.why) })}
                </Problem>
                <Button label={words.search.tryAgain} onPress={tools.index.build} />
              </View>
            ) : indexing?.state !== 'ready' ? (
              <View style={styles.note}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.hint}>{words.search.finding}</Text>
              </View>
            ) : !looking ? (
              indexing.index.size === 0 ? (
                <Text style={[styles.hint, styles.note]}>{words.search.nothing}</Text>
              ) : (
                <ScrollView
                  testID="search-hints"
                  contentContainerStyle={styles.note}
                  keyboardShouldPersistTaps="handled"
                >
                  <Text style={styles.hint}>{words.search.description}</Text>
                  {/* How to filter, as the web's search says before a query. */}
                  <Text style={styles.hint}>{words.searchHints.filters}</Text>
                  {tags.length > 0 && (
                    <View style={styles.tags}>
                      <Text style={styles.tagsTitle} accessibilityRole="header">
                        {words.searchHints.tags}
                      </Text>
                      <View style={styles.tagRow}>
                        {tags.map(({ tag, query: search }) => (
                          <Pressable
                            key={search}
                            testID={`search-tag-${tag}`}
                            accessibilityRole="button"
                            accessibilityLabel={filled(words.searchHints.searchTag, {
                              query: isolated(search),
                            })}
                            onPress={() => {
                              noteActivity();
                              setQuery(search);
                              submit();
                            }}
                            style={({ pressed }) => [styles.tag, pressed && styles.pressed]}
                          >
                            <Text style={styles.tagText} numberOfLines={1}>
                              {tag}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  )}
                </ScrollView>
              )
            ) : (
              <FlatList
                testID="search-results"
                data={results}
                keyExtractor={(hit) => `${hit.spaceId}/${hit.pageId}`}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.list}
                ListEmptyComponent={<Text style={styles.hint}>{words.search.noMatch}</Text>}
                renderItem={({ item: hit }) => (
                  <Pressable
                    testID={`found-${hit.pageId}`}
                    accessibilityRole="button"
                    onPress={() => open(hit)}
                    style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
                  >
                    <MarkedText marked={hit.title} style={styles.title} />
                    <Text style={styles.place} numberOfLines={1}>
                      {hit.place}
                    </Text>
                    {(hit.draft || hit.unpublished) && (
                      <Text style={styles.status}>
                        {hit.draft ? words.search.draft : words.search.unpublished}
                      </Text>
                    )}
                    <Snippet hit={hit} />
                  </Pressable>
                )}
              />
            )}
          </View>
        )}
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  fill: { flex: 1 },
  // Over a plugin's view, which shows through only once it holds something.
  over: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.background,
  },
  field: {
    margin: space.medium,
    paddingHorizontal: space.medium,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    fontSize: 16,
    color: colors.foreground,
  },
  note: { padding: space.edge, gap: space.medium, alignItems: 'center' },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted, textAlign: 'center' },
  list: { paddingHorizontal: space.medium, paddingBottom: space.large, gap: space.small },
  hit: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: 4,
  },
  pressed: { backgroundColor: colors.background },
  title: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  place: { fontSize: 13, color: colors.muted },
  status: { fontSize: 12, fontWeight: '600', color: colors.muted },
  snippet: { fontSize: 14, lineHeight: 20, color: colors.foreground },
  tags: { alignSelf: 'stretch', gap: space.small },
  tagsTitle: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  tag: {
    maxWidth: '100%',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  tagText: { fontSize: 14, fontWeight: '600', color: colors.foreground },
  match: { fontWeight: '800', backgroundColor: colors.highlight },
}));
