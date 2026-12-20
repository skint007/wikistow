// The person's spaces (#1243), as the web's rail and space menu have them:
// New space, Personal made on first open, Move up and Move down in the
// spaces list, and for an owner Name and look… and Delete space… from the
// space's "…" at the top of its tree.
import { useHeaderHeight } from '@react-navigation/elements';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { noteActivity } from '../activity';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { SpaceId } from '@wikistow/contracts';
import { iconAddress } from '@wikistow/client/pictures';
import { symbolWords } from '@wikistow/client/symbols';
import { pickPicture, type PickedPicture } from '../device';
import { picks } from '../held-picks';
import { useResumedPick } from './resumed-picks';
import { iconImage, refusalText } from '../image-prep';
import { storedImage } from '../looks';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { initials, isolated, openedName, shown, type Tree } from '../pages';
import { groupName, named, sharingMessage } from '../sharing';
import {
  confirmsDelete,
  personalFirst,
  edited,
  editsAt,
  lookChanges,
  shownLook,
  moved,
  orderOffers,
  spaceOffers,
  whoLoses,
  type SpaceAction,
  type LookEdits,
  type SpaceLook,
  type SpaceOffer,
} from '../spaces';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { EmojiSheet } from './EmojiSheet';
import { Picture } from './Picture';
import type { ExtraItem } from './NodeSheet';
import { showNotice } from './Notice';
import { ownerWorkChanged } from './PendingOwnerWork';
import { Button, Problem } from './parts';
import {
  live,
  shownData,
  treeChanged,
  treeOptions,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import {
  refreshAccess,
  useAction,
  useLive,
  usePeople,
  useSharingQuery,
  useSignedOutOn,
} from './sharing-parts';

type Space = Awaited<ReturnType<PagesTools['library']['loadSpaces']>>[number];

/** The spaces list's query (`PlacesScreen`), which a reorder changes in place. */
export const SPACES_KEY = ['spaces'];

/**
 * The person's home space and saved order, as the server has it: under the
 * list's key, so whatever loads the spaces again (a change of access, as
 * leaving a home space) loads it with them.
 */
const ORDER_KEY = ['spaces', 'order'];

/**
 * The person's home space: from the server once the session is confirmed,
 * else as kept; null for none, undefined until known. A move never puts a
 * space above it, and it can't be deleted.
 */
export function useHomeId(tools: PagesTools): SpaceId | null | undefined {
  return useHomeSpace(tools).homeId;
}

/** `useHomeId`, and whether it is still being asked: a failed ask leaves it unknown, not asking. */
function useHomeSpace(tools: PagesTools): {
  homeId: SpaceId | null | undefined;
  asking: boolean;
} {
  const online = useLive(tools);
  const order = useQuery({
    queryKey: ORDER_KEY,
    queryFn: () => tools.library.loadSpaceOrder(tools.ctx),
    enabled: online,
  });
  useSignedOutOn(tools, order.error);
  // Being loaded again, it may say another space is home now: unknown till then.
  if (online && order.isFetching) return { homeId: undefined, asking: true };
  // A failed ask keeps what it loaded before, which may name the home space
  // left since: unknown, rather than that.
  if (online && order.isError) return { homeId: undefined, asking: false };
  if (order.data) return { homeId: order.data.homeId, asking: false };
  try {
    return { homeId: tools.library.keptSpaceList(tools.ctx).order.homeId, asking: false };
  } catch {
    return { homeId: undefined, asking: false };
  }
}

/**
 * The person's spaces from the server, Personal made first when there are
 * none, as the web's home does each time it opens (`personalFirst`).
 */
export const spacesMakingPersonal = (tools: PagesTools, queries: QueryClient): Promise<Space[]> =>
  personalFirst(tools.ctx, {
    load: () => tools.library.loadSpaces(tools.ctx),
    make: () =>
      tools.library.spaces.createSpace(tools.ctx, {
        name: tools.words.spaces.personal,
        emoji: '🏠',
      }),
    made: (spaceId) => {
      tools.keepSpace(spaceId);
      // It is the home space now, which may have been asked about already.
      void queries.invalidateQueries({ queryKey: ORDER_KEY });
    },
  });

/** What lists or names spaces loads again after one changed: the list, the home space, Shared with me. */
export async function spacesChanged(queries: QueryClient) {
  await Promise.all(
    [SPACES_KEY, ORDER_KEY, ['shared']].map((queryKey) => queries.invalidateQueries({ queryKey })),
  );
}

/** Whether the phone is online with its session confirmed, as it changes. */
function useOffline(tools: PagesTools) {
  const online = useSyncExternalStore(
    tools.connection.subscribe,
    () => tools.connection.get().online,
  );
  return !(online && tools.confirmed);
}

/** What a failure says, in the phone's words; null once the session ended (signing out). */
export function failureOf(tools: PagesTools, error: unknown): string | null {
  if (error instanceof ApiError && error.code === 'unauthenticated') {
    tools.signedOut();
    return null;
  }
  if (noAnswer(error)) return filled(tools.words.pages.unreachable, { server: tools.server });
  // A space made or renamed past what the server allows, as the web says it.
  if (error instanceof ApiError && error.code === 'space-limit')
    return tools.words.spaces.spaceLimit;
  if (error instanceof ApiError && error.code === 'storage-full')
    return tools.words.pagePublish.storageFull;
  return sharingMessage(tools.words.sharing, error, tools.library.sharing);
}

type Nav<Name extends keyof PagesParams> = NativeStackScreenProps<PagesParams, Name>['navigation'];

/**
 * Leave the screen whose route is `key`, and only it, as a Search jump may
 * have put others above it; with `next` in its place, at the top.
 */
function leave<Name extends keyof PagesParams>(
  navigation: Nav<Name>,
  key: string,
  next?: { name: keyof PagesParams; params: object },
) {
  // The routes kept keep their keys, so their screens stay as they are.
  const routes: object[] = navigation.getState().routes.filter((route) => route.key !== key);
  if (next) routes.push(next);
  navigation.reset({ routes, index: routes.length - 1 } as never);
}

/**
 * A space's tile: its image, else its icon of the icon set, else its
 * emoji, else the initials of its name, as the web's tiles show it.
 */
export function SpaceTile({
  emoji,
  name,
  image = null,
  symbol = null,
}: {
  emoji: string | null;
  name: string;
  image?: string | null;
  symbol?: string | null;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.tile}>
      <Picture
        image={image}
        symbol={symbol}
        size={31}
        // On the tile's own colour, as its initials are.
        colour={colors.onPrimary}
        emoji={
          <Text style={emoji ? styles.tileEmoji : styles.tileText} numberOfLines={1}>
            {emoji ? shown(emoji) : initials(shown(name))}
          </Text>
        }
      />
    </View>
  );
}

