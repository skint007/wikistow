import { describe, expect, it } from 'vite-plus/test';
import { pageViewModel, showsDraftChanges, type PageHeads } from '../src/page/view-model';

const heads: PageHeads = {
  draftHead: 'd2',
  publishedHead: 'p1',
  publishedCount: 1,
  draftChanges: true,
};
const editor = { role: 'editor', canPublish: true } as const;
const pills = (h: PageHeads) => {
  const model = pageViewModel({ viewer: editor, heads: h, requested: {} });
  return model.found ? model.pills.map((pill) => pill.kind) : null;
};

describe('a draft a discard left as the publication (#945)', () => {
  it('shows no "Draft has changes" while the server says the publication was restored', () => {
    expect(pills(heads)).toEqual(['published', 'draft']);
    expect(pills({ ...heads, draftRestored: true })).toEqual(['published']);
    // An app that didn't ask isn't told, and shows the pill as before.
    expect(pills({ ...heads, draftRestored: undefined })).toEqual(['published', 'draft']);
  });

  it('counts it only for display: a draft without changes stays so', () => {
    expect(showsDraftChanges({ draftChanges: true, draftRestored: false })).toBe(true);
    expect(showsDraftChanges({ draftChanges: true, draftRestored: true })).toBe(false);
    expect(showsDraftChanges({ draftChanges: false, draftRestored: false })).toBe(false);
  });
});

describe('a version of an unpublished page (#1331)', () => {
  const unpublished: PageHeads = {
    draftHead: 'd2',
    publishedHead: null,
    publishedCount: 3,
    draftChanges: false,
  };
  const at = (requested: { view?: 'draft' | 'published'; rev?: string }, viewer = editor) =>
    pageViewModel({ viewer, heads: unpublished, requested });

  it('shows the version its address names, with the draft a pill away', () => {
    expect(at({ rev: 'p1' })).toMatchObject({
      found: true,
      view: 'published',
      revision: 'p1',
      older: true,
      pills: [
        { kind: 'draft', label: 'Draft', current: false },
        { kind: 'not-published', label: 'Unpublished' },
      ],
      actions: { edit: true, publish: false, done: false, detach: false },
    });
  });

  it('says it is unpublished offline too, where the count isn’t known', () => {
    const offline = { ...unpublished, publishedCount: 0 };
    expect(
      pageViewModel({ viewer: editor, heads: offline, requested: { rev: 'p1' } }),
    ).toMatchObject({ pills: [{ kind: 'draft' }, { label: 'Unpublished' }] });
  });

  it('shows the draft when it is asked for, or no version is', () => {
    for (const requested of [
      {},
      { view: 'published' as const },
      { view: 'draft' as const, rev: 'p1' },
    ])
      expect(at(requested)).toMatchObject({ view: 'draft', revision: 'd2' });
  });

  it('stays hidden from readers', () => {
    const reader = { role: 'reader', canPublish: false } as const;
    expect(at({ rev: 'p1' }, reader as never)).toEqual({ found: false });
  });
});
