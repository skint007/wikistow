import type { AttachmentRef } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { SpaceId } from '@wikistow/contracts';
import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dropShared, type Shared } from '../../modules/wikistow-share';
import { isolated, shown, spaceRows } from '../pages';
import { sharedMarkdown, sharedTitle } from '../share';
import { colors, space } from '../theme';
import { filled } from '../words';
import { Button } from './parts';
import { live, type PagesTools } from './PagesTab';
import { homeSpace } from './WaitingChanges';

/** A space the share can go in, by the name the Pages tab shows. */
type Place = { id: SpaceId; name: string };

/**
 * **Share to WikiStow** (#1046): what another app shared, saved as a new
 * page's draft at the top of a space, the person's home space first, as the
 * web's clipper saves a clip: its text first (`newPageDraft`), then each
 * file attached and listed. Through the page writer, so offline it waits
 * in this phone's queue. The page opens once saved, unless an editor is
 * open or it was made offline. The shared files' copies are deleted once
 * done, saved or not.
 */
export function ShareSheet({
  tools,
  shared,
  done,
  opened,
}: {
  tools: PagesTools;
  shared: Shared;
  /** Saved, or dropped: the sheet goes. */
  done: () => void;
  /** The page made, to open. */
  opened: (page: { spaceId: SpaceId; pageId: string; title: string }) => void;
}) {
  const { ctx, library, words } = tools;
  const [title, setTitle] = useState(() =>
    sharedTitle({
      text: shared.text,
      subject: shared.subject,
      fileNames: shared.files.map((file) => file.name),
    }),
  );
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [spaceId, setSpaceId] = useState<SpaceId | null>(null);
  const [busy, setBusy] = useState(false);
  const insets = useSafeAreaInsets();

  // The spaces this person holds, from the server, or offline as kept; the
  // home space chosen first.
  useEffect(() => {
    let gone = false;
    void (async () => {
      const spaces = live(tools) ? await library.loadSpaces(ctx).catch(() => null) : null;
      let list = spaces;
      if (!list) {
        try {
          list = library.keptSpaceList(ctx).spaces;
        } catch {
          list = [];
        }
      }
      const home = await homeSpace(tools).catch(() => null);
      if (gone) return;
      // Named as the Pages tab names them (`spaceRows`).
      const named = spaceRows(list, {
        space: words.pages.space,
        folder: words.pages.unreadableFolder,
        page: words.pages.untitled,
      }).map((row) => ({ id: row.spaceId, name: row.name }));
      setPlaces(named);
      setSpaceId((now) => now ?? (home as SpaceId | null) ?? named[0]?.id ?? null);
    })();
    return () => {
      gone = true;
    };
  }, [ctx, library, tools, words.pages]);

  const letGo = () => {
    for (const file of shared.files) dropShared(file.path);
  };
  const dontSave = () => {
    letGo();
    done();
  };

  const save = () =>
    void (async () => {
      if (!spaceId || busy) return;
      setBusy(true);
      const pageTitle = title.trim() || words.pages.untitled;
      const writer = library.pageWriter(ctx, () => live(tools));
      let made: { pageId: string; revisionId: string };
      try {
        made = await writer.newPageDraft({
          spaceId,
          parentId: null,
          title: pageTitle,
          markdown: sharedMarkdown(shared.text, []),
        });
      } catch (error) {
        setBusy(false);
        if (error instanceof ApiError && error.code === 'unauthenticated') {
          letGo();
          tools.signedOut();
          return;
        }
        Alert.alert(words.share.failed);
        return;
      }
      const page = { spaceId, pageId: made.pageId as never };
      // Each file attached, one at a time; one that won't go is left out.
      const refs: AttachmentRef[] = [];
      let leftOut = shared.refused > 0;
      for (const file of shared.files) {
        try {
          const bytes = await new File(`file://${file.path}`).bytes();
          refs.push(
            await writer.attach(page, { name: file.name, mediaType: file.mediaType, bytes }),
          );
        } catch {
          leftOut = true;
        }
      }
      if (refs.length > 0) {
        try {
          const drafts = writer.draft(page, { seen: null });
          const basedOn = (await drafts.waitingHead()) ?? (made.revisionId as never);
          await drafts.save({
            basedOn,
            payload: {
              ...library.newPayload({
                title: pageTitle,
                markdown: sharedMarkdown(shared.text, refs),
              }),
              attachments: refs,
            },
          });
        } catch {
          leftOut = true;
        }
      }
      letGo();
      // Made offline, the page is only in this phone's queue until sent:
      // nothing to open yet, and it waits under You.
      const queued = await ctx.keptContent?.queue.entryNow(made.pageId as never).catch(() => null);
      const waiting = Boolean(queued?.newPage);
      const place = places?.find((each) => each.id === spaceId)?.name ?? words.pages.space;
      const notes = [waiting && words.edit.notSentYet, leftOut && words.share.leftOut].filter(
        (note): note is string => Boolean(note),
      );
      Alert.alert(
        filled(words.share.savedTo, { title: isolated(pageTitle), path: isolated(place) }),
        notes.length > 0 ? notes.join('\n\n') : undefined,
      );
      done();
      if (!waiting) opened({ spaceId, pageId: made.pageId, title: pageTitle });
    })();

  return (
    <Modal visible animationType="slide" statusBarTranslucent onRequestClose={dontSave}>
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingTop: insets.top + space.medium, paddingBottom: insets.bottom + space.medium },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.heading}>{words.share.heading}</Text>
          <Text style={styles.label}>{words.share.titleLabel}</Text>
          <TextInput
            testID="share-title"
            style={styles.field}
            value={title}
            onChangeText={setTitle}
            placeholder={words.pages.untitled}
            placeholderTextColor={colors.muted}
          />
          {(shared.text?.trim() ?? '') !== '' && (
            <Text style={styles.preview} numberOfLines={4}>
              {shared.text}
            </Text>
          )}
          {shared.files.length > 0 && (
            <Text style={styles.preview} numberOfLines={3}>
              {shared.files.map((file) => shown(file.name)).join(', ')}
            </Text>
          )}
          <Text style={styles.label}>{words.pages.space}</Text>
          <View style={styles.places}>
            {(places ?? []).map((place) => (
              <Pressable
                key={place.id}
                testID={`share-space-${place.id}`}
                accessibilityRole="radio"
                accessibilityState={{ selected: place.id === spaceId }}
                onPress={() => setSpaceId(place.id)}
                style={[styles.place, place.id === spaceId && styles.chosen]}
              >
                <Text style={styles.placeName}>{place.name}</Text>
              </Pressable>
            ))}
          </View>
          <Button testID="share-save" label={words.share.save} busy={busy} onPress={save} />
          <Button testID="share-cancel" label={words.share.dontSave} quiet onPress={dontSave} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  body: { padding: space.edge, gap: space.medium },
  heading: { fontSize: 22, fontWeight: '800', color: colors.foreground },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  field: {
    paddingHorizontal: space.medium,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    fontSize: 16,
    color: colors.foreground,
  },
  preview: { fontSize: 14, lineHeight: 20, color: colors.muted },
  places: { gap: space.small },
  place: {
    padding: space.medium,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chosen: { borderColor: colors.primary, borderWidth: 2 },
  placeName: { fontSize: 15, fontWeight: '600', color: colors.foreground },
});
