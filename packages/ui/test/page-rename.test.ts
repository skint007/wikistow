import { newPayload, type PageId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import {
  draftOnly,
  editorRename,
  onlyTitleDiffers,
  renamedNote,
  renameNote,
  renamePage,
  RENAME_TRIES,
  renamingInEditor,
  titledSo,
  titleOf,
  type RenameHeads,
  type RenameOperations,
} from '../src/page/page-rename-model.ts';

const stale = () => new ApiError(409, 'stale-head', 'The draft moved on');

/**
 * A page on a fake server: its heads and drafts by revision, and what each
 * operation was asked. `before` runs ahead of each operation, as someone
 * else's change meanwhile.
 */
function fakePage(
  start: { title: string; heads: RenameHeads; linked?: boolean },
  before: Partial<Record<keyof RenameOperations, () => void>> = {},
) {
  let next = 1;
  const drafts = new Map<string, string>([[start.heads.draftHead ?? '', start.title]]);
  const page = {
    heads: { ...start.heads },
    linked: start.linked ?? false,
    saved: [] as { basedOn: string; title: string }[],
    published: [] as { draftHead: string; publishedHead: string | null }[],
    drafts,
    /** Someone saves the draft with `title`. */
    save(title: string) {
      const revision = `d${next++}`;
      drafts.set(revision, title);
      page.heads = { ...page.heads, draftHead: revision, draftChanges: true, draftRestored: false };
    },
  };
  const operations: RenameOperations = {
    heads: async () => {
      before.heads?.();
      return { ...page.heads };
    },
    openDraft: async (revision) => {
      before.openDraft?.();
      const title = drafts.get(revision);
      if (title === undefined) throw new Error('No such draft');
      return title;
    },
    saveDraft: async (basedOn, title) => {
      before.saveDraft?.();
      if (basedOn !== page.heads.draftHead) throw stale();
      page.saved.push({ basedOn, title });
      const revision = `d${next++}`;
      drafts.set(revision, title);
      page.heads = { ...page.heads, draftHead: revision, draftChanges: true, draftRestored: false };
      return revision;
    },
    publish: async (expected) => {
      before.publish?.();
      if (
        expected.draftHead !== page.heads.draftHead ||
        expected.publishedHead !== page.heads.publishedHead
      ) {
        throw stale();
      }
      page.published.push(expected);
      page.heads = { ...page.heads, publishedHead: `p${next++}`, draftChanges: false };
    },
    publicLink: async () => {
      before.publicLink?.();
      return page.linked;
    },
  };
  return { page, operations };
}

const PUBLISHED: RenameHeads = { draftHead: 'd0', publishedHead: 'p0', draftChanges: false };
// As **Discard changes** leaves a page: the server still counts its draft as changed (#945).
const DISCARDED: RenameHeads = { ...PUBLISHED, draftChanges: true, draftRestored: true };

describe('whether a rename publishes', () => {
  it('publishes only a page whose draft is its publication, with no public link', () => {
    expect(draftOnly(PUBLISHED, false)).toBeNull();
    // Offline, links not known are checked as its publish is sent.
    expect(draftOnly(PUBLISHED, null)).toBeNull();
    expect(draftOnly(PUBLISHED, true)).toBe('public-link');
    expect(draftOnly({ ...PUBLISHED, draftChanges: true }, false)).toBe('draft-changes');
    expect(draftOnly({ ...PUBLISHED, publishedHead: null, draftChanges: true }, false)).toBe(
      'unpublished',
    );
  });

  it('says a discarded draft was restored, and still leaves the title in the draft (#983)', () => {
    expect(draftOnly(DISCARDED, false)).toBe('draft-restored');
    expect(draftOnly({ ...DISCARDED, publishedHead: null }, false)).toBe('unpublished');
    // The server's word alone decides nothing: a draft with no changes publishes.
    expect(draftOnly({ ...PUBLISHED, draftRestored: true }, false)).toBeNull();
    const note = renameNote(draftOnly(DISCARDED, false));
    expect(note).toMatch(/restored/);
    expect(note).toMatch(/can’t confirm it matches what readers see/);
    expect(note).not.toMatch(/changes nobody has published/);
  });

  it('takes a title of 1 to 200 characters, trimmed', () => {
    expect(titleOf('  Recipes  ')).toBe('Recipes');
    expect(titleOf('   ')).toBeNull();
    expect(titleOf('x'.repeat(200))).toBe('x'.repeat(200));
    expect(titleOf('x'.repeat(201))).toBeNull();
  });
});

describe('renaming a page online', () => {
  it('saves the new title on the draft head and publishes that draft', async () => {
    const { page, operations } = fakePage({ title: 'Soup', heads: PUBLISHED });
    expect(await renamePage(operations, 'Stews')).toEqual({ outcome: 'published' });
    expect(page.saved).toEqual([{ basedOn: 'd0', title: 'Stews' }]);
    expect(page.published).toEqual([{ draftHead: 'd1', publishedHead: 'p0' }]);
  });

  it('never publishes a draft with unpublished changes: the title goes into it alone', async () => {
    const { page, operations } = fakePage({
      title: 'Soup',
      heads: { ...PUBLISHED, draftChanges: true },
    });
    expect(await renamePage(operations, 'Stews')).toEqual({
      outcome: 'in-draft',
      why: 'draft-changes',
    });
    expect(page.saved).toHaveLength(1);
    expect(page.published).toEqual([]);
  });

  it('never publishes a restored draft, and says why as the dialog did (#983)', async () => {
    const { page, operations } = fakePage({ title: 'Soup', heads: DISCARDED });
    const renamed = await renamePage(operations, 'Stews');
    expect(renamed).toEqual({ outcome: 'in-draft', why: 'draft-restored' });
    expect(page.saved).toHaveLength(1);
    expect(page.published).toEqual([]);
    expect(renamedNote(renamed, draftOnly(DISCARDED, false))).toBeNull();
  });

  it('never publishes a page nobody published', async () => {
    const { page, operations } = fakePage({
      title: 'Soup',
      heads: { draftHead: 'd0', publishedHead: null, draftChanges: true },
    });
    expect(await renamePage(operations, 'Stews')).toEqual({
      outcome: 'in-draft',
      why: 'unpublished',
    });
    expect(page.published).toEqual([]);
  });

  it('leaves it in the draft where a public link was made meanwhile', async () => {
    const { page, operations } = fakePage({ title: 'Soup', heads: PUBLISHED, linked: true });
    expect(await renamePage(operations, 'Stews')).toEqual({
      outcome: 'in-draft',
      why: 'public-link',
    });
    expect(page.published).toEqual([]);
  });

  it('starts again on the new head when someone saved meanwhile, then leaves it in the draft', async () => {
    let once = true;
    const { page, operations } = fakePage(
      { title: 'Soup', heads: PUBLISHED },
      {
        saveDraft: () => {
          if (!once) return;
          once = false;
          page.save('Soup');
        },
      },
    );
    // Their save is a change nobody published: it isn't published with the title.
    expect(await renamePage(operations, 'Stews')).toEqual({
      outcome: 'in-draft',
      why: 'draft-changes',
    });
    expect(page.saved).toEqual([{ basedOn: 'd1', title: 'Stews' }]);
    expect(page.published).toEqual([]);
  });

  it('leaves it in the draft when someone saves between its save and its publish', async () => {
    const { page, operations } = fakePage(
      { title: 'Soup', heads: PUBLISHED },
      { publish: () => page.save('Soup, with their edit') },
    );
    expect(await renamePage(operations, 'Stews')).toEqual({
      outcome: 'in-draft',
      why: 'changed-meanwhile',
    });
    expect(page.published).toEqual([]);
  });

  it('gives up after a few tries while someone keeps saving', async () => {
    const { page, operations } = fakePage(
      { title: 'Soup', heads: PUBLISHED },
      { saveDraft: () => page.save('Soup') },
    );
    await expect(renamePage(operations, 'Stews')).rejects.toMatchObject({ code: 'stale-head' });
    expect(page.saved).toEqual([]);
    expect(page.drafts.size).toBe(1 + RENAME_TRIES);
  });

  it('sends nothing when the draft has that title already', async () => {
    const { page, operations } = fakePage({ title: 'Stews', heads: PUBLISHED });
    expect(await renamePage(operations, 'Stews')).toEqual({ outcome: 'unchanged' });
    expect(page.saved).toEqual([]);
  });

  it('says the title isn’t published where a draft has it but the publication may not', async () => {
    // As a rename whose publish got no answer leaves the page: its save landed.
    const { page, operations } = fakePage({
      title: 'Stews',
      heads: { ...PUBLISHED, draftChanges: true },
    });
    const renamed = await renamePage(operations, 'Stews');
    expect(renamed).toEqual({ outcome: 'in-draft', why: 'title-unpublished' });
    expect(page.saved).toEqual([]);
    expect(renamedNote(renamed, null)).toMatch(/isn’t published/);
  });

  it('sends nothing, and says nothing, for the title a discard left in the draft (#983)', async () => {
    const { page, operations } = fakePage({ title: 'Stews', heads: DISCARDED });
    expect(await renamePage(operations, 'Stews')).toEqual({ outcome: 'unchanged' });
    expect(page.saved).toEqual([]);
    // In the draft view, a title typed since the discard, not saved yet, isn't the publication's.
    expect(titledSo(DISCARDED, true)).toEqual({ outcome: 'in-draft', why: 'title-unpublished' });
    expect(titledSo(PUBLISHED, true)).toEqual({ outcome: 'unchanged' });
  });

  it('says so where it did otherwise than the dialog said', () => {
    // A discard, or a save after one, meanwhile.
    expect(renamedNote({ outcome: 'in-draft', why: 'draft-restored' }, null)).toMatch(
      /changed the page meanwhile/,
    );
    // The draft had changes as the dialog said, whichever way it put them.
    expect(renamedNote({ outcome: 'in-draft', why: 'draft-changes' }, 'draft-restored')).toBeNull();
    expect(renamedNote({ outcome: 'in-draft', why: 'draft-restored' }, 'draft-changes')).toBeNull();
    expect(renamedNote({ outcome: 'published' }, null)).toBeNull();
    expect(renamedNote({ outcome: 'published' }, 'draft-changes')).toMatch(/published the page/);
    expect(renamedNote({ outcome: 'in-draft', why: 'draft-changes' }, 'draft-changes')).toBeNull();
    expect(renamedNote({ outcome: 'in-draft', why: 'changed-meanwhile' }, null)).toMatch(
      /changed the page meanwhile/,
    );
    expect(renamedNote({ outcome: 'in-draft', why: 'public-link' }, null)).toMatch(/public link/);
    expect(renamedNote({ outcome: 'waiting', why: null }, null)).toBeNull();
    expect(renamedNote({ outcome: 'waiting', why: 'own-changes' }, null)).toMatch(
      /Your draft has changes/,
    );
    expect(renamedNote({ outcome: 'in-draft', why: 'others-editing' }, null)).toMatch(
      /Others are editing/,
    );
  });
});

describe('what a rename may publish', () => {
  const draft = newPayload({ title: 'Soup', markdown: 'Leeks and potatoes.' });
  it('passes a draft that differs only by its title, or what is kept beside the text', () => {
    expect(onlyTitleDiffers(draft, { ...draft, title: 'Stews' })).toBe(true);
    const live = { ...draft, extensions: { 'wikistow.live': { revision: 'r1' } } };
    expect(onlyTitleDiffers(draft, { ...live, title: 'Stews' })).toBe(true);
  });

  it('passes one whose writer gave its keys in another order, as a live session’s document does', () => {
    const { format, title, markdown, attachments, extensions } = draft;
    const reordered = { format, title: 'Stews', markdown, attachments, extensions };
    expect(Object.keys(reordered)).not.toEqual(Object.keys(draft));
    expect(onlyTitleDiffers(draft, reordered)).toBe(true);
  });

  it('refuses one with other text, or another file', () => {
    expect(onlyTitleDiffers(draft, { ...draft, title: 'Stews', markdown: 'Leeks.' })).toBe(false);
    const file = { id: 'a1', name: 'leek.png' } as unknown as (typeof draft.attachments)[number];
    expect(onlyTitleDiffers(draft, { ...draft, title: 'Stews', attachments: [file] })).toBe(false);
    expect(onlyTitleDiffers(draft, { ...draft, extensions: { 'example.plugin': { v: 1 } } })).toBe(
      false,
    );
  });
});

describe('a draft view renaming in its editor', () => {
  it('takes renames of its page until it goes, and never another view’s', async () => {
    const pageId = 'page-1' as PageId;
    const first = { rename: async () => ({ outcome: 'published' as const }), plan: () => null };
    const second = { rename: async () => ({ outcome: 'unchanged' as const }), plan: () => null };
    const stopFirst = renamingInEditor(pageId, first);
    expect(editorRename(pageId)).toBe(first);
    const stopSecond = renamingInEditor(pageId, second);
    // The first going, after the second came, leaves the second.
    stopFirst();
    expect(editorRename(pageId)).toBe(second);
    stopSecond();
    expect(editorRename(pageId)).toBeNull();
  });
});
