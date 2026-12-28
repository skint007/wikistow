import { Ionicons } from '@expo/vector-icons';
import { useHeaderHeight } from '@react-navigation/elements';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  madeRoutes,
  nameOf,
  suggestedTitle,
  takenSince,
  templatesOf,
  type Made,
  type Template,
} from '../new-page';
import { tick } from '../access';
import { noteActivity } from '../activity';
import { isolated, shown } from '../pages';
import { heldText } from '../publishing';
import type { SharePlace } from '../share';
import { space, themed, useColors } from '../theme';
import { editorOpen } from '../unsaved';
import { onWithdrawn, takenAway, withdrawnCount } from '../withdrawals';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { checkedNow, checkedUnder } from '../trust-checked';
import { useTrustNow } from './trust-now';
import { live, pageInfo, shownData, treeChanged, treeOptions, type PagesTools } from './PagesTab';
import { loadPlaces, pathText, placeKey } from './places';
import { onceListed } from '../waiting-reads';
import { underTabBar } from './tab-bar';
import { TodaysNoteQuestion, useTodaysNote, type OpenedNote } from './TodaysNote';

type Making = 'page' | 'folder' | 'template';

/** The tabs' navigation, as the New tab opens what it made in the Pages tab. */
type TabsNavigation = {
  getState: () => { routes: readonly { name: string; state?: { routes: readonly unknown[] } }[] };
  navigate: (name: 'Pages', params: { state: { routes: unknown[]; index: number } }) => void;
};

/**
 * Open what was made over the Pages tab's screens as they are, in one
 * navigation: a page with its editor over it, as Edit on it opens one, so
 * the reader beneath follows the page's access while the editor is open; a
 * folder, its tree. Only while no editor is open, checked as it goes, as
 * one editor at a time is open: else what was made is said, naming nothing,
 * as a system alert outlives a lock, and the open editor stays in front.
 */
export function openMade(navigation: TabsNavigation, made: Made, madeIn: string): void {
  if (editorOpen()) {
    Alert.alert(madeIn);
    return;
  }
  const before = navigation.getState().routes.find((route) => route.name === 'Pages')
    ?.state?.routes;
  const routes = madeRoutes(before, made, shown(made.name));
  navigation.navigate('Pages', { state: { routes, index: routes.length - 1 } });
}

export type { Made };

/** A template's copy was asked for, and the server may have made the page before it failed. */
class MayBeMade extends Error {
  constructor(cause: unknown) {
    super('The page may have been made', { cause });
  }
}

/** Asked for while the server can't be reached: nothing was sent. */
class NeedsServer extends Error {}

/** Names are as long as the web lets them be. */
const NAME_LIMIT = 200;

/** Why making something failed, in the person's words; null once the session ended. */
function failureText(error: unknown, tools: PagesTools, where = ''): string | null {
  if (error instanceof MayBeMade) {
    return failureText(error.cause, tools) === null
      ? null
      : filled(tools.words.newTab.mayBeMade, { place: where });
  }
  if (error instanceof NeedsServer) return tools.words.newTab.needsConnection;
  if (error instanceof ApiError && error.code === 'unauthenticated') return null;
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  return heldText(tools.words, error) ?? tools.words.newTab.failed;
}

/**
 * The New tab (#1240), as Navigation B planned it: New page, New folder and
 * New page from template…, as the web's sidebar makes them. Each asks
 * where it goes, among every place the person can make pages (`loadPlaces`;
 * not folders made on this phone and not sent yet, #1292), and its title or name. A page or
 * folder goes through the page writer, as the web's do: offline, or with
 * no answer, it is made on this phone and sent once the server answers. A
 * page made opens in the editor over its page; a folder, its tree (`opened`). From a template needs
 * the server, as on the web. While an editor is open, nothing is made: it
 * shows, to be left first, as one editor at a time is open.
 */
