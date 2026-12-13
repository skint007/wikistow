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
import type { HeldShare } from '../shares-in';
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
      const tree =
        (await fromServer(() => library.loadStructure(ctx, spaceId))) ??
        (await library.keptTree(ctx, spaceId).catch(() => null));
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
  | { kind: 'empty' }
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
 * other failure stops, to be tried again. A page that ends with nothing
 * of the share in it goes in the trash.
 */
async function saveShare(
  tools: PagesTools,
  share: HeldShare,
  place: SharePlace,
  title: string,
  gone: () => boolean,
): Promise<Outcome> {
  const { ctx, library } = tools;
  const { shared, progress } = share;
  const writer = library.pageWriter(ctx, () => live(tools));
  const failure = (error: unknown): Outcome =>
    signedOutError(error) ? { kind: 'signedOut' } : { kind: 'failed' };
  const target = progress.target ?? { spaceId: place.spaceId, folderId: place.folderId, title };
  if (!progress.made) {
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
      const ref = await writer.attach(page, { name: file.name, mediaType: file.mediaType, bytes });
      progress.attached.set(file.path, ref);
    } catch (error) {
      // Refused for good, as one too large: the rest go on without it.
      if (refused(error) && !signedOutError(error)) {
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
  if (!shared.text?.trim() && refs.length === 0) {
    // Nothing of the share in it: an empty page isn't kept, as the
    // clipper drops a screenshot's page without its screenshot.
    await writer
      .deleteNode({
        spaceId: target.spaceId,
        nodeId: progress.ids.pageId,
        node: 'page',
        name: target.title,
        dropChanges: true,
      })
      .catch(() => {});
    return { kind: 'empty' };
  }
  if (refs.length > 0 && !progress.saved) {
    try {
      const payload = {
        ...library.newPayload({
          title: target.title,
          markdown: sharedMarkdown(shared.text, refs),
        }),
        attachments: refs,
      };
      library.editing.checkPayloadSize(payload);
      const drafts = writer.draft(page, { seen: null });
      const basedOn = (await drafts.waitingHead()) ?? progress.ids.revisionId;
      await drafts.save({ basedOn, payload });
    } catch (error) {
      return failure(error);
    }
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
  const { words } = tools;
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
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  const toolsNow = useRef(tools);
  toolsNow.current = tools;

  useEffect(() => {
    void loadPlaces(toolsNow.current).then(
      ({ places: found, home }) => {
        if (gone.current) return;
        setPlaces(found);
        const first =
          found.find((each) => each.spaceId === home && each.folderId === null) ?? found[0];
        setChosen((now) => now ?? (first ? placeKey(first) : null));
      },
      (error: unknown) => {
        if (gone.current) return;
        if (signedOutError(error)) toolsNow.current.signedOut();
        else setPlaces([]);
      },
    );
  }, []);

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
      // A save from before a lock finishes first, so the two don't both send.
      await progress.running?.catch(() => {});
      const run = saveShare(tools, share, place, pageTitle, () => gone.current);
      progress.running = run;
      const outcome = await run.catch((): Outcome => ({ kind: 'failed' }));
      if (progress.running === run) progress.running = null;
      if (gone.current || outcome.kind === 'gone') return;
      setBusy(false);
      if (outcome.kind === 'signedOut') {
        tools.signedOut();
        return;
      }
      if (outcome.kind === 'failed') {
        setProblem(words.share.failed);
        return;
      }
      if (outcome.kind === 'empty') {
        setSaid({ title: words.share.unreadable, notes: [], open: null });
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

  const dismiss = () => {
    if (busy) return;
    if (said) finish(said.open, progress.target?.title ?? title);
    else done();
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
          {said ? (
            <View style={styles.result} testID="share-result">
              <Text style={styles.heading} accessibilityRole="header">
                {said.title}
              </Text>
              {said.notes.map((note) => (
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
                <Button testID="share-cancel" label={words.share.dontSave} quiet onPress={done} />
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
