import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RevisionId } from '@wikistow/contracts';
import * as Clipboard from 'expo-clipboard';
import { useId, useState, useSyncExternalStore } from 'react';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { Platform, Share, Text, View } from 'react-native';
import { isolated, shown as shownName } from '../pages';
import {
  fromOthers,
  fromOthersText,
  linkAddress,
  publicLinkMessage,
  Unnoted,
  uploadPublic,
  type Step,
} from '../public-links';
import { PublishFirst } from '../publishing';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { Sheet, useSheetStyles, SmallButton, useMounted, type SheetProps } from './sheet-parts';

/** The space's public links, as the server lists them now: what the page's link sheet and Publish read. */
export const linksKey = (spaceId: string) => ['public-links', spaceId] as const;

/** What a step says as it runs. */
export const stepText = (words: Words, step: Step): string =>
  ({
    turningOn: words.pageLinks.stepTurningOn,
    uploading: words.pageLinks.stepUploading,
    turningOff: words.pageLinks.stepTurningOff,
    publishing: words.pageLinks.stepPublishing,
    updating: words.pageLinks.stepUpdating,
  })[step];

/**
 * **Share public link…**, as the web's dialog (`public-link.tsx`, ADR
 * 0005): before the first link, what a link means and Turn on public link,
 * which turns it on and uploads the published version; with one, its
 * address to hand to the system's share sheet or copy, Update public page
 * while the public page is out of date, and Turn off the link. What the
 * copy shows of other pages is said before anything goes up. For someone
 * who can publish the page; it needs the server.
 */
