import type { queueOperations } from '@wikistow/client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Modal, ScrollView, Share, Switch, Text, View } from 'react-native';
import { ApiError } from '@wikistow/client/api';
import { isolated, shown } from '../pages';
import { space, themed } from '../theme';
import type { Words } from '../words';
import { Button } from './parts';
import { live, type PagesTools } from './PagesTab';

type QueueFailure = queueOperations.QueueFailure;
type QueuedPage = queueOperations.QueuedPage;

/** Why a change waiting on this phone stopped, in the person's words. */
export const failureText = (words: Words, failure: QueueFailure | null): string =>
  failure?.kind === 'conflict'
    ? words.edit.changedWhileAway
    : failure?.kind === 'gone'
      ? words.edit.goneWhileAway
      : `${words.edit.notSent} ${failure?.kind === 'refused' ? failure.message : ''}`.trim();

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
 * How long the answers of a question asked again, as what it said changed,
 * wait before they take a tap: a tap meant for the one before can't answer it.
 */
export const ASKED_AGAIN_MS = 600;

/**
 * Ask whether to go on, with `title` and `message`, `go` saying yes (`keep`
 * no): true to go on. With `option`, a switch beside it, whose choice is
 * written into it. `again`, asked again as what it said changed: its
 * answers wait `ASKED_AGAIN_MS` before they take a tap.
 */
export type Ask = (
  title: string,
  message: string,
  go: string,
  keep?: string,
  option?: AskOption,
  again?: boolean,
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
    again?: boolean;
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
    (title, message, go, keep, option, again) =>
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
          ...(again && { again }),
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
            settleMs={asking?.again ? Math.max(settleMs, ASKED_AGAIN_MS) : settleMs}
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
 * web's offline note lists them: each page's title, and why it stopped if
 * it did, with **Copy text**; one that stopped also has **Discard**, and
 * **Try again** unless someone else saved first (refused, or gone, as a page
 * restored since). One still waiting may be on its way, so it isn't dropped.
 * Reached whatever became of the page, as when it was deleted or this
 * person lost access to it while offline: the phone holds the only copy,
 * and only here can it be kept or dropped. Shown only while one waits.
 */
export function WaitingChanges({ tools }: { tools: PagesTools }) {
  const styles = useStyles();
  const { ctx, words, library } = tools;
  const queue = ctx.keptContent?.queue ?? null;
  const [entries, setEntries] = useState<QueuedPage[]>([]);
  const [confirm, ask] = useConfirm(words);
  useEffect(() => {
    if (!queue) return;
    let gone = false;
    const load = () =>
      void queue
        .entries()
        .then((all) => {
          if (gone) return;
          setEntries(all.filter((entry): entry is QueuedPage => entry.kind === 'page'));
        })
        .catch(() => {});
    load();
    const stop = queue.subscribe(load);
    return () => {
      gone = true;
      stop();
    };
  }, [queue]);
  // A question still open stays, its list gone or not, until answered.
  if (!queue || entries.length === 0) return confirm;
  const discard = (entry: QueuedPage) =>
    Alert.alert(words.edit.discard, failureText(words, entry.failure), [
      { text: words.edit.cancel, style: 'cancel' },
      {
        text: words.edit.discard,
        style: 'destructive',
        // Only the version shown: one saved into since stays, to be looked at again.
        onPress: () =>
          void queue
            .discard({ kind: 'page', id: entry.id }, { version: entry.version })
            .catch(() => Alert.alert(words.edit.notSaved)),
      },
    ]);
  return (
    <View style={styles.card} testID="changes-here">
      {confirm}
      <Text style={styles.label}>{words.edit.changesHere}</Text>
      {entries.map((entry) => (
        <View key={entry.id} style={styles.change} testID={`change-${entry.id}`}>
          <Text style={styles.title}>{shown(entry.payload.title) || words.pages.untitled}</Text>
          <Text style={entry.failure ? styles.stopped : styles.detail}>
            {entry.failure ? failureText(words, entry.failure) : words.edit.notSentYet}
          </Text>
          <View style={styles.actions}>
            {/* Tried again where it may go now: refused, or gone, as a page restored since. */}
            {(entry.failure?.kind === 'refused' || entry.failure?.kind === 'gone') && (
              <Button
                label={words.edit.tryAgain}
                quiet
                onPress={() => void queue.retry({ kind: 'page', id: entry.id }).catch(() => {})}
              />
            )}
            {/* Kept as a page of its own where its page is gone, or out of reach. */}
            {entry.failure?.kind === 'gone' && (
              <Button
                label={words.edit.saveAsNew}
                quiet
                onPress={() => void oneRecovery(() => saveAsNew(tools, entry, ask))}
              />
            )}
            <Button
              label={words.edit.copyText}
              quiet
              onPress={() =>
                void Share.share({ message: library.changeText(entry.payload) }).catch(() => {})
              }
            />
            {/* Only one that stopped, which nothing is sending: one that waits may be on its way. */}
            {entry.failure && (
              <Button label={words.edit.discard} quiet onPress={() => discard(entry)} />
            )}
          </View>
        </View>
      ))}
    </View>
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
