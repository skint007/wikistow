import type { SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { basisRefused, newerBasis, stateGone, stateOn, type PageBasis } from '../src/page-state.ts';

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

describe('a refusal the page’s loads found', () => {
  it('stops the screen whose load met it, once found since it opened', () => {
    expect(basisRefused(basis({ refused: true, refusedBy: 'a1', asked: 5 }), 3, 'a1')).toBe(true);
    // Found before this screen opened the page: an earlier visit's.
    expect(basisRefused(basis({ refused: true, refusedBy: 'a1', asked: 5 }), 7, 'a1')).toBe(false);
    expect(basisRefused(basis({ asked: 5 }), 3, 'a1')).toBe(false);
    expect(basisRefused(undefined, 3, 'a1')).toBe(false);
  });

  it('leaves every other screen of the page, as after another visit’s draft was refused', () => {
    // A, then B, then A again, whose draft was refused: the first A asks as before.
    expect(basisRefused(basis({ refused: true, refusedBy: 'a2', asked: 5 }), 3, 'a1')).toBe(false);
  });
});
