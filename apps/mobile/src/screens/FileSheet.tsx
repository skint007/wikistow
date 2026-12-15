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
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { FileSheet, type Written } from '../file-sheet';
import { fileName } from '../reader';
import { colors, space } from '../theme';
import { filled } from '../words';
import { Button } from './parts';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/** Where the files decrypted in this session are written, for the app they go to. */
const opened = () => new Directory(Paths.cache, 'opened-files');

/**
 * Every decrypted file given to the share sheet, gone: when the next is
 * opened, and when a session ends or starts, so one left by an app closed
 * meanwhile goes too.
 */
export function forgetOpenedFiles(): void {
  // And what the share sheet staged of one on iOS, a copy under another name.
  for (const folder of [opened(), new Directory(Paths.cache, 'expo-sharing-tmp')]) {
    try {
      if (folder.exists) folder.delete();
    } catch {
      // Nothing there, or the cache already cleared.
    }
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
  const { ctx, library, words } = tools;
  const spaceId = shown?.spaceId ?? null;
  const pageId = shown?.pageId ?? null;
  const audience = shown?.audience ?? null;
  const files = shown?.files ?? null;
  // A sheet for each page and version: another page, or the other version, closes it.
  const sheet = useMemo(
    () =>
      new FileSheet<AttachmentRef>({
        readable: async (file) => {
          const online = tools.connection.get().online && !ctx.unconfirmed;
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
          folder.create({ intermediates: true, idempotent: true });
          const written = new File(folder, fileName(file.name));
          written.create();
          await written.write(bytes);
          return {
            uri: written.uri,
            remove: () => {
              try {
                folder.delete();
              } catch {
                // Gone already.
              }
            },
          };
        },
        signedOut: (error) => error instanceof ApiError && error.code === 'unauthenticated',
        signOut: tools.signedOut,
      }),
    [spaceId, pageId, audience, ctx, library, tools],
  );
  const state = useSyncExternalStore(sheet.subscribe, sheet.get);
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
    // On iOS the type goes by the file's name: a type given there makes the
    // share sheet stage a copy of its own under another name.
    Sharing.shareAsync(given.written.uri, {
      ...(Platform.OS !== 'ios' && { mimeType: given.file.mediaType }),
      dialogTitle: given.file.name,
    }).catch(() => Alert.alert(filled(words.files.failed, { name: given.file.name })));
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
        <Text style={styles.said} accessibilityLiveRegion="polite">
          {filled(words.files.decrypting, { name })}
        </Text>
      </View>
    ) : state?.state === 'notKept' || state?.state === 'failed' ? (
      <Text style={styles.said} accessibilityRole="alert" testID="file-sheet-problem">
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
          <Text style={styles.name} accessibilityRole="header" numberOfLines={3}>
            {name}
          </Text>
          {body}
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

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' },
  sheet: {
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
  said: { fontSize: 15, color: colors.muted, flexShrink: 1 },
  buttons: { gap: space.small },
});
