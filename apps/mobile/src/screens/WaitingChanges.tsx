import { useNavigation, type NavigationProp, type ParamListBase } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Lost, queueOperations, spaceOperations } from '@wikistow/client';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Alert, Modal, Pressable, ScrollView, Share, Switch, Text, View } from 'react-native';
import { ApiError } from '@wikistow/client/api';
import { DEFAULT_LOOK, storedImage, storedSymbol } from '../looks';
import {
  changeRows,
  lostText,
  pageFailureText,
  type ChangeRow,
  type Choice,
} from '../offline-changes';
import { isolated, shown } from '../pages';
import { space, themed } from '../theme';
import { editorOpen } from '../unsaved';
import { lostQuery, waitingQuery } from '../waiting-reads';
import { stoppedFolders } from '../manage';
import { copyDestinations } from '../moves';
import { filled, type Words } from '../words';
import { FolderTile } from './LookScreens';
import { Choices } from './move-parts';
import { placeText } from './MoveScreen';
import { moveFailureText } from './node-actions';
import { Button, Problem } from './parts';
import {
  live,
  servedTreeOptions,
  shownData,
  treeOptions,
  useSignedOutWith,
  type PagesTools,
} from './PagesTab';

type QueueEntry = queueOperations.QueueEntry;
type QueuedPage = queueOperations.QueuedPage;
type QueuedFolder = queueOperations.QueuedFolder;
type QueuedRename = queueOperations.QueuedRename;
type LoadedMetadata = spaceOperations.LoadedMetadata;

/** Why a page's change waiting on this phone stopped, in the person's words. */
export const failureText = pageFailureText;

/** The person's home space, from the server, or offline as kept: where a change saved as a new page goes. */
export async function homeSpace(tools: PagesTools): Promise<string | null> {
  const { ctx, library } = tools;
  // From the server once the session is confirmed (`live`), else as kept.
  if (live(tools)) {
    const order = await library.loadSpaceOrder(ctx).catch((error: unknown) => {
      // The session ended stands: the caller signs out.
      if (error instanceof ApiError && error.code === 'unauthenticated') throw error;
      return null;
    });
    if (order) return order.homeId;
  }
  try {
    return library.keptSpaceList(ctx).order.homeId;
  } catch {
    return null;
  }
}

/**
 * A choice asked beside a question, as a switch, off at first: answered
 * yes, `on` says what the person chose.
 */
export type AskOption = { label: string; on: boolean };

/**
 * Ask whether to go on, with `title` and `message`, `go` saying yes (`keep`
 * no): true to go on. With `option`, a switch beside it, whose choice is
 * written into it.
 */
export type Ask = (
  title: string,
  message: string,
  go: string,
  keep?: string,
  option?: AskOption,
) => Promise<boolean>;

/**
 * A question asked in the screen itself, not a system alert: it goes with
 * the screen, as at Lock or a sign-out, which an alert on Android outlives,
 * showing what it names over what comes next. Gone unanswered, it is no.
 */
