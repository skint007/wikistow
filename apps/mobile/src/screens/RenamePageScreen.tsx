import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DraftOnly, Renamed } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
} from 'react-native';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown } from '../pages';
import { noteActivity } from '../activity';
import { heldText } from '../publishing';
import { renameHere, RenameUncertain } from '../rename-page';
import { showNotice } from './Notice';
import { space, themed, useColors } from '../theme';
import { onWithdrawn, takenAway, withdrawnCount } from '../withdrawals';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { live, type PageInfoOf, type PagesParams, type PagesTools } from './PagesTab';
import { checkedNow, checkedUnder } from '../trust-checked';
import { useTitleUnder, useTrustNow } from './trust-now';

type Props = NativeStackScreenProps<PagesParams, 'Rename'> & {
  tools: PagesTools;
  pageInfo: PageInfoOf;
};

/** What a rename says will happen, before Save, as the web's dialog says it. */
function beforeText(words: Words, why: DraftOnly | null): string {
  const said = words.pageRename;
  switch (why) {
    case null:
      return said.beforePublishes;
    case 'draft-changes':
      return said.beforeDraftChanges;
    case 'draft-restored':
      return said.beforeDraftRestored;
    case 'unpublished':
      return said.beforeUnpublished;
    case 'public-link':
      return said.beforePublicLink;
  }
}

/** What a rename that didn't do what was said says instead, or null (`renamedReason`). */
function afterText(words: Words, reason: string | null): string | null {
  const said = words.pageRename;
  switch (reason) {
    case 'published':
      return said.afterPublished;
    case 'title-unpublished':
      return said.afterTitleUnpublished;
    case 'changed-meanwhile':
      return said.afterChangedMeanwhile;
    case 'public-link':
      return said.afterPublicLink;
    case 'unpublished':
      return said.afterUnpublished;
    default:
      return null;
  }
}

/**
 * A page's Rename… (#1241), from its menu, as the web's dialog renames it
 * (`page-rename.tsx`, the client library's `page-rename.ts`): a new title,
 * saved in a draft, and published where that publishes nothing else; on
 * this phone offline, sent with the rest. The page is read as the reader
 * reads it (`pageInfo`), so access taken away is followed: once the person
 * may no longer edit it, the screen goes back. One action at a time on the
 * page (`page-running.ts`), Publish and Unpublish with it.
 */
