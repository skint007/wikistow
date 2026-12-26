// Renaming a page from its menu (#816), for every app: the web's menu and
// the phone's (#1241). A page's title is part of its version, so a rename
// saves a draft carrying the new title and, where that publishes nothing
// but the title, publishes it, so readers see it. A draft with changes
// nobody has published, a page never published, or one with a public link
// takes the title in the draft only: publishing then would publish
// someone's unfinished text, show a page nobody published, or update a
// public page without asking, as Publish asks first (ADR 0005). A draft a
// discard left as the publication (`draftRestored`) still counts as
// changed: the server's word on it is for display only, so the rename only
// says why differently (#983). What a rename says is each app's own.
import { ApiError, outcomeUnknown } from './api/client.ts';
import { withoutChange, withoutLiveState } from './change.ts';
import { withoutLinkTable, type ReadWikilinks } from './link-table.ts';
import {
  openRevisionOf,
  loadPage,
  publishPage,
  saveDraft,
  type PageRef,
} from './operations/pages.ts';
import { revisePayload, type PagePayload } from './payload.ts';
import { showsDraftChanges, type PageHeads } from './page-view.ts';
import type { ClientContext } from './operations/session.ts';
import { RevisionId } from './ids.ts';
import type { Region } from './regions.ts';

/** The heads a rename goes by. */
export type RenameHeads = Pick<
  PageHeads,
  'draftHead' | 'publishedHead' | 'draftChanges' | 'draftRestored'
>;

/**
 * Why a rename goes into the draft only, or null where it publishes.
 * `draft-restored` is `draft-changes` where a discard left the draft as
 * the publication, which an app can't confirm.
 */
export type DraftOnly = 'draft-changes' | 'draft-restored' | 'unpublished' | 'public-link';

/**
 * Whether a rename of a page with `heads` publishes, or why it goes into
 * the draft only. `publicLink` is null while the page's links aren't known:
 * offline, the publish waiting checks them as it is sent, as any publish
 * waiting does (#331).
 */
export function draftOnly(heads: RenameHeads, publicLink: boolean | null): DraftOnly | null {
  if (heads.publishedHead === null) return 'unpublished';
  if (heads.draftChanges) return heads.draftRestored ? 'draft-restored' : 'draft-changes';
  if (publicLink) return 'public-link';
  return null;
}

/**
 * Why a rename in the draft view's editor goes into the draft only, beyond
 * `DraftOnly`: the person's own changes, unsaved or waiting on this device,
 * or others in the page's live session, whose changes a publish would take.
 */
export type InEditor = 'own-changes' | 'others-editing';

/** The title as a rename saves it: trimmed, and 1 to 200 characters. */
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

/** The page has no draft, as a copy of another page has none here (section 13): nothing to rename. */
export class NoDraftToRename extends Error {
  constructor() {
    super('This page has no draft to rename');
    this.name = 'NoDraftToRename';
  }
}

/** A change of the page waits on this device: it goes first, and the rename waits for it. */
export class RenameSendsFirst extends Error {
  constructor() {
    super('A change of this page waits on this device');
    this.name = 'RenameSendsFirst';
  }
}

/** This device keeps no changes, so renaming offline can't wait here. */
export class RenameNeedsQueue extends Error {
  constructor() {
    super('This device keeps no changes');
    this.name = 'RenameNeedsQueue';
  }
}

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
    if (heads.draftHead === null) throw new NoDraftToRename();
    if ((await operations.openDraft(heads.draftHead)) === title) return titledSo(heads);
    let saved: string;
    try {
      saved = await operations.saveDraft(heads.draftHead, title);
    } catch (error) {
      if (stale(error) && tries < RENAME_TRIES) continue;
      throw error;
    }
    const before = draftOnly(heads, false);
    if (before) return { outcome: 'in-draft', why: before };
    // A link made since the rename was asked for: publishing would update its public page without asking.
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

/**
 * A rename to the title the draft has already: unchanged, unless the draft
 * has changes, as a rename whose publish failed leaves it, when the title
 * isn't known to be published. A discard restores the publication's title
 * with the rest, so a draft it left needs nothing, unless an editor holds
 * changes since (`typedSince`: unsaved, waiting, or others'), which may be
 * that title.
 */
