import {
  pageOperations,
  revisePayload,
  RevisionId,
  type ClientContext,
  type PagePayload,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type RefObject } from 'react';
import { contentChanged } from '../data/content-changed';
import { errorMessage } from '../errors';
import { i18n } from '../i18n';
import { publicLinksQuery } from '../data/queries';
import type { Waiting } from '../shell/availability';
import type { DraftEditorHandle } from './draft-editor';
import { readWikilinks } from './page-reader';
import {
  draftOnly,
  onlyTitleDiffers,
  renamingInEditor,
  type DraftOnly,
  type EditorRename,
  type InEditor,
  type RenameHeads,
  type Renamed,
} from './page-rename-model';

/** The draft published held more than the title: it stays in the draft. */
class NotOnlyTitle extends Error {}

const stale = () => new ApiError(409, 'stale-head', 'The page changed meanwhile');

/**
 * While the draft view of `page` shows its editor, a rename from a menu
 * (#816) goes into the editor, as typing a new title would: into the live
 * session's `title` text in a session, else saved as the editor saves, on
 * this device offline. It publishes only where the draft as saved was the
 * publication, nothing of the person's waited unsaved or on this device,
 * nobody else is in the session, and the page has no public link; and only
 * once the draft it publishes is checked to hold nothing but the title
 * changed from that one (`onlyTitleDiffers`), so nothing still uploading,
 * nor typing from the person's other device, goes out with it. Its publish
 * goes over the publication the rename was made on only, offline too,
 * where it waits on this device after the draft (#331).
 */