/** The tile that opens the picker, and what it is called for a screen reader. */
function EmojiTile({
  words,
  emoji,
  name,
  image = null,
  symbol = null,
  onPress,
}: {
  words: Words;
  emoji: string | null;
  name: string;
  image?: string | null;
  symbol?: string | null;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      testID="space-emoji"
      accessibilityRole="button"
      accessibilityLabel={
        image
          ? words.looks.changeImage
          : symbol
            ? filled(words.symbols.change, { name: symbolWords(symbol) })
            : emoji
              ? filled(words.spaces.changeEmoji, { emoji })
              : words.spaces.addEmoji
      }
      onPress={onPress}
      style={({ pressed }) => [styles.pick, pressed && styles.pressed]}
    >
      <SpaceTile emoji={emoji} name={name} image={image} symbol={symbol} />
    </Pressable>
  );
}

/**
 * New space, as the web's rail makes one: a name, and an emoji the web's
 * Name and look… would give it. It needs the server. Made, it opens.
 */
export function NewSpaceScreen({
  navigation,
  route,
  tools,
}: NativeStackScreenProps<PagesParams, 'NewSpace'> & { tools: PagesTools }) {
  const styles = useStyles();
  const { words } = tools;
  const queries = useQueryClient();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const { busy, error, run } = useAction(tools, (caught) => failureOf(tools, caught) ?? '');
  const ready = name.trim() !== '';
  const create = () =>
    run(async () => {
      if (!ready) return;
      const typed = name.trim();
      const spaceId = await tools.library.spaces.createSpace(tools.ctx, {
        name: typed,
        ...(emoji ? { emoji } : {}),
      });
      tools.keepSpace(spaceId);
      await spacesChanged(queries);
      leave(navigation, route.key, {
        name: 'Tree',
        params: { spaceId, folderId: null, title: shown(typed) },
      });
    });
  return (
    <Form>
      <Text style={styles.note}>{words.spaces.newNote}</Text>
      <Text style={styles.label}>{words.spaces.name}</Text>
      <TextInput
        testID="space-name"
        style={styles.input}
        value={name}
        onChangeText={(text) => {
          // Typing is someone using the app, for locking when idle.
          noteActivity();
          setName(text);
        }}
        maxLength={200}
        autoFocus
        editable={!busy}
        accessibilityLabel={words.spaces.name}
        returnKeyType="done"
        onSubmitEditing={() => void create()}
      />
      <Text style={styles.label}>{words.spaces.picture}</Text>
      <View style={styles.pictureLine}>
        <EmojiTile
          words={words}
          emoji={emoji}
          name={name.trim() || words.spaces.newSpace}
          onPress={() => setPicking(true)}
        />
      </View>
      {error ? <Problem>{error}</Problem> : null}
      <Button
        testID="space-create"
        label={words.spaces.create}
        busy={busy}
        disabled={!ready}
        onPress={() => void create()}
      />
      {picking && (
        <EmojiSheet
          words={words}
          current={emoji}
          onPick={setEmoji}
          onRemove={() => setEmoji(null)}
          onClose={() => setPicking(false)}
        />
      )}
    </Form>
  );
}

