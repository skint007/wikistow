import { Ionicons } from '@expo/vector-icons';
import {
  useNavigationState,
  type NavigationProp,
  type ParamListBase,
} from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { isolated, shown as shownText } from '../pages';
import {
  found,
  looksFor,
  oneLine,
  runs,
  tagChips,
  tagShortcuts,
  type Allowed,
  type Found,
} from '../search';
import { openSpace, spaceName } from '../search-scope';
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
import { useMeaningResults } from './meaning-results';
import { ListedSections, type ListedRow } from './ListedSections';
import { foundList, SearchShell } from './search-shell';
import { noteActivity } from '../activity';

/**
 * The words around a result's match, worked out as it is drawn, on one
 * line: only for a match in the text, not the title (#1503).
 */
function Snippet({ hit }: { hit: Found }) {
  const styles = useStyles();
  const marked = useMemo(() => oneLine(hit.snippet()), [hit]);
  return marked.highlights.length === 0 ? null : (
    <MarkedText marked={marked} style={styles.snippet} lines={1} />
  );
}

/** A result's text, bold where it matched. */
function MarkedText({
  marked,
  style,
  lines,
}: {
  marked: Found['title'];
  style: object;
  lines: number;
}) {
  const styles = useStyles();
  return (
    <Text style={style} numberOfLines={lines}>
      {runs(marked).map((run, at) => (
        <Text key={at} style={run.match ? styles.match : undefined}>
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

/** A chip under the search field: a scope, or a tag's filter, on or off. */
function Chip({
  label,
  on,
  icon,
  onPress,
  testID,
  accessibilityLabel,
  role,
}: {
  label: string;
  on: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  testID: string;
  accessibilityLabel?: string;
  role: 'radio' | 'checkbox';
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      accessibilityState={{ checked: on }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && styles.chipPressed]}
    >
      {icon && (
        <Ionicons name={icon} size={14} color={on ? colors.tokens['primary-ink'] : colors.muted} />
      )}
      <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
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
 *
 * The field sits at the top on Android (#1503), and is the system's own at
 * the bottom on iOS (#1518, `SearchShell`). At the top, chips: the scope, all
 * spaces or only the space open in the Pages tab, then while it looks for
 * something, the tags of what it found, each toggling its `tag:` filter in
 * the field. Results are flat rows: the title, where the page is, and a
 * line of its text where that is what matched.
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
  // Only the space open in the Pages tab, while one is, or every space.
  const [inSpace, setInSpace] = useState(false);
  const shownSpace = useNavigationState((state) => openSpace(state));
  const scope = inSpace ? shownSpace : null;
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
  // What this person can see now, in the scope chosen.
  const inScope = (allowed: Allowed): Allowed =>
    scope === null ? allowed : (page) => page.spaceId === scope && allowed(page);
  const results = useMemo(() => {
    if (indexing?.state !== 'ready' || !looking) return [];
    return found(indexing.index, query, words.pages, inScope(tools.index.allowed(indexing)));
    // `withdrawals` and `keptRuns`: found again when something is taken
    // away, or the keeper kept what changed.
  }, [indexing, query, looking, words.pages, withdrawals, keptRuns, tools.index, scope]);
  // Pages close in meaning, below those with its words, where search by
  // meaning runs here (#1269), of what this person can see now, in the
  // scope: a check made afresh for each scan, as for each word search.
  const allowedNow = useCallback(
    (): Allowed =>
      indexing?.state === 'ready' ? inScope(tools.index.allowed(indexing)) : () => false,
    // `withdrawals` and `keptRuns`: scanned again when something is taken away, or kept.
    [indexing, withdrawals, keptRuns, tools.index, scope],
  );
  const listed = useMemo(() => results.map((hit) => `${hit.spaceId}/${hit.pageId}`), [results]);
  const byMeaning = useMeaningResults(
    tools.meaning,
    indexing?.state === 'ready' ? indexing.index : null,
    looking ? query : '',
    listed,
    allowedNow,
    words,
  );
  // The tags of the pages this person can see now, each a shortcut to its search (#1268).
  const tags = useMemo(() => {
    if (indexing?.state !== 'ready' || looking) return [];
    return tagShortcuts(indexing.index, hints, inScope(tools.index.allowed(indexing)));
  }, [indexing, looking, hints, withdrawals, keptRuns, tools.index, scope]);
  // While it looks for something, the tags it filters by and those of what it found (#1503).
  const chips = useMemo(
    () =>
      indexing?.state === 'ready' && looking ? tagChips(indexing.index, results, query, hints) : [],
    [indexing, looking, results, query, hints],
  );
  // The name of the space open in the Pages tab, as a result's place starts with it.
  const scopeName = useMemo(() => {
    if (shownSpace === null || indexing?.state !== 'ready') return null;
    const name = spaceName(indexing.index.pages(), shownSpace);
    return name === null ? null : shownText(name);
  }, [shownSpace, indexing, keptRuns]);
  // A chip changes the search as typing it would, and asks for it at once.
  const searchFor = (text: string) => {
    noteActivity();
    setQuery(text);
    submit();
  };
  const chooseScope = (only: boolean) => {
    if (only === inSpace) return;
    noteActivity();
    setInSpace(only);
    submit();
  };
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

  /** A favourite, or a page opened lately (#1733): a page as a result opens, a folder on its own screen. */
  const openListed = ({ row, spaceId }: ListedRow) => {
    if (row.kind === 'page') {
      open({ spaceId, pageId: row.id, inDraft: false, title: { text: row.name } });
      return;
    }
    if (editorOpen()) {
      navigation.navigate('Pages');
      Alert.alert(words.search.leaveEditor);
      return;
    }
    navigation.navigate('Pages', {
      screen: 'Tree',
      params: { spaceId, folderId: row.id, title: row.name },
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
        : found(indexing.index, paused, words.pages, inScope(tools.index.allowed(indexing)));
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
    scope,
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
  // The scope too: what a view drew for another scope isn't shown meanwhile.
  const checks = useMemo(() => (checksMade.current += 1), [indexing, keptRuns, withdrawals, scope]);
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
      return entry !== undefined && inScope(allowed)(entry);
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

  const indexed = indexing?.state === 'ready' && indexing.index.size > 0;
  // While the index is being built, or why it couldn't be.
  const notReady = (
    <View style={styles.note}>
      {indexing?.state === 'failed' ? (
        <>
          <Problem>{filled(words.search.indexFailed, { error: isolated(indexing.why) })}</Problem>
          <Button label={words.search.tryAgain} onPress={tools.index.build} />
        </>
      ) : (
        <>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.hint}>{words.search.finding}</Text>
        </>
      )}
    </View>
  );
  return (
    // The field is the system's on iOS, in the tab bar's place, and at the top
    // on Android. A plugin's view in the results' place ends above the bar.
    <SearchShell
      title={words.search.title}
      field={{
        value: query,
        onChange: (text) => {
          noteActivity();
          setQuery(text);
        },
        onSubmit: submit,
        placeholder: words.search.searchPages,
      }}
      aboveBar={surface}
    >
      {indexed && (
        <ScrollView
          testID="search-chips"
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={styles.chips}
          contentContainerStyle={styles.chipRow}
          accessibilityLabel={words.searchChips.filters}
        >
          <Chip
            testID="search-scope-all"
            role="radio"
            icon="albums-outline"
            label={words.searchChips.allSpaces}
            on={scope === null}
            onPress={() => chooseScope(false)}
          />
          {shownSpace !== null && (
            <Chip
              testID="search-scope-space"
              role="radio"
              icon="folder-outline"
              label={scopeName ?? words.searchChips.thisSpace}
              accessibilityLabel={filled(words.searchChips.onlyIn, {
                space: isolated(scopeName ?? words.searchChips.thisSpace),
              })}
              on={scope !== null}
              onPress={() => chooseScope(true)}
            />
          )}
          {chips.map(({ tag, on }) => (
            <Chip
              key={tag}
              testID={`search-chip-${tag}`}
              role="checkbox"
              label={`tag: ${tag}`}
              accessibilityLabel={filled(words.searchChips.filterTag, { tag: isolated(tag) })}
              on={on}
              onPress={() => searchFor(hints.toggleSearchFilter(query, 'tag', tag))}
            />
          ))}
        </ScrollView>
      )}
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
            {!looking ? (
              // It scrolls, so a long error's Try again is in reach above the keyboard.
              <ScrollView
                {...foundList}
                testID="search-hints"
                contentContainerStyle={styles.hints}
                keyboardShouldPersistTaps="handled"
              >
                {/* Before anything is typed: favourites, then the pages opened
                    lately (#1733), which need no index. */}
                {query.trim() === '' && (
                  <View style={styles.listed}>
                    <ListedSections tools={tools} open={openListed} foldable={false} />
                  </View>
                )}
                {indexing?.state !== 'ready' ? (
                  notReady
                ) : indexing.index.size === 0 ? (
                  <Text style={[styles.hint, styles.note]}>{words.search.nothing}</Text>
                ) : (
                  <>
                    <Text style={styles.hintText}>{words.search.description}</Text>
                    {/* How to filter, as the web's search says before a query. */}
                    <Text style={styles.hintText}>{words.searchHints.filters}</Text>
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
                              onPress={() => searchFor(search)}
                              style={({ pressed }) => [styles.chip, pressed && styles.chipPressed]}
                            >
                              <Ionicons name="pricetag-outline" size={14} color={colors.muted} />
                              <Text style={styles.chipText} numberOfLines={1}>
                                {tag}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      </View>
                    )}
                  </>
                )}
              </ScrollView>
            ) : indexing?.state !== 'ready' ? (
              <ScrollView {...foundList} keyboardShouldPersistTaps="handled">
                {notReady}
              </ScrollView>
            ) : (
              <FlatList
                {...foundList}
                testID="search-results"
                data={results}
                keyExtractor={(hit) => `${hit.spaceId}/${hit.pageId}`}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.list}
                ItemSeparatorComponent={Separator}
                ListEmptyComponent={
                  byMeaning.hits.length > 0 ? undefined : (
                    <Text style={[styles.hint, styles.note]}>{words.search.noMatch}</Text>
                  )
                }
                renderItem={({ item: hit }) => <Result hit={hit} open={open} words={words} />}
                ListFooterComponent={
                  byMeaning.hits.length > 0 || byMeaning.progress ? (
                    <MeaningSection found={byMeaning} open={open} words={words} />
                  ) : undefined
                }
              />
            )}
          </View>
        )}
      </View>
      {/* Below a plugin's view, in a list of its own, as the web keeps it (ADR 0016). */}
      {replaced && (byMeaning.hits.length > 0 || byMeaning.progress) && (
        <ScrollView
          style={styles.meaningApart}
          keyboardShouldPersistTaps="handled"
          testID="search-by-meaning-apart"
        >
          <MeaningSection found={byMeaning} open={open} words={words} />
        </ScrollView>
      )}
    </SearchShell>
  );
}

/** **By meaning**: the pages close in meaning, and how far indexing has got while pages are left. */
function MeaningSection({
  found,
  open,
  words,
}: {
  found: { hits: Found[]; progress: string | null };
  open: (hit: Found) => void;
  words: PagesTools['words'];
}) {
  const styles = useStyles();
  return (
    <View testID="search-by-meaning" style={styles.meaning}>
      {found.hits.length > 0 && (
        <Text style={styles.meaningTitle} accessibilityRole="header">
          {words.meaning.byMeaning}
        </Text>
      )}
      {found.hits.map((hit, at) => (
        <View key={`${hit.spaceId}/${hit.pageId}`}>
          {at > 0 && <Separator />}
          <Result hit={hit} open={open} words={words} byMeaning />
        </View>
      ))}
      {found.progress && <Text style={styles.meaningProgress}>{found.progress}</Text>}
    </View>
  );
}

/**
 * One result: its title, bold where it matched, where it is, and a line of
 * its text where that is what matched; for a page found by meaning, the
 * start of the passage that matched (#1269).
 */
function Result({
  hit,
  open,
  words,
  byMeaning = false,
}: {
  hit: Found;
  open: (hit: Found) => void;
  words: PagesTools['words'];
  byMeaning?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      testID={`${byMeaning ? 'meaning' : 'found'}-${hit.pageId}`}
      accessibilityRole="button"
      onPress={() => open(hit)}
      style={({ pressed }) => [styles.hit, pressed && styles.hitPressed]}
    >
      <Ionicons
        name="document-text-outline"
        size={20}
        color={colors.muted}
        style={styles.hitIcon}
      />
      <View style={styles.hitText}>
        <View style={styles.titleLine}>
          <MarkedText marked={hit.title} style={styles.title} lines={1} />
          {(hit.draft || hit.unpublished) && (
            <Text style={styles.status}>
              {hit.draft ? words.search.draft : words.search.unpublished}
            </Text>
          )}
        </View>
        {hit.place !== '' && (
          <Text style={styles.place} numberOfLines={1}>
            {hit.place}
          </Text>
        )}
        {/* The text's words only for a match there, not in the title. */}
        {byMeaning ? (
          <Text style={styles.snippet} numberOfLines={1}>
            {hit.snippet().text}
          </Text>
        ) : (
          hit.title.highlights.length === 0 && <Snippet hit={hit} />
        )}
      </View>
    </Pressable>
  );
}

/** The line between two results, from under their titles. */
function Separator() {
  const styles = useStyles();
  return <View style={styles.separator} />;
}

const useStyles = themed((colors) => ({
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
  chips: { flexGrow: 0 },
  chipRow: {
    paddingHorizontal: space.medium,
    paddingVertical: space.small + 2,
    gap: space.small,
    alignItems: 'center',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: 240,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.tokens['primary-soft'] },
  chipPressed: { opacity: 0.7 },
  chipText: { flexShrink: 1, fontSize: 14, fontWeight: '600', color: colors.foreground },
  chipTextOn: { color: colors.tokens['primary-ink'] },
  note: { padding: space.edge, gap: space.medium, alignItems: 'center' },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted, textAlign: 'center' },
  hints: { padding: space.medium, gap: space.medium },
  // Its rows reach the edges as the results' do; with neither list it takes no room.
  listed: { marginHorizontal: -space.small, marginBottom: -space.small },
  hintText: { fontSize: 15, lineHeight: 21, color: colors.muted },
  list: { paddingBottom: space.large },
  hit: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingHorizontal: space.medium,
    paddingVertical: 10,
  },
  hitPressed: { backgroundColor: colors.tokens['primary-soft'] },
  hitIcon: { marginTop: 1 },
  hitText: { flex: 1, minWidth: 0, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: space.medium + 20 + 12,
    backgroundColor: colors.border,
  },
  title: { flexShrink: 1, fontSize: 16, fontWeight: '700', color: colors.foreground },
  place: { fontSize: 13, color: colors.muted },
  // A pill, as the web's draft label.
  status: {
    overflow: 'hidden',
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 999,
    fontSize: 12,
    fontWeight: '700',
    color: colors.onDraft,
    backgroundColor: colors.draft,
  },
  snippet: { fontSize: 14, lineHeight: 20, color: colors.tokens['subtle-foreground'] },
  // **By meaning**, below the word matches, as the web's search lists it (#1269).
  meaning: { paddingTop: space.small },
  meaningApart: {
    flexGrow: 0,
    maxHeight: '45%',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  meaningTitle: {
    paddingHorizontal: space.medium,
    paddingTop: space.medium,
    paddingBottom: space.small,
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
  },
  meaningProgress: {
    paddingHorizontal: space.medium,
    paddingTop: space.small,
    fontSize: 13,
    color: colors.muted,
  },
  tags: { gap: space.small },
  tagsTitle: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  match: { fontWeight: '800', backgroundColor: colors.highlight },
}));