export function useConfirm(
  words: Words,
  /**
   * How long a new question's buttons wait before they take a tap, so a tap
   * meant for the one before can't answer it (a plugin's trash, #1270).
   */
  settleMs = 0,
): [ReactNode, Ask, () => void] {
  const styles = useStyles();
  const [asking, setAsking] = useState<{
    id: number;
    title: string;
    message: string;
    go: string;
    keep?: string;
    option?: AskOption;
    resolve: (go: boolean) => void;
  } | null>(null);
  const [optionOn, setOptionOn] = useState(false);
  const asked = useRef(0);
  const open = useRef<((go: boolean) => void) | null>(null);
  // Gone, a question asked after is no at once: nobody could answer it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      open.current?.(false);
    };
  }, []);
  const ask = useCallback<Ask>(
    (title, message, go, keep, option) =>
      new Promise<boolean>((resolve) => {
        if (!mounted.current) return resolve(false);
        open.current?.(false);
        open.current = resolve;
        asked.current += 1;
        setOptionOn(false);
        setAsking({
          id: asked.current,
          title,
          message,
          go,
          ...(keep !== undefined && { keep }),
          ...(option !== undefined && { option }),
          resolve,
        });
      }),
    [],
  );
  const answer = (go: boolean) => {
    if (go && asking?.option) asking.option.on = optionOn;
    asking?.resolve(go);
    open.current = null;
    setAsking(null);
  };
  const element = (
    <Modal
      visible={asking !== null}
      transparent
      animationType="fade"
      onRequestClose={() => answer(false)}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="confirm">
          {/* However long the names or files it holds: the choices stay in reach. */}
          <ScrollView style={styles.sheetText} contentContainerStyle={styles.sheetLines}>
            <Text style={styles.sheetTitle}>{asking?.title}</Text>
            <Text style={styles.detail}>{asking?.message}</Text>
            {asking?.option && (
              <View style={styles.option}>
                <Text style={[styles.detail, styles.grow]}>{asking.option.label}</Text>
                <Switch
                  testID="confirm-option"
                  accessibilityLabel={asking.option.label}
                  value={optionOn}
                  onValueChange={setOptionOn}
                />
              </View>
            )}
          </ScrollView>
          <Answers
            key={asking?.id ?? 0}
            keep={asking?.keep ?? words.edit.cancel}
            go={asking?.go ?? ''}
            settleMs={settleMs}
            answer={answer}
          />
        </View>
      </View>
    </Modal>
  );
  // Gone unanswered, as when what it asks about was taken away: no.
  const cancel = useCallback(() => {
    open.current?.(false);
    open.current = null;
    setAsking(null);
  }, []);
  return [element, ask, cancel];
}

/** A question's two answers: drawn afresh for each, taking no tap for `settleMs` first. */
function Answers({
  keep,
  go,
  settleMs,
  answer,
}: {
  keep: string;
  go: string;
  settleMs: number;
  answer: (go: boolean) => void;
}) {
  const styles = useStyles();
  const [settled, setSettled] = useState(settleMs === 0);
  useEffect(() => {
    if (settleMs === 0) return;
    const timer = setTimeout(() => setSettled(true), settleMs);
    return () => clearTimeout(timer);
  }, [settleMs]);
  return (
    <View style={styles.actions}>
      <Button label={keep} quiet disabled={!settled} onPress={() => answer(false)} />
      <Button label={go} disabled={!settled} onPress={() => answer(true)} />
    </View>
  );
}

/**
 * One recovery at a time (`saveAsNew`), across the screens: two would make
 * two pages of one change. Null, without running, while one runs.
 */
export async function oneRecovery<T>(run: () => Promise<T>): Promise<T | null> {
  if (recovering) return null;
  recovering = true;
  try {
    return await run();
  } finally {
    recovering = false;
  }
}
let recovering = false;

/**
 * A change whose page is gone, or out of reach, saved as a new page at the
 * top of the person's home space, with its text and the files this phone
 * has (`saveAsNewPage`), as the web's offline note offers it: asked first
 * (`ask`), naming the files it leaves out. True once saved; the change for
 * the page that's gone goes with it. Within `oneRecovery`.
 */
export async function saveAsNew(
  tools: PagesTools,
  entry: QueuedPage,
  ask: Ask,
  /** Once the person said so, before it is saved: an editor on it stops. */
  confirmed: () => void = () => {},
): Promise<boolean> {
  const { ctx, words } = tools;
  const kept = ctx.keptContent;
  const queue = kept?.queue;
  if (!kept || !queue) return false;
  let homeId: string | null;
  try {
    homeId = await homeSpace(tools);
  } catch {
    // The session ended: its sign-out goes on, and nothing is shown.
    tools.signedOut();
    return false;
  }
  // Locked meanwhile: no name of it shown over the locked vault.
  if (kept.closed) return false;
  const files = await queue.filesHere(ctx, entry).catch(() => null);
  if (kept.closed) return false;
  if (!homeId || !files) {
    Alert.alert(words.edit.notSaved);
    return false;
  }
  const title = isolated(shown(entry.payload.title) || words.pages.untitled);
  const missing = files.missing.map((ref) => isolated(shown(ref.name)));
  const note =
    words.edit.saveAsNewNote.replace('<1/>', () => title) +
    (missing.length > 0 ? `\n\n${words.edit.filesMissing} ${missing.join(', ')}` : '');
  const go = await ask(words.edit.saveAsNew, note, words.edit.saveAsNew);
  if (!go || kept.closed) return false;
  confirmed();
  try {
    await queue.saveAsNewPage(ctx, entry.id, homeId as QueuedPage['spaceId']);
    return true;
  } catch (error) {
    // A file of it, or the change itself, couldn't be read for now: nothing
    // was made, and it waits as it was (#1884).
    const unread = error instanceof Error && error.name === 'QueueReadFailed';
    Alert.alert(unread ? words.edit.saveAsNewUnread : words.edit.notSaved);
    return false;
  }
}

