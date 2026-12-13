import { useFocusEffect, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import type { searchOperations } from '@wikistow/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { isolated } from '../pages';
import { found, runs, type Found } from '../search';
import { colors, space } from '../theme';
import { filled } from '../words';
import { Button, Problem } from './parts';
import type { PagesTools } from './PagesTab';

type PageIndex = searchOperations.PageIndex;

/** What the index is: being built, built, or failed with why. */
type Indexing =
  | { state: 'building' }
  | { state: 'ready'; index: PageIndex }
  | { state: 'failed'; why: string };

/** A result's text, bold where it matched. */
function MarkedText({ marked, style }: { marked: Found['title']; style: object }) {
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
 * `PageIndex`), as the web searches them. The index is built from what the
 * phone keeps, which is every page (ADR 0009), so it works offline and asks
 * the server nothing; from the server where nothing is kept. Built when the
 * tab is first shown, and again when it is shown after a space's pages
 * changed. A result opens its page in the Pages tab.
 */
export function SearchTab({
  tools,
  navigation,
}: {
  tools: PagesTools;
  navigation: NavigationProp<ParamListBase>;
}) {
  const { library, words } = tools;
  const queries = useQueryClient();
  const [indexing, setIndexing] = useState<Indexing | null>(null);
  const [query, setQuery] = useState('');
  // Whether the pages changed since the index was built: built again when shown.
  const stale = useRef(true);
  const building = useRef<AbortController | null>(null);
  const current = useRef(tools);
  current.current = tools;

  const build = useCallback(() => {
    building.current?.abort();
    const stop = new AbortController();
    building.current = stop;
    stale.current = false;
    setIndexing((now) => (now?.state === 'ready' ? now : { state: 'building' }));
    const { ctx: opened } = current.current;
    // From what's kept where the phone keeps pages, else from the server.
    const from = opened.keptContent ? 'kept' : 'server';
    void library.indexSpaces(opened, { from, signal: stop.signal }).then(
      (index) => {
        if (!stop.signal.aborted) setIndexing({ state: 'ready', index });
      },
      (error: unknown) => {
        if (stop.signal.aborted) return;
        stale.current = true;
        setIndexing({
          state: 'failed',
          why: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }, [library]);
  useEffect(() => () => building.current?.abort(), []);

  // A space's tree loaded again, as the keeper keeps changes: the next showing builds again.
  useEffect(
    () =>
      queries.getQueryCache().subscribe((event) => {
        const [kind] = event.query.queryKey as unknown[];
        if (event.type === 'updated' && event.action.type === 'success' && kind === 'tree') {
          stale.current = true;
        }
      }),
    [queries],
  );
  useFocusEffect(
    useCallback(() => {
      if (stale.current) build();
    }, [build]),
  );

  const results = useMemo(
    () =>
      indexing?.state === 'ready' && query.trim() !== ''
        ? found(indexing.index, query, words.pages)
        : [],
    [indexing, query, words.pages],
  );
  const open = (hit: Found) =>
    navigation.navigate('Pages', {
      screen: 'Page',
      params: { spaceId: hit.spaceId, pageId: hit.pageId, title: hit.title.text, emoji: null },
      initial: false,
    });

  return (
    <View style={styles.screen}>
      <TextInput
        testID="search-field"
        style={styles.field}
        value={query}
        onChangeText={setQuery}
        placeholder={words.search.searchPages}
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        accessibilityLabel={words.search.searchPages}
      />
      {indexing?.state === 'failed' ? (
        <View style={styles.note}>
          <Problem>{filled(words.search.indexFailed, { error: isolated(indexing.why) })}</Problem>
          <Button label={words.search.tryAgain} onPress={build} />
        </View>
      ) : indexing?.state !== 'ready' ? (
        <View style={styles.note}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.hint}>{words.search.finding}</Text>
        </View>
      ) : query.trim() === '' ? (
        <Text style={[styles.hint, styles.note]}>
          {indexing.index.size === 0 ? words.search.nothing : words.search.description}
        </Text>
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
                {hit.draft ? ` · ${words.search.draft}` : ''}
                {hit.unpublished ? ` · ${words.search.unpublished}` : ''}
              </Text>
              {hit.snippet.text !== '' && (
                <MarkedText marked={hit.snippet} style={styles.snippet} />
              )}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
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
  snippet: { fontSize: 14, lineHeight: 20, color: colors.foreground },
  match: { fontWeight: '800', backgroundColor: '#fde68a' },
});