export function PublicLinkSheet({ tools, page, opened, live, onClose, title }: SheetProps) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pageLinks;
  const queries = useQueryClient();
  // The space's links as this sheet asked for them: its own, loaded as it
  // opens and after each change it makes, never a list from before. A link
  // is offered only from an answer that has come and stands now, so one
  // turned off, here or elsewhere, is never offered while a check runs.
  const id = useId();
  const links = useQuery({
    // Under the space's links, so a change there from elsewhere, which the
    // tree's changes tell (`SignedInTabs`), loads this one again too.
    queryKey: [...linksKey(page.spaceId), 'sheet', page.pageId, id],
    queryFn: () => library.links.list(ctx, page.spaceId),
    gcTime: 0,
    retry: false,
  });
  const listed = links.isSuccess && !links.isFetching ? links.data : undefined;
  // Unpublished while the sheet is open: it can have no link now.
  const publishedHead = opened ? opened.info.heads.publishedHead : undefined;
  const version = useQuery({
    queryKey: ['public-link-version', page.spaceId, page.pageId, publishedHead ?? ''],
    queryFn: async () => {
      const { opened: shown } = await library.openRevisionOf(
        ctx,
        page,
        'published',
        publishedHead as RevisionId,
      );
      return shown.kind === 'current' ? shown.payload.markdown : null;
    },
    enabled: !!publishedHead,
    retry: false,
  });
  // The published version's text, once known (null for none this app reads),
  // so nothing goes up before the sheet can say what the copy shows.
  const opening =
    publishedHead === undefined
      ? { markdown: null, settled: false }
      : publishedHead === null || version.isError
        ? { markdown: null, settled: true }
        : version.data === undefined
          ? { markdown: null, settled: false }
          : { markdown: version.data, settled: true };
  // A version opened to upload that the note hadn't been worked out from, once shown.
  const [seen, setSeen] = useState<{ revisionId: RevisionId; markdown: string } | null>(null);
  const showsSeen = !!seen && (seen.revisionId !== publishedHead || opening.markdown === null);
  const published = showsSeen ? { markdown: seen.markdown, settled: true } : opening;
  // The note on screen was worked out from this version: only the one it
  // shows, so a version published meanwhile never goes up under another's note.
  const noted = (revisionId: RevisionId) =>
    showsSeen
      ? seen.revisionId === revisionId
      : revisionId === publishedHead && opening.markdown !== null;
  const origin = useQuery({
    queryKey: ['installation-origin'],
    queryFn: async () => (await library.links.origin(ctx)) ?? tools.server,
    staleTime: Infinity,
    retry: false,
  });

  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The address copied last, if any.
  const [copied, setCopied] = useState<string | null>(null);
  const link = listed?.find((each) => each.pageId === page.pageId);
  // This sheet's list, and the page's own, which Publish reads: both are under the space's links.
  const refresh = () => queries.invalidateQueries({ queryKey: linksKey(page.spaceId) });

  // Each ends by loading the links again, so a link turned on whose upload failed shows as on.
  // Turning the link on, off or updating it takes the page's one action at
  // a time (`page-running.ts`): a Publish finishing after an upload would
  // leave the link's copy out of date, as the server ends it then.
  useSyncExternalStore(onRunning, runningChanges);
  const other = runningOn(ctx, page.pageId);
  const othersRunning = other !== null && other !== 'link';
  const run = (work: () => Promise<void>) => {
    if (busy) return;
    if (!live()) {
      setError(words.pagePublish.needsConnection);
      return;
    }
    if (!startOn(ctx, page.pageId, 'link')) return;
    setBusy(true);
    setError(null);
    void work()
      .catch((caught: unknown) => {
        if (!mounted.current) return;
        if (caught instanceof Unnoted) setSeen(caught.seen);
        setError(
          caught instanceof PublishFirst
            ? words.pagePublish.sendsFirst
            : publicLinkMessage(words, library.links, caught),
        );
      })
      .finally(() => {
        doneOn(ctx, page.pageId);
        void refresh();
        if (mounted.current) {
          setBusy(false);
          setStep(null);
        }
      });
  };
  const onStep = (next: Step | null) => {
    if (mounted.current) setStep(next);
  };
  // A Publish of this phone's still to go, which the queue sends apart from
  // the page's lock, would end the copy uploaded now once it lands: read
  // strictly, so one that can't be read for now stops it too.
  const upload = (turnOn: boolean) =>
    run(async () => {
      const queued = (await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? [];
      if (queued.some((entry) => entry.kind === 'publish' && entry.failure === null)) {
        throw new PublishFirst();
      }
      await uploadPublic(library.links, ctx, page, {
        turnOn,
        noted,
        step: onStep,
        // Its diagrams as images, as the web's copy has them (#1344).
        drawDiagram: (source) => tools.diagrams.png(source),
      });
    });
  const turnOff = () =>
    run(async () => {
      onStep('turningOff');
      await library.links.turnOff(ctx, page.pageId);
      if (mounted.current) onClose();
    });

  const name = isolated(shownName(title || words.pages.untitled));
  const note = fromOthersText(words, fromOthers(library.links, published.markdown));
  const status = (
    <>
      {step && (
        <Text style={sheetStyles.note} accessibilityLiveRegion="polite" testID="link-step">
          {stepText(words, step)}
        </Text>
      )}
      {error && <Problem>{error}</Problem>}
    </>
  );
  const sheet = (heading: string, footer: React.ReactNode, body: React.ReactNode) => (
    <Sheet title={heading} onClose={onClose} held={busy} testID="link-sheet" footer={footer}>
      {body}
    </Sheet>
  );

  // Not loaded, being checked, or a check failed: whether the page has a
  // link isn't known, so nothing from an earlier list is offered, as Turn on
  // would be after an upload whose list didn't load again. Held while
  // something runs here, as every other choice of the sheet is.
  if (!listed) {
    return sheet(
      filled(said.title, { name }),
      <>
        {links.isError && (
          <Button
            testID="link-retry"
            label={words.pageCopies.tryAgain}
            quiet
            busy={links.isFetching}
            disabled={busy}
            onPress={() => void links.refetch()}
          />
        )}
        <Button testID="link-close" label={said.close} quiet disabled={busy} onPress={onClose} />
      </>,
      <>
        <Text style={sheetStyles.note}>
          {links.isError && !links.isFetching
            ? publicLinkMessage(words, library.links, links.error)
            : said.checking}
        </Text>
        {status}
      </>,
    );
  }

  if (!link && publishedHead === null) {
    return sheet(
      filled(said.title, { name }),
      <Button testID="link-close" label={said.close} quiet disabled={busy} onPress={onClose} />,
      <Text style={sheetStyles.text}>{said.unpublished}</Text>,
    );
  }

  if (!link) {
    return sheet(
      filled(said.shareTitle, { name }),
      <>
        <Button testID="link-cancel" label={said.cancel} quiet disabled={busy} onPress={onClose} />
        <Button
          testID="link-turn-on"
          label={said.turnOn}
          busy={busy}
          disabled={!published.settled || othersRunning}
          onPress={() => upload(true)}
        />
      </>,
      <>
        <Text style={sheetStyles.text}>{said.shareDescription}</Text>
        <Text style={sheetStyles.boxed}>{said.readableCopy}</Text>
        {note && (
          <Text style={sheetStyles.boxed} testID="link-from-others">
            {note}
          </Text>
        )}
        {status}
      </>,
    );
  }

  const url = link.id && origin.data ? linkAddress(origin.data, link.id) : null;
  // Said for this address only: a new link isn't "Copied".
  const shownCopied = url !== null && copied === url;
  const share = () => {
    if (!url) return;
    // iOS shares a link as a link; Android takes it as text.
    void Share.share(Platform.OS === 'ios' ? { url } : { message: url }).catch(() => {});
  };
  const copy = () => {
    if (!url) return;
    void Clipboard.setStringAsync(url).then(
      () => mounted.current && setCopied(url),
      () => mounted.current && setCopied(null),
    );
  };
  return sheet(
    filled(said.title, { name }),
    <>
      <Button
        testID="link-turn-off"
        label={said.turnOff}
        quiet
        disabled={busy || othersRunning}
        onPress={turnOff}
      />
      <Button testID="link-done" label={said.done} disabled={busy} onPress={onClose} />
    </>,
    <>
      <Text style={sheetStyles.text}>{said.onDescription}</Text>
      {link.id ? (
        <View style={styles.link}>
          <Text style={styles.address} selectable testID="link-address">
            {url ?? ' '}
          </Text>
          {/* Where the server is reached didn't load: the address can't be said. */}
          {origin.isError && (
            <View style={styles.row}>
              <Problem>{publicLinkMessage(words, library.links, origin.error)}</Problem>
              <SmallButton
                testID="link-origin-retry"
                label={words.pageCopies.tryAgain}
                disabled={origin.isFetching}
                onPress={() => void origin.refetch()}
              />
            </View>
          )}
          <View style={styles.row}>
            <SmallButton testID="link-share" label={said.shareIt} disabled={!url} onPress={share} />
            <SmallButton
              testID="link-copy"
              label={shownCopied ? said.copied : said.copyLink}
              disabled={!url}
              onPress={copy}
            />
          </View>
        </View>
      ) : (
        <Text style={sheetStyles.note}>{said.hidden}</Text>
      )}
      {!link.live && (
        <View style={styles.outOfDate} testID="link-out-of-date">
          <Text style={sheetStyles.text}>{said.outOfDate}</Text>
          <View style={styles.row}>
            <SmallButton
              testID="link-update"
              label={said.update}
              disabled={busy || !published.settled || othersRunning}
              onPress={() => upload(false)}
            />
          </View>
        </View>
      )}
      {note && (
        <Text style={sheetStyles.boxed} testID="link-from-others">
          {note}
        </Text>
      )}
      <Text style={sheetStyles.note}>{said.offNote}</Text>
      {status}
    </>,
  );
}

const useStyles = themed((colors) => ({
  link: {
    gap: space.small,
    padding: space.small + 4,
    borderRadius: 12,
    backgroundColor: colors.background,
  },
  address: { fontSize: 15, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  outOfDate: {
    gap: space.small,
    padding: space.small + 4,
    borderRadius: 12,
    backgroundColor: colors.background,
  },
}));