/**
 * Says that changes made offline wait on this phone and this session can't
 * read them, as the web's note does (`HeldChanges`, #1549).
 */
function HeldChanges({
  held,
  words,
}: {
  held: NonNullable<PagesTools['ctx']['heldChanges']>;
  words: Words;
}) {
  const styles = useStyles();
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    let gone = false;
    void held.count().then(
      (count) => !gone && setWaits(count > 0),
      // A queue that can't be listed may hold some.
      () => !gone && setWaits(true),
    );
    return () => {
      gone = true;
    };
  }, [held]);
  if (!waits) return null;
  return (
    <View style={styles.card} testID="changes-held">
      <Text style={styles.label}>{words.edit.changesHere}</Text>
      <Text style={styles.title}>{words.offlineChanges.held}</Text>
      <Text style={styles.detail}>{words.offlineChanges.heldHow}</Text>
    </View>
  );
}

const NO_ENTRIES: QueueEntry[] = [];
const NO_LOST: Lost[] = [];

/**
 * The changes made on this phone that wait to be sent, under You, as the
 * web's offline note lists them (#1286): every kind the phone makes, a
 * page's text, a page or folder made here, a folder's rename, a delete, a
 * move, an order and a publish, each with its name, what it is, and why it
 * stopped if it did, with the web's choices (`changeRows`): **Try again**
 * and **Discard**, or **OK** where nothing is left to save; for a page,
 * **Copy text**, **Save as a new page in my space** where its page is
 * gone, and **Open the draft** where someone else saved it first; for a
 * rename someone else changed meanwhile, which stays; for a folder made
 * here that is inside itself, **Move to…** (#1547). One still waiting may be on its way, so it isn't dropped; one waiting behind a
 * folder made here that stopped says so. Reached whatever became of the
 * page, as when it was deleted or this person lost access to it while
 * offline: the phone holds the only copy, and only here can it be kept or
 * dropped. Shown only while one waits.
 */
