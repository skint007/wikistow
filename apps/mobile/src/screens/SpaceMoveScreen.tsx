import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { copyOperations } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { SpaceId } from '@wikistow/contracts';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, ScrollView, Text, TextInput, View } from 'react-native';
import { noteActivity } from '../activity';
import { waitingFor, type Destination } from '../manage';
import { copyDestinations, copyNotes, notesText, spacesToOffer, type Chosen } from '../moves';
import { isolated, openedName, shown, type Tree } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { copyFailureText, copySpaceTo, Stopped } from './node-actions';
import { showNotice } from './Notice';
import { Choices, leaveRoute, RunningHere, useRunsHere } from './move-parts';
import { placeText } from './MoveScreen';
import { Button, Problem } from './parts';
import {
  queueQuery,
  sharedOptions,
  shownData,
  spacesOptions,
  treeOptions,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { failureOf, spacesChanged, useHomeId } from './SpaceScreens';

type Props = NativeStackScreenProps<PagesParams, 'MoveSpace'> & { tools: PagesTools };

// Worked out once for where it goes, and again only by Look again: never
// when every query is marked stale, as when the app comes back to the front.
const ONCE = {
  gcTime: 0,
  staleTime: 'static',
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

/** Whether a failed preview is someone's change meanwhile, as the web's `isStale`. */
const staleError = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === 'stale-head' ||
    error.code === 'key-version' ||
    error.code === 'permission-version');

/**
 * The new space made for a space owned alone, by its ID only, by person,
 * key version and space, so a second try after the same replacement of
 * keys copies into it rather than making another, as the web's Settings
 * keeps it (`CopyAloneDialog`'s `made`). For as long as the app runs.
 * `making` holds one being made, which a second Make waits for.
 */
const madeFor = new Map<string, SpaceId>();
const making = new Map<string, Promise<SpaceId>>();

/**
 * Move space into… and Copy space into… (#1368), from the space's "…" at
 * the top of its tree, as the web's `SpaceMoveDialog`: another space, and
 * where in it, then a step of its own to confirm, with Back, that says
 * where it goes and what applies (`previewCopy`), and for a move, that it
 * can't be undone. It runs on this screen, as the Move screen's crossing
 * moves and copies do (#1241), saying how far it has got, with Stop until
 * its finish is sent. A copy then opens where it went. After a move, the
 * space is empty: its owner is asked whether to delete it, where it can
 * be, and it is never deleted unasked. With `alone`, after replacing keys
 * (the web's `CopyAloneDialog`), a space owned alone is copied into a new
 * space, named first, shared with nobody.
 */
export function SpaceMoveScreen(props: Props) {
  const { spaceId, copy, alone } = props.route.params;
  // Afresh for each space and operation: opened again from elsewhere, the
  // route is reused with new params, and nothing chosen for another carries.
  return <SpaceMoveFlow key={`${spaceId} ${copy === true} ${alone === true}`} {...props} />;
}

function SpaceMoveFlow({ route, navigation, tools }: Props) {
  const styles = useStyles();
  const colors = useColors();
  const { words, ctx, connection } = tools;
  const w = words.spaceMoves;
  const { spaceId } = route.params;
  const alone = route.params.alone === true;
  const copy = alone || route.params.copy === true;
  const queries = useQueryClient();
  const sourceQuery = useQuery(treeOptions(tools, spaceId));
  const source = shownData(sourceQuery);
  const opened = source?.space ? openedName(source.space.metadata) : null;
  const name = opened === null ? null : shown(opened);
  const homeId = useHomeId(tools);
  const deletable = homeId !== undefined && homeId !== spaceId;
  const queue = useQuery(queueQuery(tools));
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const offline = !(online && tools.confirmed);
  // It acts on what the server has: what waits here for this space goes first.
  const held = offline
    ? words.manage.needsConnection
    : (queue.data ?? []).some((entry) => entry.spaceId === spaceId)
      ? words.manage.sendsFirst
      : null;

  const madeKey = `${ctx.identity.public.id} ${ctx.identity.public.keyVersion} ${spaceId}`;
  const [chosen, setChosen] = useState<Chosen | null>(null);
  type Step = 'choose' | 'name' | 'confirm' | 'moved';
  const [step, setStep] = useState<Step>(alone ? 'name' : 'choose');
  // A new space made on an earlier try, by the name the spaces list has now;
  // one no longer listed is forgotten, and a new one is made.
  const spacesQuery = useQuery({ ...spacesOptions(tools, queries), enabled: alone });
  // Only as the server lists them now: a list kept from before may not have it yet.
  const spaces = spacesQuery.isFetching ? undefined : shownData(spacesQuery);
  const remembered = alone ? madeFor.get(madeKey) : undefined;
  const earlier = remembered && spaces?.find((each) => each.id === remembered);
  const waitsForEarlier =
    remembered !== undefined && step === 'name' && spaces === undefined && !spacesQuery.isError;
  useEffect(() => {
    if (!remembered || step !== 'name' || !spaces) return;
    if (!earlier) {
      madeFor.delete(madeKey);
      return;
    }
    setChosen({
      spaceId: earlier.id,
      spaceName: shown(openedName(earlier.metadata) ?? words.replaceKeys.aSpace),
      place: { parentId: null, path: [] },
    });
    setStep('confirm');
  }, [remembered, earlier, step, spaces, madeKey, words]);

  useEffect(() => {
    navigation.setOptions({
      title:
        name === null
          ? ''
          : filled(alone ? w.newTitle : copy ? w.titleCopy : w.titleMove, {
              name: isolated(name),
            }),
    });
  }, [navigation, w, name, alone, copy]);

  const leave = (next?: { name: string; params: object }) =>
    leaveRoute(navigation, route.key, next);
  /** Where it went: its folder, or the top of the space. */
  const openPlace = (to: Chosen) =>
    leave({
      name: 'Tree',
      params: {
        spaceId: to.spaceId,
        folderId: to.place.parentId,
        title: to.place.path.at(-1) ?? to.spaceName,
      },
    });

  return (
    <ScrollView
      testID="move-space"
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.hint}>
        {alone ? w.newDescription : copy ? w.describeCopy : w.describeMove}
      </Text>
      {step === 'name' &&
        (waitsForEarlier ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <NameNewSpace
            tools={tools}
            // Until the tree is read, or fails to be; then the space's name, or "A space".
            name={
              source === undefined && !sourceQuery.isError
                ? null
                : (opened ?? words.replaceKeys.aSpace)
            }
            held={held}
            madeKey={madeKey}
            onCancel={() => leave()}
            onMade={(made) => {
              setChosen(made);
              setStep('confirm');
            }}
          />
        ))}
      {step === 'choose' && (
        <ChooseSpace
          tools={tools}
          spaceId={spaceId}
          source={source}
          sourceFailed={sourceQuery.isError && !source}
          onSourceAgain={() => void sourceQuery.refetch()}
          held={held}
          chosen={chosen}
          onChoose={(next) => {
            setChosen(next);
            setStep('confirm');
          }}
        />
      )}
      {step === 'confirm' && chosen && (
        <ConfirmSpace
          key={`${chosen.spaceId} ${chosen.place.parentId}`}
          tools={tools}
          routeKey={route.key}
          spaceId={spaceId}
          name={name ?? words.sharing.thisSpace}
          copy={copy}
          chosen={chosen}
          held={held}
          entries={queue.data ?? []}
          onBack={alone ? null : () => setStep('choose')}
          onClose={() => leave()}
          onDone={(to, said) => {
            if (!copy) setStep('moved');
            // Not over what the person went on to meanwhile, as another tab or a page opened.
            else if (navigation.isFocused()) openPlace(to);
            else {
              leave();
              showNotice({ ctx, message: said });
            }
          }}
          queries={queries}
        />
      )}
      {step === 'moved' && chosen && (
        <AskDeleteSpace
          words={words}
          name={name ?? words.sharing.thisSpace}
          to={chosen}
          deletable={deletable}
          onKeep={() => openPlace(chosen)}
          onDelete={() => leave({ name: 'DeleteSpace', params: { spaceId } })}
        />
      )}
    </ScrollView>
  );
}

