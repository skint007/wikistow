import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import type { SpaceId } from '@wikistow/contracts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  crossesShare,
  foldersUnder,
  moveDestinations,
  nodeName,
  stoppedFolders,
  waitingFor,
  type Destination,
} from '../manage';
import {
  copyDestinations,
  copyNotes,
  moveNotes,
  moveWay,
  notesText,
  spacesToOffer,
  unreadableText,
  type Chosen,
  type OfferedSpace,
} from '../moves';
import { isolated, openedName, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import {
  copyFailureText,
  copyTo,
  moveFailureText,
  moveTo,
  running,
  Stopped,
  unreadableOf,
  type Running,
} from './node-actions';
import { showNotice } from './Notice';
import { Button, Problem } from './parts';
import {
  queueQuery,
  sharedOptions,
  shownData,
  spacesOptions,
  treeOptions,
  useOwnerActs,
  type PagesParams,
  type PagesTools,
} from './PagesTab';

type Props = NativeStackScreenProps<PagesParams, 'Move'> & { tools: PagesTools };

/** A place as the person reads it: the top of the space by its name, or the folders' names from the top. */
export const placeText = (
  words: Words,
  to: Destination,
  spaceName: string | null,
  /** In a sentence, as the notice says it, or as the list names it. */
  inSentence = false,
): string =>
  to.parentId === null
    ? filled(inSentence ? words.manage.topIn : words.manage.top, {
        space: isolated(spaceName ?? words.pages.space),
      })
    : to.path.map(isolated).join(' › ');

/** Whether a failed preview is someone's change meanwhile, as the web's `isStale`. */
const staleError = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === 'stale-head' ||
    error.code === 'key-version' ||
    error.code === 'permission-version');