export function WaitingChanges({ tools }: { tools: PagesTools }) {
  const styles = useStyles();
  const { ctx, words, library } = tools;
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const queue = ctx.keptContent?.queue ?? null;
  // The list the tab's badge counts, read again with each of the queue's
  // events (`useSending`), and until it can be read.
  const { data: entries = NO_ENTRIES } = useQuery(waitingQuery(ctx));
  const { data: lost = NO_LOST } = useQuery(lostQuery(ctx));
  const queries = useQueryClient();
  const [confirm, ask] = useConfirm(words);
  const [movingOut, setMovingOut] = useState<QueuedFolder | null>(null);
  const rows = useMemo(
    () => changeRows(library.offlineChanges, words, entries),
    [library, words, entries],
  );
  if (ctx.heldChanges) return <HeldChanges held={ctx.heldChanges} words={words} />;
  // A question still open stays, its list gone or not, until answered.
  if (!queue || (rows.length === 0 && lost.length === 0)) return confirm;
  const key = (entry: QueueEntry) => ({ kind: entry.kind, id: entry.id });
  const dropped = (work: Promise<unknown>) =>
    void work.catch(() => Alert.alert(words.edit.notSaved));
  const discard = async (entry: QueueEntry) => {
    if (entry.kind === 'page') {
      Alert.alert(words.edit.discard, pageFailureText(words, entry.failure), [
        { text: words.edit.cancel, style: 'cancel' },
        {
          text: words.edit.discard,
          style: 'destructive',
          // Only the version shown: one saved into since stays, to be looked at again.
          onPress: () => dropped(queue.discard(key(entry), { version: entry.version })),
        },
      ]);
      return;
    }
    // A folder made here: what becomes of anything made in it is said first,
    // whatever this phone can read of the queue now.
    if (entry.kind === 'folder') {
      const name = isolated(shown(entry.metadata.name));
      const go = await ask(
        filled(words.offlineChanges.discardFolderTitle, { name }),
        words.offlineChanges.discardFolder,
        words.edit.discard,
      );
      if (!go) return;
    }
    dropped(queue.discard(key(entry)));
  };
  const act = (row: ChangeRow, choice: Choice) => {
    const { entry } = row;
    switch (choice) {
      case 'tryAgain':
        return void queue.retry(key(entry)).catch(() => {});
      case 'tryPublishAgain':
        // Changed meanwhile, as by a Publish pressed again: nothing is tried.
        return entry.kind === 'publish' && entry.draft
          ? void queue.retryPublish(entry.id, entry.draft.version).catch(() => {})
          : undefined;
      case 'saveAsNew':
        return entry.kind === 'page'
          ? void oneRecovery(() => saveAsNew(tools, entry, ask))
          : undefined;
      case 'copyText':
        return entry.kind === 'page'
          ? void Share.share({ message: library.changeText(entry.payload) }).catch(() => {})
          : undefined;
      case 'openDraft':
        // One editor at a time, as from Search: one open stays where it is, and is left first.
        if (editorOpen()) {
          navigation.navigate('Pages');
          return Alert.alert(words.search.leaveEditor);
        }
        return navigation.navigate('Pages', {
          screen: 'Page',
          params: {
            spaceId: entry.spaceId,
            pageId: entry.id,
            title: row.name,
            emoji: null,
            view: 'draft',
          },
          initial: false,
        });
      case 'moveOut':
        return entry.kind === 'folder' ? setMovingOut(entry) : undefined;
      case 'discard':
        return void discard(entry);
      case 'ok':
        return dropped(queue.discard(key(entry)));
      case 'yours':
      case 'theirs':
        // Drawn by `RenameChoice`, which knows theirs.
        return undefined;
    }
  };
  return (
    <View style={styles.card} testID="changes-here">
      {confirm}
      {movingOut && (
        <MoveOut
          tools={tools}
          folder={movingOut}
          entries={entries}
          onClose={() => setMovingOut(null)}
        />
      )}
      <Text style={styles.label}>{words.edit.changesHere}</Text>
      {/* What this phone went on without, as it couldn't be read for good (#1613), first. */}
      {lost.length > 0 && (
        <View style={styles.change} testID="changes-lost">
          <Text style={styles.title}>{words.offlineChanges.lostTitle}</Text>
          {lost.map((each) => (
            <Text key={each.item} style={styles.stopped}>
              {lostText(library.offlineChanges, words, each)}
            </Text>
          ))}
          <Text style={styles.detail}>{words.offlineChanges.lostHow}</Text>
          <View style={styles.actions}>
            <Button
              testID="changes-lost-ok"
              label={words.offlineChanges.ok}
              quiet
              onPress={() =>
                dropped(
                  queue
                    .dismissLost(lost)
                    .then(() => queries.invalidateQueries({ queryKey: lostQuery(ctx).queryKey })),
                )
              }
            />
          </View>
        </View>
      )}
      {rows.map((row) => (
        <View key={row.key} style={styles.change} testID={`change-${row.entry.id}`}>
          <Text style={styles.title}>{row.name}</Text>
          {row.kind && <Text style={styles.detail}>{row.kind}</Text>}
          <Text style={row.stopped ? styles.stopped : styles.detail}>{row.said}</Text>
          {row.waitsFor && <Text style={styles.detail}>{row.waitsFor}</Text>}
          {row.entry.kind === 'rename' && row.choices.includes('yours') ? (
            <RenameChoice
              tools={tools}
              entry={row.entry}
              onYours={(theirs) => queue.renameOnTop(row.entry.id as QueuedRename['id'], theirs)}
              onTheirs={() => queue.discard(key(row.entry))}
              failed={() => Alert.alert(words.edit.notSaved)}
            />
          ) : (
            row.choices.length > 0 && (
              <View style={styles.actions}>
                {row.choices.map((choice) => (
                  <Button
                    key={choice}
                    testID={`change-${choice}-${row.entry.id}`}
                    label={choiceLabel(words, choice)}
                    quiet
                    onPress={() => act(row, choice)}
                  />
                ))}
              </View>
            )
          )}
        </View>
      ))}
    </View>
  );
}