/**
 * The place as the person reads it in a sentence: the space by its name for
 * its top, or the names down to its folder, which start with the space's
 * own, or the shared folder's it is held by (`placeAt`).
 */
const placeWithSpace = (to: Chosen) =>
  to.place.parentId === null ? isolated(to.spaceName) : to.place.path.map(isolated).join(' › ');

/** Where it goes, as the confirming step names it: the top of a space, or the names down to a folder. */
const toText = (words: Words, to: Chosen) =>
  to.place.parentId === null
    ? filled(words.spaceMoves.toTop, { space: isolated(to.spaceName) })
    : filled(words.spaceMoves.to, { place: placeWithSpace(to) });

/**
 * Another space, and where in it, as the web's `ChooseDestination` for
 * everything in a space: only other spaces where the person can make pages,
 * none picked at first, then anywhere there they can make pages but a
 * folder made offline and not sent. Something must be in the space.
 */
function ChooseSpace({
  tools,
  spaceId,
  source,
  sourceFailed,
  onSourceAgain,
  held,
  chosen,
  onChoose,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  source: Tree | undefined;
  sourceFailed: boolean;
  onSourceAgain: () => void;
  held: string | null;
  /** Chosen before going Back. */
  chosen: Chosen | null;
  onChoose: (chosen: Chosen) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words } = tools;
  const queries = useQueryClient();
  const spacesQuery = useQuery(spacesOptions(tools, queries));
  const sharedQuery = useQuery(sharedOptions(tools));
  const spaces = shownData(spacesQuery);
  const shared = shownData(sharedQuery);
  const queue = useQuery(queueQuery(tools));
  const entries = useMemo(() => queue.data ?? [], [queue.data]);
  const listed = spaces !== undefined && (shared !== undefined || sharedQuery.isError);
  // Every other space where they can make pages; this one is never offered.
  const offered = useMemo(
    () =>
      listed ? spacesToOffer({ spaces: spaces ?? [], shared: shared ?? [] }, spaceId).slice(1) : [],
    [listed, spaces, shared, spaceId],
  );
  const [toSpace, setToSpace] = useState<SpaceId | null>(chosen?.spaceId ?? null);
  const chosenSpace = offered.find((each) => each.spaceId === toSpace);
  const destQuery = useQuery({
    ...treeOptions(tools, toSpace ?? spaceId),
    enabled: chosenSpace !== undefined,
  });
  const dest = chosenSpace ? shownData(destQuery) : undefined;
  const places = useMemo(
    () => (dest ? copyDestinations(dest, new Set(), (id) => waitingFor(entries, id)) : null),
    [dest, entries],
  );
  const keyOf = (to: Destination) => to.parentId ?? '';
  const [picked, setPicked] = useState<string | null>(chosen ? keyOf(chosen.place) : null);
  const place = places?.find((each) => keyOf(each) === picked) ?? null;
  // A place picked that the list no longer offers is let go, and said until they pick again.
  const [lostPick, setLostPick] = useState(false);
  const offeredNow = place !== null || picked === null || places === null;
  useEffect(() => {
    if (offeredNow) return;
    setPicked(null);
    setLostPick(true);
  }, [offeredNow]);
  const empty = source !== undefined && source.folders.length + source.pages.length === 0;
  const spaceGone = toSpace !== null && listed && chosenSpace === undefined;
  const ready = chosenSpace !== undefined && place !== null && !empty && held === null;

  if (sourceFailed) {
    return (
      <View style={styles.note}>
        <Problem>{words.pages.failed}</Problem>
        <Button
          testID="move-space-again"
          quiet
          label={words.moves.lookAgain}
          onPress={onSourceAgain}
        />
      </View>
    );
  }
  if (!listed && !spacesQuery.isError) return <ActivityIndicator color={colors.primary} />;
  return (
    <>
      <Text style={styles.label} accessibilityRole="header">
        {words.moves.spaceLabel}
      </Text>
      {spacesQuery.isError && !spaces ? (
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
      ) : offered.length === 0 ? (
        <Text style={styles.hint}>{words.spaceMoves.noOther}</Text>
      ) : (
        <Choices
          choices={offered.map((each) => ({
            key: each.spaceId,
            label: each.folderOnly
              ? filled(words.moves.sharedFolder, { name: isolated(each.name ?? '') })
              : isolated(each.name ?? ''),
            testID: `move-space-${each.spaceId}`,
          }))}
          picked={toSpace}
          disabled={false}
          onPick={(key) => {
            if (key === toSpace) return;
            setToSpace(key as SpaceId);
            setPicked(null);
            setLostPick(false);
          }}
        />
      )}
      {spaceGone && <Problem>{words.moves.spaceGone}</Problem>}
      {empty && <Text style={styles.hint}>{words.spaceMoves.nothingIn}</Text>}
      {chosenSpace !== undefined && (
        <>
          <Text style={styles.label} accessibilityRole="header">
            {words.moves.folderLabel}
          </Text>
          {places === null ? (
            destQuery.isError ? (
              <View style={styles.note}>
                <Problem>{words.moves.foldersFailed}</Problem>
                <Button
                  testID="move-folders-again"
                  quiet
                  label={words.moves.lookAgain}
                  onPress={() => void destQuery.refetch()}
                />
              </View>
            ) : (
              <ActivityIndicator color={colors.primary} />
            )
          ) : places.length === 0 ? (
            <Text style={styles.hint}>{words.moves.nowhereToMake}</Text>
          ) : (
            <Choices
              choices={places.map((each) => ({
                key: keyOf(each),
                label: placeText(words, each, chosenSpace.name),
                testID: `move-to-${keyOf(each) || 'top'}`,
              }))}
              picked={picked}
              disabled={false}
              onPick={(key) => {
                setPicked(key);
                setLostPick(false);
              }}
            />
          )}
        </>
      )}
      {lostPick && <Problem>{words.manage.placeGone}</Problem>}
      {held && <Text style={styles.hint}>{held}</Text>}
      <Button
        testID="move-space-next"
        label={words.spaceMoves.next}
        disabled={!ready}
        onPress={() => {
          if (!ready || !chosenSpace || !place) return;
          onChoose({ spaceId: chosenSpace.spaceId, spaceName: chosenSpace.name ?? '', place });
        }}
      />
    </>
  );
}

