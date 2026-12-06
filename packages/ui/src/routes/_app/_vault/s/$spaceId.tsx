import { SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect } from 'react';
import { ChatColumn, useChatColumn } from '../../../../ai/chat-column';
import { CommentsColumn, useCommentsColumn } from '../../../../comments/panel';
import { treeQuery } from '../../../../data/queries';
import { useT } from '../../../../i18n';
import { OwnerConfirm } from '../../../../sharing/owner-confirm';
import { useShellSpace } from '../../../../shell/app-shell';
import { ColumnSplitter, columnsStyle, useColumnWidth } from '../../../../shell/column-splitter';
import { useOldAddress } from '../../../../shell/old-address';
import { Sidebar } from '../../../../shell/sidebar';
import { useClient } from '../../../../vault/store';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The space someone was sent home from, as it is gone (`useLeaveWhenGone`). */
    leftSpace?: string;
  }
}

export const Route = createFileRoute('/_app/_vault/s/$spaceId')({
  params: {
    parse: ({ spaceId }) => ({ spaceId: SpaceId.parse(spaceId) }),
    stringify: ({ spaceId }) => ({ spaceId }),
  },
  component: SpaceLayout,
});

/**
 * The sidebar card beside the page card, and the assistant's or the page's
 * comments beside that while one is open, each as wide as the person
 * dragged it (`ColumnSplitter`); on phones the sidebar lives in the drawer,
 * and the assistant or comments over the page. A new owner is asked to
 * confirm who added them first.
 */
function SpaceLayout() {
  const { t } = useT('routes');
  const { spaceId } = Route.useParams();
  useShellSpace(spaceId);
  useLeaveWhenGone(spaceId);
  const chat = useChatColumn();
  const comments = useCommentsColumn();
  const aside = chat || comments;
  const [sidebarWidth] = useColumnWidth('sidebar');
  const [asideWidth] = useColumnWidth('aside');
  return (
    <div
      className="relative grid h-full gap-3.5 min-[900px]:grid-cols-(--side-columns)"
      style={columnsStyle({ sidebar: sidebarWidth, aside: asideWidth }, { sidebar: true, aside })}
    >
      <div data-region="sidebar" className="hidden min-h-0 min-[900px]:block">
        <Sidebar spaceId={spaceId} />
      </div>
      <ColumnSplitter
        column="sidebar"
        label={t('space.sidebarWidth')}
        className="hidden min-[900px]:block"
      />
      <Outlet />
      <ChatColumn />
      <CommentsColumn />
      {aside && (
        <ColumnSplitter
          column="aside"
          label={chat ? t('space.assistantWidth') : t('space.commentsWidth')}
        />
      )}
      <OwnerConfirm key={spaceId} spaceId={spaceId} />
    </div>
  );
}

/**
 * Send someone viewing a space home once the server no longer shows it to
 * them: deleted, or no longer shared with them. The home route opens their
 * first space, which is their home space. An old address of a page or
 * folder a move took into another space they can open goes there instead
 * (`useOldAddress`, which the page or folder follows).
 */
function useLeaveWhenGone(spaceId: SpaceId) {
  const ctx = useClient();
  const navigate = useNavigate();
  // A cached error stays while the tree loads again, so only a settled one counts.
  const { error, isFetching } = useQuery(treeQuery(ctx, spaceId));
  const gone = !isFetching && error instanceof ApiError && error.code === 'not-found';
  const { pageId, folderId } = useParams({ strict: false });
  const moved = useOldAddress({ spaceId, nodeId: pageId ?? folderId }, gone, { follow: false });
  useEffect(() => {
    // Home, saying which space it left: a home space the server names but
    // no longer lists, its name unreadable, isn't opened again (#943).
    if (gone && !moved)
      void navigate({ to: '/', state: (was) => ({ ...was, leftSpace: spaceId }) });
  }, [gone, moved, navigate]);
}
