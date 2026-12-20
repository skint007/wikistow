import { useQuery } from '@tanstack/react-query';
import type { RevisionId } from '@wikistow/contracts';
import { useId, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown as shownName } from '../pages';
import {
  fromOthers,
  fromOthersText,
  NotUpdated,
  publicLinkMessage,
  publishLinked,
  type Published,
  type Step,
} from '../public-links';
import { NeedsConnection, publishMessage } from '../publishing';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { stepText } from './PublicLinkSheet';
import { Sheet, useSheetStyles, useMounted, type SheetProps } from './sheet-parts';

/** A change of the page waits on this phone: Publish waits for it, as it goes after it. */
class SendsFirst extends Error {
  constructor() {
    super('A change waits to be sent');
  }
}

/** The page had no draft as the sheet opened: there is nothing it described to publish. */
class NeedsDraft extends Error {
  constructor() {
    super('No draft to publish');
  }
}

/**
 * Publish on a page with a public link, as the web's confirmation does
 * (`PublishWithLinkDialog`, ADR 0005): it asks first, saying what the
 * public page will show of other pages, then publishes and uploads the
 * version just published at once. If the upload fails, the page stays
 * published, and the sheet offers to try the upload again, unless the page
 * changed so that version can't go. Once the public page is updated, the
 * page turns to its publication, as Publish does.
 */
export function PublishLinkedSheet({
  tools,
  navigation,
  page,
  opened,
  live,
  onClose,
  reload,
  title,
}: SheetProps) {
  const sheetStyles = useSheetStyles();
  const { ctx, library, words } = tools;
  const said = words.pageLinks;
  // The draft as the sheet opened, for what the copy will show: worked out
  // once, as the web takes the editor's text at the press.
  // What the person saw as the sheet opened: Publish publishes exactly that
  // draft, refused as changed if anyone saved, published or changed who can
  // read it since, so nothing unseen goes up to the public page.
  const [seen] = useState(() =>
    opened?.info.heads.draftHead
      ? {
          draftHead: opened.info.heads.draftHead as RevisionId,
          publishedHead: (opened.info.heads.publishedHead ?? null) as RevisionId | null,
          permissionVersion: opened.info.permissionVersion,
        }
      : null,
  );
  const draftHead = seen?.draftHead ?? null;
  const id = useId();
  const draft = useQuery({
    queryKey: ['publish-linked-draft', page.spaceId, page.pageId, id],
    queryFn: async () => {
      if (!draftHead) return null;
      const { opened: shown } = await library.openRevisionOf(ctx, page, 'draft', draftHead);
      return shown.kind === 'current' ? shown.payload.markdown : null;
    },
    enabled: (query) => query.state.data === undefined,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // The version published, kept while its upload is tried again.
  const [published, setPublished] = useState<Published | null>(null);
  // Once the page is published again, its link is off, or the person can't
  // publish it, the version kept here can't be sent: only Close is left.
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useMounted();
  useSyncExternalStore(onRunning, runningChanges);
  const running = runningOn(ctx, page.pageId);
  const markdown = published?.payload.markdown ?? draft.data;
  const settled = published !== null || draft.isSuccess || draft.isError;
  const note = fromOthersText(words, fromOthers(library.links, markdown));

  const done = () => {
    onClose();
    // The page turns to the publication, as Publish does, if it still shows this page.
    if (navigation.isFocused()) navigation.setParams({ view: 'published' });
  };
  const close = () => (published ? done() : onClose());

  const confirm = () => {
    if (busy || !settled) return;
    // One action at a time on the page, across its screens (`page-running.ts`).
    if (!startOn(ctx, page.pageId, 'publish')) return;
    setBusy(true);
    setError(null);
    const onStep = (next: Step | null) => mounted.current && setStep(next);
    // Whether a version is published by now: a failure after that is the upload's.
    let sent = published !== null;
    void (async () => {
      if (!live()) throw new NeedsConnection();
      if (!published) {
        // Read strictly: one that can't be read for now stops it, never
        // letting the server's older draft go out over a change waiting.
        const waiting = (await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? [];
        if (waiting.length > 0) throw new SendsFirst();
      }
      await publishLinked(library.links, ctx, page, words, {
        published,
        // Its diagrams as images, as the web's copy has them (#1344).
        drawDiagram: (source) => tools.diagrams.png(source),
        publish: async () => {
          if (!seen) throw new NeedsDraft();
          const written = await library.publishPage(ctx, page, { expected: seen });
          const version = { revisionId: written.revisionId, payload: written.payload };
          sent = true;
          if (mounted.current) setPublished(version);
          return version;
        },
        noted: draft.data,
        step: onStep,
      });
      if (mounted.current) done();
    })()
      .catch((caught: unknown) => {
        if (!mounted.current) return;
        if (caught instanceof NotUpdated) setStale(caught.stale);
        setError(
          caught instanceof SendsFirst
            ? words.pagePublish.sendsFirst
            : caught instanceof NeedsConnection
              ? words.pagePublish.needsConnection
              : sent
                ? publicLinkMessage(words, library.links, caught)
                : publishMessage(words, caught),
        );
      })
      .finally(() => {
        doneOn(ctx, page.pageId);
        // What changed, the space's links with it (`PageSheets`'s `reload`).
        reload();
        if (mounted.current) {
          setBusy(false);
          setStep(null);
        }
      });
  };

  return (
    <Sheet
      title={filled(said.publishTitle, {
        name: isolated(shownName(title || words.pages.untitled)),
      })}
      onClose={close}
      held={busy}
      testID="publish-linked-sheet"
      footer={
        <>
          {error && (
            <View style={styles.outcome}>
              <Problem>{error}</Problem>
            </View>
          )}
          <Button
            testID="publish-linked-cancel"
            label={published ? said.close : said.cancel}
            quiet
            disabled={busy}
            onPress={close}
          />
          {!stale && (
            <Button
              testID="publish-linked-confirm"
              label={published ? said.update : said.publishButton}
              busy={busy}
              disabled={!settled || (running !== null && running !== 'publish')}
              onPress={confirm}
            />
          )}
        </>
      }
    >
      <Text style={sheetStyles.text}>{said.publishDescription}</Text>
      {note && (
        <Text style={sheetStyles.boxed} testID="publish-linked-from-others">
          {note}
        </Text>
      )}
      {step && (
        <Text style={sheetStyles.note} accessibilityLiveRegion="polite">
          {stepText(words, step)}
        </Text>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({ outcome: { width: '100%' } });