/**
 * The step that confirms it, as the web's `ConfirmCopy` for everything in
 * a space: where it goes, worked out (`previewCopy`) with the notes that
 * apply, and for a move, that it can't be undone. Copy or Move runs it on
 * this screen, with how far it has got and Stop until its finish is sent.
 * A preview is tried once: after it fails or stops, Look again works it
 * out afresh. A finish that may have made it isn't offered again: Close.
 */
function ConfirmSpace({
  tools,
  routeKey,
  spaceId,
  name,
  copy,
  chosen,
  held,
  entries,
  onBack,
  onClose,
  onDone,
  queries,
}: {
  tools: PagesTools;
  routeKey: string;
  spaceId: SpaceId;
  /** The space's name, shown safely. */
  name: string;
  copy: boolean;
  chosen: Chosen;
  held: string | null;
  entries: Parameters<typeof copySpaceTo>[0]['entries'];
  /** Back to choosing; null where there is no choosing, as for a copy into a new space. */
  onBack: (() => void) | null;
  onClose: () => void;
  /** Done, while still shown: where it went, and what a notice says of it. */
  onDone: (to: Chosen, said: string) => void;
  queries: ReturnType<typeof useQueryClient>;
}) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.spaceMoves;
  const preview = useQuery({
    queryKey: [
      'space-copy-preview',
      routeKey,
      copy,
      spaceId,
      chosen.spaceId,
      chosen.place.parentId,
    ],
    queryFn: () =>
      library.manage.previewCopy(ctx, {
        kind: copy ? 'copy' : 'move',
        source: { spaceId, nodeId: null },
        destination: { spaceId: chosen.spaceId, parentId: chosen.place.parentId },
      }),
    enabled: held === null,
    ...ONCE,
  });
  const spacesQuery = useQuery(spacesOptions(tools, queries));
  const destQuery = useQuery(treeOptions(tools, chosen.spaceId));
  const signedOut = [preview.error, destQuery.error].some(
    (failed) => failed instanceof ApiError && failed.code === 'unauthenticated',
  );
  useEffect(() => {
    if (signedOut) tools.signedOut();
  }, [signedOut, tools]);
  const shownPreview = preview.data;
  const notes = shownPreview
    ? notesText(
        words,
        copyNotes(
          words,
          shownData(destQuery),
          shownPreview,
          chosen.spaceName,
          shownData(spacesQuery),
        ),
      )
    : [];
  const runs = useRunsHere(ctx);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The pages a refusal named, by the names the preview opened them by.
  const [blocked, setBlocked] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  // Its finish may have made it, so it isn't offered again.
  const [unsure, setUnsure] = useState(false);
  // A preview's copy is tried once: after it fails or stops, it's worked out again.
  const [spent, setSpent] = useState<string | null>(null);
  const settled = !preview.isFetching && !preview.isError;
  // A finish that may have made it is never offered again, whatever is worked out since.
  const confirmable =
    shownPreview !== undefined &&
    settled &&
    shownPreview.copyId !== spent &&
    held === null &&
    !unsure;
  const offerLookAgain =
    !busy &&
    !unsure &&
    ((shownPreview !== undefined && shownPreview.copyId === spent) ||
      (preview.isError && (!staleError(preview.error) || onBack === null)));
  const lookAgain = () => {
    setError(null);
    setBlocked(null);
    setStopped(false);
    void preview.refetch();
  };
  const previewText = preview.error
    ? staleError(preview.error)
      ? onBack
        ? w.changedGoBack
        : w.changedLookAgain
      : copyFailureText(tools, preview.error, copy, false)
    : null;

  const go = async (confirmed: copyOperations.CopyPreview) => {
    setSpent(confirmed.copyId);
    setBlocked(null);
    setStopped(false);
    setUnsure(false);
    setError(null);
    setBusy(true);
    const stop = new AbortController();
    const progress = runs.start(
      filled(copy ? words.moves.copying : words.manage.moving, { name: isolated(name) }),
      () => stop.abort(),
    );
    const said = filled(copy ? words.moves.copied : words.manage.moved, {
      name: isolated(name),
      place: placeWithSpace(chosen),
    });
    try {
      await copySpaceTo({ tools, queries, entries }, confirmed, {
        notice: { progress },
        signal: stop.signal,
      });
    } catch (caught) {
      const here = runs.end();
      setBusy(false);
      const stoppedText = copy ? words.moves.stoppedCopy : words.moves.stoppedMove;
      if (caught instanceof Stopped) {
        if (here) setStopped(true);
        else showNotice({ ctx, message: stoppedText });
        return;
      }
      const text = copyFailureText(tools, caught, copy, true);
      if (text === null) return tools.signedOut();
      const refused = caught instanceof library.manage.PagesRefused ? caught : null;
      const names = new Map(
        confirmed.nodes.map((each) => [
          each.sourceId,
          shown(each.name?.trim() || words.pages.untitled),
        ]),
      );
      const list = refused
        ? `${refused.reason === 'published-elsewhere' ? words.moves.toDetach : words.moves.nothingToCopy}: ${refused.pageIds
            .map((id) => isolated(names.get(id) ?? words.pages.untitled))
            .join(words.sharing.listSeparator)}`
        : null;
      if (!here) {
        showNotice({ ctx, message: list ? `${text}\n${list}` : text, failed: true });
        return;
      }
      setError(text);
      setBlocked(list);
      setUnsure(caught instanceof library.manage.FinishUnknown);
      return;
    }
    const here = runs.end();
    setBusy(false);
    if (here) onDone(chosen, said);
    else showNotice({ ctx, message: said });
  };

  return (
    <>
      <Text testID="move-space-to" style={styles.to} accessibilityRole="header">
        {toText(words, chosen)}
      </Text>
      {held && <Text style={styles.hint}>{held}</Text>}
      {held === null && preview.isFetching && (
        <Text style={styles.hint}>{words.moves.checking}</Text>
      )}
      {previewText && !preview.isFetching && <Problem>{previewText}</Problem>}
      {settled &&
        notes.map((line) => (
          <Text key={line} testID="move-note" style={styles.line}>
            {line}
          </Text>
        ))}
      {shownPreview && settled && !copy && (
        <View style={styles.box}>
          <Text testID="move-space-cant-undo" style={styles.line}>
            {w.cantUndo}
          </Text>
        </View>
      )}
      <RunningHere words={words} progress={runs.progress} onStop={runs.stopping} />
      {stopped && (
        <Text accessibilityRole="text" style={styles.progress}>
          {copy ? words.moves.stoppedCopy : words.moves.stoppedMove}
        </Text>
      )}
      {error && <Problem>{error}</Problem>}
      {blocked && <Text style={styles.line}>{blocked}</Text>}
      {!busy && onBack && <Button testID="move-space-back" quiet label={w.back} onPress={onBack} />}
      {!busy && !onBack && unsure && (
        <Button testID="move-space-close" quiet label={w.close} onPress={onClose} />
      )}
      {offerLookAgain && (
        <Button testID="move-look-again" quiet label={words.moves.lookAgain} onPress={lookAgain} />
      )}
      <Button
        testID="move-confirm"
        label={copy ? words.moves.buttonCopy : words.moves.buttonMove}
        busy={busy}
        disabled={!confirmable}
        onPress={() => {
          if (confirmable && shownPreview) void go(shownPreview);
        }}
      />
    </>
  );
}