export function RenamePageScreen({ route, navigation, tools, pageInfo }: Props) {
  const colors = useColors();
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const { spaceId, pageId, trustAt } = route.params;
  // The title it was given, only while the phone trusts what it did as that
  // was checked (#1479): after a narrowing, the page goes unnamed.
  const title = useTitleUnder(ctx, route.params.title, trustAt) ?? '';
  const trustNow = useTrustNow(ctx);
  const page = { spaceId, pageId };
  const queries = useQueryClient();
  const reachable = useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  // Under the page's key, so the space's changes read it again, as an open page.
  const info = useQuery({
    // This opening's own, so a refusal read in an earlier one never closes it.
    queryKey: ['page', spaceId, pageId, 'rename', route.key],
    queryFn: ({ signal }) => pageInfo(tools, spaceId, pageId, signal),
    staleTime: 0,
  });
  // Under the page's key too, so the space's changes, as a link made or
  // ended, read them again.
  const links = useQuery({
    queryKey: ['page', spaceId, pageId, 'rename-links'],
    queryFn: () => library.publicLinks(ctx, spaceId),
    enabled: reachable,
  });
  useSyncExternalStore(onWithdrawn, withdrawnCount);
  useSyncExternalStore(onRunning, runningChanges);
  const found = info.data?.kind === 'info' ? info.data : null;
  // The title it starts from is the draft's as it is now, read for the
  // draft head the page has, never one listed or shown before: a save
  // meanwhile reads it again, so Save never writes back an older title.
  const draftHead = found?.info.heads.draftHead ?? null;
  const draft = useQuery({
    // Read again under each count of whom the phone trusts, so a narrowing
    // never leaves a read checked before as the last one (#1479).
    queryKey: ['page', spaceId, pageId, 'rename-draft', draftHead, trustNow],
    // With what the phone trusted as it was checked (#1479).
    queryFn: () =>
      checkedNow(
        () => ctx.trust,
        async (trustAt) => {
          const revision = await library.openRevisionOf(ctx, page, 'draft', draftHead as never);
          return {
            title: revision.opened.kind === 'current' ? revision.opened.payload.title : null,
            trustAt,
          };
        },
      ),
    enabled: draftHead !== null,
    staleTime: Infinity,
    // The title shown before stands while a newer draft's is read.
    placeholderData: keepPreviousData,
  });
  // The draft's title, not one checked before whom the phone trusts
  // narrowed: the form waits while it is read again, keeping what was typed.
  const draftTitle =
    draft.data && checkedUnder(draft.data.trustAt, trustNow) ? draft.data.title : undefined;
  const taken = takenAway(ctx, pageId);
  // Not theirs to rename now: refused, moved to reader since it was read,
  // or a reader, or moved to another space.
  const away =
    info.data?.kind === 'moved' ||
    (found !== null &&
      (found.info.role === 'reader' ||
        // A rename publishes: an editor who can't publish has none (`mayRename`).
        !found.info.canPublish ||
        found.info.spaceId !== spaceId ||
        (taken !== undefined && taken.at > found.asked))) ||
    // A refusal, as the reader takes one: not an answer it couldn't read, as
    // a proxy's own error page, which says nothing of access.
    (info.error instanceof ApiError &&
      [403, 404, 410].includes(info.error.status) &&
      info.error.code !== 'unreadable-response');
  // The session ended, whichever read found it: the phone signs out, as anywhere.
  const ended = [info.error, draft.error, links.error].some(
    (error) => error instanceof ApiError && error.code === 'unauthenticated',
  );
  useEffect(() => {
    if (ended) tools.signedOut();
  }, [ended, tools]);
  // Back from this screen itself, wherever the stack is now: another page
  // opened meanwhile, from Search, stays where it is.
  const leave = () => {
    const state = navigation.getState();
    const routes = state.routes.filter((each) => each.key !== route.key);
    if (routes.length === state.routes.length) return;
    navigation.reset({ ...state, routes, index: routes.length - 1 });
  };
  // Gone back to once it is in front again, if it went while another tab was.
  const focused = useIsFocused();
  useEffect(() => {
    if (away && focused) leave();
  }, [away, focused, navigation]);
  // What the person typed, over the draft's title as it is now until they do.
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [told, setTold] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  // Not the name of a page the server took away.
  useEffect(() => {
    navigation.setOptions({
      title: away
        ? ''
        : filled(words.pageRename.title, { name: isolated(shown(title || words.pages.untitled)) }),
    });
  }, [navigation, words, title, away]);
  const busy = runningOn(ctx, pageId) === 'rename';
  const otherRunning = runningOn(ctx, pageId) !== null && !busy;
  // Its draft's title read, or why not. Once shown, the form stays while
  // the draft is read again, as after someone's save: what the person typed
  // stays as typed, and only what they typed is ever saved.
  if (
    !found ||
    away ||
    found.info.heads.draftHead === null ||
    draftTitle === undefined ||
    draftTitle === null ||
    draft.isError
  ) {
    const failed = !away && (info.isError || draft.isError);
    return (
      <ScrollView contentContainerStyle={styles.list}>
        {failed ? (
          <>
            <Problem>{words.pages.failed}</Problem>
            <Button
              testID="rename-page-retry"
              label={words.edit.tryAgain}
              onPress={() => void (info.isError ? info.refetch() : draft.refetch())}
            />
          </>
        ) : found && !away && found.info.heads.draftHead === null ? (
          // No draft of its own, as a copy published from another page.
          <Text style={styles.hint}>{words.pageRename.noDraft}</Text>
        ) : found && !away && draftTitle === null ? (
          <Text style={styles.hint}>{words.pages.newerFormat}</Text>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
      </ScrollView>
    );
  }
  const { heads } = found.info;
  // Unknown while the page's links aren't loaded, as offline: the publish
  // waiting checks them as it is sent.
  const linked = links.data ? links.data.some((link) => link.pageId === pageId) : null;
  const said = library.rename.draftOnly(heads, linked);
  // Nothing to start from until the draft's title is read.
  const value = typed ?? draftTitle;
  const shownTitle = value === null ? null : library.rename.titleOf(value);

  const save = () => {
    // Untouched, nothing is saved: a title the person didn't type never
    // goes over the draft's, whatever someone saved since it was read.
    if (typed === null) {
      leave();
      return;
    }
    const next = value === null ? null : library.rename.titleOf(value);
    if (next === null || !startOn(ctx, pageId, 'rename')) return;
    setProblem(null);
    const known = { heads, linked };
    void renameHere({
      live: () => live(tools),
      waiting: async () => ((await ctx.keptContent?.queue.waitingNow(pageId)) ?? []).length > 0,
      sendsFirst: () => new library.rename.RenameSendsFirst(),
      online: (wrote) =>
        library.rename.renamePage(
          library.rename.operations(ctx, page, {
            wrote,
            publicLink: async () =>
              (await library.publicLinks(ctx, spaceId)).some((link) => link.pageId === pageId),
          }),
          next,
        ),
      onDevice: () => library.rename.onDevice(ctx, page, next, known),
    })
      .then((renamed: Renamed) => {
        const note = afterText(words, library.rename.renamedReason(renamed, said));
        // Left while it ran: what there is to say goes in the notice, not lost.
        if (gone.current) {
          if (note) showNotice({ ctx, message: note });
          return;
        }
        if (note) setTold(note);
        else leave();
      })
      .catch((error: unknown) => {
        const text = failure(error);
        if (text === null) {
          tools.signedOut();
          return;
        }
        if (gone.current) showNotice({ ctx, message: text, failed: true });
        else setProblem(text);
      })
      .finally(() => {
        doneOn(ctx, pageId);
        void queries.invalidateQueries({ queryKey: ['page', spaceId] });
        void queries.invalidateQueries({ queryKey: ['tree', spaceId] });
        void queries.invalidateQueries({ queryKey: ['queue'] });
      });
  };

  /** What a failure says, in the web's words; null once the session ended. */
  const failure = (error: unknown): string | null => {
    const said_ = words.pageRename;
    if (error instanceof ApiError && error.code === 'unauthenticated') return null;
    if (error instanceof ApiError && error.code === 'stale-head') return said_.stale;
    if (error instanceof library.rename.NoDraftToRename) return said_.noDraft;
    if (error instanceof library.rename.RenameNeedsQueue) return said_.noQueue;
    if (error instanceof library.rename.RenameSendsFirst) return words.manage.sendsFirst;
    if (error instanceof RenameUncertain) {
      const reason = failure(error.cause);
      return reason === null ? null : filled(said_.uncertain, { error: reason });
    }
    if (noAnswer(error)) return filled(words.pages.unreachable, { server: tools.server });
    return heldText(words, error) ?? words.trash.failed;
  };

  if (told) {
    return (
      <ScrollView testID="rename-page" contentContainerStyle={styles.list}>
        <Text style={styles.heading} accessibilityRole="header">
          {words.pageRename.renamed}
        </Text>
        <Text testID="rename-page-told" style={styles.hint} accessibilityRole="alert">
          {told}
        </Text>
        <Button testID="rename-page-done" label={words.pageRename.done} onPress={() => leave()} />
      </ScrollView>
    );
  }
  return (
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        testID="rename-page"
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.hint}>
          {beforeText(words, said)}
          {reachable ? '' : ` ${words.manage.savedHere}`}
        </Text>
        <Text style={styles.label}>{words.pageRename.label}</Text>
        <TextInput
          testID="rename-page-title"
          style={styles.input}
          value={value ?? ''}
          onChangeText={(text) => {
            noteActivity();
            setTyped(text);
          }}
          maxLength={200}
          editable={!busy && value !== null}
          autoFocus
          selectTextOnFocus
          returnKeyType="done"
          onSubmitEditing={save}
          accessibilityLabel={words.pageRename.label}
        />
        {problem && <Problem>{problem}</Problem>}
        <Button
          testID="rename-page-save"
          label={words.pageRename.save}
          busy={busy}
          disabled={shownTitle === null || otherRunning}
          onPress={save}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  list: { padding: space.medium, gap: space.small },
  heading: { fontSize: 22, fontWeight: '800', color: colors.foreground },
  hint: { fontSize: 14, lineHeight: 20, color: colors.muted },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: space.small },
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
