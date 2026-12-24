import {
  checkedUnder,
  type ClientContext,
  type pageOperations,
  type RevisionId,
} from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { keepChecked, revisionQuery } from '../data/queries';
import { useTrustNow } from '../data/trust-now';

type Opened = Awaited<ReturnType<typeof pageOperations.openRevisionOf>>;

/**
 * The version of `page` its view shows: `revisionId`, or in the reading
 * view the one before it, while a newer one opens or fails to (#820).
 * Only one checked under the keys this app trusts now: once those narrow,
 * as after **Not them?**, none shows until one is checked again (#1554).
 */
export function useShownVersion(
  ctx: ClientContext,
  page: pageOperations.PageRef,
  view: 'draft' | 'published',
  revisionId: RevisionId,
  { enabled }: { enabled: boolean },
): { revision: Opened | undefined; revisionId: RevisionId; error: Error | null } {
  const trustNow = useTrustNow(ctx);
  const {
    data: loaded,
    error,
    errorUpdateCount,
    isPlaceholderData,
    refetch: openAgain,
  } = useQuery({
    ...revisionQuery(ctx, page, view, revisionId, trustNow),
    // Opened before the page loads again, it shows at once; else the one before stays meanwhile.
    placeholderData: keepChecked(trustNow),
    enabled,
  });
  // The publication whose text is on screen, which comments and changes
  // made while reading name: the one before, while a newer one opens, or
  // if it fails to, when it's tried again after a pause (#820).
  const [last, setLast] = useState<{
    revisionId: RevisionId;
    revision: Opened;
    trustAt: number;
  } | null>(null);
  if (
    loaded &&
    !isPlaceholderData &&
    (last?.revisionId !== revisionId || last.trustAt !== trustNow)
  )
    setLast({ revisionId, revision: loaded, trustAt: trustNow });
  const onScreen = last && checkedUnder(last.trustAt, trustNow) ? last : null;
  const newerFailed =
    view === 'published' &&
    error !== null &&
    onScreen !== null &&
    onScreen.revisionId !== revisionId;
  // Failures counted from this run of them, as the query counts them all.
  const [failedBefore, setFailedBefore] = useState(errorUpdateCount);
  if (!newerFailed && failedBefore !== errorUpdateCount) setFailedBefore(errorUpdateCount);
  const failures = errorUpdateCount - failedBefore;
  useEffect(() => {
    if (!newerFailed) return;
    const timer = setTimeout(
      () => void openAgain(),
      Math.min(5000 * 2 ** Math.max(0, failures - 1), 60_000),
    );
    return () => clearTimeout(timer);
  }, [newerFailed, failures, openAgain]);
  return {
    revision: newerFailed ? onScreen.revision : loaded,
    revisionId: view === 'published' ? (onScreen?.revisionId ?? revisionId) : revisionId,
    error: newerFailed ? null : error,
  };
}
