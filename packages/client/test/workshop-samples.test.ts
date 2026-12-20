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
