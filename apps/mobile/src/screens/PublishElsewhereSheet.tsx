import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FolderId, PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import type { publicationOperations } from '@wikistow/client';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import { isolated, shown as shownName } from '../pages';
import {
  endMessage,
  isStale,
  pathTo,
  placeLabel,
  versionShown,
  publicationMessage,
  publishPlaces,
  publishSpaces,
  type OfferedSpace,
  type PersonName,
  type PublishPlace,
} from '../publish-elsewhere';
import { NeedsConnection } from '../publishing';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import {
  Sheet,
  SheetHost,
  useSheetStyles,
  SmallButton,
  useMounted,
  type SheetProps,
} from './sheet-parts';

type Preview = publicationOperations.PublicationPreview;

/** A change of the page waits on this phone: what goes there would be older than what it shows. */
class SendsFirst extends Error {
  constructor() {
    super('A change waits to be sent');
  }
}
type Chosen = { spaceId: SpaceId; spaceName: string; place: PublishPlace };

/** The page's copies in other spaces, as its menu and sheets list them. */
export const copiesKey = (page: { spaceId: string; pageId: string }) =>
  ['published-copies', page.spaceId, page.pageId] as const;

/**
 * **Publish to another space…**, as the web's dialog (`publish-dialog.tsx`,
 * protocol section 13): the version on screen, kept as the sheet opened,
 * goes into a page in another space. The person chooses the space and the
 * folder, then looks over who can read it there, which attachments go and
 * which links readers there can't open, then publishes. Opened from the
 * page's menu, for someone who can edit and publish it; it needs the server.
 */
export function PublishElsewhereSheet(props: SheetProps) {
  // One native sheet for every step, each drawn in it in turn.
  return (
    <SheetHost>
      <Steps {...props} />
    </SheetHost>
  );
}

function Steps(props: SheetProps) {
  const sheetStyles = useSheetStyles();
  const { tools, opened, onClose } = props;
  // Named as the version that goes was, as the sheet opened: a rename since
  // belongs to a version this sheet doesn't send.
  const [title] = useState(() => props.title);
  const { words } = tools;
  const said = words.pageCopies;
  // The version on screen as the sheet opened, which is the one that goes.
  const [version] = useState(() => {
    if (!opened) return null;
    const revisionId = versionShown(opened);
    // The server's heads, which are its revision IDs.
    return revisionId ? { revisionId: revisionId as RevisionId, audience: opened.audience } : null;
  });
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Where the copy went, once it has.
  const [done, setDone] = useState<{ spaceId: SpaceId; pageId: PageId; title: string } | null>(
    null,
  );
  const heading = filled(said.title, { name: isolated(shownName(title || words.pages.untitled)) });
  if (!version) {
    return (
      <Sheet title={heading} close={said.doneClose} onClose={onClose} testID="publish-elsewhere">
        <Problem>{words.pagePublish.generic}</Problem>
      </Sheet>
    );
  }
  if (done) {
    return (
      <Sheet
        title={heading}
        onClose={onClose}
        testID="publish-elsewhere"
        footer={
          <>
            <Button
              testID="publish-elsewhere-close"
              label={said.doneClose}
              quiet
              onPress={onClose}
            />
            <Button
              testID="publish-elsewhere-open"
              label={said.doneOpen}
              onPress={() => {
                onClose();
                props.navigation.push('Page', {
                  spaceId: done.spaceId,
                  pageId: done.pageId,
                  title: done.title,
                  emoji: null,
                });
              }}
            />
          </>
        }
      >
        <Text style={sheetStyles.strong} accessibilityLiveRegion="polite" testID="published-there">
          {said.doneMessage}
        </Text>
      </Sheet>
    );
  }
  const description =
    version.audience === 'draft' ? said.descriptionDraft : said.descriptionPublished;
  return chosen && confirming ? (
    <Confirm
      {...props}
      heading={heading}
      description={description}
      version={version}
      chosen={chosen}
      onBack={() => setConfirming(false)}
      onDone={setDone}
    />
  ) : (
    <Choose
      {...props}
      heading={heading}
      description={description}
      chosen={chosen}
      onChoose={(next) => {
        setChosen(next);
        setConfirming(true);
      }}
    />
  );
}

