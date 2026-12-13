import type { AttachmentRef } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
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
import { isolated, openedName, shown } from '../pages';
import { sharedMarkdown, sharePlaces, sharedTitle, type SharePlace } from '../share';
import { heldShare, type HeldShare } from '../shares-in';
import { noWord } from '../connection';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button } from './parts';
import { live, type PagesTools } from './PagesTab';
import { homeSpace } from './WaitingChanges';

const signedOutError = (error: unknown) =>
  error instanceof ApiError && error.code === 'unauthenticated';

/** A refusal that says the request did nothing: a 4xx, not an answer lost or a 5xx. */
const refused = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500;

/**
 * The server's word that this file can't go in: too large, or of a kind it
 * won't take. Not a full account (`storage-full`), which room made fixes.
 */
const fileRefused = (error: unknown) =>
  error instanceof ApiError &&
  // A proxy's own 413, with a page of its own for an answer, counts too.
  ((error.status === 413 && error.code !== 'storage-full') || error.code === 'unsupported-image');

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
      return sharePlaces(spaceId, {
        space: tree.space && { role: tree.space.role, name: openedName(tree.space.metadata) },
        shares: tree.shares,
        folders: tree.folders.map((folder) => ({
          id: folder.id as FolderId,
          parentId: folder.parentId as FolderId | null,
          name: openedName(folder.metadata),
        })),
      });
    }),
  );
  return { places: lists.flat(), home };
}

type Outcome =
  | { kind: 'saved'; pageId: string; waiting: boolean; leftOut: boolean }
  /** None of its files went in, and it has no text: its page stays, empty. */
  | { kind: 'empty' }
  | { kind: 'tooLong' }
  | { kind: 'failed' }
  | { kind: 'signedOut' }
  | { kind: 'gone' };

/**
 * Saves `share` in `place` as the web's clipper saves a clip: the page with
 * its text first (`newPageDraft`), then each file attached, then the draft
 * again with their links, through the page writer, so offline it waits in
 * this phone's queue. Goes on from where an earlier try stopped (its
 * `progress`): the page is made under the IDs chosen first, so one whose
 * answer was lost is found, not made twice, and where it went stays. A
 * file the server refuses, or past a version's files, is left out; any
 * other failure stops, to be tried again. Nothing is put in the trash: a
 * page made stays, as the clipper's does, and the person is told.
 */
