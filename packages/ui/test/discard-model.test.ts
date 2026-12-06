import { describe, expect, it } from 'vite-plus/test';
import { draftWriters, readsAsPublished, type DraftStep } from '../src/page/discard-model';

/** Drafts by ID, each naming the one before it. */
const chain = (steps: Record<string, DraftStep<string>>) => {
  const opened: string[] = [];
  const open = async (id: string) => {
    opened.push(id);
    const step = steps[id];
    if (!step) throw new Error(`no draft ${id}`);
    return step;
  };
  return { open, opened };
};

const step = (
  authorId: string,
  basedOn: string | null,
  live: string[] = [],
  asPublished = false,
) => ({ authorId, basedOn, with: live, asPublished });

describe('draftWriters', () => {
  it('finds nobody else when every draft since the publication is mine', async () => {
    const { open, opened } = chain({ d3: step('me', 'd2'), d2: step('me', 'd1') });
    await expect(draftWriters({ head: 'd3', until: 'd1', me: 'me', open })).resolves.toEqual({
      others: [],
      complete: true,
    });
    // The publication's own draft isn't one of the changes.
    expect(opened).toEqual(['d3', 'd2']);
  });

  it('names other signers and those a live draft says edited, once each', async () => {
    const { open } = chain({
      d4: step('me', 'd3', ['sam', 'me']),
      d3: step('rita', 'd2'),
      d2: step('sam', 'd1'),
    });
    await expect(draftWriters({ head: 'd4', until: 'd1', me: 'me', open })).resolves.toEqual({
      others: ['rita', 'sam'],
      complete: true,
    });
  });

  it('reads to the first draft when the publication came from none of them', async () => {
    const { open } = chain({ d2: step('me', 'd1'), d1: step('sam', null) });
    await expect(draftWriters({ head: 'd2', until: null, me: 'me', open })).resolves.toEqual({
      others: ['sam'],
      complete: true,
    });
  });

  it('stops at a draft that reads as the publication, as an earlier discard leaves it', async () => {
    const { open, opened } = chain({
      d4: step('me', 'd3'),
      d3: step('me', 'd2', [], true),
      d2: step('sam', 'd1'),
    });
    await expect(draftWriters({ head: 'd4', until: 'd1', me: 'me', open })).resolves.toEqual({
      others: [],
      complete: true,
    });
    expect(opened).toEqual(['d4', 'd3']);
  });

  it('stops as incomplete at the limit, a draft it can’t read, or a loop', async () => {
    const long = chain({ d3: step('me', 'd2'), d2: step('sam', 'd1'), d1: step('rita', 'd0') });
    await expect(
      draftWriters({ head: 'd3', until: 'd0', me: 'me', open: long.open, limit: 2 }),
    ).resolves.toEqual({ others: ['sam'], complete: false });

    const missing = chain({ d3: step('rita', 'd2') });
    await expect(
      draftWriters({ head: 'd3', until: 'd1', me: 'me', open: missing.open }),
    ).resolves.toEqual({ others: ['rita'], complete: false });

    const loop = chain({ d3: step('me', 'd2'), d2: step('me', 'd3') });
    await expect(
      draftWriters({ head: 'd3', until: 'd1', me: 'me', open: loop.open }),
    ).resolves.toEqual({ others: [], complete: false });
  });
});

describe('readsAsPublished', () => {
  const published = {
    title: 'Seeds',
    markdown: 'Beans.',
    attachments: [{ id: 'a1' }],
    extensions: { 'wikistow.cover': { banner: 'theme', emoji: '🌱' } },
  };

  it('takes what a save works out, key order and file order as alike', () => {
    const draft = {
      ...published,
      attachments: [{ id: 'a1' }],
      extensions: {
        'wikistow.cover': { emoji: '🌱', banner: 'theme' },
        'wikistow.live': { format: 1 },
        'wikistow.links': { format: 1, links: [] },
      },
    };
    expect(readsAsPublished(draft, published)).toBe(true);
  });

  it('tells a changed banner, file, title or text apart', () => {
    const changed = [
      { extensions: { 'wikistow.cover': { banner: 'image', emoji: '🌱' } } },
      { attachments: [{ id: 'a1' }, { id: 'a2' }] },
      { title: 'Seed list' },
      { markdown: 'Beans and peas.' },
    ];
    for (const change of changed) {
      expect(readsAsPublished({ ...published, ...change }, published)).toBe(false);
    }
  });

  describe('files', () => {
    const file = {
      id: 'a1',
      name: 'beans.png',
      mediaType: 'image/png',
      size: 120,
      key: 'k-published',
      blobHash: 'b-published',
      plainHash: 'h1',
    };
    const withFile = { ...published, attachments: [file] };

    it('takes a file sealed again for the draft as the same file', () => {
      const resealed = { ...file, key: 'k-draft', blobHash: 'b-draft' };
      expect(readsAsPublished({ ...withFile, attachments: [resealed] }, withFile)).toBe(true);
      // A plaintext hash only one of them has, as sealing again may add.
      const { plainHash: _, ...older } = file;
      expect(readsAsPublished(withFile, { ...withFile, attachments: [older] })).toBe(true);
    });

    it('tells a new name, file type or content under the same ID apart', () => {
      for (const change of [
        { name: 'peas.png' },
        { mediaType: 'image/webp' },
        { plainHash: 'h2' },
        // Another file's plaintext length, where only one says its hash.
        { size: 98, plainHash: undefined },
        { caption: 'A field the app doesn’t know' },
      ]) {
        const draft = { ...withFile, attachments: [{ ...file, ...change }] };
        expect(readsAsPublished(draft, withFile)).toBe(false);
      }
    });
  });
});

describe('readsAsPublished, by where links go', () => {
  const table = (links: [string, string][]) => ({
    'wikistow.links': { format: 1, links: links.map(([key, pageId]) => ({ key, pageId })) },
  });
  const published = {
    title: 'Seeds',
    markdown: 'See [[Notes]].',
    attachments: [],
    extensions: table([['notes', 'page-a']]),
  };

  it('tells a link pointed at another page of the same title apart', () => {
    const draft = { ...published, extensions: table([['notes', 'page-b']]) };
    expect(readsAsPublished(draft, published)).toBe(false);
  });

  it('tells a choice only one of them makes apart, either way', () => {
    const chosen = {
      ...published,
      extensions: table([
        ['notes', 'page-a'],
        ['beans', 'page-c'],
      ]),
    };
    expect(readsAsPublished(chosen, published)).toBe(false);
    // The draft leaves the link for readers to find by title, where the publication pins it.
    expect(readsAsPublished({ ...published, extensions: table([]) }, published)).toBe(false);
    const same = { ...published, extensions: table([['notes', 'page-a']]) };
    expect(readsAsPublished(same, published)).toBe(true);
  });

  it('counts a table this app can’t read as a change', () => {
    const unread = { ...published, extensions: { 'wikistow.links': { format: 2, links: [] } } };
    expect(readsAsPublished(unread, published)).toBe(false);
  });
});