/**
 * After everything in a space moved: it is empty, and its owner chooses
 * whether to delete it, as Delete space… does, or keep it. A home space
 * can't be deleted, so it is only said where everything went.
 */
function AskDeleteSpace({
  words,
  name,
  to,
  deletable,
  onKeep,
  onDelete,
}: {
  words: Words;
  name: string;
  to: Chosen;
  deletable: boolean;
  onKeep: () => void;
  onDelete: () => void;
}) {
  const styles = useStyles();
  const w = words.spaceMoves;
  return (
    <>
      <Text testID="move-space-moved" accessibilityRole="text" style={styles.progress}>
        {filled(deletable ? w.emptyAsk : w.empty, {
          place: placeWithSpace(to),
          name: isolated(name),
        })}
      </Text>
      {deletable ? (
        <>
          <Button testID="move-space-keep" quiet label={w.keep} onPress={onKeep} />
          <Button testID="move-space-delete" label={w.deleteSpace} onPress={onDelete} />
        </>
      ) : (
        <Button testID="move-space-go" label={w.goThere} onPress={onKeep} />
      )}
    </>
  );
}

/**
 * The new space a space owned alone is copied into, after replacing keys,
 * as the web's `CopyAloneDialog`: named first, "(copy)" after the old one's
 * name, then made, shared with nobody. It needs the server.
 */
