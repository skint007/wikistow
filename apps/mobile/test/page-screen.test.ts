// The page screen's look (#1502): where the page is, as its header says
// it; its state, as the pill under its title says it; the switch, as its
// "…" menu offers it; and those pills as the reader draws them.
import { describe, expect, it } from 'vite-plus/test';
import { placePath, type PlaceTree } from '../src/page-place.ts';
import { noteLink, NOTE_SCHEME, ownLink, stateScript } from '../src/reader.ts';
import { otherViews, statePills, type StateOf } from '../src/state-pills.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const UNNAMED = { space: 'Space', folder: 'Unreadable folder', page: 'Untitled' };

// A space's or folder's name as the client library opens it.
const named = (name: string) => ({
  head: 'm1',
  opened: {
    kind: 'current',
    metadata: { format: { major: 1, minor: 0 }, name, extensions: {} },
  },
  region: { kind: 'owner' },
});
const tree = (shape: object) => shape as unknown as PlaceTree;

describe('the page’s place', () => {
  const kitchen = tree({
    space: { id: 's1', metadata: named('Kitchen') },
    folders: [
      { id: 'f-recipes', parentId: null, metadata: named('Recipes') },
      { id: 'f-bread', parentId: 'f-recipes', metadata: named('Bread') },
      { id: 'f-locked', parentId: null, metadata: null },
    ],
    pages: [
      { id: 'p-garlic', parentId: 'f-recipes' },
      { id: 'p-banana', parentId: 'f-bread' },
      { id: 'p-pantry', parentId: null },
      { id: 'p-odd', parentId: 'f-locked' },
      { id: 'p-away', parentId: 'f-gone' },
    ],
  });

  it('says the space, then each folder down to the page’s', () => {
    expect(placePath(kitchen, 'p-garlic', UNNAMED)).toEqual(['Kitchen', 'Recipes']);
    expect(placePath(kitchen, 'p-banana', UNNAMED)).toEqual(['Kitchen', 'Recipes', 'Bread']);
    expect(placePath(kitchen, 'p-pantry', UNNAMED)).toEqual(['Kitchen']);
  });

  it('names a folder that didn’t open as the tree does', () => {
    expect(placePath(kitchen, 'p-odd', UNNAMED)).toEqual(['Kitchen', 'Unreadable folder']);
  });

  it('starts where this person can see, as within a share', () => {
    // A folder the tree doesn't list: the space above it isn't said either.
    expect(placePath(kitchen, 'p-away', UNNAMED)).toEqual([]);
    const shared = tree({
      space: null,
      folders: [{ id: 'f-recipes', parentId: null, metadata: named('Recipes') }],
      pages: [{ id: 'p-garlic', parentId: 'f-recipes' }],
    });
    expect(placePath(shared, 'p-garlic', UNNAMED)).toEqual(['Recipes']);
  });

  it('says nothing of a page the tree doesn’t list, and stops at a loop', () => {
    expect(placePath(kitchen, 'p-none', UNNAMED)).toEqual([]);
    const looped = tree({
      space: { id: 's1', metadata: named('Kitchen') },
      folders: [
        { id: 'a', parentId: 'b', metadata: named('A') },
        { id: 'b', parentId: 'a', metadata: named('B') },
      ],
      pages: [{ id: 'p', parentId: 'a' }],
    });
    expect(placePath(looped, 'p', UNNAMED)).toEqual(['B', 'A']);
  });
});

describe('the page’s state', () => {
  const editor = { role: 'editor', canPublish: true } as const;
  const reader = { role: 'reader', canPublish: false } as const;
  const heads = {
    draftHead: 'd2',
    publishedHead: 'p1',
    publishedCount: 3,
    draftChanges: false,
    draftRestored: false,
  };
  const state = (input: Partial<StateOf>): StateOf =>
    ({
      viewer: editor,
      heads,
      audience: 'published',
      lastPublished: null,
      ...input,
    }) as StateOf;

  it('says a publication as Published, with its number, and nothing to switch to', () => {
    expect(statePills(words, state({}))).toEqual([{ kind: 'published', label: 'Published v3' }]);
    expect(otherViews(words, state({}))).toEqual([]);
    // Offline, the count isn't known.
    const offline = state({ heads: { ...heads, publishedCount: 0 } });
    expect(statePills(words, offline)).toEqual([{ kind: 'published', label: 'Published' }]);
    expect(statePills(words, state({ viewer: reader }))).toEqual([
      { kind: 'published', label: 'Published v3' },
    ]);
  });

  it('says a draft with changes, which the menu switches to, beside the publication', () => {
    const changed = state({ heads: { ...heads, draftChanges: true } });
    expect(statePills(words, changed)).toEqual([
      { kind: 'published', label: 'Published v3' },
      { kind: 'note', label: 'Draft has changes', hint: null },
    ]);
    expect(otherViews(words, changed)).toEqual(['draft']);
    // Not to a reader, who sees no draft.
    const read = state({ viewer: reader, heads: { ...heads, draftChanges: true } });
    expect(otherViews(words, read)).toEqual([]);
  });

  it('says the draft as Draft, and switches back to the publication', () => {
    const draft = state({ audience: 'draft' });
    // Which publication there is, muted, as the web's other pill says.
    expect(statePills(words, draft)).toEqual([
      { kind: 'draft', label: 'Draft' },
      { kind: 'note', label: 'Published v3', hint: null },
    ]);
    expect(otherViews(words, draft)).toEqual(['published']);
  });

  it('says a page never published is a draft that readers can’t see, and why', () => {
    const only = state({
      audience: 'draft',
      heads: { ...heads, publishedHead: null, publishedCount: 0 },
    });
    expect(statePills(words, only)).toEqual([
      { kind: 'draft', label: 'Draft' },
      { kind: 'note', label: 'Not published yet', hint: words.pageView.notYetHint },
    ]);
    expect(otherViews(words, only)).toEqual([]);
  });
});

describe('the state’s notes in the reader', () => {
  const pills = [
    { kind: 'draft', label: 'Draft' },
    { kind: 'note', label: 'Not published yet', hint: 'Readers can’t see it.' },
    { kind: 'note', label: 'Draft has changes', hint: null },
  ] as const;

  it('puts the pills in a page drawn already, in place', () => {
    const script = stateScript([{ kind: 'note', label: 'Not <yet>', hint: 'Readers can’t' }]);
    expect(script).toContain('document.getElementById("wikistow-state")');
    expect(script).toContain('wikistow-note:0');
    expect(script).toContain('Not &lt;yet&gt;');
    expect(script).toContain('aria-describedby');
    expect(stateScript([])).toContain('p.innerHTML=""');
  });

  it('opens only a note with a hint, by its place', () => {
    expect(ownLink(`${NOTE_SCHEME}1`)).toBe(true);
    expect(noteLink(`${NOTE_SCHEME}1`, pills)).toEqual(pills[1]);
    expect(noteLink(`${NOTE_SCHEME}0`, pills)).toBeNull();
    expect(noteLink(`${NOTE_SCHEME}2`, pills)).toBeNull();
    expect(noteLink(`${NOTE_SCHEME}9`, pills)).toBeNull();
    expect(noteLink(`${NOTE_SCHEME}x`, pills)).toBeNull();
    expect(noteLink('wikistow-search:tag', pills)).toBeNull();
  });
});
