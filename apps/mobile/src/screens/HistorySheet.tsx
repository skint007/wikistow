import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { RevisionId } from '@wikistow/contracts';
import { useId, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { changeLabel, historyLines, LISTED, publisherName, type Version } from '../history';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown as shownName } from '../pages';
import { restoreMessage, restoreVersion } from '../restoring';
import { space, themed } from '../theme';
import { filled } from '../words';
import { Problem } from './parts';
import { Sheet, useSheetStyles, SmallButton, useMounted, type SheetProps } from './sheet-parts';

/**
 * History, as the web's sheet (`history-sheet.tsx`, ADR 0008): the page's
 * published versions, newest first, the newest `LISTED` until more are
 * asked for. **View** opens one on a screen of its own (`VersionScreen`,
 * #1336), the newest back on the page; an editor can restore one as the
 * draft, which then shows. A version made by changes while reading says
 * what changed, and a run of them by one publisher folds into its newest.
 */
export function HistorySheet({
  tools,
  navigation,
  page,
  opened,
  live,
  when,
  onClose,
  reload,
}: SheetProps) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pageHistory;
  // Asked afresh each time the sheet opens, and let go once it closes:
  // never one an earlier sheet asked for, maybe with other access.
  const opening = useId();
  const versions = useQuery({
    queryKey: ['history', page.spaceId, page.pageId, opening],
    queryFn: () => library.loadHistory(ctx, page),
    gcTime: 0,
    retry: false,
  });
  const [listed, setListed] = useState(LISTED);
  // Runs shown whole, by their newest version.
  const [unfolded, setUnfolded] = useState<ReadonlySet<RevisionId>>(new Set());
  const shown = versions.data?.slice(0, listed) ?? [];
  const ids = shown.map((version) => version.revisionId);
  // Only the versions listed are opened, each once: they never change.
  const changes = useQuery({
    queryKey: ['version-changes', page.spaceId, page.pageId, ids],
    queryFn: () => library.versionChanges(ctx, page, ids),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    retry: false,
  });
  const changeOf = (version: Version) => changes.data?.get(version.revisionId) ?? null;
  // The publication the page shows, as the web's `showing`: in the draft
  // view none, when the newest counts as shown, but on a page unpublished
  // with a draft, whose versions all open on their own screen (#1331).
  const showing =
    opened?.audience === 'published' ? (opened.heads.publishedHead ?? opened.lastPublished) : null;
  // The publication the page has now, which History may not list yet when
  // someone published since it opened.
  const publication = opened?.heads.publishedHead ?? opened?.lastPublished ?? null;
  const isShowing = (version: Version, index: number) =>
    showing === version.revisionId || (showing === null && index === 0 && publication !== null);
  /**
   * As the web's View: the page's own publication on the page, any other on
   * its own screen. Only History's newest that the page names too: a page
   * not yet told of a newer publication would show that instead.
   */
  const view = (version: Version, index: number) => {
    onClose();
    if (index === 0 && version.revisionId === publication)
      navigation.setParams({ view: 'published' });
    else
      navigation.push('Version', {
        spaceId: page.spaceId,
        pageId: page.pageId,
        revisionId: version.revisionId,
        seq: version.publishedSeq,
      });
  };
  const lines = historyLines({
    shown,
    changeOf,
    readersFrom: opened?.info.readerHistoryFrom ?? null,
    unfolded,
  });
  const toggle = (newest: RevisionId) =>
    setUnfolded((before) => {
      const after = new Set(before);
      if (!after.delete(newest)) after.add(newest);
      return after;
    });

  // An editor of a page with a draft, as the web's `canRestore`.
  const canRestore =
    !!opened && opened.viewer.role !== 'reader' && opened.info.heads.draftHead !== null;
  const unpublished = !!opened && opened.viewer.role !== 'reader' && !opened.heads.publishedHead;
  // Why restoring can't go now, as the web's hint says (`availability('restore')`).
  const waits = !live()
    ? words.pagePublish.needsConnection
    : opened?.waiting
      ? words.pagePublish.sendsFirst
      : null;
  useSyncExternalStore(onRunning, runningChanges);
  const running = runningOn(ctx, page.pageId);
  const mounted = useMounted();
  const [restoring, setRestoring] = useState<RevisionId | null>(null);
  const [error, setError] = useState<string | null>(null);

  const restore = (revisionId: RevisionId) => {
    if (waits) return setError(waits);
    // One action at a time on the page, across its screens (`page-running.ts`).
    if (!startOn(ctx, page.pageId, 'restore')) return;
    setRestoring(revisionId);
    setError(null);
    void restoreVersion(
      ctx,
      library.restoring,
      page,
      revisionId,
      {
        connection: tools.connection,
        live,
        // Read strictly: one that can't be read for now stops it.
        waiting: async () =>
          ((await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? []).length > 0,
        stillOpen: () => {
          if (!mounted.current) throw new library.restoring.RestoreStopped('History closed');
        },
      },
      words,
    )
      .then(() => {
        // Still about this page: the draft restored shows, as the web's does.
        if (!mounted.current) return;
        onClose();
        navigation.setParams({ view: 'draft' });
      })
      .catch((caught: unknown) => {
        if (mounted.current) setError(restoreMessage(words, library.restoring, caught));
      })
      .finally(() => {
        doneOn(ctx, page.pageId);
        reload();
        if (mounted.current) setRestoring(null);
      });
  };

  const names = {
    ownAgent: (agentId: string) =>
      library.agentLabelName(agentId, ctx.contacts.book.payloads.shared.agents),
    contact: (id: string) => library.restoring.contactName(ctx, id),
    shown: (text: string) => isolated(shownName(text)),
  };

  return (
    <Sheet
      title={said.title}
      close={said.close}
      onClose={onClose}
      held={restoring !== null}
      testID="history-sheet"
      // Below what scrolls, so a restore's outcome shows whichever version it was.
      footer={error ? <Problem>{error}</Problem> : undefined}
    >
      <Text style={sheetStyles.note}>
        {canRestore ? said.descriptionRestore : said.description}
      </Text>
      {canRestore && waits && <Text style={sheetStyles.strong}>{waits}</Text>}
      {unpublished && shown.length > 0 && (
        <Text style={sheetStyles.strong}>{said.unpublished}</Text>
      )}
      {versions.isPending && <Text style={sheetStyles.note}>{words.pages.loading}</Text>}
      {versions.isError && (
        <View style={styles.row}>
          <Problem>{said.loadFailed}</Problem>
          <SmallButton
            testID="history-retry"
            label={said.retry}
            onPress={() => void versions.refetch()}
          />
        </View>
      )}
      {lines.map((line) => {
        if (line.kind === 'readersStart') {
          return (
            <View key={`readers-${line.after}`} style={styles.readersStart}>
              <View style={styles.rule} />
              <Text style={styles.readersLabel}>{said.readersStart}</Text>
              <View style={styles.rule} />
            </View>
          );
        }
        const { version, index, change, fold } = line;
        const seq = version.publishedSeq;
        return (
          <View key={version.revisionId} style={styles.version} testID={`history-version-${seq}`}>
            <View style={styles.heading}>
              <Text style={styles.number}>{filled(said.version, { n: String(seq) })}</Text>
              {index === 0 && <Text style={styles.latest}>{said.latest}</Text>}
            </View>
            {change && <Text style={sheetStyles.text}>{changeLabel(words, change)}</Text>}
            <Text style={styles.byAt}>
              {filled(said.byAt, {
                who: publisherName(words, version, names),
                when: when(version.publishedAt),
              })}
            </Text>
            <View style={styles.row}>
              <SmallButton
                testID={`history-view-${seq}`}
                label={isShowing(version, index) ? said.showing : said.view}
                // Not while a restore runs: the sheet stays for its outcome.
                disabled={isShowing(version, index) || restoring !== null}
                onPress={() => view(version, index)}
              />
              {canRestore && index > 0 && (
                <SmallButton
                  testID={`history-restore-${seq}`}
                  label={restoring === version.revisionId ? said.restoring : said.restore}
                  // Another action on the page, or another restore, runs: not now.
                  disabled={restoring !== null || running !== null}
                  onPress={() => restore(version.revisionId)}
                />
              )}
              {fold && (
                <SmallButton
                  testID={`history-fold-${seq}`}
                  link
                  expanded={fold.open}
                  label={filled(fold.open ? said.hideEarlier : said.showEarlier, {
                    count: String(fold.earlier),
                  })}
                  onPress={() => toggle(version.revisionId)}
                />
              )}
            </View>
          </View>
        );
      })}
      {versions.data && versions.data.length > listed && (
        <SmallButton
          testID="history-older"
          label={said.older}
          onPress={() => setListed((before) => before + LISTED)}
        />
      )}
      {versions.data?.length === 0 && <Text style={sheetStyles.note}>{said.none}</Text>}
    </Sheet>
  );
}

const useStyles = themed((colors) => ({
  version: {
    gap: space.small,
    padding: space.small + 4,
    borderRadius: 12,
    backgroundColor: colors.background,
  },
  heading: { flexDirection: 'row', alignItems: 'baseline', gap: space.small },
  number: { fontSize: 16, fontWeight: '800', color: colors.foreground },
  latest: { fontSize: 13, color: colors.muted },
  byAt: { fontSize: 14, color: colors.muted },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.small },
  readersStart: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  rule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  readersLabel: { fontSize: 13, fontWeight: '700', color: colors.muted },
}));
