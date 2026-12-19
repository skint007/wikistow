import type { NavigationProp, ParamListBase } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  ScrollView,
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
import type { CallPlace } from '../plugins';

/** A result as a replacing plugin is given it, as the web gives it. */
type SearchResult = { spaceId: string; pageId: string; title: string; draft: boolean };
import { PluginSurface, useReplacer } from './PluginSurface';
import { leavePageFromTab } from './plugin-pages';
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
  // Each one asked for afresh, the same tag again too.
  const askedAt = asked?.asked;
  const askedQuery = asked?.query;
  useEffect(() => {
    if (askedQuery === undefined) return;
    setQuery(askedQuery);
    setSubmitted(null);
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

  const list = (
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
  );
  // The query the person searched for (the keyboard's search key), which a
  // replacing plugin draws, each in a document of its own, with the results
  // as they were then (converge rule: a plugin's view redrawn in one document
  // as the query or results changed raced between them). While they type,
  // the app's own list shows; any change to the field ends the submission.
  const submissions = useRef(0);
  const [submitted, setSubmitted] = useState<{
    query: string;
    count: number;
    inputs: { query: string; results: SearchResult[] } | null;
  } | null>(null);
  // Only for a query found in an index with pages, as the web's search asks.
  const indexReady = indexing?.state === 'ready' && indexing.index.size > 0;
  // Its results, taken once the index is there for it, and kept.
  useEffect(() => {
    if (!submitted || submitted.inputs || !indexReady || submitted.query !== query) return;
    setSubmitted({
      ...submitted,
      inputs: {
        query,
        results: results.map((hit) => ({
          spaceId: hit.spaceId,
          pageId: hit.pageId,
          title: hit.indexedTitle,
          draft: hit.inDraft,
        })),
      },
    });
  }, [submitted, indexReady, query, results]);
  // A running plugin that replaces the results (`search.results`, #1270),
  // looked for again at each submission, so a listing that failed is tried again.
  const replacing = useReplacer(tools.plugins, 'search.results', submitted?.count);
  const replacer = replacing && tools.plugins ? { plugins: tools.plugins } : null;
  const replacePayload = useMemo(
    () =>
      submitted?.inputs
        ? { region: 'search.results', gen: submitted.count, inputs: submitted.inputs }
        : null,
    [submitted],
  );
  // The submission its view says it shows for.
  const [shownFor, setShownFor] = useState<number | null>(null);
  const replaced = replacePayload !== null && shownFor === replacePayload.gen;
  const showReplacer = replacer !== null && replacePayload !== null;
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
    }),
    [navigation],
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
          // Changed: what was searched for no longer stands.
          setSubmitted(null);
        }}
        placeholder={words.search.searchPages}
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        onSubmitEditing={() =>
          setSubmitted({ query, count: (submissions.current += 1), inputs: null })
        }
        accessibilityLabel={words.search.searchPages}
      />
      {indexing?.state === 'failed' ? (
        <View style={styles.note}>
          <Problem>{filled(words.search.indexFailed, { error: isolated(indexing.why) })}</Problem>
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
      ) : replacer && showReplacer && replacePayload ? (
        // A plugin replaces the results (`search.results`, #1270): its view,
        // once it says it shows, over the app's own list, which shows while
        // it doesn't, as where it can't read every result.
        <View style={styles.fill}>
          <PluginSurface
            key={replacePayload.gen}
            plugins={replacer.plugins}
            entry="wikistowPluginReplace"
            payload={replacePayload}
            place={replacePlace}
            heard={(message) => {
              const gen = message['gen'];
              if (typeof gen !== 'number') return;
              if (message['type'] === 'replaceShown') setShownFor(gen);
              else if (message['type'] === 'replaceDeclined')
                setShownFor((now) => (now === gen ? null : now));
            }}
            failed={() => setShownFor(null)}
            reset={() => setShownFor(null)}
            padded
            testID="search-replaced"
          />
          {!replaced && <View style={styles.over}>{list}</View>}
        </View>
      ) : (
        list
      )}
    </View>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  fill: { flex: 1 },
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