export const titledSo = (heads: RenameHeads, typedSince = false): Renamed =>
  (typedSince ? heads.draftChanges : showsDraftChanges(heads))
    ? { outcome: 'in-draft', why: 'title-unpublished' }
    : { outcome: 'unchanged' };

/**
 * What to tell the person once a rename is done, beyond what was said
 * before Save (`said`), as a key of the app's own words: null for nothing,
 * else why it published, or went into the draft only, after all.
 */
export function renamedReason(
  renamed: Renamed,
  said: DraftOnly | InEditor | null,
):
  | 'published'
  | 'changed-meanwhile'
  | 'title-unpublished'
  | 'public-link'
  | 'unpublished'
  | InEditor
  | null {
  if (renamed.outcome === 'published') return said === null ? null : 'published';
  if (renamed.outcome !== 'in-draft' && renamed.outcome !== 'waiting') return null;
  const { why } = renamed;
  if (why === null || why === said) return null;
  // Either way the draft had changes as far as the server counts them: what was said
  // held, though a discard or a save meanwhile, or heads kept without the flag, changed why.
  const changed = (reason: typeof why | null) =>
    reason === 'draft-changes' || reason === 'draft-restored';
  if (changed(why) && changed(said)) return null;
  return changed(why) ? 'changed-meanwhile' : why;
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
 * The server's side of `renamePage` for `page`; `wrote` is told once the
 * save landed, or its request failed in a way that leaves unknown whether
 * it did: not of a failure before that request went, as while it reads
 * where to write, nor of a refusal, after which nothing of the rename is
 * on the server (#1350). `publicLink` looks the page's links up afresh, and
 * `read` reads the draft's wikilinks as the app's saves do.
 */
export function renameOperations(
  ctx: ClientContext,
  page: PageRef,
  {
    wrote,
    publicLink,
    read,
  }: { wrote: () => void; publicLink: () => Promise<boolean>; read?: ReadWikilinks },
): RenameOperations {
  const opened = new Map<string, { payload: PagePayload; region: Region }>();
  return {
    heads: async () => (await loadPage(ctx, page.pageId, { restored: true })).heads,
    openDraft: async (revisionId) => {
      const draft = await openRevisionOf(ctx, page, 'draft', RevisionId.parse(revisionId), {
        fresh: true,
      });
      const payload = revisePayload(draft.opened, {});
      opened.set(revisionId, { payload, region: draft.region });
      return payload.title;
    },
    saveDraft: async (basedOn, title) => {
      const draft = opened.get(basedOn);
      if (!draft) throw new Error('That draft wasn’t opened here');
      // Its publish would be refused, with the draft saved already.
      await ctx.heldChanges?.refuse([page.pageId]);
      const written = await saveDraft(ctx, {
        page,
        basedOn: RevisionId.parse(basedOn),
        basedOnRegion: draft.region,
        payload: { ...draft.payload, title },
        ...(read && { read }),
        renames: false,
        requestFailed: (error) => {
          if (outcomeUnknown(error)) wrote();
        },
      });
      wrote();
      return written.revisionId;
    },
    publish: async ({ draftHead, publishedHead }) => {
      await publishPage(ctx, page, {
        expected: {
          draftHead: RevisionId.parse(draftHead),
          publishedHead: publishedHead === null ? null : RevisionId.parse(publishedHead),
        },
        ...(read && { read }),
      });
    },
    publicLink,
  };
}

/**
 * Rename `page` on this device, offline (ADR 0009, decision 7): the draft
 * this device keeps, its title changed, saved as the page's change waiting
 * here, with its publish queued at once where the rename publishes
 * (`OfflineQueue.saveTicked`), only over the publication it was renamed
 * on. Sent with the rest once back online, someone's edit meanwhile comes
 * back as the usual conflict. Only while nothing else of the page waits
 * here (`RenameSendsFirst`).
 */
export async function renameOnDevice(
  ctx: ClientContext,
  page: PageRef,
  title: string,
  { heads, linked }: { heads: RenameHeads; linked: boolean | null },
): Promise<Renamed> {
  const queue = ctx.keptContent?.queue;
  if (!queue) throw new RenameNeedsQueue();
  if ((await queue.waiting(page.pageId)).length > 0) throw new RenameSendsFirst();
  if (!heads.draftHead) throw new NoDraftToRename();
  const head = RevisionId.parse(heads.draftHead);
  const draft = await openRevisionOf(ctx, page, 'draft', head);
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
  return { outcome: 'waiting', why };
}