/** One choice of a list, as a radio button: the web's picker, laid out for a phone. */
function Choice({
  label,
  checked,
  onPress,
  testID,
}: {
  label: string;
  checked: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, checked && styles.checked, pressed && styles.pressed]}
    >
      <View style={[styles.dot, checked && styles.dotOn]} />
      <Text style={sheetStyles.text}>{label}</Text>
    </Pressable>
  );
}

/** A load that failed, with Try again, as the web's `LoadFailed`. */
function LoadFailed({
  words,
  message,
  retry,
}: {
  words: Words;
  message: string;
  retry: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.failed}>
      <Problem>{message}</Problem>
      <SmallButton label={words.pageCopies.tryAgain} onPress={retry} />
    </View>
  );
}

function Heading({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <Text style={styles.heading} accessibilityRole="header">
      {children}
    </Text>
  );
}

// Any space but this one, then anywhere there the person can publish.
function Choose({
  tools,
  page,
  onClose,
  heading,
  description,
  chosen,
  onChoose,
}: SheetProps & {
  heading: string;
  description: string;
  chosen: Chosen | null;
  onChoose: (chosen: Chosen) => void;
}) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pageCopies;
  // Asked afresh each time the sheet opens, and let go once it closes.
  const id = useId();
  const spacesLoad = useQuery({
    queryKey: ['publish-spaces', id],
    queryFn: () => library.loadSpaces(ctx),
    gcTime: 0,
    retry: false,
  });
  const sharedLoad = useQuery({
    queryKey: ['publish-shared', id],
    queryFn: () => library.sharedWithMe(ctx),
    gcTime: 0,
    retry: false,
  });
  const choices: OfferedSpace[] | null =
    spacesLoad.data && sharedLoad.data
      ? publishSpaces(spacesLoad.data, sharedLoad.data, page.spaceId)
      : null;
  // The space picked, by ID. Until the person picks, it is the first one
  // shown. If a reload no longer offers it, nothing is picked until they
  // pick again: "Top of" another space mustn't stand in for this one's.
  const [spaceId, setSpaceId] = useState<SpaceId | null>(chosen?.spaceId ?? null);
  const first = choices?.[0];
  // Kept once shown, so a space added or renamed meanwhile doesn't take its place.
  useEffect(() => {
    if (spaceId === null && first) setSpaceId(first.spaceId);
  }, [spaceId, first]);
  const pickedSpace = spaceId ?? first?.spaceId ?? null;
  const space = choices?.find((choice) => choice.spaceId === pickedSpace);
  const treeLoad = useQuery({
    queryKey: ['publish-tree', pickedSpace, id],
    queryFn: () => library.loadStructure(ctx, pickedSpace as SpaceId),
    enabled: space !== undefined,
    gcTime: 0,
    retry: false,
  });
  // Worked out once a tree, not on each render: a space may hold thousands of folders.
  const tree = treeLoad.data;
  const unreadable = said.unreadableFolder;
  const places = useMemo(() => (tree ? publishPlaces(tree, unreadable) : null), [tree, unreadable]);
  // The place picked, by its folder; until the person picks, the first.
  const [picked, setPicked] = useState<FolderId | null | undefined>(chosen?.place.parentId);
  const place =
    picked === undefined ? places?.[0] : places?.find((each) => each.parentId === picked);

  let body: ReactNode;
  if (!choices) {
    body =
      spacesLoad.isError || sharedLoad.isError ? (
        <LoadFailed
          words={words}
          message={said.loadFailedSpaces}
          retry={() => {
            if (spacesLoad.isError) void spacesLoad.refetch();
            if (sharedLoad.isError) void sharedLoad.refetch();
          }}
        />
      ) : (
        <Text style={sheetStyles.note}>{said.loading}</Text>
      );
  } else if (choices.length === 0) {
    body = <Text style={sheetStyles.note}>{said.noSpace}</Text>;
  } else {
    body = (
      <>
        <Heading>{said.spaceLabel}</Heading>
        <View accessibilityRole="radiogroup" style={styles.list}>
          {choices.map((choice) => (
            <Choice
              key={choice.spaceId}
              testID={`publish-space-${choice.spaceId}`}
              label={
                choice.folderOnly
                  ? filled(said.spaceShared, { name: isolated(shownName(choice.name)) })
                  : shownName(choice.name)
              }
              checked={choice.spaceId === space?.spaceId}
              onPress={() => {
                setSpaceId(choice.spaceId);
                setPicked(undefined);
              }}
            />
          ))}
        </View>
        {!space && <Problem>{said.spaceGone}</Problem>}
        {space && (
          <>
            <Heading>{said.folderLabel}</Heading>
            {!places ? (
              treeLoad.isError ? (
                <LoadFailed
                  words={words}
                  message={said.loadFailedFolders}
                  retry={() => void treeLoad.refetch()}
                />
              ) : (
                <Text style={sheetStyles.note}>{said.loading}</Text>
              )
            ) : places.length === 0 ? (
              <Text style={sheetStyles.note}>{said.folderNowhere}</Text>
            ) : (
              <>
                <View accessibilityRole="radiogroup" style={styles.list}>
                  {places.map((each) => (
                    <Choice
                      key={each.parentId ?? ''}
                      testID={`publish-place-${each.parentId ?? 'top'}`}
                      label={placeLabel(words, each, space.name)}
                      checked={each === place}
                      onPress={() => setPicked(each.parentId)}
                    />
                  ))}
                </View>
                {!place && <Problem>{said.folderGone}</Problem>}
              </>
            )}
          </>
        )}
      </>
    );
  }
  return (
    <Sheet
      title={heading}
      onClose={onClose}
      testID="publish-elsewhere"
      footer={
        <>
          <Button
            testID="publish-elsewhere-cancel"
            label={words.pageLinks.cancel}
            quiet
            onPress={onClose}
          />
          <Button
            testID="publish-elsewhere-next"
            label={said.next}
            disabled={!space || !place}
            onPress={() =>
              space && place && onChoose({ spaceId: space.spaceId, spaceName: space.name, place })
            }
          />
        </>
      }
    >
      <Text style={sheetStyles.note}>{description}</Text>
      {body}
    </Sheet>
  );
}