/**
 * A screen's form, above the keyboard, which takes its room from below the
 * header, as the New tab's: on Android's edge-to-edge screens the window
 * doesn't give it, so the last field and button stay in reach.
 */
function Form({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  return (
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The space's own metadata, as its tree has it, if it opened. */
const metadataOf = (tree: Tree | undefined) => {
  const loaded = tree?.space?.metadata;
  return loaded && loaded.opened.kind === 'current'
    ? { loaded, opened: loaded.opened.metadata }
    : null;
};

/**
 * Name and look…, for an owner, as the web's: the space's name and its
 * emoji or icon of the icon set (#1363), or its initials. Read from the tree each time, so a save after a
 * refusal is based on what it loaded again. Only what was changed is saved.
 */
export function SpaceLookScreen({
  navigation,
  route,
  tools,
}: NativeStackScreenProps<PagesParams, 'SpaceLook'> & { tools: PagesTools }) {
  const styles = useStyles();
  const { words } = tools;
  const { spaceId } = route.params;
  const queries = useQueryClient();
  const tree = useQuery(treeOptions(tools, spaceId));
  useSignedOutOn(tools, tree.error);
  const current = metadataOf(shownData(tree));
  // The parts the person changed, until they save; the rest shows the
  // space as it is now. Only those are saved, so another owner's change
  // meanwhile stays.
  const [edits, setEdits] = useState<LookEdits | null>(null);
  const [picking, setPicking] = useState(false);
  const { busy, error, setError, run } = useAction(
    tools,
    (caught) => failureOf(tools, caught) ?? '',
  );
  // Another owner changed the space since the choice began: it goes,
  // saying so, as the folder's look does, so a save never writes it over
  // theirs. Not while saving, whose own change comes next.
  const head = current?.loaded.head;
  // The version shown now, for an image still being made ready when it changes.
  const headNow = useRef(head);
  headNow.current = head;
  useEffect(() => {
    if (busy || head === undefined) return;
    const kept = editsAt(edits, head);
    if (!kept.dropped) return;
    setEdits(kept.edits);
    // A picker opened on the old version goes too, so nothing is picked on the new one unseen.
    setPicking(false);
    setError(words.spaces.lookStale);
  }, [busy, edits, head, setError, words]);
  // A photo picked for the space's image before the vault locked (#1378):
  // made ready now that it is open, and chosen, to save as one picked here.
  // A choice made meanwhile overtakes it (`choices`).
  const resumeImage = useRef<(icon: Awaited<ReturnType<typeof iconImage>>) => void>(() => {});
  const choices = useRef(0);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  useResumedPick<PickedPicture>(
    route.params.resumed,
    'spaceLook',
    current !== null,
    ({ place, value: picture }) => {
      // Picked on the version it was opened on, as a pick here is: a change since drops it.
      if (place.kind !== 'spaceLook' || headNow.current !== place.head) {
        picture.release();
        setError(words.spaces.lookStale);
        return;
      }
      const began = place.head;
      const at = choices.current;
      void iconImage(picture)
        .then(
          (icon) => {
            if (gone.current || choices.current !== at) return;
            if (headNow.current !== began) return setError(words.spaces.lookStale);
            resumeImage.current(icon);
          },
          (caught: unknown) => {
            if (!gone.current) setError(refusalText(words, caught) ?? words.edit.fileNotAdded);
          },
        )
        .finally(() => picture.release());
    },
  );
  if (!current) {
    return (
      <Form>
        {tree.isPending ? null : <Text style={styles.note}>{words.spaces.lookUnreadable}</Text>}
      </Form>
    );
  }
  const look = shownLook(current.opened, edits);
  const setPicked = (next: SpaceLook | null) => {
    // Another picture overtakes one still being made ready; a name doesn't.
    if (
      !next ||
      next.emoji !== look.emoji ||
      next.symbol !== look.symbol ||
      next.image !== look.image
    )
      choices.current += 1;
    setError(null);
    setEdits(next && edited(current.opened, edits, next, current.loaded.head));
  };
  resumeImage.current = (icon) =>
    setPicked({ ...look, symbol: null, image: { icon, address: iconAddress(icon) } });
  const image =
    look.image === 'kept'
      ? storedImage(current.opened)
      : look.image === null
        ? null
        : look.image.address;
  const showsPicture = look.emoji !== null || look.symbol !== null || look.image !== null;
  const save = () =>
    run(async () => {
      const kept = editsAt(edits, current.loaded.head);
      if (kept.dropped) {
        setEdits(kept.edits);
        setError(words.spaces.lookStale);
        return;
      }
      const changes = lookChanges(current.opened, edits ?? {});
      if (!look.name.trim()) return;
      if (changes) {
        try {
          await tools.library.spaces.updateMetadata(tools.ctx, {
            spaceId,
            subject: { kind: 'space' },
            current: current.loaded,
            changes,
          });
        } catch (caught) {
          // Another owner changed it meanwhile: show what it is now, to choose again from.
          if (caught instanceof ApiError && caught.code === 'stale-head') {
            await treeChanged(queries, spaceId);
            setPicked(null);
            setError(words.spaces.lookStale);
            return;
          }
          throw caught;
        }
        tools.keepSpace(spaceId);
        // Owner work names the space too, so its panel shows the new name (#1262).
        await Promise.all([
          treeChanged(queries, spaceId),
          spacesChanged(queries),
          ownerWorkChanged(queries),
        ]);
      }
      leave(navigation, route.key);
    });
  return (
    <Form>
      <Text style={styles.note}>{words.spaces.lookNote}</Text>
      <Text style={styles.label}>{words.spaces.name}</Text>
      <TextInput
        testID="space-look-name"
        style={styles.input}
        value={look.name}
        onChangeText={(name) => {
          noteActivity();
          setPicked({ ...look, name });
        }}
        maxLength={200}
        editable={!busy}
        accessibilityLabel={words.spaces.name}
        returnKeyType="done"
        onSubmitEditing={() => void save()}
      />
      <Text style={styles.label}>{words.symbols.picture}</Text>
      <View style={styles.pictureLine}>
        <EmojiTile
          words={words}
          emoji={look.emoji}
          name={look.name}
          image={image}
          symbol={look.symbol}
          onPress={() => setPicking(true)}
        />
        {showsPicture && (
          <Button
            testID="space-initials"
            quiet
            label={words.spaces.initials}
            onPress={() => setPicked({ ...look, emoji: null, symbol: null, image: null })}
          />
        )}
      </View>
      {error ? <Problem>{error}</Problem> : null}
      <Button
        testID="space-look-save"
        label={words.spaces.save}
        busy={busy}
        disabled={!look.name.trim()}
        onPress={() => void save()}
      />
      {picking && (
        <EmojiSheet
          words={words}
          current={look.emoji}
          // Choosing an emoji drops the icon or image, so it shows; removing it keeps them.
          onPick={(emoji) => setPicked({ ...look, emoji, symbol: null, image: null })}
          onRemove={() => setPicked({ ...look, emoji: null })}
          // Choosing an icon drops the image, and the other way round; the
          // emoji stays to fall back on.
          symbol={{
            current: look.symbol,
            onPick: (symbol) => setPicked({ ...look, symbol, image: null }),
            onRemove: () => setPicked({ ...look, symbol: null }),
          }}
          image={{
            current: image,
            inSpace: { tools, spaceId },
            onPick: async (wanted, chosen) => {
              // Picked on this version: another owner's change meanwhile drops it, as the choice goes.
              const began = current.loaded.head;
              // One already in the space (#1412) is kept as it is; else one from the phone's photos.
              // Kept for after the unlock if the vault locks meanwhile (#1378): none here, then.
              const picture = chosen
                ? null
                : await picks.pick(
                    { kind: 'spaceLook', spaceId, head: began },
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
                  setError(words.spaces.lookStale);
                  return false;
                }
                setPicked({ ...look, symbol: null, image: { icon, address: iconAddress(icon) } });
                return true;
              } catch (caught) {
                throw new Error(refusalText(words, caught) ?? words.edit.fileNotAdded);
              } finally {
                picture?.release();
              }
            },
            ...(image && { onRemove: () => setPicked({ ...look, image: null }) }),
          }}
          onClose={() => {
            setPicking(false);
          }}
        />
      )}
    </Form>
  );
}

// A delete's own refusals; the rest read as any owner action's do.
function deleteFailure(tools: PagesTools, error: unknown): string {
  if (error instanceof ApiError && error.code === 'rate-limited')
    return tools.words.spaces.deleteBusy;
  if (error instanceof ApiError && error.code === 'not-found') return tools.words.spaces.deleteGone;
  // Another owner's home space, as the web says it.
  if (error instanceof ApiError && error.code === 'home-space')
    return tools.words.spaces.deleteHome;
  return failureOf(tools, error) ?? '';
}

/**
 * Delete space…, for an owner, as the web's Delete this space: for good,
 * for everyone, once they have typed its name, or the word for delete where
 * it doesn't open. Who loses access is named first, with leaving or a
 * transfer instead (Members and owners, where both are). Done, every screen
 * of the space goes.
 */
export function DeleteSpaceScreen({
  navigation,
  route,
  tools,
}: NativeStackScreenProps<PagesParams, 'DeleteSpace'> & { tools: PagesTools }) {
  const styles = useStyles();
  const { words, ctx } = tools;
  const w = words.spaces;
  const { spaceId } = route.params;
  const queries = useQueryClient();
  const tree = useQuery(treeOptions(tools, spaceId));
  useSignedOutOn(tools, tree.error);
  const owner = shownData(tree)?.space?.role === 'owner';
  const online = useLive(tools);
  // Who has access, read as one, as the web's `spaceAccessQuery`: the owners
  // and permission version first, then the shares and groups, so any change
  // after the version was read is one the server refuses. Asked afresh on
  // each opening, and never mixed with another screen's reads.
  const access = useSharingQuery(tools, {
    queryKey: ['sharing', 'space-access', spaceId],
    queryFn: async () => {
      const keys = await tools.library.sharing.spaceKeys(ctx, spaceId, { refresh: true });
      const [shares, groups] = await Promise.all([
        tools.library.sharing.listShares(ctx, spaceId),
        tools.library.sharing.loadGroups(ctx, spaceId),
      ]);
      return { keys, shares, groups };
    },
    enabled: owner && online,
    gcTime: 0,
  });
  // Only while they own it, as the tree has it now: no longer an owner, or
  // the space closed to them, nothing read before shows or is sent.
  const known = owner ? access.data : undefined;
  const self = ctx.identity.public.id;
  const lost = whoLoses({
    self,
    owners: known?.keys.listed.map((o) => o.identity.id) ?? [],
    shares: known?.shares ?? [],
    groups: known?.groups.groups ?? [],
  });
  const person = usePeople(tools, [...lost.coOwners, ...lost.members]);
  const name = openedName(shownData(tree)?.space?.metadata ?? null);
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useAction(tools, (caught) => deleteFailure(tools, caught));
  const reading = access.isFetching;
  const readFailed = access.error;
  const go = () =>
    run(async () => {
      const permissionVersion = known?.keys.permissionVersion;
      if (permissionVersion === undefined) return;
      try {
        await tools.library.spaces.deleteSpace(ctx, { spaceId, permissionVersion });
      } catch (caught) {
        // Who has access changed: show it as it is now, for another try.
        if (caught instanceof ApiError && caught.code === 'permission-version') {
          void access.refetch();
        }
        throw caught;
      }
      // Every screen of the space goes, and only those: others a Search jump put here stay.
      const routes = navigation
        .getState()
        .routes.filter(
          (each) => (each.params as { spaceId?: string } | undefined)?.spaceId !== spaceId,
        );
      navigation.reset({ routes, index: routes.length - 1 } as never);
      await Promise.all([refreshAccess(queries, tools, spaceId), spacesChanged(queries)]);
    });
  if (!owner) {
    return (
      <Form>
        {tree.isPending ? null : <Text style={styles.note}>{words.sharing.refusedForbidden}</Text>}
      </Form>
    );
  }
  return (
    <Form>
      <Text style={styles.note}>{w.deleteAbout}</Text>
      {lost.shared && (
        <>
          <Text style={styles.label}>{w.whoLoses}</Text>
          <View style={styles.box}>
            {lost.coOwners.map((id) => (
              <Text key={id} style={styles.text}>
                {`• ${named(person(id).name)} ${w.owner}`}
              </Text>
            ))}
            {lost.groups.map((group) => (
              <Text key={group.groupId} style={styles.text}>
                {`• ${named(groupName(words.sharing, group))} ${w.group}`}
              </Text>
            ))}
            {lost.members.map((id) => (
              <Text key={id} style={styles.text}>
                {`• ${named(person(id).name)}`}
              </Text>
            ))}
            {lost.agents && <Text style={styles.text}>{`• ${w.agents}`}</Text>}
          </View>
          <Text style={styles.text}>
            {lost.coOwners.length > 0 ? w.leaveOrTransfer : w.transferInstead}
          </Text>
          <View style={styles.pictureLine}>
            {lost.coOwners.length > 0 && (
              <Button
                testID="space-delete-leave"
                quiet
                disabled={busy}
                label={w.leaveButton}
                onPress={() =>
                  leave(navigation, route.key, { name: 'Members', params: { spaceId } })
                }
              />
            )}
            <Button
              testID="space-delete-transfer"
              quiet
              disabled={busy}
              label={w.transferButton}
              onPress={() => leave(navigation, route.key, { name: 'Members', params: { spaceId } })}
            />
          </View>
        </>
      )}
      <Text style={styles.label}>
        {name === null
          ? filled(w.typeWord, { word: w.deleteWord })
          : filled(w.typeName, { name: isolated(shown(name)) })}
      </Text>
      <TextInput
        testID="space-delete-name"
        style={styles.input}
        value={typed}
        onChangeText={(text) => {
          noteActivity();
          setTyped(text);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        accessibilityLabel={
          name === null
            ? filled(w.typeWord, { word: w.deleteWord })
            : filled(w.typeName, { name: isolated(shown(name)) })
        }
      />
      {(error ?? (readFailed ? failureOf(tools, readFailed) : null)) ? (
        <Problem>{error ?? (readFailed ? failureOf(tools, readFailed) : '')}</Problem>
      ) : null}
      <View style={styles.actions}>
        <Button
          quiet
          disabled={busy}
          label={w.cancel}
          onPress={() => leave(navigation, route.key)}
        />
        <Button
          testID="space-delete-confirm"
          label={w.deleteConfirm}
          busy={busy}
          disabled={
            reading || readFailed !== null || !known || !confirmsDelete(typed, name, w.deleteWord)
          }
          onPress={() => void go()}
        />
      </View>
    </Form>
  );
}

const actionLabel = (words: Words, action: SpaceAction) => {
  switch (action) {
    case 'moveUp':
      return words.spaces.moveUp;
    case 'moveDown':
      return words.spaces.moveDown;
    case 'look':
      return words.spaces.look;
    case 'moveInto':
      return words.spaceMoves.moveInto;
    case 'copyInto':
      return words.spaceMoves.copyInto;
    case 'delete':
      return words.spaces.deleteSpace;
  }
};

/** A sheet of a space's actions, as the tree's sheets draw them; one that can't run now is dimmed, saying why. */
function ActionSheet({
  words,
  title,
  offers,
  waiting = false,
  pick,
  close,
}: {
  words: Words;
  title: string;
  offers: readonly SpaceOffer[];
  /** Still working out what it offers: a spinner under what it offers so far. */
  waiting?: boolean;
  pick: (action: SpaceAction) => void;
  close: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <View style={styles.backdrop}>
        <Pressable style={styles.grow} accessibilityLabel={words.edit.cancel} onPress={close} />
        <View
          testID="space-sheet"
          style={[styles.sheet, { paddingBottom: insets.bottom + space.medium }]}
        >
          <Text style={styles.sheetTitle} accessibilityRole="header" numberOfLines={2}>
            {title}
          </Text>
          {offers.map(({ action, held }) => (
            <Pressable
              key={action}
              testID={`space-${action}`}
              accessibilityRole="button"
              accessibilityState={{ disabled: held !== null }}
              accessibilityHint={held ? words.manage.needsConnection : undefined}
              disabled={held !== null}
              onPress={() => {
                close();
                pick(action);
              }}
              style={({ pressed }) => [styles.item, pressed && styles.pressed]}
            >
              <Text
                style={[
                  styles.itemText,
                  action === 'delete' && styles.destructive,
                  held !== null && styles.off,
                ]}
              >
                {actionLabel(words, action)}
              </Text>
              {held && <Text style={styles.hint}>{words.manage.needsConnection}</Text>}
            </Pressable>
          ))}
          {waiting && (
            <ActivityIndicator
              style={styles.item}
              color={colors.primary}
              accessibilityLabel={words.pages.loading}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

/**
 * Move up and Move down for a space in the spaces list, from a long press
 * on its row, as the web's rail tile menu offers them. The list shows the
 * new order at once, and puts the old one back if saving it fails, saying so.
 */
export function SpaceOrderSheet({
  tools,
  spaceId,
  title,
  close,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  title: string;
  close: () => void;
}) {
  const queries = useQueryClient();
  const { homeId, asking } = useHomeSpace(tools);
  const offline = useOffline(tools);
  const spaces = queries.getQueryData<Space[]>(SPACES_KEY) ?? [];
  const index = spaces.findIndex((each) => each.id === spaceId);
  const offers =
    index < 0
      ? []
      : orderOffers({
          index,
          count: spaces.length,
          homeFirst: homeId === undefined ? null : spaces[0]?.id === homeId,
          offline,
        });
  // While the home space is being asked, the sheet waits for it: nothing
  // moves to or from the first place until it is known.
  // A failed ask leaves it unknown: what doesn't touch the first place is offered.
  const waiting = asking && !offline && index >= 0;
  // Gone from the list, or nothing to offer: no sheet.
  useEffect(() => {
    if (offers.length === 0 && !waiting) close();
  }, [offers.length, waiting, close]);
  const move = async (step: -1 | 1) => {
    const before = queries.getQueryData<Space[]>(SPACES_KEY);
    const from = before?.findIndex((each) => each.id === spaceId) ?? -1;
    if (!before || from < 0 || !live(tools)) return;
    const after = moved(before, from, step < 0 ? from - 1 : from + 2);
    queries.setQueryData(SPACES_KEY, after);
    try {
      await tools.library.spaces.saveSpaceOrder(
        tools.ctx,
        after.map((each) => each.id),
      );
    } catch (error) {
      queries.setQueryData(SPACES_KEY, before);
      if (error instanceof ApiError && error.code === 'unauthenticated') return tools.signedOut();
      showNotice({ ctx: tools.ctx, message: tools.words.spaces.orderFailed, failed: true });
      void queries.invalidateQueries({ queryKey: SPACES_KEY });
    }
  };
  if (offers.length === 0 && !waiting) return null;
  return (
    <ActionSheet
      words={tools.words}
      title={title}
      offers={offers}
      waiting={waiting}
      pick={(action) => void move(action === 'moveUp' ? -1 : 1)}
      close={close}
    />
  );
}

/** What the space's own actions at the top of its tree open. */
export type SpaceMenuAction = Exclude<SpaceAction, 'moveUp' | 'moveDown'>;

/**
 * The space's own actions at the top of its tree, for an owner who has
 * confirmed who added them, as the web's space menu: Name and look…, Move
 * space into… and Copy space into… (#1368) before the tree's own, and
 * Delete space… after them, in the top's "…" (`ExtraItem`).
 * Share and Members are the buttons beside it.
 */
export function useSpaceMenu({
  tools,
  spaceId,
  tree,
  owner,
  onPick,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  /** At the space's top, `useOwnerStanding(…) === 'owner'`. */
  owner: boolean;
  onPick: (action: SpaceMenuAction) => void;
}): ExtraItem[] {
  const homeId = useHomeId(tools);
  const offline = useOffline(tools);
  const { words } = tools;
  return spaceOffers({
    owner,
    named: metadataOf(tree) !== null,
    homeId,
    spaceId,
    offline,
  }).flatMap(({ action, held }) =>
    action !== 'moveUp' && action !== 'moveDown'
      ? [
          {
            key: action,
            label: actionLabel(words, action),
            held: held ? words.manage.needsConnection : null,
            first: action !== 'delete',
            destructive: action === 'delete',
            onPress: () => onPick(action),
          },
        ]
      : [],
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  form: { padding: space.edge, gap: space.small + 4 },
  note: { fontSize: 15, lineHeight: 21, color: colors.muted },
  label: { fontSize: 15, fontWeight: '700', color: colors.foreground, marginTop: space.small },
  text: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: space.medium,
    fontSize: 16,
    color: colors.foreground,
  },
  box: {
    gap: 4,
    padding: space.small + 4,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pictureLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.medium },
  pick: {
    padding: 4,
    borderRadius: 14,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: colors.border,
  },
  tile: {
    width: 48,
    height: 48,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileText: { fontSize: 18, fontWeight: '800', color: colors.onPrimary },
  tileEmoji: { fontSize: 26 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: space.small,
    marginTop: space.small,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: space.medium,
    paddingTop: space.medium,
    gap: space.small,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.foreground,
    marginBottom: space.small,
  },
  item: { minHeight: 48, justifyContent: 'center', paddingHorizontal: space.small },
  itemText: { fontSize: 16, color: colors.foreground },
  destructive: { color: colors.problem },
  off: { color: colors.muted },
  pressed: { backgroundColor: colors.background },
  hint: { fontSize: 14, lineHeight: 20, color: colors.muted },
}));
