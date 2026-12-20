// Import… into a space or a folder (#1273), as the web's import dialog
// (`import-dialog.tsx`): a zip of an Obsidian vault or a Joplin export, or
// a JEX, from the system's file picker, read, then imported, its steps
// kept by `ImportFlow`. While it imports, back asks first, as the web's
// Cancel does, since stopping leaves the pages not saved yet as empty
// drafts. The screen gone, as the vault locks, the import stops.
import { usePreventRemove } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import type { importOperations } from '@wikistow/client';
import { File, FileMode, type FileHandle } from 'expo-file-system';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ActivityIndicator, Platform, ScrollView, Text, View } from 'react-native';
import { canWatchLeaving } from '../../modules/wikistow-leave';
import { ownPicker } from '../own-pickers';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import {
  doneStatus,
  foundStatus,
  ImportFlow,
  importStatus,
  MAX_IMPORT_BYTES,
  readInChunks,
  ReadStopped,
  ReadTooLarge,
  skipReason,
  type ImportStage,
} from '../transfer';
import { filled, type Words } from '../words';
import { Bar } from './ExportScreen';
import { failureText } from './node-actions';
import { live, treeChanged, type PagesParams, type PagesTools } from './PagesTab';
import { Button, Problem } from './parts';

type Props = NativeStackScreenProps<PagesParams, 'Import'> & { tools: PagesTools };

/** Lines of the report shown at most, each list: thousands would only slow the screen. */
const REPORT_LINES = 300;

