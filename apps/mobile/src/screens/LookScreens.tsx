// A folder's Emoji and colour… (#1244), as the web's folder menu changes
// them (`packages/ui/src/shell/folder-look.tsx`): its emoji or icon of the
// icon set (#1363) from the picker, and its colour, one of the design's
// tints, with a way back to ⭐ on blue. It goes through the page writer,
// so offline it waits on this phone.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MetadataRevisionId } from '@wikistow/contracts';
import { ApiError } from '@wikistow/client/api';
import { iconAddress } from '@wikistow/client/pictures';
import { symbolWords } from '@wikistow/client/symbols';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import {
  DEFAULT_CHOICE,
  TINTS,
  folderChoice,
  folderLookChanges,
  picked,
  sameChoice,
  choiceImage,
  tintOf,
  type FolderChoice,
  type Tint,
} from '../looks';
import { waitingFor } from '../manage';
import { isolated, shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { pickPicture, type PickedPicture } from '../device';
import { picks } from '../held-picks';
import { iconImage, refusalText } from '../image-prep';
import { EmojiSheet } from './EmojiSheet';
import { Picture } from './Picture';
import { failureText } from './node-actions';
import { Button, Problem } from './parts';
import { useResumedLook } from './resumed-look';
import {
  live,
  queueQuery,
  reloaded,
  shownData,
  treeChanged,
  treeOptions,
  type PagesParams,
  type PagesTools,
} from './PagesTab';

const tintLabel = (words: Words, tint: Tint) => {
  switch (tint) {
    case 'green':
      return words.looks.tintGreen;
    case 'orange':
      return words.looks.tintOrange;
    case 'blue':
      return words.looks.tintBlue;
    case 'pink':
      return words.looks.tintPink;
    case 'purple':
      return words.looks.tintPurple;
  }
};

/** A folder's tile: its own image, else its icon of the icon set, else its emoji, on its tint. */
export function FolderTile({
  emoji,
  tint,
  image,
  symbol,
  size = 48,
}: {
  emoji: string;
  tint: string;
  image: string | null;
  symbol: string | null;
  size?: number;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View
      style={[
        styles.tile,
        { width: size, height: size, backgroundColor: colors.folder[tintOf(tint)] },
      ]}
    >
      <Picture
        image={image}
        symbol={symbol}
        // As the emoji would be, 1.2 times its size, as the web draws one.
        size={Math.round(size * 0.55 * 1.2)}
        emoji={<Text style={{ fontSize: size * 0.55 }}>{shown(emoji)}</Text>}
      />
    </View>
  );
}

/**
 * Emoji and colour… for a folder, read from the tree each time, so a save
 * after someone's change is based on what it loaded again. Offline, or with
 * a change of the folder waiting, it is saved on this phone and its image
 * stays as it is, as the web's.
 */
export function FolderLookScreen({
  navigation,
  route,
  tools,
}: NativeStackScreenProps<PagesParams, 'FolderLook'> & { tools: PagesTools }) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.looks;
  const { spaceId, folderId, resumed } = route.params;
  const queries = useQueryClient();
  const tree = useQuery(treeOptions(tools, spaceId));
  const queue = useQuery(queueQuery(tools));
  const online = useSyncExternalStore(
    tools.connection.subscribe,
    () => tools.connection.get().online,
  );
  const offline = !(online && tools.confirmed);
  const loaded = shownData(tree)?.folders.find((each) => each.id === folderId)?.metadata;
  const opened = loaded?.opened.kind === 'current' ? loaded.opened.metadata : null;
  const imageWaits = offline || waitingFor(queue.data ?? [], folderId) !== 'none';
  // What was chosen, with the version of the folder it was chosen on.
  const [choice, setChoice] = useState<{ look: FolderChoice; head: MetadataRevisionId } | null>(
    null,
  );
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  // Someone changed the folder since: what was chosen goes, and saying so,
  // so a save never writes a choice over what they changed. Not while
  // saving, where the server refuses a stale one and this save's own change
  // comes next.
  const head = loaded?.head;
  // The version shown now, for an image still being made ready when it changes.
  const headNow = useRef(head);
  headNow.current = head;
  useEffect(() => {
    if (!busy && choice && head !== undefined && choice.head !== head) {
      setChoice(null);
      // A picker opened on the old version goes too, so nothing is picked on the new one unseen.
      setPicking(false);
      setProblem(w.folderStale);
    }
  }, [busy, choice, head, w]);
  // A photo picked for its image before the vault locked (#1466): made
  // ready before anything here is offered, and chosen only if the folder is
  // still at the version it was picked on, as a pick there would be. Its
  // tree is read since the vault opened, the tabs' reads going with a lock.
  const preparing = useResumedLook({
    words,
    resumed,
    kind: 'folder-look',
    // The queue read too: before it answers, a change of the folder waiting would look like none.
    ready:
      !tree.isPending &&
      tree.fetchStatus === 'idle' &&
      !queue.isPending &&
      queue.fetchStatus === 'idle',
    tools,
    spaceId,
    folderId,
    problem: (place) => {
      if (place.kind !== 'folder-look' || place.folderId !== folderId || !loaded || !opened)
        return w.folderUnreadable;
      if (loaded.head !== place.head) return w.folderStale;
      if (offline) return words.manage.needsConnection;
      if (imageWaits) return words.manage.sendsFirst;
      // A queue it couldn't read may hide a change waiting: the photo isn't used.
      if (queue.isError) return words.edit.fileNotAdded;
      return null;
    },
    use: (icon, place) => {
      if (!loaded || !opened) return;
      setProblem(null);
      // On the version it was picked on, not the one shown: one shown since
      // drops it through the stale effect above, and Save never takes it.
      setChoice({
        look: {
          ...folderChoice(opened),
          symbol: null,
          image: { icon, address: iconAddress(icon) },
        },
        // The pick kept the ID of `loaded.head` as it was then.
        head: place.head as MetadataRevisionId,
      });
    },
    say: setProblem,
  });
  const name = opened ? isolated(shown(opened.name)) : null;
  useEffect(() => {
    navigation.setOptions({
      title: name === null ? w.folderTitleUnnamed : filled(w.folderTitle, { name }),
    });
  }, [navigation, name, w]);
  // From the start, as the tree loads: a slow one would show a blank screen.
  if (preparing) {
    return (
      <ScrollView contentContainerStyle={styles.form}>
        <Text style={styles.note}>{words.picks.preparing}</Text>
      </ScrollView>
    );
  }
  if (!loaded || !opened) {
    return (
      <ScrollView contentContainerStyle={styles.form}>
        {tree.isPending ? null : <Text style={styles.note}>{w.folderUnreadable}</Text>}
      </ScrollView>
    );
  }
  const current = folderChoice(opened);
  // Only a choice made on this version counts, and offline, or with a change
  // of the folder waiting, the image stays as it is, however it was chosen.
  const chosen = choice?.head === loaded.head ? choice.look : null;
  const look = chosen ? picked(current, chosen, imageWaits) : current;
  // Each pick changes the choice as made, not as shown: an image kept only
  // while offline isn't written into it.
  const base = chosen ?? current;
  const pick = (next: FolderChoice) => {
    setProblem(null);
    setChoice({ look: next, head: loaded.head });
  };
  // Leave this screen only, as a Search jump may have put others above it.
  const leave = () => {
    const routes = navigation.getState().routes.filter((each) => each.key !== route.key);
    navigation.reset({ routes, index: routes.length - 1 } as never);
  };
  const save = async () => {
    if (busy) return;
    const changes = folderLookChanges(opened, look);
    if (!changes) return leave();
    setBusy(true);
    setProblem(null);
    try {
      await tools.library
        .pageWriter(tools.ctx, () => live(tools))
        .renameFolder({
          spaceId,
          folderId,
          current: loaded,
          changes,
        });
      await Promise.all([treeChanged(queries, spaceId), reloaded(queries, ['queue'])]);
      if (live(tools)) tools.keepSpace(spaceId);
      if (mounted.current) leave();
    } catch (error) {
      if (!mounted.current) return;
      // Someone changed it meanwhile: show what it is now, to choose again from.
      if (error instanceof ApiError && error.code === 'stale-head') {
        await treeChanged(queries, spaceId);
        setChoice(null);
        setProblem(w.folderStale);
        return;
      }
      const text = failureText(tools, error);
      if (text === null) tools.signedOut();
      else setProblem(text);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const image = choiceImage(look, opened);
  return (
    <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      <Text style={styles.note}>
        {w.folderNote}
        {offline ? ` ${words.manage.savedHere}` : ''}
      </Text>
      <Text style={styles.label}>{words.symbols.picture}</Text>
      <View style={styles.line}>
        <Pressable
          testID="folder-emoji"
          accessibilityRole="button"
          accessibilityLabel={
            image
              ? w.changeImage
              : look.symbol
                ? filled(words.symbols.change, { name: symbolWords(look.symbol) })
                : filled(w.changeEmoji, { emoji: shown(look.emoji) })
          }
          onPress={() => setPicking(true)}
          style={({ pressed }) => [styles.pick, pressed && styles.pressed]}
        >
          <FolderTile emoji={look.emoji} tint={look.tint} image={image} symbol={look.symbol} />
        </Pressable>
      </View>
      {imageWaits && image && <Text style={styles.note}>{w.imageStays}</Text>}
      <Text style={styles.label} accessibilityRole="header">
        {w.colour}
      </Text>
      <View style={styles.tints}>
        {TINTS.map((tint) => {
          const chosen = look.tint === tint;
          return (
            <Pressable
              key={tint}
              testID={`folder-tint-${tint}`}
              accessibilityRole="button"
              accessibilityLabel={tintLabel(words, tint)}
              accessibilityState={{ selected: chosen }}
              onPress={() => pick({ ...base, tint })}
              style={styles.tintChoice}
            >
              <View style={[styles.ring, chosen && styles.ringChosen]}>
                <FolderTile
                  emoji={look.emoji}
                  tint={tint}
                  image={null}
                  symbol={look.symbol}
                  size={36}
                />
              </View>
              <Text style={[styles.tintName, chosen && styles.tintNameChosen]}>
                {tintLabel(words, tint)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {!sameChoice(look, DEFAULT_CHOICE) && (
        <View style={styles.line}>
          <Button
            testID="folder-reset"
            quiet
            label={w.reset}
            onPress={() => pick(DEFAULT_CHOICE)}
          />
        </View>
      )}
      {problem ? <Problem>{problem}</Problem> : null}
      <Button testID="folder-look-save" label={w.save} busy={busy} onPress={() => void save()} />
      {picking && (
        <EmojiSheet
          words={words}
          current={look.emoji}
          // Choosing an emoji drops the icon or image, so it shows.
          onPick={(emoji) => pick({ ...base, emoji, symbol: null, image: null })}
          // Choosing an icon drops the image; the emoji stays to fall back on.
          symbol={{
            current: look.symbol,
            onPick: (symbol) => pick({ ...base, symbol, image: null }),
            onRemove: () => pick({ ...base, symbol: null }),
          }}
          // An image picked drops the icon; offline, or with a change of the
          // folder waiting, it can't change, as on the web.
          image={{
            current: image,
            inSpace: { tools, spaceId },
            onPick: async (wanted, chosen) => {
              // Picked on this version: another change of the folder meanwhile drops it, as the choice goes.
              const began = loaded.head;
              // One already in the space (#1412) is kept as it is; else one from the phone's photos.
              // Kept for after the unlock if the vault locks meanwhile: none here, then.
              const picture = chosen
                ? null
                : await picks.pick(
                    { kind: 'folder-look', spaceId, folderId, head: began },
                    pickPicture,
                    (kept) => kept.release(),
                  );
              if (!chosen && !picture) return false;
              try {
                const icon = chosen ?? (await iconImage(picture as PickedPicture));
                if (!wanted()) return false;
                if (headNow.current !== began) {
                  // Changed meanwhile: nothing is kept, saying so, as for a choice made.
                  setPicking(false);
                  setProblem(w.folderStale);
                  return false;
                }
                pick({ ...base, symbol: null, image: { icon, address: iconAddress(icon) } });
                return true;
              } catch (error) {
                throw new Error(refusalText(words, error) ?? words.edit.fileNotAdded);
              } finally {
                picture?.release();
              }
            },
            ...(image && { onRemove: () => pick({ ...base, image: null }) }),
            waits: imageWaits
              ? offline
                ? words.manage.needsConnection
                : words.manage.sendsFirst
              : null,
          }}
          onClose={() => {
            setPicking(false);
          }}
        />
      )}
    </ScrollView>
  );
}

const useStyles = themed((colors) => ({
  form: { padding: space.edge, gap: space.small + 4 },
  note: { fontSize: 15, lineHeight: 21, color: colors.muted },
  label: { fontSize: 15, fontWeight: '700', color: colors.foreground, marginTop: space.small },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.medium },
  tile: { borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  pick: {
    padding: 4,
    borderRadius: 16,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: colors.border,
  },
  pressed: { opacity: 0.7 },
  tints: { flexDirection: 'row', flexWrap: 'wrap', gap: space.medium },
  tintChoice: { alignItems: 'center', gap: 4, minWidth: 52 },
  ring: { padding: 3, borderRadius: 15, borderWidth: 2, borderColor: 'transparent' },
  ringChosen: { borderColor: colors.primary },
  tintName: { fontSize: 13, fontWeight: '700', color: colors.muted },
  tintNameChosen: { color: colors.foreground },
}));
