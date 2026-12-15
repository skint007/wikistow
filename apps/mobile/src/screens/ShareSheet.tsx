import type { FolderId, SpaceId } from '@wikistow/contracts';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';
import {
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
import { isolated, openedName, shown, type Tree } from '../pages';
import { sharePlaces, sharedTitle, type SharePlace } from '../share';
import { saveShare, signedOutError, type Outcome } from '../share-save';
import { heldShare, type HeldShare } from '../shares-in';
import { noWord } from '../connection';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button } from './parts';
import { live, type PagesTools } from './PagesTab';
import { homeSpace } from './WaitingChanges';
import { noteActivity } from '../activity';

const placeKey = (place: { spaceId: string; folderId: string | null }) =>
  `${place.spaceId}/${place.folderId ?? ''}`;

/** A place's names as one line, each shown safely (`shown`). */
const pathText = (place: SharePlace, words: Words) =>
  place.path.length > 0 ? place.path.map(shown).join(' / ') : words.pages.space;

/**
 * Every place the person can make pages, as the web's clipper offers them
 * (`sharePlaces`), the home space's first, then the other spaces' in the
 * Pages tab's order, then those shared with them. Online and confirmed,
 * from the server; else, or where it doesn't answer, as kept. A space of
 * their own whose tree the phone doesn't keep offers its top, if they
 * write there, and the server checks it once sent, as the clipper does.
 */
async function loadPlaces(
  tools: PagesTools,
): Promise<{ places: SharePlace[]; home: SpaceId | null }> {
  const { ctx, library } = tools;
  const online = live(tools);
  const fromServer = async <T,>(read: () => Promise<T>): Promise<T | null> =>
    online
      ? read().catch((error: unknown) => {
          if (signedOutError(error)) throw error;
          return null;
        })
      : null;
  let kept: ReturnType<typeof library.keptSpaceList> | null;
  try {
    kept = library.keptSpaceList(ctx);
  } catch {
    kept = null;
  }
  const spaces = (await fromServer(() => library.loadSpaces(ctx))) ?? kept?.spaces ?? [];
  const shared = (await fromServer(() => library.sharedWithMe(ctx))) ?? kept?.shared ?? [];
  const home = (await homeSpace(tools)) as SpaceId | null;
  // The changes waiting on this phone, applied as the Pages tab's tree
  // applies them (`withQueued`), so places are named and placed as it shows
  // them: renamed, moved, or gone with a folder deleted here (#1241). Not
  // folders made here, which the phone doesn't offer yet (#1292).
  const changes = ((await ctx.keptContent?.queue.entries().catch(() => [])) ?? []).filter(
    (entry) => !(entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage)),
  );
  const ids = [
    ...new Set<SpaceId>([
      ...(home ? [home] : []),
      ...spaces.map((each) => each.id),
      ...shared.map((item) => item.share.spaceId),
    ]),
  ];
  const lists = await Promise.all(
    ids.map(async (spaceId): Promise<SharePlace[]> => {
      // What the server says of the space stands: only with no answer from
      // it is what's kept read, whose roles may be older.
      let tree: Awaited<ReturnType<typeof library.loadStructure>> | null = null;
      if (online) {
        try {
          tree = await library.loadStructure(ctx, spaceId);
        } catch (error) {
          if (signedOutError(error)) throw error;
          if (!noWord(error)) return [];
        }
      }
      tree ??= await library.keptTree(ctx, spaceId).catch(() => null);
      if (!tree) {
        const own = spaces.find((each) => each.id === spaceId);
        const name = own ? openedName(own.metadata) : null;
        return own && name !== null && (own.role === 'editor' || own.role === 'owner')
          ? [{ spaceId, folderId: null, path: [name] }]
          : [];
      }
      // Its folders only: the pages don't decide where a share can go.
      const queued = library.withQueued(
        { ...tree, pages: [] } as unknown as Tree,
        spaceId,
        changes,
      );
      return sharePlaces(spaceId, {
        space: queued.space && { role: queued.space.role, name: openedName(queued.space.metadata) },
        shares: queued.shares,
        folders: queued.folders.map((folder) => ({
          id: folder.id as FolderId,
          parentId: folder.parentId as FolderId | null,
          name: openedName(folder.metadata),
        })),
      });
    }),
  );
  return { places: lists.flat(), home };
}

type Said = { title: string; notes: string[]; open: { spaceId: SpaceId; pageId: string } | null };

/**
 * **Share to WikiStow** (#1046): what another app shared, saved as a new
 * page's draft wherever the person can make pages, the home space's top
 * first (`saveShare`). Saved, the page opens, unless an editor is open or
 * it waits to be sent; what there is to say, as files left out or not
 * sent yet, is said here first. While saving it can't be dismissed. What
 * it says is this screen's own, so a lock that takes it away takes that
 * too; the share is held (`shares-in.ts`) and comes back after the unlock.
 */
