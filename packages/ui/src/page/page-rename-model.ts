import {
  withoutChange,
  withoutLinkTable,
  withoutLiveState,
  type PageId,
  type PagePayload,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { PageHeads } from './view-model';

// Renaming a page from its menu (#816). A page's title is part of its
// version, so a rename saves a draft carrying the new title and, where that
// publishes nothing but the title, publishes it, so readers see it. A draft
// with changes nobody has published, a page never published, or one with a
// public link takes the title in the draft only: publishing then would
// publish someone's unfinished text, show a page nobody published, or
// update a public page without asking, as Publish asks first (ADR 0005).

/** The heads a rename goes by. */
export type RenameHeads = Pick<PageHeads, 'draftHead' | 'publishedHead' | 'draftChanges'>;

/** Why a rename goes into the draft only, or null where it publishes. */
export type DraftOnly = 'draft-changes' | 'unpublished' | 'public-link';

/**
 * Whether a rename of a page with `heads` publishes, or why it goes into
 * the draft only. `publicLink` is null while the page's links aren't known:
 * offline, the publish waiting checks them as it is sent, as any publish
 * waiting does (#331).
 */
export function draftOnly(heads: RenameHeads, publicLink: boolean | null): DraftOnly | null {
  if (heads.publishedHead === null) return 'unpublished';
  if (heads.draftChanges) return 'draft-changes';
  if (publicLink) return 'public-link';
  return null;
}

/**
 * Why a rename in the draft view's editor goes into the draft only, beyond
 * `DraftOnly`: the person's own changes, unsaved or waiting on this device,
 * or others in the page's live session, whose changes a publish would take.
 */
export type InEditor = 'own-changes' | 'others-editing';

/** What the rename dialog says will happen, before Save. */
export function renameNote(why: DraftOnly | InEditor | null): string {
  switch (why) {
    case 'own-changes':
      return 'Your draft has changes nobody has published yet, so the new title goes into the draft. Publish the draft to show it to readers.';
    case 'others-editing':
      return 'Others are editing this page with you, so the new title goes into the draft: publishing now would publish their changes too.';
    case null:
      return 'Renaming publishes the page, so its readers see the new title.';
    case 'draft-changes':
      return 'The draft has changes nobody has published yet, so the new title goes into the draft. Readers see it once someone publishes the draft.';
    case 'unpublished':
      return 'This page isn’t published, so the new title goes into its draft.';
    case 'public-link':
      return 'This page has a public link, so the new title goes into the draft. Publish it from the page, which updates the public page too.';
  }
}

/** The title as the dialog saves it: trimmed, and 1 to 200 characters. */
export function titleOf(typed: string): string | null {
  const title = typed.trim();
  return title.length > 0 && title.length <= 200 ? title : null;
}

/** What a rename needs of the page, so it can be tried without a server. */
export type RenameOperations = {
  /** The page's heads as they are now. */
  heads: () => Promise<RenameHeads>;
  /** The title of the draft `revisionId`, opened afresh. */
  openDraft: (revisionId: string) => Promise<string>;
  /** Save the draft `basedOn`, opened before, with `title` and nothing else changed; the revision written. */
  saveDraft: (basedOn: string, title: string) => Promise<string>;
  /** Publish the draft `expected.draftHead` if the page's heads are still `expected`. */
  publish: (expected: { draftHead: string; publishedHead: string | null }) => Promise<void>;
  /** Whether the page has a public link now, looked up afresh. */
  publicLink: () => Promise<boolean>;
};

/**
 * How a rename went: `published`, saved `in-draft` only (`why` says
 * why), or `unchanged`, the draft titled so already. On this device
 * (`waiting`), its publish waits with it, unless it is in the draft only.
 */
export type Renamed =
  | { outcome: 'published' | 'unchanged' }
  | {
      outcome: 'in-draft';
      /** `title-unpublished`: the draft had that title already, but not the publication. */
      why: DraftOnly | InEditor | 'changed-meanwhile' | 'title-unpublished';
    }
  | { outcome: 'waiting'; why: DraftOnly | InEditor | null };

/** How many times a rename starts again when someone saved the draft meanwhile. */
export const RENAME_TRIES = 3;

const stale = (error: unknown) => error instanceof ApiError && error.code === 'stale-head';

/**
 * Rename the page online: the heads loaded afresh, the draft head opened,
 * and the draft saved on top of it with `title`, its text and everything
 * else as they are. If someone saved meanwhile, it starts again from the
 * top, up to `RENAME_TRIES` times. The draft is published only where it
 * was the publication when loaded (`draftOnly`), and only if neither head
 * moved since (`expected`), so nothing but the title is ever published
 * with it; someone's save or publish meanwhile leaves it in the draft.
 */
export async function renamePage(operations: RenameOperations, title: string): Promise<Renamed> {
  for (let tries = 1; ; tries++) {
    const heads = await operations.heads();
    if (heads.draftHead === null) throw new Error('This page has no draft to rename.');
    // Titled so already, as a rename whose publish failed leaves it, isn't known to be published.
    if ((await operations.openDraft(heads.draftHead)) === title) {
      return heads.draftChanges
        ? { outcome: 'in-draft', why: 'title-unpublished' }
        : { outcome: 'unchanged' };
    }
    let saved: string;
    try {
      saved = await operations.saveDraft(heads.draftHead, title);
    } catch (error) {
      if (stale(error) && tries < RENAME_TRIES) continue;
      throw error;
    }
    const before = draftOnly(heads, false);
    if (before) return { outcome: 'in-draft', why: before };
    // A link made since the dialog opened: publishing would update its public page without asking.
    if (await operations.publicLink()) return { outcome: 'in-draft', why: 'public-link' };
    try {
      await operations.publish({ draftHead: saved, publishedHead: heads.publishedHead });
      return { outcome: 'published' };
    } catch (error) {
      if (stale(error)) return { outcome: 'in-draft', why: 'changed-meanwhile' };
      throw error;
    }
  }
}

/** What a rename that didn't do what the dialog said says instead, or null. */
export function renamedNote(renamed: Renamed, said: DraftOnly | InEditor | null): string | null {
  if (renamed.outcome === 'published') {
    return said === null
      ? null
      : 'Nothing else in the draft was waiting to be published by then, so the rename published the page.';
  }
  if (renamed.outcome !== 'in-draft' && renamed.outcome !== 'waiting') return null;
  const { why } = renamed;
  if (why === null || why === said) return null;
  switch (why) {
    case 'title-unpublished':
      return 'The draft has this title already, but it isn’t published. Publish the draft to show it to readers.';
    case 'own-changes':
      return 'Your draft has changes nobody has published yet, so the new title went into the draft only. Publish the draft to show it to readers.';
    case 'others-editing':
      return 'Others are editing this page with you, so the new title went into the draft only: publishing now would publish their changes too. Publish the draft once they’re done.';
    case 'changed-meanwhile':
    case 'draft-changes':
      return 'Someone changed the page meanwhile, so the new title went into the draft only. Publish the draft to show it to readers.';
    case 'public-link':
      return 'This page has a public link now, so the new title went into the draft only. Publish it from the page.';
    case 'unpublished':
      return 'This page isn’t published now, so the new title went into its draft.';
  }
}

/**
 * Whether `after` holds what `before` held but for its title: what the
 * person and the app keep beside the text (`wikistow.live`,
 * `wikistow.change`, the link table) aside, and files as a set. A rename
 * publishes only a draft that passes, so nothing else goes out with it.
 */
export function onlyTitleDiffers(before: PagePayload, after: PagePayload): boolean {
  const plain = (payload: PagePayload) => {
    const kept = withoutLinkTable(withoutLiveState(withoutChange(payload)));
    const attachments = [...kept.attachments].sort((a, b) => (a.id < b.id ? -1 : 1));
    return inKeyOrder({ ...kept, title: '', attachments });
  };
  return plain(before) === plain(after);
}

/**
 * `value` as JSON with every object's keys sorted: a payload keeps the order
 * its writer gave them, which a live session's document and a save outside
 * one give differently.
 */
function inKeyOrder(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/**
 * Renaming a page whose draft is open in the draft view of this tab: the
 * view renames it in its editor, as its title field would, so the editor
 * never meets the rename as someone else's save, and a live session takes
 * it as this person's change (the session's `title` text). `plan` says
 * beforehand why it would go into the draft only, as far as the editor
 * knows, for the dialog to say.
 */
export type EditorRename = {
  rename: (title: string) => Promise<Renamed>;
  plan: () => InEditor | null;
};

const inEditors = new Map<PageId, EditorRename>();

/** The draft view of `pageId` renames it in its editor, until the returned function is called. */
export function renamingInEditor(pageId: PageId, rename: EditorRename): () => void {
  inEditors.set(pageId, rename);
  return () => {
    if (inEditors.get(pageId) === rename) inEditors.delete(pageId);
  };
}

/** How the draft view open on `pageId` in this tab renames it, if one is. */
export const editorRename = (pageId: PageId): EditorRename | null => inEditors.get(pageId) ?? null;