function choiceLabel(words: Words, choice: Choice): string {
  switch (choice) {
    case 'tryAgain':
    case 'tryPublishAgain':
      return words.edit.tryAgain;
    case 'saveAsNew':
      return words.edit.saveAsNew;
    case 'copyText':
      return words.edit.copyText;
    case 'openDraft':
      return words.folderTable.openDraft;
    case 'moveOut':
      return words.manage.move;
    case 'discard':
      return words.edit.discard;
    case 'ok':
      return words.offlineChanges.ok;
    case 'yours':
      return words.offlineChanges.yours;
    case 'theirs':
      return words.offlineChanges.theirsUnknown;
  }
}

/**
 * A folder renamed here that someone else changed meanwhile: which stays,
 * as the web's note asks it. **Yours** sends the changes made here on top
 * of theirs (`renameOnTop`), and **Theirs** drops the rename, each shown
 * with the folder's tile and name as it would be. Theirs is the folder as
 * the server has it (`servedTreeOptions`), never with what waits on this
 * phone, as a delete behind the rename, applied; refused, as after access
 * was taken away, it is unknown (`shownData`), and only Theirs is offered.
 * Yours goes on top of theirs only as the server gave it, online: not as
 * kept, offline, which may be older than access taken away. One choice a
 * row: both wait once one is made.
 */
function RenameChoice({
  tools,
  entry,
  onYours,
  onTheirs,
  failed,
}: {
  tools: PagesTools;
  entry: QueuedRename;
  onYours: (theirs: LoadedMetadata) => Promise<unknown>;
  onTheirs: () => Promise<unknown>;
  failed: () => void;
}) {
  const styles = useStyles();
  const { words, library } = tools;
  const served = useQuery(servedTreeOptions(tools, entry.spaceId));
  const shownTree = shownData(served);
  const found = shownTree?.tree.folders.find((folder) => folder.id === entry.id)?.metadata;
  // One this app can't read, being newer, is as unknown: nothing could go on top of it.
  const theirs = found?.opened.kind === 'current' ? found : null;
  // Online now, as when it was loaded: going offline, the server's answer
  // may still show while the kept tree loads.
  useSyncExternalStore(tools.connection.subscribe, () => tools.connection.get().online);
  // Refused for want of a session, as when another device ended it: signed out, as anywhere.
  useSignedOutWith(served, tools.signedOut);
  const onServer = theirs !== null && shownTree?.fromServer === true && live(tools);
  // Taken at the press, before anything renders again: a second tap, of
  // either, does nothing while the first is sent, or once it was.
  const chose = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const choose = (work: () => Promise<unknown>) => {
    if (chose.current) return;
    chose.current = true;
    setChoosing(true);
    work().catch(() => {
      chose.current = false;
      setChoosing(false);
      failed();
    });
  };
  // As Yours sends it; while theirs is unknown, as renamed here, and not offered.
  const yours = library.offlineChanges.renameYours(entry, theirs);
  const w = words.offlineChanges;
  return (
    <View style={styles.actions}>
      <Look
        testID={`change-yours-${entry.id}`}
        label={w.yours}
        metadata={yours}
        disabled={choosing || !onServer}
        onPress={() => theirs && onServer && live(tools) && choose(() => onYours(theirs))}
      />
      <Look
        testID={`change-theirs-${entry.id}`}
        label={theirs ? w.theirs : w.theirsUnknown}
        metadata={theirs}
        disabled={choosing}
        onPress={() => choose(onTheirs)}
      />
    </View>
  );
}

/**
 * Where a folder made here goes that is inside itself (#1547), as the web's
 * `MoveOutDialog`: anywhere in its space the person can make pages, a folder
 * shared with them too. No tree shows it, so it isn't moved from there. Asked
 * in the screen, as `useConfirm`'s questions are, so it goes with it at Lock.
 */
