// Export… for a space, a folder or a page (#1273), as the web's export
// dialog (`export-dialog.tsx`): the pages the person can read there as a
// zip of Markdown files, links as wikilinks or, switched on, Markdown
// links, handed to the phone's share sheet. It shows how far it has got,
// and stops if the person leaves. The zip is written a chunk at a time to
// the session's decrypted files (`openForSharing`), and goes as they do.
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery } from '@tanstack/react-query';
import type { exportOperations } from '@wikistow/client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, ScrollView, Switch, Text, View } from 'react-native';
import { spaceWaitsIn } from '../manage';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { exportStatus, exportSummary, exportToFile } from '../transfer';
import { filled } from '../words';
import type { Written } from '../file-sheet';
import { openForSharing, shareWritten } from './FileSheet';
import { failureText } from './node-actions';
import { live, queueQuery, type PagesParams, type PagesTools } from './PagesTab';
import { Button, Problem } from './parts';
import { useTitleUnder } from './trust-now';

type Props = NativeStackScreenProps<PagesParams, 'Export'> & { tools: PagesTools };

/** Resolves once the app is in front, at once if it is. */
function appInFront(): Promise<void> {
  if (AppState.currentState === 'active') return Promise.resolve();
  return new Promise((resolve) => {
    const listening = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      listening.remove();
      resolve();
    });
  });
}

/** An export past what a zip, or the phone, can hold. */
class TooLarge extends Error {}

