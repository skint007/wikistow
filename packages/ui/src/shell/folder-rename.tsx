import type { FolderId, SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { submitData } from '@/components/form/submit';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorLine } from '@/components/use-action';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NameTag } from '@/components/name';
import { useOffline } from '../data/connection';
import { contentChanged } from '../data/content-changed';
import { pageWriter } from '../data/offline-changes';
import { treeQuery } from '../data/queries';
import { useClient } from '../vault/store';
import { savedHere } from './availability';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { CantChange, useTreeChange } from './tree-change';

/** The folder menu's Rename…: changes a folder's name for everyone who can see it. */
export function FolderRenameDialog({
  spaceId,
  folderId,
  onOpenChange,
}: {
  spaceId: SpaceId;
  /** Null while closed. */
  folderId: FolderId | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={folderId !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {folderId && (
          <RenameForm
            key={folderId}
            spaceId={spaceId}
            folderId={folderId}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  spaceId,
  folderId,
  onDone,
}: {
  spaceId: SpaceId;
  folderId: FolderId;
  onDone: () => void;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const queryClient = useQueryClient();
  // Read from the tree each time, so a save after a refusal is based on what it reloaded.
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const loaded = tree?.folders.find((f) => f.id === folderId)?.metadata;
  const opened = loaded?.opened.kind === 'current' ? loaded.opened.metadata : null;
  const offline = useOffline();
  const { busy, error, run } = useTreeChange({
    // The title shows what the other change made it; what was typed stays.
    stale: t('folderRename.stale'),
    reload: () => queryClient.invalidateQueries({ queryKey: treeQuery(ctx, spaceId).queryKey }),
  });

  if (!loaded || !opened) {
    return (
      <CantChange
        title={t('folderRename.titleUnnamed')}
        what="folder"
        kind={loaded?.opened.kind}
        unreadable={t('folderRename.unreadable')}
      />
    );
  }

  async function save(form: FormData) {
    const name = form.get('name');
    if (!loaded || typeof name !== 'string' || !name.trim()) return;
    if (name.trim() === opened?.name) return onDone();
    await run(async () => {
      // Only the name: the emoji, colour, image and anything else stay as they are.
      const saved = await pageWriter(ctx).renameFolder({
        spaceId,
        folderId,
        current: loaded,
        changes: { name: name.trim() },
      });
      // Search shows each page's folders. One waiting on this device shows from the queue.
      if (saved === 'saved') await contentChanged(queryClient, ctx, { spaceId });
      onDone();
    });
  }

  return (
    <form onSubmit={submitData(save)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans
            t={t}
            i18nKey="folderRename.title"
            components={{ 1: <NameTag text={opened.name} /> }}
          />
        </DialogTitle>
        <DialogDescription>
          {t('folderRename.description')}
          {offline && ` ${savedHere()}`}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="rename-name">{t('folderRename.name')}</Label>
        <Input
          id="rename-name"
          name="name"
          required
          autoFocus
          maxLength={200}
          defaultValue={opened.name}
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {t('folderRename.save')}
        </Button>
      </DialogFooter>
    </form>
  );
}
