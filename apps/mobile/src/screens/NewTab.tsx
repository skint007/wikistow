import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
import { nameOf, suggestedTitle, templatesOf, type Template } from '../new-page';
import { shown } from '../pages';
import type { SharePlace } from '../share';
import { colors, space } from '../theme';
import { editorOpen } from '../unsaved';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { live, treeChanged, treeOptions, type PagesTools } from './PagesTab';
import { loadPlaces, pathText, placeKey } from './places';

type Making = 'page' | 'folder' | 'template';

/** What was made, for the tabs to open: a page in its editor, or a folder's tree. */
export type Made =
  | { kind: 'page'; spaceId: SpaceId; pageId: PageId; name: string }
  | { kind: 'folder'; spaceId: SpaceId; folderId: FolderId; name: string };

/** A template's copy was asked for, and the server may have made the page before it failed. */
class MayBeMade extends Error {
  constructor(cause: unknown) {
    super('The page may have been made', { cause });
  }
}

/** Asked for while the server can't be reached: nothing was sent. */
class NeedsServer extends Error {}

/** The template changed since it was shown, or this person now reads it only: nothing was made. */
class TemplateChanged extends Error {}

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
  if (error instanceof TemplateChanged) return tools.words.newTab.templateChanged;
  if (error instanceof ApiError && error.code === 'unauthenticated') return null;
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  return tools.words.newTab.failed;
}

/**
 * The New tab (#1240), as Navigation B planned it: New page, New folder and
 * New page from template…, as the web's sidebar makes them. Each asks
 * where it goes, among every place the person can make pages (`loadPlaces`,
 * folders made on this phone too), and its title or name. A page or
 * folder goes through the page writer, as the web's do: offline, or with
 * no answer, it is made on this phone and sent once the server answers. A
 * page made opens in the editor; a folder, its tree. From a template needs
 * the server, as on the web. While an editor is open, nothing is made: it
 * shows, to be left first, as one editor at a time is open.
 */
