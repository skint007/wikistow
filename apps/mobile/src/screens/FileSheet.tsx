// The reader's sheet for one of a page's files (#1319): it names the file
// while it is decrypted, then offers Share…, and only that tap hands it to
// the phone's share sheet (`file-sheet.ts`). The sheet belongs to the page
// view it was opened from: leaving the screen, a lock or sign-out (which
// take the screen away), or the page no longer showing the file, closes
// it, and deletes what was decrypted.
import type { AttachmentRef, PageId, SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useFocusEffect } from '@react-navigation/native';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { FileSheet, type Written } from '../file-sheet';
import type { ExportSink } from '../transfer';
import { fileName } from '../reader';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { Button } from './parts';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/** Where the files decrypted in this session are written, for the app they go to. */
const opened = () => new Directory(Paths.cache, 'opened-files');

/**
 * The folder of the file handed to the share sheet last, while its app may
 * still read it: as the vault locks when the person leaves for the share
 * sheet, the session's end leaves it, for the next open or session to delete.
 */
let handedOut: string | null = null;

/** Whether two addresses of a folder are the same, one written with its last slash and one without. */
const same = (a: string, b: string) => a.replace(/\/$/, '') === b.replace(/\/$/, '');

/**
 * Every decrypted file given to the share sheet, gone: when the next is
 * opened, and when a session starts, so one left by an app closed
 * meanwhile goes too. As a session ends (`keepHandedOut`), all but the one
 * handed out last, which the app it went to may still be reading: on
 * Android the share sheet is another app's screen, and leaving for it can
 * lock the vault.
 */
export function forgetOpenedFiles({
  keepHandedOut = false,
  keep,
}: {
  keepHandedOut?: boolean;
  /** One folder to keep, as an export's zip about to be handed out (`shareWritten`). */
  keep?: string;
} = {}): void {
  const root = opened();
  const kept = keep ?? (keepHandedOut ? handedOut : null);
  if (kept) {
    try {
      for (const each of root.exists ? root.list() : []) {
        if (same(each.uri, kept)) continue;
        each.delete();
      }
    } catch {
      // Nothing there, or the cache already cleared.
    }
    return;
  }
  handedOut = null;
  // And what the share sheet staged of one on iOS, a copy under another name.
  for (const folder of [root, new Directory(Paths.cache, 'expo-sharing-tmp')]) {
    try {
      if (folder.exists) folder.delete();
    } catch {
      // Nothing there, or the cache already cleared.
    }
  }
}

/**
 * A file named `name` in a folder of its own, `id`, among the session's
 * decrypted files, written a chunk at a time, as an export's zip is for the
 * share sheet (#1273). It goes as they do (`forgetOpenedFiles`); `remove`
 * deletes it sooner.
 */
export function openForSharing(id: string, name: string): ExportSink & { written: Written } {
  const folder = new Directory(opened(), id);
  const remove = () => {
    try {
      if (folder.exists) folder.delete();
    } catch {
      // Gone already.
    }
  };
  try {
    folder.create({ intermediates: true, idempotent: true });
    const file = new File(folder, name);
    file.create();
    const handle = file.open();
    return {
      write: (chunk) => handle.writeBytesSync(chunk),
      close: () => handle.close(),
      remove,
      written: { uri: file.uri, folder: folder.uri, remove },
    };
  } catch (error) {
    remove();
    throw error;
  }
}

/**
 * `written` handed to the phone's share sheet: kept while the app it goes
 * to may read it, as a file's from the reader is. Not handed out, it is
 * deleted, and this throws.
 */