export function NewTab({
  tools,
  opened,
  openNote,
}: {
  tools: PagesTools;
  opened: (made: Made) => void;
  /** Open today's note where it was there already (#1734). */
  openNote: (note: OpenedNote) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words, connection } = tools;
  const headerHeight = useHeaderHeight();
  const [making, setMaking] = useState<Making | null>(null);
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const reachable = online && tools.confirmed;
  const openToday = ({ made, day: name, ...note }: OpenedNote) => {
    if (made) opened({ kind: 'page', ...note, name });
    else openNote({ ...note, day: name, made });
  };
  const today = useTodaysNote(tools, openToday, (error) => failureText(error, tools));
  if (today.asking) {
    return (
      <KeyboardAvoidingView
        style={styles.grow}
        behavior="height"
        enabled={Platform.OS !== 'ios'}
        keyboardVerticalOffset={headerHeight}
      >
        <ScrollView
          {...underTabBar}
          automaticallyAdjustKeyboardInsets
          testID="daily"
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
        >
          <TodaysNoteQuestion tools={tools} today={today} opened={openToday} />
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }
  if (making) {
    return (
      <MakeForm
        key={making}
        tools={tools}
        making={making}
        done={(made) => {
          setMaking(null);
          if (made) opened(made);
        }}
      />
    );
  }
  const choices: { making: Making; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
    { making: 'page', label: words.newTab.newPage, icon: 'document-text-outline' },
    { making: 'folder', label: words.newTab.newFolder, icon: 'folder-outline' },
    { making: 'template', label: words.newTab.newFromTemplate, icon: 'copy-outline' },
  ];
  return (
    <ScrollView {...underTabBar} testID="new" contentContainerStyle={styles.list}>
      <View style={styles.group}>
        <Pressable
          testID="new-today"
          accessibilityRole="button"
          accessibilityState={{ busy: today.busy }}
          onPress={today.press}
          style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
        >
          <Ionicons name="calendar-outline" size={22} color={colors.primary} />
          <Text style={[styles.name, styles.grow]}>{words.daily.today}</Text>
          {today.busy ? (
            <ActivityIndicator color={colors.primary} />
          ) : (
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          )}
        </Pressable>
      </View>
      {today.problem && <Problem>{today.problem}</Problem>}
      <View style={styles.group}>
        {choices.map((choice, index) => {
          // From a template copies what the server has, as on the web.
          const off = choice.making === 'template' && !reachable;
          return (
            <Pressable
              key={choice.making}
              testID={`new-${choice.making}`}
              accessibilityRole="button"
              accessibilityState={{ disabled: off }}
              accessibilityHint={off ? words.newTab.needsConnection : undefined}
              disabled={off}
              onPress={() => setMaking(choice.making)}
              style={({ pressed }) => [
                styles.choice,
                index < choices.length - 1 && styles.divided,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons name={choice.icon} size={22} color={off ? colors.muted : colors.primary} />
              <View style={styles.grow}>
                <Text style={[styles.name, off && styles.off]}>{choice.label}</Text>
                {off && <Text style={styles.detail}>{words.newTab.needsConnection}</Text>}
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.muted} />
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

/** Where it goes, its title or name, and for a template which, then Create. */
function MakeForm({
  tools,
  making,
  done,
}: {
  tools: PagesTools;
  making: Making;
  /** Made, or given up (null). */
  done: (made: Made | null) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  const { words, ctx, library } = tools;
  const queries = useQueryClient();
  const [places, setPlaces] = useState<SharePlace[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Said apart from what making said, which a place let go never replaces.
  const [placeNote, setPlaceNote] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  const toolsNow = useRef(tools);
  toolsNow.current = tools;
  // Loaded again once the server answers, whose word stands over what's
  // kept, and whenever a space's tree or the lists of spaces load again, as
  // after a folder moved or was renamed: where it goes follows the tree.
  const online = live(tools);
  const [changes, setChanges] = useState(0);
  useEffect(
    () =>
      queries.getQueryCache().subscribe((event) => {
        const [kind] = event.query.queryKey as unknown[];
        if (event.type !== 'updated' || event.action.type !== 'success') return;
        if (kind === 'tree' || kind === 'spaces' || kind === 'shared') reloadPlaces();
      }),
    [queries],
  );
  const loads = useRef(0);
  // One load at a time for changes, as following loads trees: changes while
  // one runs make one more once it is done, so a load always ends.
  const running = useRef(false);
  const again = useRef(false);
  const reloadPlaces = () => {
    if (running.current) again.current = true;
    else setChanges((n) => n + 1);
  };
  // And a while after one of its reads failed while the server answered others (#1688).
  useEffect(() => tools.connection.onAskAgain(reloadPlaces), [tools.connection]);
  const defaulted = useRef(false);
  // The place chosen, by what the form showed it as: one that is listed
  // under another path since, moved or renamed, is let go, never taken for
  // what the person chose.
  const chosenPath = useRef<string | null>(null);
  const choose = (each: SharePlace | null) => {
    chosenPath.current = each ? pathText(each, words) : null;
    setChosen(each ? placeKey(each) : null);
  };
  useEffect(() => {
    loads.current += 1;
    const mine = loads.current;
    const current = () => !gone.current && mine === loads.current;
    running.current = true;
    let stop = () => {};
    void loadPlaces(toolsNow.current)
      .finally(() => {
        if (mine !== loads.current || gone.current) return;
        running.current = false;
        if (again.current) {
          again.current = false;
          setChanges((n) => n + 1);
        }
      })
      .then(
        ({ places: found, home, unread }) => {
          if (!current()) return;
          if (unread) stop = onceListed(toolsNow.current.ctx, reloadPlaces);
          setPlaces(found);
          // Only the home space's top, the person's own: never another place,
          // as a shared folder others would read, without their choosing it.
          const first = found.find((each) => each.spaceId === home && each.folderId === null);
          // The home space's top is chosen first, once. A place chosen that
          // is gone since, or listed under another path, is let go, for the
          // person to choose again, never another chosen for them, which
          // might be read by others.
          if (!defaulted.current) {
            if (first) defaulted.current = true;
            if (chosenPath.current === null) {
              choose(first ?? null);
              return;
            }
          }
          if (chosenPath.current === null) return;
          const still = found.find((each) => placeKey(each) === chosenNow.current);
          if (!still || pathText(still, words) !== chosenPath.current) {
            choose(null);
            setPlaceNote(words.newTab.placeChanged);
          }
        },
        (error: unknown) => {
          if (!current()) return;
          if (failureText(error, toolsNow.current) === null) toolsNow.current.signedOut();
          else setPlaces([]);
        },
      );
    return () => stop();
  }, [online, changes]);
  const chosenNow = useRef(chosen);
  chosenNow.current = chosen;
  const place = places?.find((each) => placeKey(each) === chosen) ?? null;

  /** Make it, once: what the editor shows first, then what was made opens. */
  const make = async (work: () => Promise<Made>) => {
    if (busy) return;
    // One editor at a time: the open one shows, to be left first.
    if (editorOpen()) {
      Alert.alert(words.newTab.leaveEditor);
      return;
    }
    setBusy(true);
    setProblem(null);
    const where = place ? isolated(pathText(place, words)) : '';
    try {
      const made = await work();
      if (gone.current) return;
      await treeChanged(queries, made.spaceId);
      tools.keepSpace(made.spaceId);
      if (gone.current) return;
      // Opened by the tabs, which check for an open editor just before.
      done(made);
    } catch (error) {
      // What may have been made, as a template's page, is listed.
      if (place) void treeChanged(queries, place.spaceId);
      if (gone.current) return;
      const text = failureText(error, tools, where);
      if (text === null) tools.signedOut();
      else setProblem(text);
    } finally {
      if (!gone.current) setBusy(false);
    }
  };

  // Where Create was asked for, the keyboard's key or the button at the
  // form's end: what went wrong is said there, where the person looks.
  const [askedAt, setAskedAt] = useState<'title' | 'end'>('end');
  // The title may be scrolled far above by then, the keyboard still up.
  const form = useRef<ComponentRef<typeof ScrollView>>(null);
  const titleAt = useRef(0);
  useEffect(() => {
    if (problem !== null && askedAt === 'title')
      form.current?.scrollTo({ y: Math.max(0, titleAt.current - space.medium) });
  }, [problem, askedAt]);
  const create = (from: 'title' | 'end') => {
    const typed = nameOf(name);
    if (!place || typed === null) return;
    setAskedAt(from);
    const spaceId = place.spaceId as SpaceId;
    const writer = library.pageWriter(ctx, () => live(toolsNow.current));
    // Sent at once, as the web's dialog sends it: nothing is awaited between
    // the press and the write, so what it goes to is what the form showed.
    void make(async () => {
      if (making === 'folder') {
        const folderId = await writer.newFolder({
          spaceId,
          parentId: place.folderId,
          name: typed,
        });
        return { kind: 'folder', spaceId, folderId, name: typed };
      }
      const pageId = await writer.newPage({ spaceId, parentId: place.folderId, title: typed });
      return { kind: 'page', spaceId, pageId, name: typed };
    });
  };

  const heading =
    making === 'folder'
      ? words.newTab.newFolder
      : making === 'template'
        ? words.newTab.newFromTemplate
        : words.newTab.newPage;
  const note =
    making === 'folder'
      ? words.newTab.folderNote
      : making === 'template'
        ? words.newTab.templateNote
        : words.newTab.pageNote;
  return (
    // The keyboard takes its room from the tab, below the header, which the
    // window doesn't give on its own on Android's edge-to-edge screens, as
    // the You tab does: the last field and Create stay in reach.
    <KeyboardAvoidingView
      style={styles.grow}
      behavior="height"
      // iOS's form scrolls the field typed in above the keyboard itself (#1522).
      enabled={Platform.OS !== 'ios'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        ref={form}
        {...underTabBar}
        automaticallyAdjustKeyboardInsets
        testID="new-form"
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.heading} accessibilityRole="header">
          {heading}
        </Text>
        <Text style={styles.detail}>
          {note}
          {!online && making !== 'template' ? ` ${words.newTab.savedHere}` : ''}
        </Text>
        {/* First, so it is in view with the keyboard up, however many places there are (#1522). */}
        {making !== 'template' && (
          <View
            style={styles.titled}
            onLayout={({ nativeEvent }) => {
              titleAt.current = nativeEvent.layout.y;
            }}
          >
            <Text style={styles.label}>
              {making === 'folder' ? words.newTab.name : words.newTab.title}
            </Text>
            <TextInput
              testID="new-name"
              style={styles.input}
              value={name}
              onChangeText={(text) => {
                noteActivity();
                setName(text);
              }}
              maxLength={NAME_LIMIT}
              editable={!busy}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => create('title')}
              accessibilityLabel={making === 'folder' ? words.newTab.name : words.newTab.title}
            />
            {problem && askedAt === 'title' && <Problem>{problem}</Problem>}
          </View>
        )}
        <Text style={styles.label}>{words.newTab.where}</Text>
        {places === null ? (
          <ActivityIndicator color={colors.primary} />
        ) : places.length === 0 ? (
          <Text style={styles.detail}>{words.share.nowhere}</Text>
        ) : (
          <View style={styles.group}>
            {places.map((each, index) => {
              const key = placeKey(each);
              const picked = key === chosen;
              return (
                <Pressable
                  key={key}
                  testID={`new-place-${key}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: picked, disabled: busy }}
                  disabled={busy}
                  onPress={() => {
                    // Chosen by the person: nothing is chosen for them after.
                    defaulted.current = true;
                    choose(each);
                    setPlaceNote(null);
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    index < places.length - 1 && styles.divided,
                    pressed && styles.pressed,
                  ]}
                >
                  <Ionicons
                    name={picked ? 'radio-button-on' : 'radio-button-off'}
                    size={20}
                    color={picked ? colors.primary : colors.muted}
                  />
                  <Text style={[styles.rowText, styles.grow]}>{pathText(each, words)}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {placeNote && <Problem>{placeNote}</Problem>}
        {making === 'template' ? (
          place && (
            <ChooseTemplate
              // The pick and what was typed stay while only the folder changes.
              key={place.spaceId}
              tools={tools}
              place={place}
              busy={busy}
              make={make}
            />
          )
        ) : (
          <>
            {problem && askedAt === 'end' && <Problem>{problem}</Problem>}
            <Button
              testID="new-create"
              label={making === 'folder' ? words.newTab.folderSubmit : words.newTab.pageSubmit}
              busy={busy}
              disabled={!place || nameOf(name) === null}
              onPress={() => create('end')}
            />
          </>
        )}
        {making === 'template' && problem && <Problem>{problem}</Problem>}
        <Button
          testID="new-cancel"
          quiet
          disabled={busy}
          label={words.edit.cancel}
          onPress={() => done(null)}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The space's templates, from its tree as the Pages tab loads it; the one picked, filled in. */
function ChooseTemplate({
  tools,
  place,
  busy,
  make,
}: {
  tools: PagesTools;
  place: SharePlace;
  busy: boolean;
  make: (work: () => Promise<Made>) => Promise<void>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words, library } = tools;
  const tree = useQuery(treeOptions(tools, place.spaceId as SpaceId));
  // As the Pages tab shows it: not a tree the server refused since, nor
  // anything once the session ended, which signs the phone out.
  const ended = tree.error instanceof ApiError && tree.error.code === 'unauthenticated';
  useEffect(() => {
    if (ended) tools.signedOut();
  }, [ended, tools]);
  const listed = ended ? undefined : shownData(tree);
  const listedTemplates = useMemo(
    () => (listed ? templatesOf(listed, library.templates, words.pages.untitled) : null),
    [listed, library, words],
  );
  const templates = listedTemplates;
  // The first listed is picked once, when the list first shows; after that
  // only the person picks. One that goes is let go, never replaced by another,
  // as a template made elsewhere meanwhile would take the place of theirs.
  const [pickedId, setPickedId] = useState<PageId | null>(null);
  const first = templates?.[0]?.pageId ?? null;
  useEffect(() => {
    if (first !== null) setPickedId((now) => now ?? first);
  }, [first]);
  const picked = templates?.find((each) => each.pageId === pickedId) ?? null;
  if (!templates) {
    return tree.isError ? (
      <Problem>{words.newTab.loadFailed}</Problem>
    ) : (
      <ActivityIndicator color={colors.primary} />
    );
  }
  if (templates.length === 0) {
    return <Text style={styles.detail}>{words.newTab.noTemplates}</Text>;
  }
  return (
    <>
      <Text style={styles.label}>{words.newTab.template}</Text>
      <View style={styles.group}>
        {templates.map((each, index) => {
          const on = each === picked;
          return (
            <Pressable
              key={each.pageId}
              testID={`new-template-${each.pageId}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: busy }}
              disabled={busy}
              onPress={() => setPickedId(each.pageId)}
              style={({ pressed }) => [
                styles.row,
                index < templates.length - 1 && styles.divided,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons
                name={on ? 'radio-button-on' : 'radio-button-off'}
                size={20}
                color={on ? colors.primary : colors.muted}
              />
              <Text style={[styles.rowText, styles.grow]}>{each.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {picked && (
        <FillTemplate
          key={picked.pageId}
          tools={tools}
          place={place}
          template={picked}
          busy={busy}
          make={make}
        />
      )}
    </>
  );
}

/** The template as read for its form: who reads it, and the version to copy, as the reader reads them. */
type TemplateRead =
  | {
      kind: 'version';
      /** When it was asked for (`tick`): shown only if after what the server took away since. */
      asked: number;
      /** The draft for an editor, else the publication, as the web's dialog copies. */
      audience: 'draft' | 'published';
      role: string;
      head: RevisionId;
      revision: Awaited<ReturnType<PagesTools['library']['openRevisionOf']>>;
    }
  /** Nothing to copy: no version for this person, or no longer in this space. */
  | { kind: 'none'; asked: number };

/**
 * Read the template as the reader reads a page (`pageInfo`): what the
 * server answers of access to it is followed at once (`withdraw`), so a
 * move to reader or a refusal is noted for this form as for an open page.
 * Then its newest version this person sees, as the web's dialog takes it.
 */
async function readTemplate(
  tools: PagesTools,
  spaceId: SpaceId,
  pageId: PageId,
  signal?: AbortSignal,
): Promise<TemplateRead> {
  const found = await pageInfo(tools, spaceId, pageId, signal);
  if (found.kind === 'moved' || found.info.spaceId !== spaceId)
    return { kind: 'none', asked: tick() };
  const { info, asked } = found;
  // What the server says now, never what's kept standing in for it, as
  // when it doesn't answer: a template is copied from the server's word.
  if (!found.served) throw new NeedsServer();
  const { draftHead, publishedHead } = info.heads;
  const head = (
    info.role === 'reader' ? publishedHead : (draftHead ?? publishedHead)
  ) as RevisionId | null;
  if (!head) return { kind: 'none', asked };
  const audience = info.role !== 'reader' && draftHead ? 'draft' : 'published';
  const revision = await tools.library.openRevisionOf(
    tools.ctx,
    { spaceId, pageId },
    audience,
    head,
  );
  return { kind: 'version', asked, audience, role: info.role, head, revision };
}

/** The template read for this form, under the page's key, as the reader's load: the space's changes read it again. */
const templateKey = (spaceId: SpaceId, template: Template) => [
  'page',
  spaceId,
  template.pageId,
  'template',
  // Read again whenever the tree lists another version of it, as after a
  // move to reader it lists the publication: what was read of the draft
  // isn't shown for it, even where nothing said the draft was taken away.
  template.head,
];

/**
 * The picked template's fields and the new page's title, as the web's: read
 * as the reader reads a page (`readTemplate`), loaded again with the space's
 * changes as an open page is, and hidden, as the reader hides a page, once
 * the server took away what it showed (`takenAway`) or refused it; its
 * draft, or for a reader its publication. The title follows the
 * template's, filled in, until the person types one.
 */
function FillTemplate({
  tools,
  place,
  template,
  busy,
  make,
}: {
  tools: PagesTools;
  place: SharePlace;
  template: Template;
  busy: boolean;
  make: (work: () => Promise<Made>) => Promise<void>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words, library, ctx } = tools;
  const spaceId = place.spaceId as SpaceId;
  const reachable = useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  const trustNow = useTrustNow(ctx);
  const read = useQuery({
    // Read again under each count of whom the phone trusts, so a narrowing
    // never leaves a read checked before as the last one (#1479).
    queryKey: [...templateKey(spaceId, template), trustNow],
    // With what the phone trusted as it was checked (#1479).
    queryFn: ({ signal }) =>
      checkedNow(
        () => ctx.trust,
        async (trustAt) => ({
          ...(await readTemplate(tools, spaceId, template.pageId, signal)),
          trustAt,
        }),
      ),
    // From the server, as on the web: the tab offers templates online only.
    enabled: reachable,
    staleTime: 0,
  });
  // What the server took away since the version shown was asked for isn't
  // shown, as the reader hides a page, until one read after has opened.
  useSyncExternalStore(onWithdrawn, withdrawnCount);
  const taken = takenAway(ctx, template.pageId);
  const data = read.data;
  const gone = data !== undefined && takenSince(taken, data);
  // Nor one checked before whom the phone trusts narrowed, as after a
  // decline, whose title and fields its signer wrote (#1479): the form
  // waits while it is read again, keeping what was typed.
  const unchecked = data !== undefined && !checkedUnder(data.trustAt, trustNow);
  // A load that failed, a refusal above all, shows nothing it loaded before.
  const current = gone || unchecked || read.isError || !read.isFetchedAfterMount ? undefined : data;
  // What was typed holds for what this person sees of the template: once
  // that changes, as a move to reader, it goes, as it may hold text of the
  // draft they no longer see.
  const typedFor = current?.kind === 'version' ? `${current.audience}:${current.role}` : '';
  const [form, setForm] = useState<{
    for: string;
    typed: Record<string, string>;
    title: string | null;
  }>({ for: typedFor, typed: {}, title: null });
  const mine = form.for === typedFor ? form : { for: typedFor, typed: {}, title: null };
  const typed = mine.typed;
  const title = mine.title;
  const setTitle = (text: string) => setForm({ ...mine, title: text });
  const setTyped = (next: (now: Record<string, string>) => Record<string, string>) =>
    setForm({ ...mine, typed: next(mine.typed) });
  // One time for the title and the page, when the template was picked.
  const [now] = useState(() => new Date());
  const opened = current?.kind === 'version' ? current.revision.opened : undefined;
  const payload = opened?.kind === 'current' ? opened.payload : null;
  const fields = useMemo(
    () => (payload ? library.templates.templateFields(payload.title, payload.markdown) : []),
    [payload, library],
  );
  useEffect(() => {
    if (read.error instanceof ApiError && read.error.code === 'unauthenticated') tools.signedOut();
  }, [read.error, tools]);
  if (!reachable) return <Text style={styles.detail}>{words.newTab.needsConnection}</Text>;
  if (!current) {
    return read.isError && !read.isFetching ? (
      <Problem>{words.newTab.loadFailed}</Problem>
    ) : (
      <ActivityIndicator color={colors.primary} />
    );
  }
  if (current.kind === 'none')
    return <Text style={styles.detail}>{words.newTab.templateEmpty}</Text>;
  if (!payload) return <Text style={styles.detail}>{words.newTab.templateNewer}</Text>;
  const asked = Object.fromEntries(
    fields.map((f) => [f.key, Object.hasOwn(typed, f.key) ? (typed[f.key] as string) : f.initial]),
  );
  const values = { me: tools.accountName, asked, now };
  const shownTitle = title ?? suggestedTitle(library.templates, payload.title, values);
  const { revision } = current;
  const create = () => {
    const name = nameOf(shownTitle);
    if (name === null) return;
    // Copied at once from the version the form shows, as the web's dialog
    // copies it: nothing is awaited between the press and the copy, so no
    // withdrawal can be noted between what was shown and what is sent.
    if (takenSince(takenAway(ctx, template.pageId), current)) return;
    void make(async () => {
      // It copies on the server: offline, nothing is sent.
      if (!live(tools)) throw new NeedsServer();
      const filledIn = { ...values, title: name };
      let pageId: PageId;
      try {
        pageId = await library.templates.createFromTemplate(ctx, {
          spaceId,
          parentId: place.folderId,
          template: revision,
          title: name,
          markdown: library.templates.fillTemplate(payload.markdown, filledIn),
        });
      } catch (error) {
        // Refused here for a change waiting on this phone: nothing was sent.
        if (heldText(words, error)) throw error;
        // A template with files makes the page first, then adds them: a
        // failure may leave it made, which a second try would make twice.
        throw new MayBeMade(error);
      }
      return { kind: 'page', spaceId, pageId, name };
    });
  };
  return (
    <>
      <Text style={styles.label}>{words.newTab.title}</Text>
      <TextInput
        testID="new-template-title"
        style={styles.input}
        value={shownTitle}
        placeholder={shown(payload.title)}
        onChangeText={(text) => {
          noteActivity();
          setTitle(text);
        }}
        maxLength={NAME_LIMIT}
        editable={!busy}
        accessibilityLabel={words.newTab.title}
      />
      {fields.map((field, index) => (
        <View key={field.key} style={styles.field}>
          <Text style={styles.label}>{shown(field.label)}</Text>
          <TextInput
            testID={`new-field-${index}`}
            style={styles.input}
            value={Object.hasOwn(asked, field.key) ? (asked[field.key] as string) : ''}
            editable={!busy}
            onChangeText={(text) => {
              noteActivity();
              setTyped((current) => ({ ...current, [field.key]: text }));
            }}
            accessibilityLabel={shown(field.label)}
          />
        </View>
      ))}
      <Button
        testID="new-create"
        label={words.newTab.pageSubmit}
        busy={busy}
        disabled={nameOf(shownTitle) === null}
        onPress={create}
      />
    </>
  );
}

const useStyles = themed((colors) => ({
  list: { padding: space.medium, gap: space.small },
  titled: { gap: space.small },
  group: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 56,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 48,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  rowText: { fontSize: 15, color: colors.foreground },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  off: { color: colors.muted },
  heading: { fontSize: 22, fontWeight: '800', color: colors.foreground },
  detail: { fontSize: 14, lineHeight: 20, color: colors.muted },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: space.small },
  field: { gap: space.small },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: space.medium,
    fontSize: 16,
    color: colors.foreground,
  },
}));