export function ImportScreen({ route, navigation, tools }: Props) {
  const { words, library, ctx } = tools;
  const { spaceId, folderId, name } = route.params;
  const styles = useStyles();
  const queries = useQueryClient();
  const online = useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  // Read as the import goes: the tools change as the connection comes and goes.
  const now = useRef(tools);
  now.current = tools;
  const flow = useMemo(
    () =>
      new ImportFlow(
        {
          pick: async () => {
            // The app's own picker: choosing isn't leaving the app (#1378).
            const picked = await ownPicker(() => File.pickFileAsync());
            if (picked.canceled) return null;
            const file = picked.result;
            return {
              size: file.size,
              bytes: async (wanted) => {
                // A piece at a time, where the file opens so: Android's
                // whole read holds it twice in its heap.
                let handle: FileHandle | null = null;
                try {
                  handle = file.open(FileMode.ReadOnly);
                  const open = handle;
                  const read = await readInChunks(
                    (length) => open.readBytes(length),
                    file.size,
                    MAX_IMPORT_BYTES,
                    wanted,
                  );
                  if (read) return read;
                } catch (error) {
                  if (error instanceof ReadTooLarge || error instanceof ReadStopped) throw error;
                  // Not one that opens so: read whole, as below.
                } finally {
                  try {
                    handle?.close();
                  } catch {
                    // Closed already.
                  }
                }
                if (!wanted()) throw new ReadStopped();
                return file.bytes();
              },
              // iOS gives the app a copy of its own, decrypted vault and all:
              // deleted once read. Android's is the person's own document.
              release: () => {
                if (Platform.OS !== 'ios') return;
                try {
                  if (file.exists) file.delete();
                } catch {
                  // Gone already.
                }
              },
            };
          },
          archiveFiles: library.transfer.archiveFiles,
          importFromOf: library.transfer.importFromOf,
          readImport: library.transfer.readImport,
          importNotes: async (source, onProgress, signal) => {
            try {
              return await library.transfer.importNotes(ctx, {
                scope: { spaceId, ...(folderId !== null && { folderId }) },
                source,
                onProgress,
                signal,
              });
            } finally {
              // What it made shows in the tree, finished or not.
              void treeChanged(queries, spaceId);
            }
          },
          stoppedWith: (error) =>
            error instanceof library.transfer.ImportStopped ? error.unfinished : null,
          failure: (error) =>
            error instanceof library.transfer.UnreadableArchive
              ? words.transfer.unreadableFile
              : failureText(now.current, error),
          signOut: () => now.current.signedOut(),
        },
        words,
      ),
    [library, ctx, spaceId, folderId, queries, words],
  );
  useEffect(() => () => flow.close(), [flow]);
  // On Android the picker is another app's screen. Where the phone can tell
  // it from leaving the app (#1378, Android 12L on), choosing a file keeps
  // the vault open. On an older one, with Lock when you leave the app on,
  // choosing would lock the vault and lose the file: the screen says so,
  // and Choose waits for the setting to be turned off. Read live, the
  // choice the vault's lock follows: the screen stays mounted while the
  // person changes it under You.
  const locksOnLeave = Platform.OS === 'android' && !canWatchLeaving && tools.locksOnLeave;
  const { stage, error } = useSyncExternalStore(flow.subscribe, flow.get);
  useEffect(() => {
    navigation.setOptions({
      title: filled(words.transfer.importTitle, { name: isolated(shown(name)) }),
    });
  }, [navigation, words, name]);
  // Back while importing asks first, as the web's Cancel; once it has stopped, back goes.
  const importing = stage.kind === 'importing';
  usePreventRemove(importing, () => flow.ask());

  const stop = stage.kind === 'importing' ? stage.stop : undefined;
  const busy = stage.kind === 'reading' || importing;
  return (
    <ScrollView testID="import-screen" contentContainerStyle={styles.screen}>
      <Text style={styles.note}>{words.transfer.importAbout}</Text>
      {(stage.kind === 'choose' || stage.kind === 'reading') && (
        <>
          <Text style={styles.note}>{words.transfer.importHow}</Text>
          <View style={styles.actions}>
            <Button
              quiet
              testID="import-choose"
              disabled={busy || !online || locksOnLeave}
              label={words.transfer.chooseFile}
              onPress={() => void flow.choose()}
            />
          </View>
          {locksOnLeave && (
            <Text style={styles.note} testID="import-locks">
              {words.transfer.locksOnLeave}
            </Text>
          )}
          {stage.kind === 'reading' && (
            <Working testID="import-reading" text={words.transfer.reading} />
          )}
        </>
      )}
      {stage.kind === 'ask' && (
        <View style={styles.group}>
          <Text style={styles.strong}>{words.transfer.askTitle}</Text>
          <Text style={styles.note}>{words.transfer.askNote}</Text>
          <View style={styles.actions}>
            <Button
              quiet
              testID="import-obsidian"
              label={words.transfer.obsidian}
              onPress={() => void flow.from('obsidian')}
            />
            <Button
              quiet
              testID="import-joplin"
              label={words.transfer.joplin}
              onPress={() => void flow.from('joplin')}
            />
          </View>
        </View>
      )}
      {stage.kind === 'found' && (
        <Text style={styles.strong} accessibilityLiveRegion="polite" testID="import-found">
          {stage.stopped ?? foundStatus(words, stage.source)}
        </Text>
      )}
      {stage.kind === 'importing' && (
        <View style={styles.group}>
          <Working
            testID="import-status"
            text={
              stop === 'stopping'
                ? words.transfer.stopping
                : stage.progress
                  ? importStatus(words, stage.progress)
                  : words.transfer.starting
            }
          />
          <Bar done={stage.progress?.done ?? 0} total={stage.progress?.total ?? 0} />
          {stop === 'asking' && (
            <View style={styles.group}>
              <Text style={styles.strong}>{words.transfer.stopTitle}</Text>
              <Text style={styles.note}>{words.transfer.stopNote}</Text>
            </View>
          )}
        </View>
      )}
      {stage.kind === 'done' && (
        <Report words={words} summary={stage.summary} maxPage={library.transfer.maxPage} />
      )}
      {error && <Problem>{error}</Problem>}
      {!online && (stage.kind === 'choose' || stage.kind === 'found') && (
        <Text style={styles.note}>{words.manage.needsConnection}</Text>
      )}
      <Footer
        stage={stage}
        words={words}
        flow={flow}
        online={online}
        leave={() => navigation.goBack()}
      />
    </ScrollView>
  );
}