async function saveShare(
  tools: PagesTools,
  share: HeldShare,
  place: SharePlace,
  title: string,
  gone: () => boolean,
  /** Tried again once already, after a file was refused with the draft. */
  again = false,
): Promise<Outcome> {
  const { ctx, library } = tools;
  const { shared, progress } = share;
  const writer = library.pageWriter(ctx, () => live(tools));
  const failure = (error: unknown): Outcome =>
    signedOutError(error) ? { kind: 'signedOut' } : { kind: 'failed' };
  const target = progress.target ?? { spaceId: place.spaceId, folderId: place.folderId, title };
  if (!progress.made) {
    // Too long for a page is said before anything is made or queued.
    try {
      library.editing.checkPayloadSize(
        library.newPayload({ title: target.title, markdown: sharedMarkdown(shared.text, []) }),
      );
    } catch {
      return { kind: 'tooLong' };
    }
    const sentBefore = progress.sent;
    progress.target = target;
    progress.sent = true;
    try {
      await writer.newPageDraft({
        spaceId: target.spaceId,
        parentId: target.folderId,
        title: target.title,
        markdown: sharedMarkdown(shared.text, []),
        ids: { ...progress.ids, sent: sentBefore },
      });
    } catch (error) {
      // Made by an earlier try whose answer was lost: it's there.
      const made = sentBefore && error instanceof ApiError && error.code === 'duplicate';
      if (!made) {
        // Refused, so not made: another place may be chosen.
        if (refused(error) && !sentBefore) {
          progress.sent = false;
          progress.target = null;
        }
        return failure(error);
      }
    }
    progress.made = true;
  }
  const page = { spaceId: target.spaceId, pageId: progress.ids.pageId };
  for (const file of shared.files) {
    if (gone()) return { kind: 'gone' };
    if (progress.attached.has(file.path) || progress.leftOut.has(file.path)) continue;
    if (progress.attached.size >= library.editing.maxAttachments) {
      progress.leftOut.add(file.path);
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await new File(`file://${file.path}`).bytes();
    } catch {
      progress.leftOut.add(file.path);
      continue;
    }
    try {
      // As the editor and the clipper attach: online, to the server at
      // once, which says then if it won't take this one, and held in this
      // phone's queue too until the draft naming it lands; offline, held
      // there only.
      const ref = await writer.attach(page, { name: file.name, mediaType: file.mediaType, bytes });
      progress.attached.set(file.path, ref);
      // Held across locks, as this share is, until it's let go of (`letGo`),
      // unless that happened as it was attached, as when signed out.
      const queue = ctx.keptContent?.queue;
      if (queue && heldShare() === share) {
        queue.hold(progress, [ref]);
        progress.release = () => queue.release(progress);
      }
    } catch (error) {
      // Refused for good, as one too large: the rest go on without it. Any
      // other failure, as a time-out or too many requests, is tried again.
      if (fileRefused(error)) {
        progress.leftOut.add(file.path);
        continue;
      }
      return failure(error);
    }
  }
  if (gone()) return { kind: 'gone' };
  const refs = shared.files.flatMap((file): AttachmentRef[] => {
    const ref = progress.attached.get(file.path);
    return ref ? [ref] : [];
  });
  if (!shared.text?.trim() && refs.length === 0) return { kind: 'empty' };
  if (refs.length > 0 && !progress.saved) {
    const payload = {
      ...library.newPayload({
        title: target.title,
        markdown: sharedMarkdown(shared.text, refs),
      }),
      attachments: refs,
    };
    try {
      library.editing.checkPayloadSize(payload);
    } catch {
      return { kind: 'tooLong' };
    }
    if (!live(tools)) {
      // Offline, a file the queue doesn't hold, as one attached in an
      // earlier session that kept nothing on this phone, waits to be online:
      // each attached since is held there, those uploaded online too (#1048).
      // An earlier try whose answer was lost goes as sent under its ID (#1049).
      const held = (await ctx.keptContent?.queue.held(refs)) ?? [];
      if (held.length < refs.length) return { kind: 'failed' };
    }
    // A file refused with the draft, not yet put down to one: each file
    // held here goes up again alone, as held, sealed already, to the
    // server only, so the one it refuses is left out and let go of, and
    // the rest stay as they are. Online only, and finished before the
    // draft is tried again, so a refused file never waits in the queue.
    if (progress.refusal !== null && !live(tools)) return { kind: 'failed' };
    if (progress.refusal === 'check') {
      const queue = ctx.keptContent?.queue;
      let found = false;
      // Not those uploaded from here just now, which the server took then,
      // and which a server that takes no hash may refuse again (#1048).
      for (const ref of (await queue?.notUploaded(refs)) ?? []) {
        // One that can't be read can't be checked, nor sent: tried again.
        const blob = await queue?.blob(ref.blobHash).catch(() => null);
        if (!blob) return { kind: 'failed' };
        try {
          await library.uploadHeld(ctx, page, blob);
        } catch (error) {
          if (!fileRefused(error)) return failure(error);
          found = true;
          for (const file of shared.files) {
            if (progress.attached.get(file.path)?.blobHash !== ref.blobHash) continue;
            progress.attached.delete(file.path);
            progress.leftOut.add(file.path);
          }
          void queue?.sent([ref]).catch(() => {});
        }
      }
      progress.refusal = found ? null : 'online';
      // Saved again without the one refused.
      if (found) return saveShare(tools, share, place, title, gone, again);
    }
    const filesBefore = progress.filesSent;
    progress.filesSent = true;
    try {
      const drafts = writer.draft(page, { seen: null });
      const waitingHead = await drafts.waitingHead();
      if (progress.refusal === 'online') {
        // Refused for a file none of those held was found to be alone: to
        // the server only, never into the queue, where it would be refused
        // again once the share is gone. Its files go up first, as held;
        // with no answer, it's tried again.
        if (waitingHead) return { kind: 'failed' };
        const queue = ctx.keptContent?.queue;
        for (const ref of (await queue?.notUploaded(refs)) ?? []) {
          const blob = await queue?.blob(ref.blobHash).catch(() => null);
          if (!blob) return { kind: 'failed' };
          await library.uploadHeld(ctx, page, blob);
        }
        await library.saveDraft(ctx, {
          page,
          basedOn: progress.ids.revisionId,
          payload,
          revisionId: progress.ids.filesRevisionId,
        });
        void queue?.sent(refs).catch(() => {});
      } else {
        // Under the ID chosen once: sent again after an answer was lost, it
        // is found landed (`duplicate`) rather than refused as stale, from
        // the queue too, where it waits as sent under it (#1049).
        await drafts.save({
          basedOn: waitingHead ?? progress.ids.revisionId,
          payload,
          revisionId: progress.ids.filesRevisionId,
          sent: filesBefore,
        });
      }
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'duplicate')) {
        // Refused, so this try didn't land; one before it still may have.
        if (refused(error) && !filesBefore) progress.filesSent = false;
        // A file refused with the draft: found before it's tried again.
        if (fileRefused(error)) {
          progress.refusal = 'check';
          if (!again) return saveShare(tools, share, place, title, gone, true);
        }
        return failure(error);
      }
      // Landed by an earlier try: its files held here go, as after any save that lands.
      void ctx.keptContent?.queue.sent(refs).catch(() => {});
    }
    progress.refusal = null;
    progress.saved = true;
  }
  // Anything of it still in this phone's queue: not on the server yet, so
  // nothing to open there.
  const queued = await ctx.keptContent?.queue.entryNow(page.pageId).catch(() => null);
  return {
    kind: 'saved',
    pageId: page.pageId,
    waiting: Boolean(queued),
    leftOut: shared.refused > 0 || progress.leftOut.size > 0,
  };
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
        saveShare(tools, share, place, pageTitle, () => gone.current),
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
                onChangeText={setTitle}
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
