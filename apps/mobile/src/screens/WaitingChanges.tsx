import type { NodeMetadata, queueOperations } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Modal, Pressable, ScrollView, Share, Text, View } from 'react-native';
import { ApiError } from '@wikistow/client/api';
import { DEFAULT_LOOK, storedImage } from '../looks';
import { changeRows, pageFailureText, type ChangeRow, type Choice } from '../offline-changes';
import { isolated, shown } from '../pages';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button } from './parts';
import { FolderTile } from './LookScreens';
import { live, type PagesTools } from './PagesTab';

type QueueEntry = queueOperations.QueueEntry;
type QueuedPage = queueOperations.QueuedPage;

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

/** Ask whether to go on, with `title` and `message`, `go` saying yes (`keep` no): true to go on. */
export type Ask = (title: string, message: string, go: string, keep?: string) => Promise<boolean>;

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
    resolve: (go: boolean) => void;
  } | null>(null);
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
    (title, message, go, keep) =>
      new Promise<boolean>((resolve) => {
        if (!mounted.current) return resolve(false);
        open.current?.(false);
        open.current = resolve;
        asked.current += 1;
        setAsking({
          id: asked.current,
          title,
          message,
          go,
          ...(keep !== undefined && { keep }),
          resolve,
        });
      }),
    [],
  );
  const answer = (go: boolean) => {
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
  } catch {
    Alert.alert(words.edit.notSaved);
    return false;
  }
}

/**
 * The changes made on this phone that wait to be sent, under You, as the
 * web's offline note lists them (#1286): every kind the phone makes, a
 * page's text, a page or folder made here, a folder's rename, a delete, a
 * move, an order and a publish, each with its name, what it is, and why it
 * stopped if it did, with the web's choices (`changeRows`): **Try again**
 * and **Discard**, or **OK** where nothing is left to save; for a page,
 * **Copy text**, and **Save as a new page in my space** where its page is
 * gone; for a rename someone else changed meanwhile, which stays. One still
 * waiting may be on its way, so it isn't dropped; one waiting behind a
 * folder made here that stopped says so. Reached whatever became of the
 * page, as when it was deleted or this person lost access to it while
 * offline: the phone holds the only copy, and only here can it be kept or
 * dropped. Shown only while one waits.
 */