export function ShareSheet({
  tools,
  share,
  done,
  opened,
}: {
  tools: PagesTools;
  share: HeldShare;
  /** Saved, or dropped: the share is let go, and the sheet goes. */
  done: () => void;
  /** The page made, to open. */
  opened: (page: { spaceId: SpaceId; pageId: string; title: string }) => void;
}) {
  const { words, ctx } = tools;
  const { shared, progress } = share;
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState(
    () =>
      progress.target?.title ??
      sharedTitle({
        text: shared.text,
        subject: shared.subject,
        fileNames: shared.files.map((file) => file.name),
      }),
  );
  const [places, setPlaces] = useState<SharePlace[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(
    progress.target ? placeKey(progress.target) : null,
  );
  // A save from before a lock may still be going: busy until that one is
  // done, as first seen, even if it is done before the effect runs.
  const [before] = useState(() => progress.running);
  const [busy, setBusy] = useState(before !== null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    void before
      ?.catch(() => {})
      .finally(() => {
        if (!gone.current) setBusy(false);
      });
    return () => {
      gone.current = true;
    };
  }, [before]);

  /**
   * `work` once whatever this share's sheet began before is done, as a
   * save a lock left going: queued at once, so no two run together,
   * whichever sheet began them. Nothing if this sheet went meanwhile.
   */
  const inTurn = <T,>(work: () => Promise<T>): Promise<T | 'gone'> => {
    const before = progress.running;
    const run = (async () => {
      await before?.catch(() => {});
      return gone.current ? ('gone' as const) : work();
    })();
    progress.running = run;
    return run.finally(() => {
      if (progress.running === run) progress.running = null;
    });
  };
  const toolsNow = useRef(tools);
  toolsNow.current = tools;

  // Loaded again once online and confirmed, as when the sheet opened
  // offline before the phone kept anything: the server's answer stands.
  const online = live(tools);
  const loads = useRef(0);
  const defaulted = useRef(false);
  useEffect(() => {
    // Only the newest load is shown: an older one, as a slow read of
    // what's kept, never replaces the server's answer.
    loads.current += 1;
    const mine = loads.current;
    const current = () => !gone.current && mine === loads.current;
    void loadPlaces(toolsNow.current).then(
      ({ places: found, home }) => {
        if (!current()) return;
        setPlaces(found);
        const first =
          found.find((each) => each.spaceId === home && each.folderId === null) ?? found[0];
        // The home space's top is chosen first, once. A place chosen that
        // is gone since is let go, for the person to choose again, rather
        // than another chosen for them.
        // Not chosen for until there is somewhere to choose.
        const defaulting = !defaulted.current;
        if (first) defaulted.current = true;
        setChosen((now) =>
          defaulting && now === null
            ? first
              ? placeKey(first)
              : null
            : now !== null && found.some((each) => placeKey(each) === now)
              ? now
              : null,
        );
      },
      (error: unknown) => {
        if (!current()) return;
        if (signedOutError(error)) toolsNow.current.signedOut();
        else setPlaces([]);
      },
    );
  }, [online]);

  // Where it goes once a request to make it may have gone: that place, listed or not.
  const fixed = progress.target;
  const place: SharePlace | null = fixed
    ? (places?.find((each) => placeKey(each) === placeKey(fixed)) ?? {
        spaceId: fixed.spaceId,
        folderId: fixed.folderId,
        path: [],
      })
    : (places?.find((each) => placeKey(each) === chosen) ?? null);

  const finish = (open: Said['open'], pageTitle: string) => {
    done();
    if (open) opened({ ...open, title: pageTitle });
  };

  const save = () =>
    void (async () => {
      if (!place || busy) return;
      setBusy(true);
      setProblem(null);
      const pageTitle = (progress.target?.title ?? title.trim()) || words.pages.untitled;
      const outcome = await inTurn(() =>
        saveShare(
          {
            ctx: tools.ctx,
            library: tools.library,
            online: () => live(tools),
            read: (path) => new File(`file://${path}`).bytes(),
            stillHeld: () => heldShare() === share,
          },
          share,
          place,
          pageTitle,
          () => gone.current,
        ),
      ).catch((): Outcome => ({ kind: 'failed' }));
      if (gone.current || outcome === 'gone' || outcome.kind === 'gone') return;
      setBusy(false);
      if (outcome.kind === 'signedOut') {
        tools.signedOut();
        return;
      }
      if (outcome.kind === 'failed' || outcome.kind === 'tooLong') {
        setProblem(outcome.kind === 'tooLong' ? words.share.tooLong : words.share.failed);
        return;
      }
      if (outcome.kind === 'empty') {
        setSaid({ title: stays(pageTitle), notes: [words.share.leftOut], open: null });
        return;
      }
      const open = outcome.waiting ? null : { spaceId: place.spaceId, pageId: outcome.pageId };
      const notes = [
        ...(outcome.waiting ? [words.edit.notSentYet] : []),
        ...(outcome.leftOut ? [words.share.leftOut] : []),
      ];
      if (notes.length === 0) {
        finish(open, pageTitle);
        return;
      }
      setSaid({
        title: filled(words.share.savedTo, {
          title: isolated(shown(pageTitle)),
          path: isolated(pathText(place, words)),
        }),
        notes,
        open,
      });
    })();

  /** What's said of a page that may be made, left where it is. */
  const stays = (pageTitle: string) =>
    filled(words.share.stays, {
      title: isolated(shown(pageTitle)),
      path: isolated(place ? pathText(place, words) : words.pages.space),
    });

  // Dropped. A page that may be made already stays, with what of it was
  // saved, and the person is told; nothing is put in the trash, which could
  // take someone else's changes with it. Files kept on this phone for a
  // draft that wasn't saved are let go of.
  const dontSave = () => {
    if (busy) return;
    if (!progress.sent) {
      done();
      return;
    }
    // Dropped for good: a lock before OK brings back this, not the form.
    progress.dropped = true;
    if (!progress.saved) {
      void ctx.keptContent?.queue.sent([...progress.attached.values()]).catch(() => {});
    }
    setSaid({ title: stays(progress.target?.title ?? title), notes: [], open: null });
  };

  // What the sheet says: what it was told to, or, dropped before a lock, that again.
  const saying =
    said ??
    (progress.dropped
      ? { title: stays(progress.target?.title ?? title), notes: [], open: null }
      : null);

  const dismiss = () => {
    if (busy) return;
    if (saying) finish(saying.open, progress.target?.title ?? title);
    else dontSave();
  };

  return (
    <Modal visible animationType="slide" statusBarTranslucent onRequestClose={dismiss}>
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
          {saying ? (
            <View style={styles.result} testID="share-result">
              <Text style={styles.heading} accessibilityRole="header">
                {saying.title}
              </Text>
              {saying.notes.map((note) => (
                <Text key={note} style={styles.note}>
                  {note}
                </Text>
              ))}
              <Button testID="share-ok" label={words.share.ok} onPress={dismiss} />
            </View>
          ) : (
            <>
              <Text style={styles.heading} accessibilityRole="header">
                {words.share.heading}
              </Text>
              <Text style={styles.label}>{words.share.titleLabel}</Text>
              <TextInput
                testID="share-title"
                style={styles.field}
                value={title}
                onChangeText={(text) => {
                  noteActivity();
                  setTitle(text);
                }}
                editable={!busy && !progress.sent}
                placeholder={words.pages.untitled}
                placeholderTextColor={colors.muted}
              />
              {(shared.text?.trim() ?? '') !== '' && (
                <Text style={styles.preview} numberOfLines={4}>
                  {shown(shared.text ?? '')}
                </Text>
              )}
              {shared.files.length > 0 && (
                <Text style={styles.preview} numberOfLines={3}>
                  {shared.files.map((file) => shown(file.name)).join(', ')}
                </Text>
              )}
              <Text style={styles.label}>{words.share.where}</Text>
              {fixed && place ? (
                <View style={[styles.place, styles.chosen]}>
                  <Text style={styles.placeName}>{pathText(place, words)}</Text>
                </View>
              ) : places?.length === 0 ? (
                <Text style={styles.preview}>{words.share.nowhere}</Text>
              ) : (
                <View style={styles.places}>
                  {(places ?? []).map((each) => {
                    const key = placeKey(each);
                    return (
                      <Pressable
                        key={key}
                        testID={`share-place-${key}`}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: key === chosen, disabled: busy }}
                        disabled={busy}
                        onPress={() => setChosen(key)}
                        style={[styles.place, key === chosen && styles.chosen]}
                      >
                        <Text style={styles.placeName}>{pathText(each, words)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
              {problem && (
                <Text style={styles.problem} accessibilityRole="alert">
                  {problem}
                </Text>
              )}
              {place && (
                <Button
                  testID="share-save"
                  label={problem ? words.edit.tryAgain : words.share.save}
                  busy={busy}
                  onPress={save}
                />
              )}
              {!busy && (
                <Button
                  testID="share-cancel"
                  label={words.share.dontSave}
                  quiet
                  onPress={dontSave}
                />
              )}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  body: { paddingHorizontal: space.edge, gap: space.medium },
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
  note: { fontSize: 15, lineHeight: 22, color: colors.foreground },
  problem: { fontSize: 14, lineHeight: 20, color: colors.problem },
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
  result: { gap: space.medium, paddingTop: space.large },
});