export function NewTab({ tools, opened }: { tools: PagesTools; opened: (made: Made) => void }) {
  const { words, connection } = tools;
  const [making, setMaking] = useState<Making | null>(null);
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const reachable = online && tools.confirmed;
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
    <ScrollView testID="new" contentContainerStyle={styles.list}>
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
  const { words, ctx, library } = tools;
  const queries = useQueryClient();
  const [places, setPlaces] = useState<SharePlace[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  const toolsNow = useRef(tools);
  toolsNow.current = tools;
  // Loaded again once the server answers, whose word stands over what's kept.
  const online = live(tools);
  const loads = useRef(0);
  const defaulted = useRef(false);
  useEffect(() => {
    loads.current += 1;
    const mine = loads.current;
    const current = () => !gone.current && mine === loads.current;
    void loadPlaces(toolsNow.current).then(
      ({ places: found, home }) => {
        if (!current()) return;
        setPlaces(found);
        const first =
          found.find((each) => each.spaceId === home && each.folderId === null) ?? found[0];
        // The home space's top is chosen first, once. A place chosen that
        // is gone since is let go, for the person to choose again, never
        // another chosen for them, which might be read by others.
        const defaulting = !defaulted.current;
        if (first) defaulted.current = true;
        setChosen((now) =>
          defaulting && now === null
            ? first
              ? placeKey(first)
              : null
            : now !== null && found.some((each) => placeKey(each) === now)
              ? now
              : null,
        );
      },
      (error: unknown) => {
        if (!current()) return;
        if (failureText(error, toolsNow.current) === null) toolsNow.current.signedOut();
        else setPlaces([]);
      },
    );
  }, [online]);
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
    const where = place ? pathText(place, words) : '';
    try {
      const made = await work();
      if (gone.current) return;
      await treeChanged(queries, made.spaceId);
      tools.keepSpace(made.spaceId);
      if (gone.current) return;
      // An editor opened meanwhile stays as it is: what was made is said, not
      // opened over it. A system alert outlives a lock, so it names nothing.
      if (editorOpen()) {
        Alert.alert(words.newTab.madeIn);
        done(null);
        return;
      }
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

  const create = () => {
    const typed = nameOf(name);
    if (!place || typed === null) return;
    const spaceId = place.spaceId as SpaceId;
    const writer = library.pageWriter(ctx, () => live(toolsNow.current));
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
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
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
                  onPress={() => setChosen(key)}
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
            <Text style={styles.label}>
              {making === 'folder' ? words.newTab.name : words.newTab.title}
            </Text>
            <TextInput
              testID="new-name"
              style={styles.input}
              value={name}
              onChangeText={setName}
              maxLength={NAME_LIMIT}
              editable={!busy}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={create}
              accessibilityLabel={making === 'folder' ? words.newTab.name : words.newTab.title}
            />
            {problem && <Problem>{problem}</Problem>}
            <Button
              testID="new-create"
              label={making === 'folder' ? words.newTab.folderSubmit : words.newTab.pageSubmit}
              busy={busy}
              disabled={!place || nameOf(name) === null}
              onPress={create}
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
  const { words, library } = tools;
  const tree = useQuery(treeOptions(tools, place.spaceId as SpaceId));
  const templates = useMemo(
    () => (tree.data ? templatesOf(tree.data, library.templates, words.pages.untitled) : null),
    [tree.data, library, words],
  );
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

/**
 * The picked template's fields and the new page's title, as the web's:
 * its version asked for afresh (the tree's heads may be from before its last
 * save), its draft, or for a reader its publication; the title follows the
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
  const { words, library, ctx } = tools;
  const spaceId = place.spaceId as SpaceId;
  const ref = { spaceId, pageId: template.pageId };
  const info = useQuery({
    queryKey: ['template', spaceId, template.pageId, 'info'],
    queryFn: () => library.loadPage(ctx, template.pageId),
    staleTime: 0,
  });
  // Only heads asked for since it was picked, as the web's: a cached
  // answer may be from before the template's last save, and one whose
  // refresh failed may be too.
  const heads = info.isFetchedAfterMount && !info.isError ? info.data?.heads : undefined;
  const latest = heads ? ((heads.draftHead ?? heads.publishedHead) as RevisionId | null) : null;
  const audience = heads?.draftHead ? 'draft' : 'published';
  const version = useQuery({
    queryKey: ['template', spaceId, template.pageId, audience, latest],
    queryFn: () => library.openRevisionOf(ctx, ref, audience, latest as RevisionId),
    enabled: latest !== null,
    staleTime: Infinity,
  });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [title, setTitle] = useState<string | null>(null);
  // One time for the title and the page, when the template was picked.
  const [now] = useState(() => new Date());
  const opened = version.data?.opened;
  const payload = opened?.kind === 'current' ? opened.payload : null;
  const fields = useMemo(
    () => (payload ? library.templates.templateFields(payload.title, payload.markdown) : []),
    [payload, library],
  );
  const failed = info.isError || version.isError;
  useEffect(() => {
    const error = info.error ?? version.error;
    if (error instanceof ApiError && error.code === 'unauthenticated') tools.signedOut();
  }, [info.error, version.error, tools]);
  if (heads && !latest) return <Text style={styles.detail}>{words.newTab.templateEmpty}</Text>;
  if (!version.data) {
    return failed ? (
      <Problem>{words.newTab.loadFailed}</Problem>
    ) : (
      <ActivityIndicator color={colors.primary} />
    );
  }
  if (!payload) return <Text style={styles.detail}>{words.newTab.templateNewer}</Text>;
  const asked = Object.fromEntries(fields.map((f) => [f.key, typed[f.key] ?? f.initial]));
  const values = { me: tools.accountName, asked, now };
  const shownTitle = title ?? suggestedTitle(library.templates, payload.title, values);
  const template_ = version.data;
  const create = () => {
    const name = nameOf(shownTitle);
    if (name === null) return;
    void make(async () => {
      // It copies on the server: offline, nothing is sent.
      if (!live(tools)) throw new NeedsServer();
      // The version shown is copied only if it is still the one this person
      // sees, asked afresh now: a save since, or access changed to reader,
      // means looking at it again.
      const now = (await library.loadPage(ctx, template.pageId)).heads;
      if ((now.draftHead ?? now.publishedHead) !== latest) {
        void info.refetch();
        throw new TemplateChanged();
      }
      const filledIn = { ...values, title: name };
      let pageId: PageId;
      try {
        pageId = await library.templates.createFromTemplate(ctx, {
          spaceId,
          parentId: place.folderId,
          template: template_,
          title: name,
          markdown: library.templates.fillTemplate(payload.markdown, filledIn),
        });
      } catch (error) {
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
        onChangeText={setTitle}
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
            value={asked[field.key] ?? ''}
            editable={!busy}
            onChangeText={(text) => setTyped((current) => ({ ...current, [field.key]: text }))}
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

const styles = StyleSheet.create({
  list: { padding: space.medium, gap: space.small },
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
});
