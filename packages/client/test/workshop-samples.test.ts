import { describe, expect, it } from 'vite-plus/test';
import type { Caller } from '../src/plugin-host/pages.ts';
import { SAMPLE_SPACE, sampleStore } from '../src/workshop/samples.ts';

// A sample's handle held elsewhere, as in the phone's preview page (#1439):
// made afresh for each edit, on top of the revision that handle last read.

const caller: Caller = {
  id: 'stamp',
  version: 'v1',
  name: 'Stamp',
  signal: new AbortController().signal,
  access: 'none',
  scopes: () => [],
  live: () => true,
  write: () => {},
  wrote: () => {},
  changed: () => {},
};

describe('a sample handle given the revision it last read', () => {
  it('edits on top of it, and refuses one the sample has moved past', async () => {
    const samples = sampleStore({ askTrash: async () => false });
    const { pageId } = samples.put({ title: 'Sample', markdown: 'Hi' });
    const page = { spaceId: SAMPLE_SPACE, pageId };
    const read = await samples.handle(caller, { page, version: 'draft' }).read();
    const edit = (base: string | null, markdown: string) =>
      samples.handle(caller, { page, version: 'draft' }, base).edit?.({ markdown });
    const saved = await edit(read.revision, 'Hi. Stamped.');
    expect(samples.get()[0]?.markdown).toBe('Hi. Stamped.');
    // The revision read before the edit is behind it now.
    await expect(edit(read.revision, 'Again')).rejects.toMatchObject({ code: 'conflict' });
    await edit(saved?.revision ?? null, 'Again');
    expect(samples.get()[0]?.markdown).toBe('Again');
  });
});

describe('a change that isn’t text (#1472)', () => {
  const writer: Caller = { ...caller, access: 'write' };
  const at = { spaceId: SAMPLE_SPACE, folderId: null };
  const setUp = () => {
    const samples = sampleStore({ askTrash: async () => false });
    const sample = samples.put({ title: 'Sample', markdown: 'Hi' });
    const page = { spaceId: SAMPLE_SPACE, pageId: sample.pageId };
    return { samples, page, base: String(sample.revision), pages: samples.pages(writer) };
  };
  // As a plugin's call comes from the page, past what the SDK's types allow.
  const loose = <T>(value: unknown) => value as T;

  it('is refused by saveDraft, create and saveDrafts, and leaves the samples as they were', async () => {
    const { samples, page, base, pages } = setUp();
    const before = samples.get();
    await expect(pages.saveDraft(page, loose({ base, title: null }))).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(pages.saveDraft(page, loose({ base, markdown: 5 }))).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(pages.create(at, loose({ title: 7 }))).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      pages.create(at, loose({ title: 'Made', markdown: ['no'] })),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      pages.saveDrafts([loose({ page, base, title: { not: 'text' } })]),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(samples.get()).toBe(before);
    expect(samples.get().map(({ title }) => title)).toEqual(['Sample']);
  });

  it('is refused by a handle’s edit, as data that isn’t JSON is', async () => {
    const { samples, page } = setUp();
    const { edit } = samples.handle(writer, { page, version: 'draft' });
    await expect(edit?.(loose({ title: null }))).rejects.toMatchObject({ code: 'invalid' });
    await expect(edit?.(loose({ data: Number.NaN }))).rejects.toMatchObject({ code: 'invalid' });
    expect(samples.get()[0]).toMatchObject({ title: 'Sample', markdown: 'Hi', data: null });
  });

  it('saves what it checked, read once, so a value can’t change between the two', async () => {
    const { samples, page, base, pages } = setUp();
    let reads = 0;
    const change = {
      base,
      get title() {
        reads += 1;
        return reads === 1 ? 'Checked' : null;
      },
    };
    await pages.saveDraft(page, loose(change));
    expect(samples.get()[0]?.title).toBe('Checked');
    expect(reads).toBe(1);
  });

  it('refuses data JSON can’t hold, a cycle, and arguments past those the SDK names', async () => {
    const { samples, page, base, pages } = setUp();
    const before = samples.get();
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    const bigUnderProto = JSON.parse('{"__proto__": 0}') as Record<string, unknown>;
    bigUnderProto['__proto__'] = 1n;
    let deep: unknown = 1;
    for (let at = 0; at < 2000; at += 1) deep = { deep };
    const datas = [
      cycle,
      bigUnderProto,
      [undefined],
      { n: undefined },
      { n: Infinity },
      () => 1,
      new Date(0),
      deep,
    ];
    for (const data of datas) {
      await expect(pages.saveDraft(page, loose({ base, data }))).rejects.toMatchObject({
        code: 'invalid',
      });
    }
    const more = pages.create as (...args: unknown[]) => Promise<unknown>;
    await expect(more(at, { title: 'Made' }, 123)).rejects.toMatchObject({ code: 'invalid' });
    const batch = pages.saveDrafts as (...args: unknown[]) => Promise<unknown>;
    await expect(batch(null)).rejects.toMatchObject({ code: 'invalid' });
    await expect(batch()).rejects.toMatchObject({ code: 'invalid' });
    expect(samples.get()).toBe(before);
  });

  it('reads each field once, as it is, and runs nothing of it (toJSON)', async () => {
    const { samples, page, base, pages } = setUp();
    const asked = {
      base,
      title: 'Asked',
      toJSON: () => ({ base, title: 'Other' }),
    };
    await pages.saveDraft(page, loose(asked));
    expect(samples.get()[0]?.title).toBe('Asked');
    await expect(
      pages.saveDraft(
        page,
        loose({ base: String(samples.get()[0]?.revision), title: new Date(0) }),
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(samples.get()[0]?.title).toBe('Asked');
  });

  it('saves text and JSON as before, with a data key named __proto__ kept', async () => {
    const { samples, page, base, pages } = setUp();
    const data = JSON.parse('{"__proto__": 1, "n": 2}') as Record<string, number>;
    await pages.saveDraft(page, { base, title: 'Renamed', data });
    const saved = samples.get()[0];
    expect(saved?.title).toBe('Renamed');
    expect(Object.keys(saved?.data ?? {})).toEqual(['__proto__', 'n']);
  });
});