// Worked out once for what was picked, and again only by Look again.
const ONCE = {
  gcTime: 0,
  staleTime: Infinity,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

/**
 * Move to… and Copy to… (#1241), in one step, as the web's Move dialog
 * (`move-dialog.tsx`): a space, its own first, then where in it it goes,
 * then Move or Copy. A move within its own space goes where the web's
 * `moveDestinations` allows; one across a shared folder's edge is worked
 * out first (`previewMove`), so who gains access, and the agents' folders
 * it ends, show before Move is pressed. A copy, or a move into another
 * space, which only an owner of this space makes (ADR 0007, decision 2),
 * goes anywhere the person can make pages, worked out first too
 * (`previewCopy`), with what it ends. Offline, or after a change waiting
 * here, a move stays in its space and its share. The place picked stays
 * picked only while it is offered. Move or Copy closes the screen at once,
 * and the notice carries it, with Stop for a copy, then Undo.
 */
export function MoveScreen({ route, navigation, tools }: Props) {
  const colors = useColors();
  const styles = useStyles();
  const { words, connection, library, ctx } = tools;
  const acting = route.params;
  const queries = useQueryClient();
  const [action, setAction] = useState<'move' | 'copy'>(acting.copy ? 'copy' : 'move');
  const copy = action === 'copy';
  const sourceQuery = useQuery(treeOptions(tools, acting.spaceId));
  // As the tree screen shows it: not what the server since refused or took
  // away, nor offline what the phone no longer keeps.
  const source = shownData(sourceQuery);
  const queue = useQuery(queueQuery(tools));
  const entries = useMemo(() => queue.data ?? [], [queue.data]);
  const owner = useOwnerActs(tools, acting.spaceId, source?.space?.role === 'owner');
  const spacesQuery = useQuery(spacesOptions(tools, queries));
  const sharedQuery = useQuery(sharedOptions(tools));
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const offline = !(online && tools.confirmed);
  // Where it is now, as the tree shows it, which may differ from where its sheet saw it.
  const listed =
    acting.kind === 'folder'
      ? source?.folders.find((each) => each.id === acting.id)
      : source?.pages.find((each) => each.id === acting.id);
  const node = useMemo(
    () => (listed ? { id: acting.id, kind: acting.kind, parentId: listed.parentId } : null),
    [listed, acting.id, acting.kind],
  );
  const item = waitingFor(entries, acting.id);
  // A move waiting on this phone stays in this space (#331), as does one offline.
  const local = offline || item !== 'none';
  const sourceName =
    source?.space && openedName(source.space.metadata) !== null
      ? shown(openedName(source.space.metadata) ?? '')
      : null;
  const spaces = shownData(spacesQuery);
  const shared = shownData(sharedQuery);
  const choices = useMemo(
    () => spacesToOffer({ spaces: spaces ?? [], shared: shared ?? [] }, acting.spaceId),
    [spaces, shared, acting.spaceId],
  );
  // Only an owner moves it into another space; offline, or after a change waiting here, not at all.
  const offered = !copy && (!owner || local) ? choices.slice(0, 1) : choices;
  const [toSpace, setToSpace] = useState<SpaceId>(acting.spaceId);
  const chosenSpace: OfferedSpace | undefined = offered.find((each) => each.spaceId === toSpace);
  // A space picked that is no longer offered, as once offline: back to this
  // one, with nothing picked in it, saying so until another is picked.
  const [spaceLost, setSpaceLost] = useState(false);
  useEffect(() => {
    if (chosenSpace !== undefined) return;
    setToSpace(acting.spaceId);
    setPicked(null);
    setLostPick(false);
    setSpaceLost(true);
  }, [chosenSpace, acting.spaceId]);
  const sameSpace = toSpace === acting.spaceId;
  const within = !copy && sameSpace;
  const destQuery = useQuery({
    ...treeOptions(tools, toSpace),
    enabled: chosenSpace !== undefined,
  });
  const dest = sameSpace ? source : shownData(destQuery);
  const places = useMemo(() => {
    if (!source || !node) return source ? [] : null;
    const waiting = (id: string | null) => waitingFor(entries, id);
    if (within) {
      return moveDestinations(source, node, { owner, stopped: stoppedFolders(entries) }).filter(
        (each) =>
          moveWay(offline, item, waiting(each.parentId), crossesShare(source, node, each.parentId))
            .route !== null,
      );
    }
    if (!dest) return null;
    // A copy in its own space goes anywhere but inside itself.
    const inside =
      sameSpace && node.kind === 'folder' ? foldersUnder(dest, node.id) : new Set<string>();
    return copyDestinations(dest, inside, waiting);
  }, [source, node, within, dest, sameSpace, entries, owner, offline, item]);
  // This space by its own name, or for someone who holds only folders of it, the shared folder's.
  const thisName = sourceName ?? choices[0]?.name ?? null;
  const destName = sameSpace ? thisName : (chosenSpace?.name ?? null);

  const [picked, setPicked] = useState<string | null>(null);
  const keyOf = (to: Destination) => to.parentId ?? '';
  const place = places?.find((each) => keyOf(each) === picked) ?? null;
  // A place picked that the list no longer offers is let go, not picked again if it comes back.
  // Said until the person picks again: the place picked went.
  const [lostPick, setLostPick] = useState(false);
  const offeredNow = place !== null || picked === null || places === null;
  useEffect(() => {
    if (offeredNow) return;
    setPicked(null);
    setLostPick(true);
  }, [offeredNow]);
  const [busy, setBusy] = useState(false);

  // Named as the tree shows it now: nothing, once it lists it no more.
  const current = nodeName(source, acting, {
    folder: words.pages.unreadableFolder,
    page: words.pages.untitled,
  });
  useEffect(() => {
    navigation.setOptions({
      title:
        current === null
          ? ''
          : filled(copy ? words.moves.titleCopy : words.moves.titleMove, {
              name: isolated(shown(current)),
            }),
    });
  }, [navigation, words, current, copy]);

  // How a move within its space goes there now.
  const crosses =
    within &&
    place !== null &&
    node !== null &&
    source !== undefined &&
    crossesShare(source, node, place.parentId);
  const way =
    within && place ? moveWay(offline, item, waitingFor(entries, place.parentId), crosses) : null;
  const movePreview = useQuery({
    queryKey: ['move-preview', route.key, acting.id, place?.parentId ?? null],
    queryFn: () =>
      library.manage.previewMove(ctx, {
        spaceId: acting.spaceId,
        nodeId: acting.id,
        parentId: place?.parentId ?? null,
      }),
    enabled: crosses && way?.route === 'server',
    ...ONCE,
  });
  // A copy acts on what the server has, so it needs the server, and what waits here goes first.
  const copyHeld = !within && (offline ? 'needsConnection' : item !== 'none' ? 'sendsFirst' : null);
  const copyPreview = useQuery({
    queryKey: ['copy-preview', route.key, action, acting.id, toSpace, place?.parentId ?? null],
    queryFn: () =>
      library.manage.previewCopy(ctx, {
        kind: action,
        source: { spaceId: acting.spaceId, nodeId: acting.id },
        destination: { spaceId: toSpace, parentId: place?.parentId ?? null },
      }),
    enabled: !within && place !== null && copyHeld === null,
    ...ONCE,
  });
  const previewError = crosses ? movePreview.error : !within ? copyPreview.error : null;
  // Refused for want of a session, anywhere here: the phone signs out.
  const failures = [sourceQuery.error, destQuery.error, spacesQuery.error, previewError];
  const signedOut = failures.some(
    (failed) => failed instanceof ApiError && failed.code === 'unauthenticated',
  );
  useEffect(() => {
    if (signedOut) tools.signedOut();
  }, [signedOut, tools]);

  const movesShown = crosses ? movePreview.data : undefined;
  const copyShown = !within ? copyPreview.data : undefined;
  const unreadable = movesShown ? unreadableOf(movesShown) : 0;
  const notes = movesShown
    ? notesText(words, moveNotes(words, source, movesShown, destName ?? words.sharing.thisSpace))
    : copyShown
      ? notesText(
          words,
          copyNotes(words, dest, copyShown, destName ?? words.sharing.thisSpace, spaces),
        )
      : [];
  // What it says is what goes: never while it is worked out again, as after
  // the app comes back to the front, nor after that failed, when its notes
  // aren't shown.
  const settled = (query: { isFetching: boolean; isError: boolean }) =>
    !query.isFetching && !query.isError;
  const ready =
    place !== null &&
    !busy &&
    (within
      ? way?.route === 'device' ||
        (way?.route === 'server' &&
          (!crosses || (movesShown !== undefined && settled(movePreview) && unreadable === 0)))
      : copyHeld === null && copyShown !== undefined && settled(copyPreview));
  const checking =
    place !== null &&
    ((crosses && way?.route === 'server' && movePreview.isFetching) ||
      (!within && copyHeld === null && copyPreview.isFetching));
  const previewText =
    previewError === null || previewError === undefined
      ? null
      : staleError(previewError)
        ? words.moves.changedSince
        : crosses
          ? moveFailureText(tools, previewError, acting.kind)
          : copyFailureText(tools, previewError, copy, false);

  /** Leave by this screen's own route, wherever the stack is now: never what is on top instead. */
  const leave = () => {
    const now = navigation.getState();
    const routes = now.routes.filter((each) => each.key !== route.key);
    if (routes.length < now.routes.length) {
      navigation.reset({ ...now, routes, index: routes.length - 1 });
    }
  };

  // While a move worked out first, or a copy, runs on this screen: how far
  // it has got, and Stop while it still stops.
  const [progress, setProgress] = useState<{ text: string; stop: (() => void) | null } | null>(
    null,
  );
  const mounted = useRef(true);
  // What the notice says if the person leaves while it runs: it goes on behind.
  const going = useRef<string | null>(null);
  useEffect(
    () => () => {
      mounted.current = false;
      if (going.current !== null) showNotice({ ctx, message: going.current, running: true });
    },
    [ctx],
  );

  /**
   * How a move or copy that runs on this screen tells how it goes, as the
   * web's dialog does: how far it has got here, with Stop where `stop` is
   * given, until its finish is sent. Then the screen goes, and the notice
   * says how it went. Left meanwhile, it goes on behind, the notice saying
   * so, without Stop, as the web's quiet moves.
   */
  const onScreen = (message: string, stop: (() => void) | null): Running => {
    // Once pressed, Stop doesn't come back while it stops, as the web's `stopAsked`.
    let asked = false;
    const stopNow =
      stop &&
      (() => {
        asked = true;
        stop();
      });
    going.current = message;
    setProgress({ text: message, stop: stopNow });
    return {
      progress: (text, stoppable = true) => {
        if (mounted.current) setProgress({ text, stop: stoppable && !asked ? stopNow : null });
      },
      finish: (next) => {
        going.current = null;
        showNotice(next);
        if (mounted.current) leave();
      },
    };
  };

  /**
   * Move or Copy. A move that keeps who can read it closes this screen at
   * once, and goes on behind it, as the phone's moves did before: the
   * notice says it is moving, then where it went, with Undo. A move across
   * a share's edge, a copy and a move into another space, which take a
   * while, run here, as the web's dialog runs them, saying how far they
   * have got, a copy with Stop; then the screen goes, and the notice says
   * where it went, with Undo, or what went wrong.
   */
  const go = () => {
    if (!ready || !place || !source) return;
    setBusy(true);
    const here = { tools, queries, tree: source, entries };
    const name = isolated(shown(current ?? acting.name));
    if (within) {
      const where = placeText(words, place, thisName, true);
      const moving = filled(words.manage.moving, { name });
      let notice: Running;
      if (crosses) notice = onScreen(moving, null);
      else {
        leave();
        notice = running(tools, moving);
      }
      void moveTo(here, acting, place, where, { shown: movesShown, notice }).catch(
        (error: unknown) => {
          const text = moveFailureText(tools, error, acting.kind);
          if (text === null) tools.signedOut();
          else notice.finish({ ctx, message: text, failed: true });
        },
      );
      return;
    }
    if (!copyShown || !dest || !chosenSpace) return;
    const stop = new AbortController();
    const notice = onScreen(
      filled(copy ? words.moves.copying : words.manage.moving, { name }),
      () => stop.abort(),
    );
    const to: Chosen = {
      spaceId: toSpace,
      spaceName: destName ?? words.sharing.thisSpace,
      place,
    };
    // The pages a refusal names, by the names the preview opened them by.
    const names = new Map(
      copyShown.nodes.map((each) => [
        each.sourceId,
        shown(each.name?.trim() || words.pages.untitled),
      ]),
    );
    void copyTo(here, acting, copyShown, to, {
      notice,
      signal: stop.signal,
      ownsDestination: dest.space?.role === 'owner',
    }).catch((error: unknown) => {
      if (error instanceof Stopped) {
        notice.finish({ ctx, message: copy ? words.moves.stoppedCopy : words.moves.stoppedMove });
        return;
      }
      const text = copyFailureText(tools, error, copy);
      if (text === null) {
        going.current = null;
        return tools.signedOut();
      }
      const refused = error instanceof library.manage.PagesRefused ? error : null;
      const list = refused
        ? `${refused.reason === 'published-elsewhere' ? words.moves.toDetach : words.moves.nothingToCopy}: ${refused.pageIds
            .map((id) => isolated(names.get(id) ?? words.pages.untitled))
            .join(words.sharing.listSeparator)}`
        : null;
      notice.finish({ ctx, message: list ? `${text}\n${list}` : text, failed: true });
    });
  };

  const spaceLabel = (each: OfferedSpace) =>
    each.spaceId === acting.spaceId
      ? thisName === null
        ? words.sharing.thisSpace
        : filled(words.moves.thisSpace, { name: isolated(thisName) })
      : each.folderOnly
        ? filled(words.moves.sharedFolder, { name: isolated(each.name ?? '') })
        : isolated(each.name ?? '');
  const otherSpacesFailed = spacesQuery.isError && !spaces;
  const destFailed = !sameSpace && destQuery.isError && !dest;

  return (
    <ScrollView testID="move" contentContainerStyle={styles.list}>
      <Text style={styles.hint}>
        {copy
          ? acting.kind === 'folder'
            ? words.moves.describeCopyFolder
            : words.moves.describeCopyPage
          : acting.kind === 'folder'
            ? words.moves.describeMoveFolder
            : words.moves.describeMovePage}
      </Text>
      {offered.length > 1 && (
        <>
          <Text style={styles.label} accessibilityRole="header">
            {words.moves.spaceLabel}
          </Text>
          <View style={styles.group}>
            {offered.map((each, index) => {
              const on = each.spaceId === toSpace;
              return (
                <Pressable
                  key={each.spaceId}
                  testID={`move-space-${each.spaceId}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, disabled: busy }}
                  disabled={busy}
                  onPress={() => {
                    if (on) return;
                    setToSpace(each.spaceId);
                    setPicked(null);
                    setLostPick(false);
                    setSpaceLost(false);
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    index < offered.length - 1 && styles.divided,
                    pressed && styles.pressed,
                  ]}
                >
                  <Ionicons
                    name={on ? 'radio-button-on' : 'radio-button-off'}
                    size={20}
                    color={on ? colors.primary : colors.muted}
                  />
                  <Text style={[styles.rowText, styles.grow]}>{spaceLabel(each)}</Text>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
      {spaceLost && <Problem>{words.moves.spaceGone}</Problem>}
      {otherSpacesFailed && (
        <View style={styles.note}>
          <Problem>{words.moves.otherSpacesFailed}</Problem>
          <Button
            testID="move-spaces-again"
            quiet
            label={words.moves.lookAgain}
            onPress={() => {
              void spacesQuery.refetch();
              void sharedQuery.refetch();
            }}
          />
        </View>
      )}
      {!copy && source && source.space?.role !== 'owner' && !local && choices.length > 1 && (
        <View style={styles.note}>
          <Text style={styles.hint}>{words.moves.ownerOnly}</Text>
          <Button
            testID="move-copy-instead"
            quiet
            label={words.moves.copyInstead}
            disabled={busy}
            onPress={() => {
              setAction('copy');
              setPicked(null);
              setLostPick(false);
            }}
          />
        </View>
      )}
      {chosenSpace !== undefined && (
        <>
          {offered.length > 1 && (
            <Text style={styles.label} accessibilityRole="header">
              {words.moves.folderLabel}
            </Text>
          )}
          {places === null ? (
            sourceQuery.isError || destFailed ? (
              <View style={styles.note}>
                <Problem>{destFailed ? words.moves.foldersFailed : words.pages.failed}</Problem>
                <Button
                  testID="move-folders-again"
                  quiet
                  label={words.moves.lookAgain}
                  onPress={() => void (destFailed ? destQuery.refetch() : sourceQuery.refetch())}
                />
              </View>
            ) : (
              <ActivityIndicator color={colors.primary} />
            )
          ) : places.length === 0 ? (
            <Text style={styles.hint}>
              {within && offline
                ? words.moves.nowhereOffline
                : within
                  ? words.moves.nowhereShared
                  : words.moves.nowhereToMake}
            </Text>
          ) : (
            <View style={styles.group}>
              {places.map((each, index) => {
                const key = keyOf(each);
                const on = key === picked;
                return (
                  <Pressable
                    key={key || 'top'}
                    testID={`move-to-${key || 'top'}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on, disabled: busy }}
                    disabled={busy}
                    onPress={() => {
                      setPicked(key);
                      setLostPick(false);
                      setSpaceLost(false);
                    }}
                    style={({ pressed }) => [
                      styles.row,
                      index < places.length - 1 && styles.divided,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons
                      name={on ? 'radio-button-on' : 'radio-button-off'}
                      size={20}
                      color={on ? colors.primary : colors.muted}
                    />
                    <Text style={[styles.rowText, styles.grow]}>
                      {placeText(words, each, destName)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </>
      )}
      {within && offline && <Text style={styles.hint}>{words.moves.offline}</Text>}
      {way?.route === 'device' && (
        <Text style={styles.hint}>{offline ? words.manage.savedHere : words.manage.sentAfter}</Text>
      )}
      {copyHeld && (
        <Text style={styles.hint}>
          {copyHeld === 'needsConnection' ? words.manage.needsConnection : words.manage.sendsFirst}
        </Text>
      )}
      {checking && <Text style={styles.hint}>{words.moves.checking}</Text>}
      {!checking &&
        notes.map((line) => (
          <Text key={line} testID="move-note" style={styles.line}>
            {line}
          </Text>
        ))}
      {unreadable > 0 && <Problem>{unreadableText(words, unreadable)}</Problem>}
      {previewText && !checking && <Problem>{previewText}</Problem>}
      {lostPick && <Problem>{words.manage.placeGone}</Problem>}
      {previewError && !checking && (
        <Button
          testID="move-look-again"
          quiet
          label={words.moves.lookAgain}
          onPress={() => {
            void sourceQuery.refetch();
            void (crosses ? movePreview.refetch() : copyPreview.refetch());
          }}
        />
      )}
      {progress && (
        <View style={styles.note}>
          <Text testID="move-progress" accessibilityRole="text" style={styles.progress}>
            {progress.text}
          </Text>
          {progress.stop && (
            <Button
              testID="move-stop"
              quiet
              label={words.moves.stop}
              onPress={() => {
                progress.stop?.();
                setProgress({ text: progress.text, stop: null });
              }}
            />
          )}
        </View>
      )}
      <Button
        testID="move-confirm"
        label={copy ? words.moves.buttonCopy : words.moves.buttonMove}
        busy={busy}
        disabled={!ready}
        onPress={go}
      />
    </ScrollView>
  );
}

const useStyles = themed((colors) => ({
  list: { padding: space.medium, gap: space.small },
  hint: { fontSize: 14, lineHeight: 20, color: colors.muted },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: space.small },
  note: { gap: space.small },
  progress: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  line: { fontSize: 14, lineHeight: 20, color: colors.foreground },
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
  rowText: { fontSize: 15, color: colors.foreground },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
}));