export async function shareWritten(
  written: Written,
  { mimeType, title }: { mimeType: string; title: string },
): Promise<void> {
  // What was handed out before goes, as when the reader opens the next file.
  forgetOpenedFiles({ keep: written.folder });
  handedOut = written.folder;
  try {
    // On iOS the type goes by the file's name, as `useFileSheet` hands one out.
    await Sharing.shareAsync(written.uri, {
      ...(Platform.OS !== 'ios' && { mimeType }),
      dialogTitle: title,
    });
  } catch (error) {
    if (handedOut !== null && same(handedOut, written.folder)) handedOut = null;
    written.remove();
    throw error;
  }
}

/** The page view a sheet opens files of: its page, the version shown and its files. */
export type ShownFiles = {
  spaceId: SpaceId;
  pageId: PageId;
  audience: 'draft' | 'published';
  files: readonly AttachmentRef[];
};

/**
 * The sheet for the page view `shown`, null while none is shown: `open`
 * opens a file of it by ID, and `sheet` is drawn over the screen.
 */
export function useFileSheet(
  tools: PagesTools,
  shown: ShownFiles | null,
): { open: (id: string) => void; sheet: ReactNode } {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  // Read as each file is: the tools change as the connection comes and
  // goes, which mustn't close a sheet open on the same page.
  const now = useRef(tools);
  now.current = tools;
  const spaceId = shown?.spaceId ?? null;
  const pageId = shown?.pageId ?? null;
  const audience = shown?.audience ?? null;
  const files = shown?.files ?? null;
  // A sheet for each page and version: another page, or the other version, closes it.
  const sheet = useMemo(
    () =>
      new FileSheet<AttachmentRef>({
        readable: async (file) => {
          const online = now.current.connection.get().online && !ctx.unconfirmed;
          if (online || ctx.keptContent?.hasBlob(file.blobHash)) return true;
          // Offline, one waiting in the queue with a change of this person's.
          const queued = (await ctx.keptContent?.queue.held([file]).catch(() => [])) ?? [];
          return queued.some((ref) => ref.blobHash === file.blobHash);
        },
        read: (file) => {
          if (!spaceId || !pageId || !audience) throw new Error('No page is shown');
          return library.readAttachment(
            ctx,
            { spaceId, pageId },
            audience,
            file,
            // Kept for offline, as the web marks a file opened (ADR 0009).
            { opened: true },
          );
        },
        forget: forgetOpenedFiles,
        write: async (file, bytes) => {
          const folder = new Directory(opened(), library.editing.newRevisionId());
          const remove = () => {
            try {
              if (folder.exists) folder.delete();
            } catch {
              // Gone already.
            }
          };
          try {
            folder.create({ intermediates: true, idempotent: true });
            const written = new File(folder, fileName(file.name));
            written.create();
            await written.write(bytes);
            return { uri: written.uri, folder: folder.uri, remove };
          } catch (error) {
            // Nothing half written stays, as when the phone's storage is full.
            remove();
            throw error;
          }
        },
        signedOut: (error) => error instanceof ApiError && error.code === 'unauthenticated',
        signOut: () => now.current.signedOut(),
      }),
    [spaceId, pageId, audience, ctx, library],
  );
  const state = useSyncExternalStore(sheet.subscribe, sheet.get);
  // The page's files as shown now, which a file handed out must still be among.
  const filesNow = useRef(files);
  filesNow.current = files;
  // The file Share… was tapped for, handed out once this sheet has gone.
  const handing = useRef<{ written: Written; file: AttachmentRef } | null>(null);
  // Closed, and what it decrypted deleted, as the screen goes, or another page's sheet takes its place.
  useEffect(
    () => () => {
      sheet.close();
      handing.current?.written.remove();
      handing.current = null;
    },
    [sheet],
  );
  // And as the person leaves the screen, for another page over it or another tab.
  useFocusEffect(
    useCallback(
      () => () => {
        sheet.close();
        handing.current?.written.remove();
        handing.current = null;
      },
      [sheet],
    ),
  );
  // A page drawn again without the file, as after a save elsewhere took it
  // out, or one taken away (which shows no files): the sheet closes. The
  // same file, a redraw of the page that still has it, keeps the sheet.
  const named = state?.file;
  const stillThere =
    named === undefined ||
    (files?.some((file) => file.id === named.id && file.blobHash === named.blobHash) ?? false);
  useEffect(() => {
    if (!stillThere) sheet.close();
  }, [stillThere, sheet]);

  const handOut = useCallback(() => {
    const given = handing.current;
    handing.current = null;
    if (!given) return;
    // Taken out of the page as the sheet went (iOS hands out once it is
    // dismissed): let go, as an open sheet is.
    const { id, blobHash } = given.file;
    if (!filesNow.current?.some((file) => file.id === id && file.blobHash === blobHash)) {
      given.written.remove();
      return;
    }
    handedOut = given.written.folder;
    // On iOS the type goes by the file's name: a type given there makes the
    // share sheet stage a copy of its own under another name.
    Sharing.shareAsync(given.written.uri, {
      ...(Platform.OS !== 'ios' && { mimeType: given.file.mediaType }),
      dialogTitle: given.file.name,
    }).catch(() => {
      // Never handed out: nothing of it stays.
      if (handedOut !== null && same(handedOut, given.written.folder)) handedOut = null;
      given.written.remove();
      Alert.alert(filled(words.files.failed, { name: given.file.name }));
    });
  }, [words]);
  const open = state !== null;
  // The share sheet comes once this one has gone: on iOS when it is
  // dismissed (`onDismiss`, iOS's only), as one can't show over the other;
  // on Android as it closes.
  useEffect(() => {
    if (!open && Platform.OS !== 'ios') handOut();
  }, [open, handOut]);

  const openFile = useCallback(
    (id: string) => {
      // One at a time: not while the last is still on its way to the share sheet.
      if (handing.current) return;
      const file = files?.find((each) => each.id === id);
      if (file) sheet.open(file);
    },
    [files, sheet],
  );

  const share = () => {
    const file = state?.file;
    const written = sheet.share();
    if (written && file) handing.current = { written, file };
  };
  const name = state?.file.name ?? '';
  const body =
    state?.state === 'decrypting' ? (
      <View style={styles.status}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.saying} accessibilityLiveRegion="polite">
          {filled(words.files.decrypting, { name })}
        </Text>
      </View>
    ) : state?.state === 'notKept' || state?.state === 'failed' ? (
      <Text style={styles.saying} accessibilityRole="alert" testID="file-sheet-problem">
        {filled(state.state === 'notKept' ? words.files.notKept : words.files.failed, { name })}
      </Text>
    ) : null;
  return {
    open: openFile,
    sheet: (
      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => sheet.close()}
        onDismiss={Platform.OS === 'ios' ? handOut : undefined}
      >
        <Pressable style={styles.backdrop} accessible={false} onPress={() => sheet.close()} />
        <View style={styles.sheet} testID="file-sheet">
          {/* What it says scrolls, however long the name and large the text: Close stays on screen. */}
          <ScrollView style={styles.said} contentContainerStyle={styles.saidInside}>
            <Text style={styles.name} accessibilityRole="header">
              {name}
            </Text>
            {body}
          </ScrollView>
          <View style={styles.buttons}>
            {state?.state === 'ready' && (
              <Button testID="file-sheet-share" label={words.files.share} onPress={share} />
            )}
            <Button
              testID="file-sheet-close"
              label={words.files.close}
              quiet
              onPress={() => sheet.close()}
            />
          </View>
        </View>
      </Modal>
    ),
  };
}

const useStyles = themed((colors) => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' },
  sheet: {
    maxHeight: '85%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: space.medium,
    paddingBottom: space.large,
    paddingHorizontal: space.edge,
    gap: space.medium,
  },
  name: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  said: { flexShrink: 1 },
  saidInside: { gap: space.medium },
  saying: { fontSize: 15, color: colors.muted, flexShrink: 1 },
  buttons: { gap: space.small },
}));
