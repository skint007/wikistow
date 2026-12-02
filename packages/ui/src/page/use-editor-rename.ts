import { pageOperations, RevisionId, type ClientContext } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type RefObject } from 'react';
import { contentChanged } from '../data/content-changed';
import { pageWriter } from '../data/offline-changes';
import { publicLinksQuery } from '../data/queries';
import type { Waiting } from '../shell/availability';
import type { LivePublish } from './draft-session';
import type { DraftEditorHandle } from './draft-editor';
import { readWikilinks } from './page-reader';
import {
  draftOnly,
  renamingInEditor,
  type DraftOnly,
  type EditorRename,
  type InEditor,
  type RenameHeads,
} from './page-rename-model';

/**
 * While the draft view of `page` shows its editor, a rename from a menu
 * (#816) goes into the editor, as typing a new title would: into the live
 * session's `title` text in a session, else saved as the editor saves, on
 * this device offline. It publishes only where the draft as saved is the
 * publication, nothing of the person's waits unsaved or on this device,
 * nobody else is in the session, and the page has no public link: then
 * nothing but the title goes out with it. Offline, its publish waits on
 * this device after the draft, as Publish's does (#331).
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
  publishLive,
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
  /** Publish the live session's document as `pressed` took it, as Publish does. */
  publishLive: (pressed: LivePublish) => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  // The latest render's, as what it goes by changes with each.
  const rename = useRef<EditorRename>(async () => ({ outcome: 'unchanged' }));
  rename.current = async (title) => {
    const handle = editor.current;
    if (!handle) throw new Error('The draft isn’t open yet. Try again in a moment.');
    // Before the title changes: whether all of the draft shown is saved, and in which version.
    const saved = handle.saved();
    const now = offline ? heads : (await pageOperations.loadPage(ctx, page.pageId)).heads;
    const linked = offline
      ? null
      : (
          await queryClient.fetchQuery({ ...publicLinksQuery(ctx, page.spaceId), staleTime: 0 })
        ).some((link) => link.pageId === page.pageId);
    const own = saved === null || saved !== now.draftHead || waiting !== 'none';
    const why: DraftOnly | InEditor | null =
      draftOnly(now, linked) ?? (own ? 'own-changes' : editingToo ? 'others-editing' : null);
    // Over the latest title, as the editor holds it, whatever was typed meanwhile.
    if (handle.title() === title) return { outcome: 'unchanged' };
    handle.revise(() => ({ title }));
    // In a session, what goes out is the document as it is now, taken before anything is awaited.
    const pressed = why === null && !offline ? handle.pressLive() : null;
    if (why !== null) {
      await handle.flush();
      return offline ? { outcome: 'waiting', why } : { outcome: 'in-draft', why };
    }
    try {
      if (pressed) await publishLive(pressed);
      else {
        await handle.flush();
        const draftHead = handle.saved();
        if (offline) {
          if (!now.draftHead) throw new Error('There is no draft to publish');
          await pageWriter(ctx).publish({
            page,
            title,
            draftHead: RevisionId.parse(now.draftHead),
          });
          return { outcome: 'waiting', why: null };
        }
        if (draftHead === null) return { outcome: 'in-draft', why: 'changed-meanwhile' };
        await pageOperations.publishPage(ctx, page, {
          expected: {
            draftHead: RevisionId.parse(draftHead),
            publishedHead: now.publishedHead === null ? null : RevisionId.parse(now.publishedHead),
          },
          read: readWikilinks,
        });
        await contentChanged(queryClient, ctx, page);
      }
      return { outcome: 'published' };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale-head') {
        return { outcome: 'in-draft', why: 'changed-meanwhile' };
      }
      throw error;
    }
  };
  const { pageId } = page;
  useEffect(
    () => (editing ? renamingInEditor(pageId, (title) => rename.current(title)) : undefined),
    [editing, pageId],
  );
}