export function useEditorRename({
  ctx,
  page,
  editing,
  editor,
  heads,
  offline,
  waiting,
  editingToo,
}: {
  ctx: ClientContext;
  page: pageOperations.PageRef;
  /** Whether the draft view shows the editor to a person who may edit. */
  editing: boolean;
  editor: RefObject<DraftEditorHandle | null>;
  /** The page's heads as last loaded, which offline is all there is. */
  heads: RenameHeads;
  offline: boolean;
  waiting: Waiting;
  /** Others in the page's live session, if any. */
  editingToo: boolean;
}) {
  const queryClient = useQueryClient();
  // Why it goes into the draft only as far as the editor knows, given the heads it goes by.
  const inEditor = (handle: DraftEditorHandle, now: RenameHeads): InEditor | null => {
    const saved = handle.saved();
    if (saved === null || saved !== now.draftHead || waiting !== 'none') return 'own-changes';
    return editingToo ? 'others-editing' : null;
  };
  // The draft `revisionId` as it is now, prepared as a save prepares it; null if it can't be opened.
  const draftOf = async (revisionId: string): Promise<PagePayload | null> => {
    const draft = await pageOperations
      .openRevisionOf(ctx, page, 'draft', RevisionId.parse(revisionId), { fresh: !offline })
      .catch(() => null);
    return draft?.opened.kind === 'current' ? revisePayload(draft.opened, {}) : null;
  };
  const rename = async (title: string): Promise<Renamed> => {
    const handle = editor.current;
    if (!handle) throw new Error(i18n.t('rename.error.notOpen', { ns: 'page' }));
    const now = offline ? heads : (await pageOperations.loadPage(ctx, page.pageId)).heads;
    // Offline, the links last listed: a page known to have one never publishes from here.
    const linked = offline
      ? (queryClient
          .getQueryData(publicLinksQuery(ctx, page.spaceId).queryKey)
          ?.some((link) => link.pageId === page.pageId) ?? null)
      : (
          await queryClient.fetchQuery({ ...publicLinksQuery(ctx, page.spaceId), staleTime: 0 })
        ).some((link) => link.pageId === page.pageId);
    // Before the title changes: the draft all of what is shown is saved in.
    const saved = handle.saved();
    const why: DraftOnly | InEditor | null = draftOnly(now, linked) ?? inEditor(handle, now);
    // Over the latest title, as the editor holds it. Titled so already, it isn't known to be published.
    if (handle.title() === title) {
      return now.draftChanges
        ? { outcome: 'in-draft', why: 'title-unpublished' }
        : { outcome: 'unchanged' };
    }
    handle.revise(() => ({ title }));
    // Whatever stops it from here, the title is in the draft already.
    const unpublished = (error: unknown) =>
      new Error(i18n.t('rename.error.inDraft', { ns: 'page', reason: errorMessage(error) }));
    // In a session, what goes out is the document as it is now, taken before anything is awaited.
    let pressed: ReturnType<DraftEditorHandle['pressLive']> = null;
    try {
      pressed = why === null && !offline ? handle.pressLive() : null;
    } catch (error) {
      throw unpublished(error);
    }
    const before = why === null && saved !== null ? await draftOf(saved) : null;
    if (why !== null || saved === null || before === null) {
      await handle.flush();
      const left = why ?? 'own-changes';
      return offline ? { outcome: 'waiting', why: left } : { outcome: 'in-draft', why: left };
    }
    const { publishedHead } = now;
    if (publishedHead === null) throw new Error(i18n.t('rename.error.unpublished', { ns: 'page' }));
    // A draft holding the title asked for, and nothing else changed: not one typed into since.
    const publishable = (after: PagePayload) =>
      after.title === title && onlyTitleDiffers(before, after);
    try {
      if (offline) {
        await handle.flush();
        // The page's change on this device, which the flush saved: published only as it is now.
        const queue = ctx.keptContent?.queue;
        const entry = await queue?.entry(page.pageId);
        if (
          !queue ||
          entry?.kind !== 'page' ||
          entry.basedOn !== saved ||
          !publishable(revisePayload({ kind: 'current', payload: entry.payload }, {}))
        ) {
          return { outcome: 'waiting', why: 'own-changes' };
        }
        try {
          await queue.publish({
            page,
            title,
            draftHead: RevisionId.parse(saved),
            version: entry.version,
            publishedOn: RevisionId.parse(publishedHead),
          });
        } catch (error) {
          // Typed into, here or in another tab, since: theirs to publish.
          if (error instanceof ApiError && error.code === 'stale-head') {
            return { outcome: 'waiting', why: 'own-changes' };
          }
          throw error;
        }
        return { outcome: 'waiting', why: null };
      }
      const publishOver = async (draftHead: RevisionId, check?: (payload: PagePayload) => void) => {
        const draft = await pageOperations.openRevisionOf(ctx, page, 'draft', draftHead, {
          fresh: true,
        });
        if (draft.opened.kind !== 'current')
          throw new Error(i18n.t('rename.error.newer', { ns: 'page' }));
        check?.(draft.opened.payload);
        if (!publishable(revisePayload(draft.opened, {}))) throw new NotOnlyTitle();
        return pageOperations.publishPage(ctx, page, {
          read: readWikilinks,
          expected: { draftHead, publishedHead: RevisionId.parse(publishedHead) },
          draft,
        });
      };
      if (pressed) {
        await pressed(async (draftHead, check) => {
          const { heads: at } = await pageOperations.loadPage(ctx, page.pageId);
          if (at.draftHead !== draftHead || at.publishedHead !== publishedHead) throw stale();
          return publishOver(draftHead, check);
        });
      } else {
        await handle.flush();
        const draftHead = handle.saved();
        if (draftHead === null) return { outcome: 'in-draft', why: 'changed-meanwhile' };
        await publishOver(draftHead);
      }
      await contentChanged(queryClient, ctx, page);
      return { outcome: 'published' };
    } catch (error) {
      if (error instanceof NotOnlyTitle) return { outcome: 'in-draft', why: 'own-changes' };
      if (error instanceof ApiError && error.code === 'stale-head') {
        return { outcome: 'in-draft', why: 'changed-meanwhile' };
      }
      throw unpublished(error);
    }
  };
  // The latest render's, as what it goes by changes with each.
  const latest = useRef<EditorRename>({ rename, plan: () => null });
  latest.current = {
    rename,
    plan: () => (editor.current ? inEditor(editor.current, heads) : 'own-changes'),
  };
  const { pageId } = page;
  useEffect(
    () =>
      editing
        ? renamingInEditor(pageId, {
            rename: (title) => latest.current.rename(title),
            plan: () => latest.current.plan(),
          })
        : undefined,
    [editing, pageId],
  );
}