/** The screen's buttons, as the web dialog's footer: Stop or Keep while asked, else Cancel and Import. */
function Footer({
  stage,
  words,
  flow,
  online,
  leave,
}: {
  stage: ImportStage;
  words: Words;
  flow: ImportFlow;
  online: boolean;
  leave: () => void;
}) {
  const styles = useStyles();
  const stop = stage.kind === 'importing' ? stage.stop : undefined;
  if (stop === 'asking') {
    return (
      <View style={styles.actions}>
        <Button
          quiet
          testID="import-stop"
          label={words.transfer.stop}
          onPress={() => flow.stopNow()}
        />
        {/* The safe answer. */}
        <Button testID="import-keep" label={words.transfer.keep} onPress={() => flow.keepGoing()} />
      </View>
    );
  }
  const importing = stage.kind === 'importing';
  return (
    <View style={styles.actions}>
      <Button
        quiet
        testID="import-cancel"
        disabled={stop === 'stopping'}
        label={stage.kind === 'done' ? words.transfer.close : words.transfer.cancel}
        onPress={() => (importing ? flow.ask() : leave())}
      />
      {(stage.kind === 'found' || importing) && (
        <Button
          testID="import-start"
          busy={importing}
          disabled={!online}
          label={importing ? words.transfer.importing : words.transfer.import}
          onPress={() => void flow.start()}
        />
      )}
    </View>
  );
}

/** Says work is going on. */
function Working({ text, testID }: { text: string; testID: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.working}>
      <ActivityIndicator color={colors.primary} />
      <Text style={[styles.strong, styles.grow]} accessibilityLiveRegion="polite" testID={testID}>
        {text}
      </Text>
    </View>
  );
}

/** What an import made, then each link it left as written and each note or file it left out. */
function Report({
  words,
  summary,
  maxPage,
}: {
  words: Words;
  summary: importOperations.ImportSummary;
  maxPage: string;
}) {
  const styles = useStyles();
  const { unresolved, skipped } = summary;
  return (
    <View style={styles.group}>
      <Text style={styles.strong} accessibilityLiveRegion="polite" testID="import-done">
        {doneStatus(words, summary)}
      </Text>
      {unresolved.length > 0 && (
        <View style={styles.group}>
          <Text style={styles.strong} accessibilityRole="header">
            {words.transfer.reportLinks}
          </Text>
          <Text style={styles.note}>{words.transfer.reportLinksNote}</Text>
          <Lines
            lines={unresolved.map(({ path, link }) =>
              filled(words.transfer.reportLink, {
                path: isolated(shown(path)),
                link: isolated(shown(link)),
              }),
            )}
          />
        </View>
      )}
      {skipped.length > 0 && (
        <View style={styles.group}>
          <Text style={styles.strong} accessibilityRole="header">
            {words.transfer.reportSkipped}
          </Text>
          <Lines
            lines={skipped.map(({ path, reason }) =>
              filled(words.transfer.reportSkip, {
                path: isolated(shown(path)),
                reason: skipReason(words, reason, maxPage),
              }),
            )}
          />
        </View>
      )}
      {summary.encrypted > 0 && <Text style={styles.note}>{words.transfer.reportEncrypted}</Text>}
    </View>
  );
}

function Lines({ lines }: { lines: string[] }) {
  const styles = useStyles();
  return (
    <View style={styles.box}>
      {lines.slice(0, REPORT_LINES).map((line, at) => (
        <Text key={at} style={styles.line} numberOfLines={2}>
          {line}
        </Text>
      ))}
      {lines.length > REPORT_LINES && <Text style={styles.line}>…</Text>}
    </View>
  );
}

const useStyles = themed((colors) => ({
  screen: { padding: space.edge, gap: space.medium },
  note: { fontSize: 15, lineHeight: 21, color: colors.muted },
  strong: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: colors.foreground },
  group: { gap: space.small },
  grow: { flex: 1 },
  working: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.small },
  box: {
    gap: 4,
    borderRadius: 12,
    backgroundColor: colors.card,
    padding: space.small + 4,
  },
  line: { fontSize: 14, color: colors.foreground },
}));