function MoveOut({
  tools,
  folder,
  entries,
  onClose,
}: {
  tools: PagesTools;
  folder: QueuedFolder;
  entries: readonly QueueEntry[];
  onClose: () => void;
}) {
  const styles = useStyles();
  const { words, ctx } = tools;
  const query = useQuery(treeOptions(tools, folder.spaceId));
  useSignedOutWith(query, tools.signedOut);
  const tree = shownData(query);
  const places = useMemo(
    // Into a folder made here too, unless that stopped, or is in one that did.
    () => tree && copyDestinations(tree, stoppedFolders(entries), () => 'none'),
    [tree, entries],
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const place = places?.find((each) => (each.parentId ?? '') === picked);
  const spaceName =
    tree?.space?.metadata?.opened.kind === 'current'
      ? tree.space.metadata.opened.metadata.name
      : null;
  const go = async () => {
    if (!place || busy) return;
    setBusy(true);
    try {
      await ctx.keptContent?.queue.move({
        spaceId: folder.spaceId,
        id: folder.id,
        node: 'folder',
        name: folder.metadata.name,
        parentId: place.parentId,
      });
      onClose();
    } catch (error) {
      setBusy(false);
      setFailed(moveFailureText(tools, error, 'folder') ?? words.edit.notSaved);
    }
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="move-out">
          <ScrollView style={styles.sheetText} contentContainerStyle={styles.sheetLines}>
            <Text style={styles.sheetTitle}>
              {filled(words.moves.titleMove, { name: isolated(shown(folder.metadata.name)) })}
            </Text>
            {!places ? (
              <Text style={styles.detail}>
                {query.isError ? words.moves.foldersFailed : words.moves.checking}
              </Text>
            ) : places.length === 0 ? (
              <Text style={styles.detail}>{words.moves.nowhereToPut}</Text>
            ) : (
              <Choices
                choices={places.map((each) => ({
                  key: each.parentId ?? '',
                  label: placeText(words, each, spaceName === null ? null : shown(spaceName)),
                  testID: `move-out-${each.parentId ?? 'top'}`,
                }))}
                picked={picked}
                disabled={busy}
                onPick={setPicked}
              />
            )}
            {failed && <Problem>{failed}</Problem>}
          </ScrollView>
          <View style={styles.actions}>
            <Button label={words.edit.cancel} quiet onPress={onClose} />
            <Button
              testID="move-out-confirm"
              label={words.moves.buttonMove}
              disabled={!place || busy}
              onPress={() => void go()}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * A choice drawn with the folder it leaves: its tile and name, as the tree
 * shows them, so a change of look alone shows too; without one, its label
 * alone.
 */
function Look({
  testID,
  label,
  metadata,
  disabled = false,
  onPress,
}: {
  testID: string;
  label: string;
  metadata: LoadedMetadata | null;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const opened = metadata?.opened.kind === 'current' ? metadata.opened.metadata : null;
  const name = opened ? isolated(shown(opened.name)) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name ? `${label} ${name}` : label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, (pressed || disabled) && styles.dimmed]}
    >
      <Text style={styles.choiceLabel}>{label}</Text>
      {opened && (
        <FolderTile
          emoji={opened.emoji ?? DEFAULT_LOOK.emoji}
          tint={opened.tint ?? DEFAULT_LOOK.tint}
          image={storedImage(opened)}
          symbol={storedSymbol(opened)}
          size={24}
        />
      )}
      {name && (
        // Whole, wrapped: two long names alike but at their ends stay told apart.
        <Text style={styles.choiceName}>{name}</Text>
      )}
    </Pressable>
  );
}

const useStyles = themed((colors) => ({
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: space.medium,
  },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  change: { gap: 2 },
  title: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 13, color: colors.muted },
  stopped: { fontSize: 13, color: colors.problem },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  // As a quiet `Button`, with the folder's tile and name beside its label.
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    maxWidth: '100%',
    minHeight: 48,
    paddingHorizontal: space.medium,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  choiceLabel: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  choiceName: { flexShrink: 1, fontSize: 16, color: colors.foreground },
  dimmed: { opacity: 0.7 },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  grow: { flex: 1 },
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: space.edge,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  sheet: {
    maxHeight: '90%',
    backgroundColor: colors.card,
    borderRadius: 12,
    padding: space.medium,
    gap: space.medium,
  },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: colors.foreground },
  sheetText: { flexGrow: 0, flexShrink: 1 },
  sheetLines: { gap: space.medium },
}));
