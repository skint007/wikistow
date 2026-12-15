import { useFocusEffect, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import type { searchOperations } from '@wikistow/client';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { live, type PagesTools } from './PagesTab';
import { ApiError } from '@wikistow/client/api';
import { accessOfPage, tick } from '../access';
import { noWord } from '../connection';
import { editorOpen } from '../unsaved';
import { onWithdrawn, takenAway, withdrawnCount } from '../withdrawals';
import type { PageId, SpaceId } from '@wikistow/contracts';

/** How long after the first of a run of changes the shown index is built again. */
const REBUILD_MS = 1_000;

type PageIndex = searchOperations.PageIndex;

/** What the index is: being built, built, or failed with why. */
type Indexing =
  | { state: 'building' }
  | {
      state: 'ready';
      index: PageIndex;
      builtAt: number;
      /** When its build began, by the clock, and the spaces kept then: what's kept after holds against it. */
      startedAt: number;
      keptThen: ReadonlySet<string>;
    }
  | { state: 'failed'; why: string };

/** The words around a result's match, worked out as it is drawn. */
function Snippet({ hit }: { hit: Found }) {
  const marked = useMemo(() => hit.snippet(), [hit]);
  return marked.text === '' ? null : <MarkedText marked={marked} style={styles.snippet} />;
}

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
 * `PageIndex`), as the web searches them. Online and confirmed, the index
 * is built from the server, taking again what the last build read;
 * offline, from what the phone keeps (every page, or those opened on it,
 * as Keep for offline chooses; ADR 0009). The
 * drafts waiting on this phone go into it. Built when the tab is first
 * shown, and again after what it holds changed. A result opens its page
 * in the Pages tab, unless an editor is open.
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

  // The index last built, whose pages the next build takes again (`keptPages`).
  const last = useRef<PageIndex | null>(null);
  // A build running, and whether something changed while it ran: it
  // finishes, and one more follows, so a run of changes elsewhere never
  // keeps the index from being built.
  const running = useRef(false);
  const again = useRef(false);
  const build = useCallback(() => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    const stop = new AbortController();
    building.current = stop;
    stale.current = false;
    // What the server takes away from now on holds against this index (`allowed`),
    // and what's kept after: a listing newer than the build, or a space gone since.
    const builtAt = tick();
    const startedAt = Date.now();
    const keptThen = new Set<string>(current.current.ctx.keptContent?.spaceIds() ?? []);
    for (const id of keptThen) seen.current.add(id);
    setIndexing((now) => (now?.state === 'ready' ? now : { state: 'building' }));
    const tools = current.current;
    const { ctx: opened } = tools;
    // Online and confirmed, from the server, as the web builds it, taking
    // again what the last build read; otherwise from what the phone keeps,
    // which is every page (ADR 0009), and asks the server nothing.
    const from = live(tools) || !opened.keptContent ? 'server' : 'kept';
    const kept = from === 'server' && last.current ? library.keptPages(last.current) : null;
    void (async () => {
      const built = await library
        .indexSpaces(opened, { from, kept, signal: stop.signal })
        .catch((error: unknown) => {
          // No answer, though it seemed online: from what's kept, as the web falls back.
          if (from !== 'server' || !opened.keptContent || !noWord(error)) throw error;
          return library.indexSpaces(opened, { from: 'kept', signal: stop.signal });
        });
      // The drafts waiting on this phone, at the version they're based on,
      // as the page shows them (ADR 0009, decision 7), as the web's index takes them.
      const drafts = (await opened.keptContent?.queue.drafts().catch(() => null)) ?? [];
      const saved = drafts.filter(
        (draft) => built.page(draft.spaceId, draft.pageId)?.revisionId === draft.basedOn,
      );
      return saved.length === 0
        ? built
        : library.updateIndex(opened, built, { spaces: [], saved }, { signal: stop.signal });
    })()
      .then(
        (index) => {
          if (stop.signal.aborted) return;
          last.current = index;
          setIndexing({ state: 'ready', index, builtAt, startedAt, keptThen });
        },
        (error: unknown) => {
          if (stop.signal.aborted) return;
          stale.current = true;
          // The server ended the session: signed out, as anywhere in the app.
          if (error instanceof ApiError && error.code === 'unauthenticated') {
            current.current.signedOut();
            return;
          }
          setIndexing({
            state: 'failed',
            why: error instanceof Error ? error.message : String(error),
          });
        },
      )
      .finally(() => {
        running.current = false;
        if (stop.signal.aborted || !again.current) return;
        again.current = false;
        // Built again now if shown, or when next shown.
        stale.current = true;
        if (shownNow.current) buildAgain.current();
      });
  }, [library]);
  const buildAgain = useRef(build);
  buildAgain.current = build;
  useEffect(() => () => building.current?.abort(), []);

  // What changed since it was built: the pages kept (the keeper's runs), a
  // space's tree loaded again, the changes waiting on this phone, or what
  // the server took away. Built again at once while shown, a moment after
  // the first of a run of changes; otherwise when next shown.
  const shownNow = useRef(false);
  // Each keeper pass: results are held against the trees it kept at once.
  const [keptRuns, setKeptRuns] = useState(0);
  // Every space kept in this session, as each pass and build saw: one gone
  // since finds nothing, from whatever index is shown.
  const seen = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changed = useCallback(() => {
    stale.current = true;
    // The first of a run of changes sets when: later ones don't put it off.
    if (!shownNow.current || timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      build();
    }, REBUILD_MS);
  }, [build]);
  useEffect(() => {
    const stops = [
      queries.getQueryCache().subscribe((event) => {
        const [kind] = event.query.queryKey as unknown[];
        if (event.type === 'updated' && event.action.type === 'success' && kind === 'tree') {
          changed();
        }
      }),
      current.current.onKept?.(() => {
        // Spaces kept since the build began, which a later removal holds against.
        for (const id of current.current.ctx.keptContent?.spaceIds() ?? []) seen.current.add(id);
        setKeptRuns((count) => count + 1);
        changed();
      }) ?? (() => {}),
      current.current.ctx.keptContent?.queue.subscribe(changed) ?? (() => {}),
      onWithdrawn(changed),
      // Online again, or not: built from the server, or from what's kept.
      current.current.connection.subscribe(changed),
    ];
    return () => {
      for (const stop of stops) stop();
      clearTimeout(timer.current);
    };
  }, [queries, changed]);
  useFocusEffect(
    useCallback(() => {
      shownNow.current = true;
      if (stale.current) build();
      return () => {
        shownNow.current = false;
        // Hidden: built when next shown, as it is still stale.
        clearTimeout(timer.current);
        timer.current = undefined;
      };
    }, [build]),
  );

  // What the server took away isn't found: a page refused, or one this
  // person reads now, but at its publication only. As the server answered
  // (`accessOfPage`), and whatever it took away since the index was built
  // (`takenAway`), which holds after what's kept forgets the answer. Found
  // again at once when something is taken away.
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);
  const results = useMemo(() => {
    if (indexing?.state !== 'ready' || query.trim() === '') return [];
    const { ctx } = current.current;
    // The trees as kept now, which the keeper keeps current, where they were
    // listed after the index was built: a page they no longer list, or list
    // at other versions, isn't found from it. A space kept then and gone now
    // finds nothing; one not kept yet, as at first unlock, or listed before
    // the build, leaves the index as built.
    type Indexed = {
      spaceId: SpaceId;
      pageId: PageId;
      revisionId: string;
      draft: boolean;
      unpublished: boolean;
    };
    const trees = new Map<
      string,
      Map<string, { draftHead: string | null; publishedHead: string | null }> | 'gone' | null
    >();
    const newer = (spaceId: string) => {
      if (trees.has(spaceId)) return trees.get(spaceId) ?? null;
      const space = ctx.keptContent?.space(spaceId as SpaceId);
      const found = !space
        ? indexing.keptThen.has(spaceId) || seen.current.has(spaceId)
          ? ('gone' as const)
          : null
        : Date.parse(space.listedAt) > indexing.startedAt
          ? new Map(space.tree.pages.map((page) => [page.id, page]))
          : null;
      trees.set(spaceId, found);
      return found;
    };
    const inTree = (doc: Indexed) => {
      const tree = newer(doc.spaceId);
      if (tree === null) return true;
      if (tree === 'gone') return false;
      const page = tree.get(doc.pageId);
      if (!page) return false;
      if (doc.unpublished) return page.draftHead === null && page.publishedHead === null;
      // A draft at the draft the tree lists now; a change waiting keeps its base, which is that.
      if (doc.draft) return doc.revisionId === page.draftHead;
      return doc.revisionId === page.publishedHead || doc.revisionId === page.draftHead;
    };
    const allowed = (doc: Indexed) => {
      if (!inTree(doc)) return false;
      const away = takenAway(ctx, doc.pageId);
      if (away && away.at >= indexing.builtAt && (away.refused || doc.draft)) return false;
      const held = accessOfPage(ctx, doc.pageId);
      if (!held) return true;
      if (held.refused) return false;
      return !doc.draft && doc.revisionId === held.publishedHead;
    };
    return found(indexing.index, query, words.pages, allowed);
    // `withdrawals` and `keptRuns`: found again when something is taken
    // away, or the keeper kept what changed.
  }, [indexing, query, words.pages, withdrawals, keptRuns]);
  const open = (hit: Found) => {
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
  status: { fontSize: 12, fontWeight: '600', color: colors.muted },
  snippet: { fontSize: 14, lineHeight: 20, color: colors.foreground },
  match: { fontWeight: '800', backgroundColor: '#fde68a' },
});