/** A publication worked out for the person to confirm, with where it goes named from the same answer. */
type WorkedOut = { preview: Preview; path: string[] };

// Everything the person confirms, worked out afresh from what this app verified.
function Confirm({
  tools,
  page,
  live,
  onClose,
  reload,
  heading,
  description,
  version,
  chosen,
  onBack,
  onDone,
}: SheetProps & {
  heading: string;
  description: string;
  version: { revisionId: RevisionId; audience: 'draft' | 'published' };
  chosen: Chosen;
  onBack: () => void;
  onDone: (copy: { spaceId: SpaceId; pageId: PageId; title: string }) => void;
}) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pageCopies;
  const publication = library.publication;
  const queries = useQueryClient();
  const mounted = useMounted();
  const id = useId();
  // The preview and the place it names, as one answer: the space's tree is
  // loaded after the preview, and names the folder the copy really goes
  // to, which for an existing copy may not be the one chosen, and may have
  // been renamed or moved since. Either failing fails both, so a place is
  // never named from another answer than the one that would be sent.
  const worked = useQuery({
    queryKey: [
      'publication-preview',
      page.pageId,
      version.revisionId,
      chosen.spaceId,
      chosen.place.parentId,
      id,
    ],
    queryFn: async (): Promise<WorkedOut> => {
      const preview = await publication.previewPublication(ctx, {
        source: page,
        revisionId: version.revisionId,
        audience: version.audience,
        spaceId: chosen.spaceId,
        parentId: chosen.place.parentId as FolderId | null,
      });
      // Folders and access only: no page of it is opened.
      const tree = await library.loadStructure(ctx, chosen.spaceId);
      return {
        preview,
        path: pathTo(tree, preview.destination.parentId, said.unreadableFolder),
      };
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  // Only an answer as it stands now: one kept from before a check that
  // failed, or one still running, is neither shown nor sent.
  const current = worked.isSuccess && !worked.isFetching ? worked.data : undefined;
  const shown = worked.data?.preview;
  const ids = shown?.audience.people.map((person) => person.identityId) ?? [];
  const people = useQuery({
    queryKey: ['publish-people', ...ids],
    queryFn: () => publication.people(ctx, ids),
    enabled: ids.length > 0,
    retry: false,
  });
  // Every attachment goes unless the person unticks it.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  // What runs here, one at a time, held until it is done, as the web's
  // `useAction` holds its dialog: Publish there, or End the existing copy.
  const [running, setRunning] = useState<'publish' | 'end' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = running !== null;
  const run = (what: 'publish' | 'end', work: () => Promise<void>, say: (e: unknown) => string) => {
    if (busy) return;
    setRunning(what);
    setError(null);
    setNotice(null);
    void work()
      .catch((caught: unknown) => {
        if (mounted.current) setError(say(caught));
      })
      .finally(() => {
        if (mounted.current) setRunning(null);
      });
  };
  // What changed, loaded again once (`PageSheets`'s `reload`, the copies
  // with it), never joining a first load of the copies still under way from
  // before this change, which would answer with none.
  const copiesAgain = async () => {
    const queryKey = copiesKey(page);
    if (queries.getQueryData(queryKey) === undefined) await queries.cancelQueries({ queryKey });
    reload();
  };

  const place = (path: readonly string[]) =>
    [chosen.spaceName, ...path].map(shownName).map(isolated).join(' › ');
  const nameOf = (identityId: string) => {
    const known: PersonName | undefined = people.data?.get(identityId);
    if (known?.self) return said.you;
    return known?.name ? shownName(known.name) : words.pageHistory.someone;
  };

  const publish = (confirmed: WorkedOut) =>
    run(
      'publish',
      async () => {
        // The connection may have gone, or a change of the page started to
        // wait here, while the person looked: read strictly, so one that
        // can't be read for now stops it too, never sending an older version.
        if (!live()) throw new NeedsConnection();
        if (((await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? []).length > 0) {
          throw new SendsFirst();
        }
        const { preview } = confirmed;
        try {
          await publication.publishToSpace(ctx, {
            preview,
            attachmentIds: new Set(
              preview.attachments
                .map((a) => a.id)
                .filter((attachmentId) => !left.has(attachmentId)),
            ),
          });
        } catch (caught) {
          if (!isStale(caught)) throw caught;
          // Worked out again and shown again, never sent unseen.
          await worked.refetch();
          if (mounted.current) setNotice(said.changedMeanwhile);
          return;
        }
        // The page's own, its copies with them (`PageSheets`'s `reload`), once.
        void copiesAgain();
        // Where it went, too, so Open it there shows the version just sent.
        const there = preview.destination.spaceId;
        void queries.invalidateQueries({ queryKey: ['page', there] });
        void queries.invalidateQueries({ queryKey: ['tree', there] });
        if (mounted.current) {
          onDone({
            spaceId: preview.destination.spaceId,
            pageId: preview.destination.pageId,
            title: preview.title,
          });
        }
      },
      (caught) =>
        caught instanceof NeedsConnection
          ? words.pagePublish.needsConnection
          : caught instanceof SendsFirst
            ? words.pagePublish.sendsFirst
            : publicationMessage(words, publication, caught),
    );
  // The page's copy in that space is somewhere this person can't publish:
  // they may end it, as someone who can publish the page, without seeing it.
  const end = () =>
    run(
      'end',
      async () => {
        await publication.endPublication(ctx, { source: page, spaceId: chosen.spaceId });
        void worked.refetch();
        void copiesAgain();
      },
      (caught) => endMessage(words, caught),
    );

  // Named as the version that goes, once its preview is in: the page's
  // title on screen may be another version's, as the draft's while the
  // publication failed to open (#1298).
  const named = current
    ? filled(said.title, {
        name: isolated(shownName(current.preview.title || words.pages.untitled)),
      })
    : heading;
  return (
    <Sheet
      title={named}
      onClose={onClose}
      held={busy}
      testID="publish-elsewhere"
      footer={
        <>
          {error && (
            <View style={styles.outcome}>
              <Problem>{error}</Problem>
            </View>
          )}
          <Button
            testID="publish-elsewhere-back"
            label={said.back}
            quiet
            disabled={busy}
            onPress={onBack}
          />
          <Button
            testID="publish-elsewhere-confirm"
            label={running === 'publish' ? said.publishing : said.publishThere}
            busy={running === 'publish'}
            disabled={!current || busy}
            onPress={() => current && publish(current)}
          />
        </>
      }
    >
      <Text style={sheetStyles.note}>{description}</Text>
      <Text style={sheetStyles.strong} accessibilityRole="header" testID="publish-to">
        {current
          ? filled(current.preview.destination.state === 'existing' ? said.toBefore : said.to, {
              place: place(current.path),
            })
          : filled(said.to, { place: place(chosen.place.path) })}
      </Text>
      {notice && !worked.isError && (
        <Text style={sheetStyles.strong} accessibilityLiveRegion="polite">
          {notice}
        </Text>
      )}
      {worked.error instanceof publication.PublishedElsewhere ? (
        <View style={styles.failed} testID="publish-elsewhere-blocked">
          <Text style={sheetStyles.strong}>
            {filled(said.elsewhereHeading, { space: isolated(shownName(chosen.spaceName)) })}
          </Text>
          <Text style={sheetStyles.note}>{said.elsewhereNote}</Text>
          <SmallButton
            testID="publish-elsewhere-end"
            label={running === 'end' ? said.elsewhereEnding : said.elsewhereEnd}
            disabled={busy}
            onPress={end}
          />
        </View>
      ) : worked.isError ? (
        <LoadFailed
          words={words}
          message={
            isStale(worked.error)
              ? said.changedSince
              : publicationMessage(words, publication, worked.error)
          }
          retry={() => void worked.refetch()}
        />
      ) : (
        !current && <Text style={sheetStyles.note}>{said.workingOut}</Text>
      )}
      {current && (
        <>
          <Heading>{said.audienceHeading}</Heading>
          <View style={styles.list} testID="publish-audience">
            {current.preview.audience.people.map((person) => (
              <Text key={person.identityId} style={sheetStyles.strong}>
                {nameOf(person.identityId)}
              </Text>
            ))}
          </View>
          <Text style={styles.small}>
            {current.preview.audience.complete
              ? said.audienceComplete
              : filled(said.audienceIncomplete, { space: isolated(shownName(chosen.spaceName)) })}
          </Text>
          <Heading>{said.attachmentsHeading}</Heading>
          {current.preview.attachments.length === 0 ? (
            <Text style={sheetStyles.note}>{said.attachmentsNone}</Text>
          ) : (
            <View style={styles.list}>
              {current.preview.attachments.map((attachment) => (
                <View key={attachment.id} style={styles.attachment}>
                  <Switch
                    testID={`publish-attachment-${attachment.id}`}
                    accessibilityLabel={shownName(attachment.name)}
                    value={!left.has(attachment.id)}
                    disabled={busy}
                    onValueChange={(on) => {
                      const next = new Set(left);
                      if (on) next.delete(attachment.id);
                      else next.add(attachment.id);
                      setLeft(next);
                    }}
                  />
                  <Text style={[sheetStyles.text, styles.grow]}>{shownName(attachment.name)}</Text>
                </View>
              ))}
            </View>
          )}
          <Text style={styles.small}>{said.attachmentsNote}</Text>
          {(current.preview.links === null || current.preview.links.length > 0) && (
            <>
              <Heading>{said.linksHeading}</Heading>
              {current.preview.links === null ? (
                <Text style={sheetStyles.text}>{said.linksUnread}</Text>
              ) : (
                <View style={styles.list}>
                  {current.preview.links.map((link) => (
                    <Text key={`${link.kind} ${link.page}`} style={sheetStyles.text}>
                      {`• ${shownName(link.text)}${link.count > 1 ? ` (${link.count})` : ''}`}
                    </Text>
                  ))}
                </View>
              )}
              <Text style={styles.small}>{said.linksNote}</Text>
            </>
          )}
          <Text style={sheetStyles.boxed}>{said.noRecall}</Text>
        </>
      )}
    </Sheet>
  );
}

const useStyles = themed((colors) => ({
  heading: { fontSize: 15, fontWeight: '700', color: colors.muted, marginTop: space.small },
  list: { gap: space.small },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small + 4,
    minHeight: 48,
    paddingHorizontal: space.small + 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  checked: { borderColor: colors.primary },
  pressed: { opacity: 0.7 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: colors.border },
  dotOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  failed: { gap: space.small, alignItems: 'flex-start' },
  small: { fontSize: 13, color: colors.muted },
  attachment: { flexDirection: 'row', alignItems: 'center', gap: space.small + 4 },
  grow: { flex: 1 },
  outcome: { width: '100%' },
}));
