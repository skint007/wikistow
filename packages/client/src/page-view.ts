// What a page shows and offers, from who is looking and the page's heads:
// which version, its pills, and its actions. Pure, and worded by each app:
// a pill names the words it wants (`PillWords`), which the web's `page`
// catalog's `pills.*` and the phone's `pageView.*` give in the language shown.

export type PageHeads = {
  draftHead: string | null;
  publishedHead: string | null;
  publishedCount: number;
  draftChanges: boolean;
  /**
   * The draft is the publication restored and left so, as **Discard
   * changes** leaves it (#945), on the server's word: it hides the "Draft
   * has changes" pill and Discard, and decides nothing else.
   */
  draftRestored?: boolean | undefined;
};

/** Whether the page shows its draft as changed: `draftChanges`, unless a discard left it as the publication. */
export const showsDraftChanges = (heads: Pick<PageHeads, 'draftChanges' | 'draftRestored'>) =>
  heads.draftChanges && !heads.draftRestored;

export type Viewer = { role: 'reader' | 'editor' | 'owner'; canPublish: boolean };

export type View = 'published' | 'draft';

/** The words a pill is said in, by their keys: `publishedV` takes the number `n`. */
export type PillWord =
  | 'published'
  | 'publishedV'
  | 'draft'
  | 'draftChanges'
  | 'unpublished'
  | 'notYet'
  | 'unpublishedHint'
  | 'notYetHint'
  | 'unpublishedCopyHint';

/** A pill as worded by the app (`label`, and `hint` for those not published). */
export type PillOf<Text> =
  | { kind: 'published'; label: Text; current: boolean }
  | { kind: 'draft'; label: Text; current: boolean }
  | { kind: 'not-published'; label: Text; hint: Text };

export type PageViewOf<Text> =
  | { found: false }
  | {
      found: true;
      view: View;
      /** The revision to show. */
      revision: string;
      /** Showing an older publication from history rather than the latest. */
      older: boolean;
      pills: PillOf<Text>[];
      /**
       * `detach`: the page is published from another page, so it has no
       * draft until someone who can publish here detaches it (section 13).
       */
      actions: { edit: boolean; publish: boolean; done: boolean; detach: boolean };
    };

/**
 * Whether the page is a copy of another page unpublished where it is: it
 * has no draft and no publication, so an editor sees its last publication,
 * the newest in its history, which the caller loads for this.
 */
export const isUnpublishedCopy = (viewer: Viewer, heads: PageHeads) =>
  viewer.role !== 'reader' &&
  heads.draftHead === null &&
  heads.publishedHead === null &&
  heads.publishedCount > 0;

/**
 * What the page shows: the draft when it is asked for (`requested.view`),
 * or for an editor of a page not published, unless a version of it is
 * (`requested.rev`), which they see with the draft a pill away (#1331); an
 * unpublished copy's last publication for its editors; else the
 * publication, or nothing for a reader of a page not published. Its pills are worded by `say`.
 */
export function pageView<Text>({
  viewer,
  heads,
  requested,
  lastPublished = null,
  say,
}: {
  viewer: Viewer;
  heads: PageHeads;
  /** As the address asks: `?view=` and `?rev=` (a published version from history). */
  requested: { view?: View | undefined; rev?: string | undefined };
  /** For an unpublished copy (`isUnpublishedCopy`), the newest version in its history. */
  lastPublished?: string | null;
  say: (word: PillWord, n: number) => Text;
}): PageViewOf<Text> {
  const editor = viewer.role !== 'reader';
  const published = heads.publishedHead;
  const n = heads.publishedCount;
  const publishedPill = (current: boolean): PillOf<Text> => ({
    kind: 'published',
    // Offline the count isn't known (0), and isn't shown.
    label: n > 0 ? say('publishedV', n) : say('published', n),
    current,
  });

  // Readers see publications only; a page never published, or unpublished,
  // doesn't exist for them.
  const wantsDraft =
    editor &&
    heads.draftHead !== null &&
    (requested.view === 'draft' || (!published && requested.rev === undefined));
  // An editor's pill for a page readers don't see: unpublished, though it
  // was published before, or never published.
  const notPublished: PillOf<Text> = {
    kind: 'not-published',
    ...(n > 0
      ? { label: say('unpublished', n), hint: say('unpublishedHint', n) }
      : { label: say('notYet', n), hint: say('notYetHint', n) }),
  };
  if (wantsDraft && heads.draftHead) {
    return {
      found: true,
      view: 'draft',
      revision: heads.draftHead,
      older: false,
      pills: [
        { kind: 'draft', label: say('draft', n), current: true },
        published ? publishedPill(false) : notPublished,
      ],
      actions: { edit: false, publish: viewer.canPublish, done: published !== null, detach: false },
    };
  }
  // A copy unpublished here: readers don't see it, and it has no draft to
  // edit until someone who can publish here detaches it (section 13).
  if (isUnpublishedCopy(viewer, heads) && lastPublished !== null) {
    const revision = requested.rev ?? lastPublished;
    return {
      found: true,
      view: 'published',
      revision,
      older: revision !== lastPublished,
      pills: [
        {
          kind: 'not-published',
          label: say('unpublished', n),
          hint: say('unpublishedCopyHint', n),
        },
      ],
      actions: { edit: false, publish: false, done: false, detach: viewer.canPublish },
    };
  }
  // One of its versions from before it was unpublished, as History's View opens it.
  if (!published && editor && heads.draftHead !== null && requested.rev !== undefined) {
    return {
      found: true,
      view: 'published',
      revision: requested.rev,
      older: true,
      pills: [
        { kind: 'draft', label: say('draft', n), current: false },
        // It was published, whatever the count says, which isn't known offline.
        { kind: 'not-published', label: say('unpublished', n), hint: say('unpublishedHint', n) },
      ],
      actions: { edit: true, publish: false, done: false, detach: false },
    };
  }
  if (!published) return { found: false };

  const revision = requested.rev ?? published;
  const pills: PillOf<Text>[] = [publishedPill(true)];
  if (editor && showsDraftChanges(heads)) {
    pills.push({ kind: 'draft', label: say('draftChanges', n), current: false });
  }
  return {
    found: true,
    view: 'published',
    revision,
    older: revision !== published,
    pills,
    actions: {
      // A copy of another page has no draft to edit until it is detached.
      edit: editor && heads.draftHead !== null,
      publish: false,
      done: false,
      detach: editor && heads.draftHead === null && viewer.canPublish,
    },
  };
}
