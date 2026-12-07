import {
  pageOperations,
  revisePayload,
  RevisionId,
  type ClientContext,
  type PagePayload,
  type Region,
} from '@wikistow/client';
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
import { connection, useOffline } from '../data/connection';
import { contentChanged } from '../data/content-changed';
import { queueQuery } from '../data/offline-changes';
import { publicLinksQuery } from '../data/queries';
import { errorMessage } from '../errors';
import { readWikilinks } from '../page/page-reader';
import {
  draftOnly,
  editorRename,
  renamedNote,
  renameNote,
  renamePage,
  titledSo,
  titleOf,
  type RenameHeads,
  type Renamed,
  type RenameOperations,
} from '../page/page-rename-model';
import { inTurn } from '../page/reading-changes-model';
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
    : errorMessage(caught);

/**
 * Rename `page` to `title`: in the editor of its draft view, if this tab
 * shows one; else on this device offline, or online after the page's
 * other changes made while reading (`inTurn`), falling back to the device
 * when the server doesn't answer before anything was sent.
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
    inTurn(page.pageId, () => renameOnDevice(ctx, queryClient, page, title, known));
  if (!connection.get().online) return onDevice();
  const queue = ctx.keptContent?.queue;
  let wrote = false;
  let renamed: Renamed;
  try {
    renamed = await inTurn(page.pageId, async () => {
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

/** The server's side of `renamePage`; `wrote` is told before anything is sent that may land. */
function onlineOperations(
  ctx: ClientContext,
  queryClient: QueryClient,
  page: PageRef,
  wrote: () => void,
): RenameOperations {
  // The drafts opened, by revision, for saving on top of one.
  const opened = new Map<string, { payload: PagePayload; region: Region }>();
  return {
    // With whether a discard left the draft so, for the rename to say why it stays there.
    heads: async () => (await pageOperations.loadPage(ctx, page.pageId, { restored: true })).heads,
    openDraft: async (revisionId) => {
      const draft = await pageOperations.openRevisionOf(
        ctx,
        page,
        'draft',
        RevisionId.parse(revisionId),
        { fresh: true },
      );
      const payload = revisePayload(draft.opened, {});
      opened.set(revisionId, { payload, region: draft.region });
      return payload.title;
    },
    saveDraft: async (basedOn, title) => {
      const draft = opened.get(basedOn);
      if (!draft) throw new Error('That draft wasn’t opened here');
      wrote();
      const written = await pageOperations.saveDraft(ctx, {
        page,
        basedOn: RevisionId.parse(basedOn),
        basedOnRegion: draft.region,
        payload: { ...draft.payload, title },
        read: readWikilinks,
        // Only the title changes: links to pages renamed since are written as they are.
        renames: false,
      });
      return written.revisionId;
    },
    publish: async ({ draftHead, publishedHead }) => {
      wrote();
      await pageOperations.publishPage(ctx, page, {
        expected: {
          draftHead: RevisionId.parse(draftHead),
          publishedHead: publishedHead === null ? null : RevisionId.parse(publishedHead),
        },
        read: readWikilinks,
      });
    },
    publicLink: async () =>
      (await queryClient.fetchQuery({ ...publicLinksQuery(ctx, page.spaceId), staleTime: 0 })).some(
        (link) => link.pageId === page.pageId,
      ),
  };
}

/**
 * Rename `page` on this device, offline (ADR 0009, decision 7): the draft
 * this device keeps, its title changed, saved as the page's change waiting
 * here, with its publish queued at once where the rename publishes
 * (`OfflineQueue.saveTicked`), only over the publication it was renamed
 * on. Sent with the rest once back online, someone's edit meanwhile comes
 * back as the usual conflict. Only while nothing else of the page waits
 * here, as its menu allows (`rename-page`).
 */
async function renameOnDevice(
  ctx: ClientContext,
  queryClient: QueryClient,
  page: PageRef,
  title: string,
  { heads, linked }: { heads: RenameHeads; linked: boolean | null },
): Promise<Renamed> {
  const queue = ctx.keptContent?.queue;
  if (!queue) throw new Error(shellText('pageRename.noQueue'));
  if ((await queue.waiting(page.pageId)).length > 0) throw new Error(sendsFirst());
  if (!heads.draftHead) throw new Error(shellText('pageRename.noDraft'));
  const head = RevisionId.parse(heads.draftHead);
  const draft = await pageOperations.openRevisionOf(ctx, page, 'draft', head);
  const based = revisePayload(draft.opened, {});
  if (based.title === title) return titledSo(heads);
  const why = draftOnly(heads, linked);
  const { publishedHead } = heads;
  await queue.saveTicked(
    {
      page,
      basedOn: head,
      region: draft.region,
      payload: { ...based, title },
      seen: null,
      asBased: true,
    },
    why === null && publishedHead
      ? { page, title, draftHead: head, publishedOn: RevisionId.parse(publishedHead) }
      : null,
  );
  await queryClient.refetchQueries({ queryKey: queueQuery(ctx).queryKey });
  return { outcome: 'waiting', why };
}
