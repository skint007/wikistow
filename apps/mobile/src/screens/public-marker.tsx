import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';
import { useColors } from '../theme';
import { linksKey } from './PublicLinkSheet';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/**
 * The pages of the space with a public link, as the server lists them to
 * this person (#1356): to anyone who sees some of its tree, as the web's
 * tree and page load them (`publicLinksQuery`), so a reader can tell a
 * page is public too. Only someone who can publish a page gets its link's
 * address, which the list leaves out for anyone else. Asked online, under
 * the key the page's link sheet and Publish read (`linksKey`), so a link
 * turned on or off here shows at once; offline, what was last told stays.
 * Null until known.
 */
export function usePublicPages(
  tools: PagesTools,
  spaceId: string,
  enabled = true,
): ReadonlySet<string> | null {
  const { connection, ctx, library } = tools;
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.get().online && !ctx.unconfirmed,
  );
  const { data } = useQuery({
    queryKey: linksKey(spaceId),
    queryFn: () => library.links.list(ctx, spaceId as never),
    enabled: enabled && online && spaceId !== '',
    retry: false,
  });
  return useMemo(() => (data ? new Set(data.map((link) => link.pageId)) : null), [data]);
}

/** The globe that marks a page with a public link in the tree, as the web's `PublicMarker`. */
export function PublicMarker({ id, label }: { id: string; label: string }) {
  const colors = useColors();
  return (
    <Ionicons
      testID={`public-${id}`}
      name="globe-outline"
      size={16}
      color={colors.muted}
      accessibilityLabel={label}
    />
  );
}
