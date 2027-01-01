import { type ClientContext, type pageOperations } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
import { ErrorLine, useAction } from '@/components/use-action';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NameTag } from '@/components/name';
import { useOffline } from '../data/connection';
import { contentChanged } from '../data/content-changed';
import { queueQuery } from '../data/offline-changes';
import { hasPublicLink, publicLinksQuery } from '../data/queries';
import { errorMessage } from '../errors';
import { readWikilinks } from '../page/page-reader';
import {
  draftOnly,
  editorRename,
  NoDraftToRename,
  RenameNeedsQueue,
  renamedNote,
  renameNote,
  renameOnDevice as renameOnDeviceHere,
  renameOperations,
  renamePage,
  RenameSendsFirst,
  titleOf,
  type RenameHeads,
  type Renamed,
  type RenameOperations,
} from '../page/page-rename-model';
import { inTurn } from '../page/reading-changes-model';
import { sendsNow } from '../vault/replaced';
import { useClient } from '../vault/store';
import { savedHere, sendsFirst } from './availability';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';
import type { PageInfo } from './tree-menus';

type PageRef = pageOperations.PageRef;

/**
 * A page menu's Rename… (#816): a new title, saved in a draft and
 * published where that publishes nothing else (`renamePage`).
 */
export function PageRenameDialog({
  page,
  title,
  info,
  open,
  onOpenChange,
}: {
  page: PageRef;
  /** The title the menu showed it by. */
  title: string;
  /** What the menu loaded of the page: its heads, when it was opened. */
  info: PageInfo;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open && (
          <RenameForm
            page={page}
            title={title}
            heads={info.heads}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  page,
  title,
  heads,
  onDone,
}: {
  page: PageRef;
  title: string;
  heads: RenameHeads;
  onDone: () => void;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const offline = useOffline();
  const { data: links } = useQuery(publicLinksQuery(ctx, page.spaceId));
  const linked = links ? links.some((link) => link.pageId === page.pageId) : null;
  // As far as the editor of the page's draft view in this tab knows too, if one is open.
  const said = draftOnly(heads, linked) ?? editorRename(page.pageId)?.plan() ?? null;
  const { busy, error, run } = useAction(renameMessage);
  const [told, setTold] = useState<string | null>(null);

  async function save(form: FormData) {
    const typed = form.get('title');
    const next = typeof typed === 'string' ? titleOf(typed) : null;
    if (next === null) return;
    await run(async () => {
      const renamed = await rename(ctx, queryClient, page, next, { heads, linked });
      const note = renamedNote(renamed, said);
      if (note) setTold(note);
      else onDone();
    });
  }

  if (told) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('pageRename.renamed')}</DialogTitle>
          <DialogDescription role="status">{told}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onDone}>{t('pageRename.done')}</Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <form onSubmit={submitData(save)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans t={t} i18nKey="pageRename.title" components={{ 1: <NameTag text={title} /> }} />
        </DialogTitle>
        <DialogDescription>
          {renameNote(said)}
          {offline && ` ${savedHere()}`}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="rename-title">{t('pageRename.label')}</Label>
        <Input
          id="rename-title"
          name="title"
          required
          autoFocus
          maxLength={200}
          defaultValue={title}
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {t('pageRename.save')}
        </Button>
      </DialogFooter>
    </form>
  );
}

const renameMessage = (caught: unknown) =>
  caught instanceof ApiError && caught.code === 'stale-head'
    ? shellText('pageRename.stale')
    : caught instanceof NoDraftToRename
      ? shellText('pageRename.noDraft')
      : errorMessage(caught);

/**
 * Rename `page` to `title`: in the editor of its draft view, if this tab
 * shows one; else on this device offline, or online after the page's
 * other changes made while reading (`inTurn`), falling back to the device
 * when the server doesn't answer before the save was sent.
 */
async function rename(
  ctx: ClientContext,
  queryClient: QueryClient,
  page: PageRef,
  title: string,
  known: { heads: RenameHeads; linked: boolean | null },
): Promise<Renamed> {
  const inEditor = editorRename(page.pageId);
  if (inEditor) return inEditor.rename(title);
  // In turn with the page's changes made while reading, which may go to this device too.
  const onDevice = () =>
    inTurn(ctx, page.pageId, () => renameOnDevice(ctx, queryClient, page, title, known));
  if (!sendsNow(ctx)) return onDevice();
  const queue = ctx.keptContent?.queue;
  let wrote = false;
  let renamed: Renamed;
  try {
    renamed = await inTurn(ctx, page.pageId, async () => {
      // A change of the page waiting here since the menu opened goes first, never under this.
      if (queue && (await queue.waiting(page.pageId)).length > 0) throw new Error(sendsFirst());
      return renamePage(
        onlineOperations(ctx, queryClient, page, () => (wrote = true)),
        title,
      );
    });
  } catch (error) {
    if (noAnswer(error) && !wrote) return onDevice();
    // Refused as someone kept saving: nothing of it landed (`renamePage`).
    if (!wrote || (error instanceof ApiError && error.code === 'stale-head')) throw error;
    // Its save may have landed: the page loads again, and the person hears where the title is.
    await contentChanged(queryClient, ctx, page);
    throw new Error(shellText('pageRename.uncertain', { error: errorMessage(error) }));
  }
  if (renamed.outcome !== 'unchanged') await contentChanged(queryClient, ctx, page);
  return renamed;
}

/** The server's side of `renamePage`; `wrote` is told once its save landed or may have (`renameOperations`). */
function onlineOperations(
  ctx: ClientContext,
  queryClient: QueryClient,
  page: PageRef,
  wrote: () => void,
): RenameOperations {
  return renameOperations(ctx, page, {
    wrote,
    publicLink: () => hasPublicLink(queryClient, ctx, page),
    read: readWikilinks,
  });
}

/**
 * Rename `page` on this device, offline (ADR 0009, decision 7), as the
 * client library does it (`renameOnDevice`): the draft this device keeps,
 * its title changed, saved as the page's change waiting here, its publish
 * queued with it where the rename publishes. Only while nothing else of
 * the page waits here, as its menu allows (`rename-page`).
 */
async function renameOnDevice(
  ctx: ClientContext,
  queryClient: QueryClient,
  page: PageRef,
  title: string,
  known: { heads: RenameHeads; linked: boolean | null },
): Promise<Renamed> {
  try {
    const renamed = await renameOnDeviceHere(ctx, page, title, known);
    if (renamed.outcome === 'waiting') {
      await queryClient.refetchQueries({ queryKey: queueQuery(ctx).queryKey });
    }
    return renamed;
  } catch (error) {
    if (error instanceof RenameNeedsQueue) throw new Error(shellText('pageRename.noQueue'));
    if (error instanceof RenameSendsFirst) throw new Error(sendsFirst());
    throw error;
  }
}