function NameNewSpace({
  tools,
  name,
  held,
  madeKey,
  onCancel,
  onMade,
}: {
  tools: PagesTools;
  /** The space's name as it opened, or "A space"; null until its tree is read. */
  name: string | null;
  held: string | null;
  /** Whose new space this is: person, key version and space (`madeFor`). */
  madeKey: string;
  onCancel: () => void;
  onMade: (made: Chosen) => void;
}) {
  const styles = useStyles();
  const { words, ctx } = tools;
  const w = words.spaceMoves;
  const queries = useQueryClient();
  const fallback = filled(w.newName, { name: name ?? words.pages.space });
  const [typed, setTyped] = useState<string | null>(null);
  const value = typed ?? fallback;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !busy && held === null && name !== null;
  const make = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const newName = value.trim() || fallback;
    try {
      // One being made already, as before leaving and coming back, is the one.
      let pending = making.get(madeKey);
      if (!pending) {
        pending = tools.library.spaces.createSpace(ctx, { name: newName }).then((made) => {
          madeFor.set(madeKey, made);
          return made;
        });
        making.set(madeKey, pending);
        const mine = pending;
        void mine.then(
          () => making.delete(madeKey),
          () => making.delete(madeKey),
        );
      }
      const made = await pending;
      tools.keepSpace(made);
      await spacesChanged(queries);
      onMade({ spaceId: made, spaceName: shown(newName), place: { parentId: null, path: [] } });
    } catch (caught) {
      setError(failureOf(tools, caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Text style={styles.label}>{w.newLabel}</Text>
      <TextInput
        testID="move-space-name"
        style={styles.input}
        value={value}
        onChangeText={(text) => {
          // Typing is someone using the app, for locking when idle.
          noteActivity();
          setTyped(text);
        }}
        maxLength={200}
        editable={!busy}
        accessibilityLabel={w.newLabel}
        returnKeyType="done"
        onSubmitEditing={() => void make()}
      />
      {held && <Text style={styles.hint}>{held}</Text>}
      {error && <Problem>{error}</Problem>}
      <Button
        testID="move-space-cancel"
        quiet
        label={w.cancel}
        disabled={busy}
        onPress={onCancel}
      />
      <Button
        testID="move-space-make"
        label={w.make}
        busy={busy}
        disabled={!ready}
        onPress={() => void make()}
      />
    </>
  );
}

const useStyles = themed((colors) => ({
  list: { padding: space.medium, gap: space.small },
  hint: { fontSize: 14, lineHeight: 20, color: colors.muted },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: space.small },
  note: { gap: space.small },
  to: { fontSize: 15, fontWeight: '700', color: colors.foreground, marginTop: space.small },
  progress: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  line: { fontSize: 14, lineHeight: 20, color: colors.foreground },
  box: {
    padding: space.small + 4,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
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
