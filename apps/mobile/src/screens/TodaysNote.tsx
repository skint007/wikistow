// Today's note (#1734) on the phone: opened from the New tab, with what it
// asks first, set up under You, and the days beside one over its page.
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DailyNotes, DailyPage, TodaysNoteAsked } from '@wikistow/client';
import { firstWords, goOn, notesBeside } from '@wikistow/client/daily-notes';
import type { PageId, SpaceId } from '@wikistow/contracts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { noteActivity } from '../activity';
import { folderText, noteRoutes, questionText, type Question } from '../daily-notes';
import { templatesOf } from '../new-page';
import { shown } from '../pages';
import type { SharePlace } from '../share';
import { useSyncedSettings } from '../synced-settings';
import { space, themed, useColors } from '../theme';
import { editorOpen } from '../unsaved';
import { onceListed } from '../waiting-reads';
import {
  live,
  shownData,
  treeChanged,
  treeOptions,
  whenOf,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { Button, Problem } from './parts';
import { loadPlaces, pathText, placeKey } from './places';
import { SettingRow, SettingsSection } from './settings-parts';
import { checkedNow } from '../trust-checked';
import { useTrustNow } from './trust-now';

export type OpenedNote = { spaceId: SpaceId; pageId: PageId; day: string; made: boolean };

type TabsNavigation = {
  getState: () => { routes: readonly { name: string; state?: { routes: readonly unknown[] } }[] };
  navigate: (name: 'Pages', params: { state: { routes: unknown[]; index: number } }) => void;
};

/** Open a note that was there already in the Pages tab, over its screens as they are. */
export function openNote(navigation: TabsNavigation, note: OpenedNote): void {
  const before = navigation.getState().routes.find((route) => route.name === 'Pages')
    ?.state?.routes;
  const routes = noteRoutes(before, note);
  navigation.navigate('Pages', { state: { routes, index: routes.length - 1 } });
}

/**
 * Today's note for the New tab: `press` looks for it, or makes it, and
 * `question` is what it asks first, if anything. `failure` says an error in
 * the person's words, null once the session ended.
 */
export function useTodaysNote(
  tools: PagesTools,
  opened: (note: OpenedNote) => void,
  failure: (error: unknown) => string | null,
) {
  const queries = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<{ asked: TodaysNoteAsked; question: Question } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const running = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const now = useRef(tools);
  now.current = tools;

  const run = useCallback(
    async (asked: TodaysNoteAsked) => {
      if (running.current) return;
      const { ctx, library, words } = now.current;
      // One editor at a time: the open one shows, to be left first.
      if (editorOpen()) {
        Alert.alert(words.newTab.leaveEditor);
        return;
      }
      running.current = true;
      setBusy(true);
      setProblem(null);
      const isOnline = () => live(now.current);
      try {
        const found = await library.daily.todaysNote(
          library.daily.source(ctx, {
            writer: library.pageWriter(ctx, isOnline),
            isOnline,
            turn: library.daily.turn,
            me: now.current.accountName,
          }),
          asked,
        );
        if (found.kind === 'open' && found.made) {
          now.current.keepSpace(found.spaceId);
          void treeChanged(queries, found.spaceId);
        }
        if (gone.current) return;
        if (found.kind !== 'open') return setAsking({ asked, question: found });
        setAsking(null);
        opened(found);
        if (found.filesLeft) Alert.alert(words.daily.filesLeft);
      } catch (error) {
        if (gone.current) return;
        const text = failure(error);
        if (text === null) now.current.signedOut();
        else setProblem(text);
      } finally {
        running.current = false;
        if (!gone.current) setBusy(false);
      }
    },
    [queries, opened, failure],
  );
  return {
    busy,
    problem,
    asking,
    // The day as it is pressed: the app may have been open since yesterday.
    press: () => void run({ now: new Date() }),
    run,
    close: () => {
      setAsking(null);
      setProblem(null);
    },
  };
}

type Today = ReturnType<typeof useTodaysNote>;

/** What today's note asks, in the New tab's place until it is answered or let go. */
export function TodaysNoteQuestion({
  tools,
  today,
  opened,
}: {
  tools: PagesTools;
  today: Today;
  opened: (note: OpenedNote) => void;
}) {
  const styles = useStyles();
  const { words, connection } = tools;
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const [another, setAnother] = useState(false);
  const { asking, busy, run } = today;
  if (!asking) return null;
  const { asked } = asking;
  const question: Question = another ? { kind: 'set-up', why: 'first' } : asking.question;
  const { title, text } = questionText(words, question, !online);
  const again = (label: string) => (
    <Button
      testID="daily-again"
      quiet
      label={label}
      disabled={busy}
      onPress={() => void run(goOn(asked, new Date()))}
    />
  );
  return (
    <>
      <Text style={styles.heading} accessibilityRole="header" testID="daily-question">
        {title}
      </Text>
      <Text style={styles.detail}>{text}</Text>
      {today.problem && <Problem>{today.problem}</Problem>}
      {question.kind === 'set-up' && (
        <DailyNotesForm
          // Afresh for each reason: one may follow another, its choice gone too.
          key={question.why}
          tools={tools}
          templateGone={question.why === 'template-gone'}
          submit={words.daily.saveAndOpen}
          // The day as it is now: this may have stood open past midnight.
          onSaved={() => {
            setAnother(false);
            today.press();
          }}
        />
      )}
      {question.kind === 'fill' && (
        <Fill
          fields={question.fields}
          submit={words.newTab.pageSubmit}
          busy={busy}
          onFilled={(values) => void run({ ...asked, asked: values })}
        />
      )}
      {question.kind === 'choose' && (
        <View style={styles.group}>
          {question.pages.map((page, index) => (
            <NoteChoice
              key={page.id}
              tools={tools}
              spaceId={question.spaceId}
              page={page}
              divided={index < question.pages.length - 1}
              onPress={() => {
                // One editor at a time: the open one shows, to be left first.
                if (editorOpen()) return Alert.alert(words.newTab.leaveEditor);
                today.close();
                const { spaceId, day } = question;
                opened({ spaceId, pageId: page.id, day, made: false });
              }}
            />
          ))}
        </View>
      )}
      {question.kind === 'unsure' && (
        <>
          <Button
            testID="daily-make"
            label={words.daily.make}
            busy={busy}
            onPress={() => void run(goOn(asked, new Date(), { unsure: true }))}
          />
          {again(words.account.retry)}
        </>
      )}
      {question.kind === 'no-template' && (
        <>
          <Button
            testID="daily-without"
            label={words.daily.without}
            busy={busy}
            onPress={() => void run(goOn(asked, new Date(), { empty: true }))}
          />
          <Button
            testID="daily-another"
            quiet
            label={words.daily.another}
            disabled={busy}
            onPress={() => setAnother(true)}
          />
        </>
      )}
      {question.kind === 'unread' && again(words.account.retry)}
      <Button
        testID="daily-cancel"
        quiet
        disabled={busy}
        label={words.edit.cancel}
        onPress={today.close}
      />
    </>
  );
}

/** The fields the template asks for. The day itself is the title, so there is none to fill in. */
function Fill({
  fields,
  submit,
  busy,
  onFilled,
}: {
  fields: Extract<Question, { kind: 'fill' }>['fields'];
  submit: string;
  busy: boolean;
  onFilled: (values: Record<string, string>) => void;
}) {
  const styles = useStyles();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const values = Object.fromEntries(
    fields.map((f) => [f.key, Object.hasOwn(typed, f.key) ? (typed[f.key] as string) : f.initial]),
  );
  return (
    <>
      {fields.map((field, index) => (
        <View key={field.key} style={styles.field}>
          <Text style={styles.label}>{shown(field.label)}</Text>
          <TextInput
            testID={`daily-field-${index}`}
            style={styles.input}
            value={values[field.key] ?? ''}
            editable={!busy}
            onChangeText={(text) => {
              noteActivity();
              setTyped((now) => ({ ...now, [field.key]: text }));
            }}
            accessibilityLabel={shown(field.label)}
          />
        </View>
      ))}
      <Button testID="daily-fill" label={submit} busy={busy} onPress={() => onFilled(values)} />
    </>
  );
}

/** One of a day's notes, told from the others by its first words, when it was saved, and where it is. */
function NoteChoice({
  tools,
  spaceId,
  page,
  divided,
  onPress,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  page: DailyPage;
  divided: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const trustNow = useTrustNow(ctx);
  const head = page.draftHead ?? page.publishedHead;
  const { data, isError } = useQuery({
    // Under its page, so the space's changes load it again, and each count
    // of whom the phone trusts, as every text a version gave (#1479).
    queryKey: ['page', spaceId, page.id, 'daily', head, trustNow],
    queryFn: () =>
      checkedNow(
        () => ctx.trust,
        async () => {
          const change = await ctx.keptContent?.queue.entry(page.id);
          if (change?.kind === 'page') {
            return { text: change.payload.markdown, at: change.at, here: true };
          }
          if (!head) return { text: '', at: null, here: false };
          const audience = page.draftHead ? 'draft' : 'published';
          const at = { spaceId, pageId: page.id };
          const { opened, createdAt } = await library.openRevisionOf(ctx, at, audience, head);
          return {
            text: opened.kind === 'current' ? opened.payload.markdown : null,
            at: createdAt === null ? null : Date.parse(createdAt),
            here: false,
          };
        },
      ),
    retry: false,
  });
  const text = data?.text;
  const start = text ? shown(firstWords(text)) : '';
  const w = words.daily;
  const about = [
    data?.here ? words.edit.notSentYet : null,
    page.publishedHead ? w.published : w.draft,
    data?.at ? whenOf(new Date(data.at)) : null,
  ].filter(Boolean);
  return (
    <Pressable
      testID={`daily-choice-${page.id}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.choice, divided && styles.divided, pressed && styles.pressed]}
    >
      <Text style={start ? styles.rowText : styles.detail} numberOfLines={2}>
        {start || (isError || text === null ? w.textUnread : data ? w.nothingYet : '…')}
      </Text>
      <Text style={styles.small}>{about.join(' · ')}</Text>
    </Pressable>
  );
}

/** Radio rows on one card, as the New tab's places are. */
function Choices<T extends string>({
  options,
  value,
  disabled,
  testID,
  onChoose,
}: {
  options: readonly { value: T; label: string }[];
  value: T | null;
  disabled: boolean;
  testID: string;
  onChoose: (value: T) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.group}>
      {options.map((each, index) => {
        const on = each.value === value;
        return (
          <Pressable
            key={each.value}
            testID={`${testID}-${each.value}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => onChoose(each.value)}
            style={({ pressed }) => [
              styles.row,
              index < options.length - 1 && styles.divided,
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
  );
}

const NONE = 'none';

/**
 * Where daily notes go and which template they start from, for the first use
 * and under You: every folder the person can add pages to (`loadPlaces`),
 * and the templates of the space it is in. `onSaved` once it is kept.
 */
function DailyNotesForm({
  tools,
  templateGone = false,
  submit,
  onSaved,
}: {
  tools: PagesTools;
  /** The template chosen before is gone: none is chosen then, until the person picks another. */
  templateGone?: boolean;
  submit: string;
  onSaved: () => void;
}) {
  const colors = useColors();
  // What waits on this phone is read a moment after an unlock: a choice
  // made there is then the one shown.
  const { dailyNotes, ready } = useSyncedSettings(tools);
  if (!ready) return <ActivityIndicator color={colors.primary} />;
  const choice = dailyNotes && templateGone ? { ...dailyNotes, template: null } : dailyNotes;
  return <ChooseFolder tools={tools} choice={choice} submit={submit} onSaved={onSaved} />;
}

function ChooseFolder({
  tools,
  choice,
  submit,
  onSaved,
}: {
  tools: PagesTools;
  choice: DailyNotes | null;
  submit: string;
  onSaved: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const [places, setPlaces] = useState<SharePlace[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(choice && placeKey(choice));
  const [template, setTemplate] = useState(choice?.template ?? null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const now = useRef(tools);
  now.current = tools;
  const online = live(tools);
  useEffect(() => {
    let over = false;
    let stop = () => {};
    void loadPlaces(now.current).then(
      ({ places: found, unread }) => {
        if (over) return;
        setPlaces(found);
        if (unread) stop = onceListed(now.current.ctx, () => setLoads((n) => n + 1));
      },
      // Only the session's end fails it (`loadPlaces`).
      () => !over && now.current.signedOut(),
    );
    return () => {
      over = true;
      stop();
    };
  }, [online, loads]);
  // One gone since it was chosen isn't taken for a choice.
  const place = places?.find((each) => placeKey(each) === chosen) ?? null;
  const save = async () => {
    if (!place || busy) return;
    setBusy(true);
    setProblem(null);
    const { spaceId, folderId } = place;
    try {
      await library
        .accountSettings(ctx)
        .change({ kind: 'daily-notes', dailyNotes: { spaceId, folderId, template } });
      onSaved();
    } catch {
      setProblem(words.daily.notSaved);
    } finally {
      setBusy(false);
    }
  };
  if (!places) return <ActivityIndicator color={colors.primary} />;
  return (
    <>
      <Text style={styles.label}>{words.daily.folder}</Text>
      {places.length === 0 ? (
        <Text style={styles.detail}>{words.share.nowhere}</Text>
      ) : (
        <Choices
          testID="daily-place"
          options={places.map((each) => ({ value: placeKey(each), label: pathText(each, words) }))}
          value={place && chosen}
          disabled={busy}
          onChoose={setChosen}
        />
      )}
      {place && (
        <ChooseTemplate
          tools={tools}
          spaceId={place.spaceId}
          template={template}
          disabled={busy}
          onChoose={setTemplate}
        />
      )}
      {problem && <Problem>{problem}</Problem>}
      <Button
        testID="daily-save"
        label={submit}
        busy={busy}
        disabled={!place}
        onPress={() => void save()}
      />
    </>
  );
}

function ChooseTemplate({
  tools,
  spaceId,
  template,
  disabled,
  onChoose,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  template: DailyNotes['template'];
  disabled: boolean;
  onChoose: (template: DailyNotes['template']) => void;
}) {
  const styles = useStyles();
  const { words, library } = tools;
  const tree = shownData(useQuery(treeOptions(tools, spaceId)));
  const templates = useMemo(
    () => (tree ? templatesOf(tree, library.templates, words.pages.untitled) : []),
    [tree, library, words],
  );
  const options = [
    { value: NONE, label: words.daily.noTemplateChosen },
    ...templates.map(({ pageId, label }) => ({ value: pageId as string, label })),
    // Kept until another is chosen, though this space's list hasn't it.
    ...(template && !templates.some(({ pageId }) => pageId === template.pageId)
      ? [{ value: template.pageId as string, label: words.daily.templateBefore }]
      : []),
  ];
  return (
    <>
      <Text style={styles.label}>{words.newTab.template}</Text>
      <Choices
        testID="daily-template"
        options={options}
        value={template?.pageId ?? NONE}
        disabled={disabled}
        onChoose={(value) => {
          if (value === NONE) onChoose(null);
          else if (value !== template?.pageId) onChoose({ spaceId, pageId: value as PageId });
        }}
      />
      <Text style={styles.small}>
        {tree && templates.length === 0 ? words.daily.noTemplates : words.daily.templateNote}
      </Text>
    </>
  );
}

/** **Daily notes** under You → Appearance, where the phone has what the web's Settings has under Pages. */
export function DailyNotesCard({ tools }: { tools: PagesTools }) {
  const styles = useStyles();
  const { words } = tools;
  const navigation = useNavigation();
  const { dailyNotes, ready } = useSyncedSettings(tools);
  return (
    <SettingsSection>
      <SettingRow
        testID="daily-notes"
        name={words.daily.title}
        state={
          dailyNotes ? (
            <Chosen tools={tools} choice={dailyNotes} />
          ) : ready ? (
            words.daily.notSetUp
          ) : null
        }
      >
        <View style={styles.form}>
          <Text style={styles.detail}>{words.daily.about}</Text>
          <DailyNotesForm
            tools={tools}
            submit={words.daily.save}
            onSaved={() => navigation.canGoBack() && navigation.goBack()}
          />
        </View>
      </SettingRow>
    </SettingsSection>
  );
}

/** The folder chosen, in words. */
function Chosen({ tools, choice }: { tools: PagesTools; choice: DailyNotes }): ReactNode {
  const { words } = tools;
  const query = useQuery(treeOptions(tools, choice.spaceId));
  const tree = shownData(query);
  if (!tree) return query.isError ? words.daily.folderUnread : '…';
  return folderText(tree, choice.folderId, words.pages.unreadableFolder) ?? words.daily.folderMoved;
}

/**
 * Over a daily note: the notes of the day before and the day after, where
 * there are any, and another of the same day. Nothing on any other page.
 */
export function BesideNote({
  tools,
  spaceId,
  pageId,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  pageId: PageId;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words } = tools;
  const navigation = useNavigation<NativeStackNavigationProp<PagesParams>>();
  const { dailyNotes } = useSyncedSettings(tools);
  const pages = shownData(
    useQuery({ ...treeOptions(tools, spaceId), enabled: dailyNotes?.spaceId === spaceId }),
  )?.pages;
  const beside = useMemo(
    () => (pages ? notesBeside(pages, dailyNotes, { spaceId, pageId }) : null),
    [pages, dailyNotes, spaceId, pageId],
  );
  if (!beside) return null;
  const { day, before, after, same } = beside;
  if (before.length + after.length + same.length === 0) return null;
  const link = (id: PageId, title: string, kind: 'before' | 'after' | 'same') => (
    <Pressable
      key={id}
      testID={`daily-${kind}`}
      accessibilityRole="link"
      accessibilityLabel={kind === 'same' ? words.daily.other : `${words.daily[kind]}, ${title}`}
      hitSlop={8}
      onPress={() => navigation.push('Page', { spaceId, pageId: id, title, emoji: null })}
      style={({ pressed }) => [styles.link, pressed && styles.pressed]}
    >
      {kind === 'before' && <Ionicons name="chevron-back" size={16} color={colors.primary} />}
      <Text style={styles.linkText}>{kind === 'same' ? words.daily.other : title}</Text>
      {kind === 'after' && <Ionicons name="chevron-forward" size={16} color={colors.primary} />}
    </Pressable>
  );
  return (
    <View style={styles.beside} testID="daily-beside">
      {before.length + after.length > 0 && (
        <View style={styles.days}>
          <View>{before.map(({ id, title }) => link(id, title?.trim() ?? '', 'before'))}</View>
          <View>{after.map(({ id, title }) => link(id, title?.trim() ?? '', 'after'))}</View>
        </View>
      )}
      {same.map(({ id }) => link(id, day, 'same'))}
    </View>
  );
}

const useStyles = themed((colors) => ({
  form: { gap: space.small },
  heading: { fontSize: 22, fontWeight: '800', color: colors.foreground },
  detail: { fontSize: 14, lineHeight: 20, color: colors.muted },
  small: { fontSize: 13, lineHeight: 18, color: colors.muted },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: space.small },
  group: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 48,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  choice: {
    gap: 4,
    minHeight: 56,
    justifyContent: 'center',
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  rowText: { fontSize: 15, color: colors.foreground },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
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
  beside: { paddingHorizontal: space.medium, paddingVertical: space.small, gap: space.small },
  days: { flexDirection: 'row', justifyContent: 'space-between' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32 },
  linkText: { fontSize: 14, fontWeight: '600', color: colors.primary },
}));