export function ExportScreen({ route, navigation, tools }: Props) {
  const { words, library, ctx } = tools;
  const { spaceId, folderId, pageId } = route.params;
  // A page's title only while the phone trusts what it did as that was
  // checked (#1479); a folder's or the space's name stays.
  const pageName = useTitleUnder(ctx, route.params.name, route.params.trustAt);
  const name = pageId === undefined ? route.params.name : (pageName ?? words.pages.untitled);
  // As it is when the share sheet opens, after the person is back in the app.
  const nameNow = useRef(name);
  nameNow.current = name;
  const styles = useStyles();
  const colors = useColors();
  const online = useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  // What waits on this phone in the space: not in the zip, which says so.
  const queue = useQuery(queueQuery(tools));
  const waiting = spaceWaitsIn(queue.data ?? [], spaceId);
  // Off by default: wikilinks, which Obsidian reads.
  const [markdownLinks, setMarkdownLinks] = useState(false);
  const [progress, setProgress] = useState<exportOperations.ExportProgress | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // The zip made, and what it left out, until the person leaves.
  const [made, setMade] = useState<{ written: Written; left: string | null } | null>(null);
  const [sharing, setSharing] = useState(false);
  const running = useRef<AbortController | null>(null);
  const gone = useRef(false);
  // The zip given to the share sheet, which keeps it while its app may read it.
  const handed = useRef(false);
  const madeNow = useRef(made);
  madeNow.current = made;
  useEffect(() => {
    navigation.setOptions({
      title: filled(words.transfer.exportTitle, { name: isolated(shown(name)) }),
    });
  }, [navigation, words, name]);
  // Leaving stops the export, and a zip not handed out goes.
  useEffect(
    () => () => {
      gone.current = true;
      running.current?.abort();
      if (madeNow.current && !handed.current) madeNow.current.written.remove();
    },
    [],
  );
  // So does another screen or tab coming over it: nothing goes to the share
  // sheet from a screen the person has left, which on iOS could meet
  // another's modal. Back on it, Export starts again.
  useFocusEffect(
    useCallback(
      () => () => {
        running.current?.abort();
        // Ready for Export again on coming back, while the old one ends behind.
        running.current = null;
        setProgress(null);
        if (madeNow.current && !handed.current) madeNow.current.written.remove();
        // One handed out may go meanwhile, as the reader opens another
        // file: Share… isn't offered for it again.
        setMade(null);
      },
      [],
    ),
  );

  const share = async (written: Written, leave: boolean) => {
    // Not while the person is in another app: once they are back.
    await appInFront();
    // Only from the screen in front.
    if (gone.current || !navigation.isFocused()) {
      if (!handed.current) written.remove();
      return;
    }
    setSharing(true);
    setProblem(null);
    handed.current = true;
    try {
      await shareWritten(written, {
        mimeType: 'application/zip',
        title: filled(words.transfer.exportTitle, { name: shown(nameNow.current) }),
      });
      if (leave && !gone.current) navigation.goBack();
    } catch {
      // Not handed out, it is gone: Export makes it again.
      handed.current = false;
      if (gone.current) return;
      setMade(null);
      setProblem(words.transfer.shareFailed);
    } finally {
      if (!gone.current) setSharing(false);
    }
  };

  const start = async () => {
    if (running.current || !live(tools)) return;
    const controller = new AbortController();
    running.current = controller;
    setProblem(null);
    setMade(null);
    handed.current = false;
    setProgress({ phase: 'pages', done: 0, total: 0 });
    const scope = pageId ? { spaceId, pageId } : folderId ? { spaceId, folderId } : { spaceId };
    // One name for every zip: a name shown here may be a change waiting
    // on this phone, which the zip doesn't hold.
    const file = `${library.transfer.safeName(words.transfer.fileName, { fallback: 'WikiStow export' }).stem}.zip`;
    try {
      const { sink, summary } = await exportToFile(
        () => openForSharing(library.editing.newRevisionId(), file),
        controller.signal,
        (out) =>
          library.transfer.zipExport(ctx, scope, {
            out,
            tooLarge: () => new TooLarge(),
            links: markdownLinks ? 'markdown' : 'wiki',
            signal: controller.signal,
            // What is left running once it has finished says nothing more.
            onProgress: (next) => {
              if (!controller.signal.aborted && !gone.current) setProgress(next);
            },
          }),
      );
      if (gone.current || controller.signal.aborted || !navigation.isFocused()) {
        sink.remove();
        return;
      }
      const left = exportSummary(words, summary);
      setMade({ written: sink.written, left });
      // Straight to the share sheet, as the web's downloads at once, and
      // the screen goes once it has been handed out. With something left
      // out, the screen says so first, with Share…: leaving for the share
      // sheet can lock the vault, which would take what it says away.
      if (left === null) void share(sink.written, true);
    } catch (error) {
      if (gone.current || controller.signal.aborted) return;
      if (error instanceof library.transfer.ExportAbandoned) return;
      if (error instanceof TooLarge) {
        setProblem(words.transfer.exportTooLarge);
        return;
      }
      const text = failureText(tools, error);
      if (text === null) tools.signedOut();
      else setProblem(text);
    } finally {
      // Stop what is left running: once one download fails the export, the others.
      controller.abort();
      // Not a newer export's progress, started after this one was left.
      if (running.current === controller) {
        running.current = null;
        if (!gone.current) setProgress(null);
      }
    }
  };

  const busy = progress !== null;
  const about = pageId ? words.transfer.exportPageAbout : words.transfer.exportAbout;
  return (
    <ScrollView testID="export-screen" contentContainerStyle={styles.screen}>
      <Text style={styles.note}>{about}</Text>
      <View style={styles.switchRow}>
        <View style={styles.grow}>
          <Text style={styles.strong} nativeID="export-markdown-links">
            {words.transfer.markdownLinks}
          </Text>
          <Text style={styles.note}>{words.transfer.markdownLinksAbout}</Text>
        </View>
        <Switch
          testID="export-markdown-links"
          accessibilityLabel={words.transfer.markdownLinks}
          accessibilityHint={words.transfer.markdownLinksAbout}
          value={markdownLinks}
          disabled={busy || made !== null}
          onValueChange={setMarkdownLinks}
          trackColor={{ true: colors.primary }}
        />
      </View>
      <Text style={styles.note}>{words.transfer.unencrypted}</Text>
      {waiting && (
        <Text style={styles.note} testID="export-waiting">
          {words.transfer.waitingNote}
        </Text>
      )}
      {progress !== null && (
        <View style={styles.progress}>
          <Text style={styles.strong} accessibilityLiveRegion="polite" testID="export-status">
            {exportStatus(words, progress)}
          </Text>
          <Bar done={progress.done} total={progress.total} />
        </View>
      )}
      {made !== null && (
        <Text style={styles.strong} accessibilityLiveRegion="polite" testID="export-made">
          {made.left ?? words.transfer.exportReady}
        </Text>
      )}
      {problem && <Problem>{problem}</Problem>}
      {!online && made === null && !busy && (
        <Text style={styles.note}>{words.manage.needsConnection}</Text>
      )}
      <View style={styles.actions}>
        <Button
          quiet
          testID="export-cancel"
          label={made !== null ? words.transfer.close : words.transfer.cancel}
          onPress={() => navigation.goBack()}
        />
        {made !== null ? (
          <Button
            testID="export-share"
            busy={sharing}
            label={words.files.share}
            onPress={() => void share(made.written, false)}
          />
        ) : (
          <Button
            testID="export-start"
            busy={busy}
            disabled={!online}
            label={busy ? words.transfer.exporting : words.transfer.export}
            onPress={() => void start()}
          />
        )}
      </View>
    </ScrollView>
  );
}

/** How far it has got, as the web's progress bar. */
export function Bar({ done, total }: { done: number; total: number }) {
  const styles = useStyles();
  const part = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <View
      style={styles.track}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: total, now: done }}
    >
      <View style={[styles.fill, { width: `${part * 100}%` }]} />
    </View>
  );
}

const useStyles = themed((colors) => ({
  screen: { padding: space.edge, gap: space.medium },
  note: { fontSize: 15, lineHeight: 21, color: colors.muted },
  strong: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: colors.foreground },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  grow: { flex: 1, gap: 2 },
  progress: { gap: space.small },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 4, backgroundColor: colors.primary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.small },
}));
