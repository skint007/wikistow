import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  moveDestinations,
  moveRoute,
  nodeName,
  stoppedFolders,
  waitingFor,
  type Destination,
} from '../manage';
import { isolated, shown } from '../pages';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { failureText, moveTo } from './node-actions';
import { showNotice } from './Notice';
import { Button, Problem } from './parts';
import {
  queueQuery,
  shownData,
  treeOptions,
  useOwnerActs,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { ApiError } from '@wikistow/client/api';

type Props = NativeStackScreenProps<PagesParams, 'Move'> & { tools: PagesTools };

/** A place as the person reads it: the top of the space by its name, or the folders' names from the top. */
export const placeText = (
  words: Words,
  to: Destination,
  spaceName: string | null,
  /** In a sentence, as the notice says it, or as the list names it. */
  inSentence = false,
): string =>
  to.parentId === null
    ? filled(inSentence ? words.manage.topIn : words.manage.top, {
        space: isolated(spaceName ?? words.pages.space),
      })
    : to.path.map(isolated).join(' › ');

/**
 * Move to… (#1241), as the web's Move dialog moves within a space: where it
 * can go now, from the space's tree as it is (`moveDestinations`), within
 * the share it is in, so who can read it stays the same, then Move. A move
 * that waits on this phone says so first. The place picked stays picked
 * only while it is offered; then nothing is, until the person picks again.
 */
export function MoveScreen({ route, navigation, tools }: Props) {
  const { words, connection } = tools;
  const acting = route.params;
  const queries = useQueryClient();
  const treeQuery = useQuery(treeOptions(tools, acting.spaceId));
  // As the tree screen shows it: not what the server since refused or took
  // away, nor offline what the phone no longer keeps.
  const shownTree = shownData(treeQuery);
  const tree = { data: shownTree, isError: treeQuery.isError };
  const queue = useQuery(queueQuery(tools));
  const owner = useOwnerActs(tools, acting.spaceId, shownTree?.space?.role === 'owner');
  useEffect(() => {
    const error = treeQuery.error;
    if (error instanceof ApiError && error.code === 'unauthenticated') tools.signedOut();
  }, [treeQuery.error, tools]);
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const offline = !(online && tools.confirmed);
  const places = useMemo(() => {
    if (!shownTree) return null;
    // Where it is now, as the tree shows it, which may differ from where its sheet saw it.
    const listed =
      acting.kind === 'folder'
        ? shownTree.folders.find((each) => each.id === acting.id)
        : shownTree.pages.find((each) => each.id === acting.id);
    if (!listed) return [];
    const node = { id: acting.id, kind: acting.kind, parentId: listed.parentId };
    return moveDestinations(shownTree, node, {
      owner,
      stopped: stoppedFolders(queue.data ?? []),
    });
  }, [shownTree, acting, owner, queue.data]);
  const spaceName =
    tree.data?.space?.metadata?.opened.kind === 'current'
      ? shown(tree.data.space.metadata.opened.metadata.name)
      : null;
  const [picked, setPicked] = useState<string | null>(null);
  const keyOf = (to: Destination) => to.parentId ?? '';
  const place = places?.find((each) => keyOf(each) === picked) ?? null;
  // A place picked that the tree no longer offers is let go, not picked again if it comes back.
  // Said until the person picks again: the place picked went.
  const [lostPick, setLostPick] = useState(false);
  const offeredNow = place !== null || picked === null;
  useEffect(() => {
    if (offeredNow) return;
    setPicked(null);
    setLostPick(true);
  }, [offeredNow]);
  const [busy, setBusy] = useState(false);
  // Named as the tree shows it now: nothing, once it lists it no more.
  const current = nodeName(shownTree, acting, {
    folder: words.pages.unreadableFolder,
    page: words.pages.untitled,
  });
  useEffect(() => {
    navigation.setOptions({
      title:
        current === null ? '' : filled(words.manage.moveTitle, { name: isolated(shown(current)) }),
    });
  }, [navigation, words, current]);
  const entries = queue.data ?? [];
  const waits =
    place !== null &&
    moveRoute(offline, waitingFor(entries, acting.id), waitingFor(entries, place.parentId)) ===
      'device';

  /**
   * Move closes this screen at once, back to the tree, and the move goes on
   * behind it, as the web's quiet moves do: the notice says it is moving,
   * then where it went, with Undo, or what went wrong, which stays until
   * dismissed. Nothing then hangs on this screen staying open or in front.
   */
  const move = () => {
    if (!place || !tree.data || busy) return;
    setBusy(true);
    const here = { tools, queries, tree: tree.data, entries };
    const where = placeText(words, place, spaceName, true);
    const name = isolated(shown(current ?? acting.name));
    navigation.goBack();
    showNotice({ ctx: tools.ctx, message: filled(words.manage.moving, { name }), running: true });
    void moveTo(here, acting, place, where).catch((error: unknown) => {
      const text = failureText(tools, error);
      if (text === null) tools.signedOut();
      else showNotice({ ctx: tools.ctx, message: text, failed: true });
    });
  };

  return (
    <ScrollView testID="move" contentContainerStyle={styles.list}>
      <Text style={styles.hint}>{words.manage.moveNote}</Text>
      {places === null ? (
        tree.isError ? (
          <Problem>{words.pages.failed}</Problem>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )
      ) : places.length === 0 ? (
        <Text style={styles.hint}>{words.manage.nowhere}</Text>
      ) : (
        <View style={styles.group}>
          {places.map((each, index) => {
            const key = keyOf(each);
            const on = key === picked;
            return (
              <Pressable
                key={key || 'top'}
                testID={`move-to-${key || 'top'}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, disabled: busy }}
                disabled={busy}
                onPress={() => {
                  setPicked(key);
                  setLostPick(false);
                }}
                style={({ pressed }) => [
                  styles.row,
                  index < places.length - 1 && styles.divided,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name={on ? 'radio-button-on' : 'radio-button-off'}
                  size={20}
                  color={on ? colors.primary : colors.muted}
                />
                <Text style={[styles.rowText, styles.grow]}>
                  {placeText(words, each, spaceName)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {waits && (
        <Text style={styles.hint}>{offline ? words.manage.savedHere : words.manage.sentAfter}</Text>
      )}
      {lostPick && <Problem>{words.manage.placeGone}</Problem>}
      <Button
        testID="move-confirm"
        label={words.manage.moveButton}
        busy={busy}
        disabled={!place}
        onPress={move}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.medium, gap: space.small },
  hint: { fontSize: 14, lineHeight: 20, color: colors.muted },
  group: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 48,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  rowText: { fontSize: 15, color: colors.foreground },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
});