export function WaitingChanges({ tools }: { tools: PagesTools }) {
  const styles = useStyles();
  const { ctx, words, library } = tools;
  const queue = ctx.keptContent?.queue ?? null;
  const [entries, setEntries] = useState<QueueEntry[]>([]);
  const [confirm, ask] = useConfirm(words);
  useEffect(() => {
    if (!queue) return;
    let gone = false;
    let asked = 0;
    const load = () => {
      // Only the newest read counts: an older one can't put back what went.
      const now = ++asked;
      void queue
        .entries()
        .then((all) => {
          if (!gone && now === asked) setEntries(all);
        })
        .catch(() => {});
    };
    load();
    const stop = queue.subscribe(load);
    return () => {
      gone = true;
      stop();
    };
  }, [queue]);
  const rows = useMemo(
    () => changeRows(library.offlineChanges, words, entries),
    [library, words, entries],
  );
  // A question still open stays, its list gone or not, until answered.
  if (!queue || rows.length === 0) return confirm;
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
      case 'discard':
        return void discard(entry);
      case 'ok':
      case 'theirs':
        return dropped(queue.discard(key(entry)));
      case 'yours':
        // Drawn by `RenameChoice`, which knows theirs.
        return undefined;
    }
  };
  return (
    <View style={styles.card} testID="changes-here">
      {confirm}
      <Text style={styles.label}>{words.edit.changesHere}</Text>
      {rows.map((row) => (
        <View key={row.key} style={styles.change} testID={`change-${row.entry.id}`}>
          <Text style={styles.title}>{row.name}</Text>
          {row.kind && <Text style={styles.detail}>{row.kind}</Text>}
          <Text style={row.stopped ? styles.stopped : styles.detail}>{row.said}</Text>
          {row.waitsFor && <Text style={styles.detail}>{row.waitsFor}</Text>}
          {row.choices.length > 0 && (
            <View style={styles.actions}>
              {row.entry.kind === 'rename' && row.choices.includes('yours') ? (
                <RenameChoice tools={tools} entry={row.entry} theirs={() => act(row, 'theirs')} />
              ) : (
                row.choices.map((choice) => (
                  <Button
                    key={choice}
                    testID={`change-${choice}-${row.entry.id}`}
                    label={choiceLabel(words, choice)}
                    quiet
                    onPress={() => act(row, choice)}
                  />
                ))
              )}
            </View>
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
    case 'discard':
      return words.edit.discard;
    case 'ok':
      return words.offlineChanges.ok;
    case 'yours':
    case 'theirs':
      return words.offlineChanges.theirsUnknown;
  }
}

/**
 * A folder renamed here that someone changed meanwhile: both names, each
 * with its tile, as a change of emoji or colour alone shows too, and which
 * stays, as the web's note asks. Theirs is the folder as the server has it,
 * or as kept offline, without what waits here, so a delete of it waiting
 * behind this choice doesn't hide it; Yours sends the changes made here on
 * top of theirs (`renameOnTop`).
 */
function RenameChoice({
  tools,
  entry,
  theirs: keepTheirs,
}: {
  tools: PagesTools;
  entry: queueOperations.QueuedRename;
  theirs: () => void;
}) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const { reviseMetadata } = library.offlineChanges;
  const online = live(tools);
  const served = useQuery({
    queryKey: ['served-tree', entry.spaceId, online],
    queryFn: () =>
      online ? library.loadTree(ctx, entry.spaceId) : library.keptTree(ctx, entry.spaceId),
    staleTime: 0,
  });
  const theirs = served.data?.folders.find((folder) => folder.id === entry.id)?.metadata;
  const current = theirs?.opened.kind === 'current' ? theirs : null;
  const theirsShown = current?.opened.kind === 'current' ? current.opened.metadata : null;
  // As Yours sends it: the changes on top of theirs.
  const mine = reviseMetadata(
    theirsShown
      ? { kind: 'current', metadata: theirsShown }
      : { kind: 'current', metadata: entry.base.metadata },
    entry.changes,
  );
  return (
    <>
      <Pressable
        testID={`change-yours-${entry.id}`}
        accessibilityRole="button"
        accessibilityState={{ disabled: !current }}
        disabled={!current}
        onPress={() => {
          if (!current) return;
          void ctx.keptContent?.queue.renameOnTop(entry.id, current).catch(() => {});
        }}
        style={({ pressed }) => [styles.choice, pressed && styles.pressed, !current && styles.off]}
      >
        <Look metadata={mine} />
        <Text style={styles.choiceText}>
          {filled(words.offlineChanges.yours, { name: isolated(shown(mine.name)) })}
        </Text>
      </Pressable>
      <Pressable
        testID={`change-theirs-${entry.id}`}
        accessibilityRole="button"
        onPress={keepTheirs}
        style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
      >
        {theirsShown && <Look metadata={theirsShown} />}
        <Text style={styles.choiceText}>
          {theirsShown
            ? filled(words.offlineChanges.theirs, { name: isolated(shown(theirsShown.name)) })
            : words.offlineChanges.theirsUnknown}
        </Text>
      </Pressable>
    </>
  );
}

/** A folder's tile as the tree shows it: its own image, else its emoji, on its tint. */
const Look = ({ metadata }: { metadata: NodeMetadata }) => (
  <FolderTile
    emoji={metadata.emoji ?? DEFAULT_LOOK.emoji}
    tint={metadata.tint ?? DEFAULT_LOOK.tint}
    image={storedImage(metadata)}
    size={24}
  />
);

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
  choice: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: space.small,
    borderRadius: 8,
  },
  choiceText: { fontSize: 14, fontWeight: '600', color: colors.primary },
  pressed: { backgroundColor: colors.background },
  off: { opacity: 0.5 },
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
