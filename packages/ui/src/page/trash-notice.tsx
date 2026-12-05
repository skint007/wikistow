import {
  trashOperations,
  type ClientContext,
  type FolderId,
  type PageId,
  type SpaceId,
} from '@wikistow/client';
import type { QueryClient } from '@tanstack/react-query';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { contentChanged } from '../data/content-changed';
import { trashQuery } from '../data/queries';
import { useT } from '../i18n';
import { showNotice } from './undo-notice';

/** Something just moved to the trash, which the notice offers to put back. */
type Trashed = {
  ctx: ClientContext;
  queryClient: QueryClient;
  spaceId: SpaceId;
  nodeId: FolderId | PageId;
  name: string;
};

function TrashedMessage({ name }: { name: string }) {
  const { t } = useT('page');
  return <Trans t={t} i18nKey="notice.trashed" components={{ name: <Name>{name}</Name> }} />;
}

/** Say that a page or folder went to the trash, with Undo, which restores it (`UndoNotice`). */
export const noteTrashed = ({ ctx, queryClient, spaceId, nodeId, name }: Trashed) =>
  showNotice({
    ctx,
    message: <TrashedMessage name={name} />,
    undo: async () => {
      await trashOperations.restoreDeleted(ctx, nodeId);
      await Promise.all([
        contentChanged(queryClient, ctx, { spaceId }),
        queryClient.invalidateQueries({ queryKey: trashQuery(ctx).queryKey }),
      ]);
    },
  });
