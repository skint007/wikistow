import { unzipSync } from 'fflate';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  ENTRY_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  zipExport,
  zipFits,
} from '../src/export-zip.ts';
import type { ExportSummary, exportMarkdown } from '../src/operations/export.ts';
import type { ClientContext } from '../src/operations/session.ts';
import type { SpaceId } from '@wikistow/contracts';

type Options = Parameters<typeof exportMarkdown>[1];

// What the export writes, in place of opening a vault: each test sets it.
const fake = vi.hoisted(() => ({ run: async (_options: Options) => ({}) as unknown }));
vi.mock('../src/operations/export.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/operations/export.ts')>();
  return { ...actual, exportMarkdown: (_ctx: unknown, options: Options) => fake.run(options) };
});

const summary: ExportSummary = {
  pages: [],
  attachments: [],
  skipped: [],
  unread: [],
  wikilinks: 0,
};
const ctx = {} as ClientContext;
const scope = { spaceId: 'space' as SpaceId };
class TooLarge extends Error {}

/** The zip `zipExport` makes, its chunks joined. */
async function zipped(out: (chunk: Uint8Array) => void = () => {}) {
  const chunks: Uint8Array[] = [];
  await zipExport(ctx, scope, {
    out: (chunk) => {
      out(chunk);
      chunks.push(chunk);
    },
    tooLarge: () => new TooLarge(),
  });
  return Buffer.concat(chunks);
}

describe('an export’s zip', () => {
  it('takes up to 65,535 entries and 1 GiB, and refuses past either', async () => {
    const size = (entries: number, bytes: number) =>
      zipFits({ entries, bytes, pathBytes: 0, longestPath: 0 });
    const headers = MAX_ZIP_ENTRIES * ENTRY_BYTES;
    expect(size(MAX_ZIP_ENTRIES, MAX_ZIP_BYTES - headers)).toBe(true);
    expect(size(MAX_ZIP_ENTRIES + 1, 0)).toBe(false);
    expect(size(1, MAX_ZIP_BYTES - ENTRY_BYTES + 1)).toBe(false);
    // Counted as written too, in case the sizes listed were wrong.
    fake.run = async ({ write }) => {
      for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) await write({ kind: 'dir', path: `d${i}` });
      return summary;
    };
    await expect(zipped()).rejects.toThrow(TooLarge);
    // And what the export checks before it writes.
    fake.run = async ({ checkSize }) => {
      checkSize?.({ entries: MAX_ZIP_ENTRIES + 1, bytes: 0, pathBytes: 0, longestPath: 0 });
      return summary;
    };
    await expect(zipped()).rejects.toThrow(TooLarge);
  });

  it('zips files of several chunks, written side by side, whole and in order', async () => {
    const page = new TextEncoder().encode('words '.repeat(500_000));
    const file = Uint8Array.from({ length: 2_500_000 }, (_, i) => i % 251);
    fake.run = async ({ write }) => {
      await write({ kind: 'dir', path: 'attachments' });
      await Promise.all([
        write({ kind: 'file', path: 'Long.md', bytes: page }),
        write({ kind: 'file', path: 'attachments/big.bin', bytes: file }),
      ]);
      return summary;
    };
    const files = unzipSync(await zipped());
    expect(Object.keys(files)).toEqual(['attachments/', 'Long.md', 'attachments/big.bin']);
    // Compared as buffers: an element at a time takes seconds.
    expect(Buffer.from(files['Long.md'] ?? []).equals(page)).toBe(true);
    expect(Buffer.from(files['attachments/big.bin'] ?? []).equals(file)).toBe(true);
  });

  it('stops at the first chunk its writer refuses, as on a full disk', async () => {
    const file = Uint8Array.from({ length: 3_000_000 }, (_, i) => i % 7);
    const files: string[] = [];
    fake.run = async ({ write }) => {
      for (const path of ['a.bin', 'b.bin', 'c.bin']) {
        await write({ kind: 'file', path, bytes: file });
        files.push(path);
      }
      return summary;
    };
    let given = 0;
    const full = new Error('No room');
    await expect(
      zipped(() => {
        if (++given > 2) throw full;
      }),
    ).rejects.toBe(full);
    // Not the files after it.
    expect(files.length).toBeLessThan(3);
  });
});
