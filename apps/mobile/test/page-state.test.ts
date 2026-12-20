import type { SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { heldRefusal, newerBasis, stateGone, stateOn, type PageBasis } from '../src/page-state.ts';

const heads = {
  draftHead: 'd2',
  publishedHead: 'p1',
  publishedCount: 1,
  draftChanges: true,
};
const basis = (over: Partial<PageBasis> = {}): PageBasis => ({
  asked: 5,
  spaceId: 'space-1' as SpaceId,
  editable: true,
  waiting: false,
  info: { heads } as PageBasis['info'],
  served: true,
  viewer: { role: 'editor', canPublish: true },
  heads,
  lastPublished: null,
  ...over,
});

describe('the page’s state on the view asked for', () => {
  it('turns with the switch, whatever version a load last opened', () => {
    const found = basis();
    expect(stateOn(found, undefined)).toMatchObject({
      state: { audience: 'published', editable: true },
      revision: 'p1',
    });
    expect(stateOn(found, 'draft')).toMatchObject({
      state: { audience: 'draft' },
      revision: 'd2',
    });
    expect(stateOn(found, 'published')?.state.audience).toBe('published');
  });

  it('keeps no load’s time, nor a refusal noted on it, in the state', () => {
    expect(stateOn(basis(), 'draft')?.state).not.toHaveProperty('asked');
    expect(stateOn(basis({ refused: true }), 'draft')?.state).not.toHaveProperty('refused');
  });

  it('gives a reader the publication, the draft asked for or not', () => {
    const reader = basis({
      viewer: { role: 'reader', canPublish: false },
      heads: { ...heads, draftHead: null },
      editable: false,
    });
    expect(stateOn(reader, 'draft')).toMatchObject({
      state: { audience: 'published' },
      revision: 'p1',
    });
  });

  it('has none for a reader of a page not published', () => {
    const reader = basis({
      viewer: { role: 'reader', canPublish: false },
      heads: { ...heads, draftHead: null, publishedHead: null },
    });
    expect(stateOn(reader, undefined)).toBeNull();
  });

  it('says a copy of another page can be detached', () => {
    const copy = basis({ heads: { ...heads, draftHead: null, draftChanges: false } });
    expect(stateOn(copy, undefined)?.state.detach).toBe(true);
    expect(stateOn(basis(), undefined)?.state.detach).toBe(false);
  });
});

describe('which load’s findings stand', () => {
  it('a refusal its own load noted, over what that load found', () => {
    const found = basis({ asked: 7 });
    expect(newerBasis(found, { ...found, refused: true }).refused).toBe(true);
    // Not over a newer load's.
    expect(newerBasis(basis({ asked: 9 }), { ...found, refused: true }).refused).toBeUndefined();
  });

  it('the one asked for last, whichever answered last', () => {
    const older = basis({ asked: 3 });
    const newer = basis({ asked: 7 });
    expect(newerBasis(undefined, older)).toBe(older);
    expect(newerBasis(older, newer)).toBe(newer);
    expect(newerBasis(newer, older)).toBe(newer);
  });
});

describe('what the server took away since', () => {
  const editorDraft = {
    audience: 'draft' as const,
    viewer: { role: 'editor' as const, canPublish: true },
  };
  const editorPublished = { ...editorDraft, audience: 'published' as const };
  const reader = {
    audience: 'published' as const,
    viewer: { role: 'reader' as const, canPublish: false },
  };

  it('hides the whole page after a refusal', () => {
    expect(stateGone({ at: 6, refused: true }, reader, 5)).toBe(true);
    expect(stateGone({ at: 6, refused: true }, null, 5)).toBe(true);
  });

  it('hides an editor’s state, on either version, after a move to reader', () => {
    expect(stateGone({ at: 6, refused: false }, editorDraft, 5)).toBe(true);
    expect(stateGone({ at: 6, refused: false }, editorPublished, 5)).toBe(true);
    expect(stateGone({ at: 6, refused: false }, reader, 5)).toBe(false);
  });

  it('leaves what was asked for after it', () => {
    expect(stateGone({ at: 5, refused: true }, editorDraft, 5)).toBe(false);
    expect(stateGone(undefined, editorDraft, 5)).toBe(false);
    expect(stateGone({ at: 6, refused: true }, editorDraft, undefined)).toBe(false);
  });
});

describe('the refusal a screen holds to', () => {
  const refused = { key: 'a:', refused: true, errorAt: 10, dataAt: 5 };

  it('holds one its query met, through a retry that clears the error or merely fails', () => {
    const held = heldRefusal(null, refused);
    expect(held).toEqual({ key: 'a:', at: 10 });
    // Retrying with nothing cached: the error cleared while it runs.
    expect(heldRefusal(held, { ...refused, refused: false, errorAt: 0, dataAt: 0 })).toBe(held);
    // Then a 429: the version cached from before shows again, but the refusal stands.
    expect(heldRefusal(held, { ...refused, refused: false, errorAt: 12, dataAt: 5 })).toBe(held);
  });

  it('lets go once its query loads the page again, or the screen turns to another', () => {
    const held = heldRefusal(null, refused);
    expect(heldRefusal(held, { ...refused, refused: false, dataAt: 11 })).toBeNull();
    expect(heldRefusal(held, { ...refused, key: 'a:draft', refused: false })).toBeNull();
  });

  it('holds nothing its query didn’t meet, as another screen’s refusal on the shared basis', () => {
    expect(heldRefusal(null, { ...refused, refused: false })).toBeNull();
  });
});
