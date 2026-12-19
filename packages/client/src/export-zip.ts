// An export (`exportMarkdown`) as a zip, built as it is written: the web
// app hands it to the browser to download, the phone writes it to a file
// for the share sheet. Each app says what it does with the zip's bytes,
// how it reads a page's links, and what it says of one too large.
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { LinkStyle } from './export.ts';
import type { LinkSpans } from './markdown/index.ts';
import {
  exportMarkdown,
  type ExportProgress,
  type ExportScope,
  type ExportSize,
  type ExportSummary,
} from './operations/export.ts';
import type { ClientContext } from './operations/session.ts';
import { pace } from './pace.ts';

/** Entries a zip without ZIP64 counts: past it, the count wraps and readers miss files. */
export const MAX_ZIP_ENTRIES = 65_535;
/**
 * Bytes of the zip built, its files and what it writes for each
 * (`ENTRY_BYTES`, and its path twice). The web app holds it in memory, then
 * copies it into the download's Blob, so a tab holds about twice this. Well
 * under the 4 GiB a zip without ZIP64 can hold.
 */
export const MAX_ZIP_BYTES = 1024 ** 3;
/**
 * What fflate writes for each entry besides its contents and its path,
 * which it writes twice: a local header (30 bytes), a data descriptor
 * (16), a central directory record (46), and a folder's `/` twice.
 */
export const ENTRY_BYTES = 30 + 16 + 46 + 2;
/** UTF-8 bytes of a path a zip can hold, 65,535, less a folder's `/`. */
const MAX_ZIP_PATH = 65_534;

/** Bytes zipped at a time, so a large file lets the app respond as it goes (`pace`). */
const ZIP_CHUNK = 1024 ** 2;

/** Whether a zip of `size` fits: no more entries, bytes or path than it can hold. */
export function zipFits({ entries, bytes, pathBytes, longestPath }: ExportSize): boolean {
  const zipped = bytes + entries * ENTRY_BYTES + 2 * pathBytes;
  return entries <= MAX_ZIP_ENTRIES && zipped <= MAX_ZIP_BYTES && longestPath <= MAX_ZIP_PATH;
}

/**
 * What `scope` exports (`exportMarkdown`), as a zip whose bytes go to
 * `out` as they are made, in order. It is refused as soon as it is known
 * not to fit (`zipFits`): `tooLarge` is what is thrown then, from the tree
 * before any page is opened, from what the pages list before any
 * attachment is downloaded, and from what is written, in case those were
 * wrong. Each file is zipped as it is written, with fflate's synchronous
 * streaming API: the asynchronous one starts workers from blob URLs, which
 * the web app's `worker-src 'self'` refuses and a phone doesn't have.
 * Pages are compressed; attachments, mostly images already compressed, are
 * stored as they are. A large file is zipped a chunk at a time, letting
 * the app respond between. `read` reads each page's links, as
 * `exportMarkdown` takes it. Nothing is kept here: what `out` does with
 * the bytes is the caller's.
 */
export async function zipExport(
  ctx: ClientContext,
  scope: ExportScope,
  {
    out,
    tooLarge,
    read,
    onProgress,
    signal,
    links,
  }: {
    out: (chunk: Uint8Array) => void;
    tooLarge: () => Error;
    read?: (markdown: string) => Promise<LinkSpans>;
    onProgress?: (progress: ExportProgress) => void;
    signal?: AbortSignal;
    links?: LinkStyle;
  },
): Promise<ExportSummary> {
  let failed = null as unknown;
  const zip = new Zip((error, chunk) => {
    if (failed) return;
    if (error) failed = error;
    else {
      try {
        out(chunk);
      } catch (caught) {
        // Out of room, say: nothing more is zipped.
        failed = caught;
      }
    }
  });
  const add = async (file: ZipPassThrough | ZipDeflate, bytes: Uint8Array) => {
    zip.add(file);
    for (let at = 0; ; at += ZIP_CHUNK) {
      const end = Math.min(at + ZIP_CHUNK, bytes.length);
      file.push(bytes.subarray(at, end), end === bytes.length);
      if (failed) throw failed;
      if (end === bytes.length) return;
      await pace();
    }
  };
  const checkSize = (size: ExportSize) => {
    if (!zipFits(size)) throw tooLarge();
  };
  const encoder = new TextEncoder();
  const written = { entries: 0, bytes: 0, pathBytes: 0, longestPath: 0 };
  const summary = await exportMarkdown(ctx, {
    scope,
    ...(read && { read }),
    ...(onProgress && { onProgress }),
    ...(signal && { signal }),
    ...(links && { links }),
    checkSize,
    write: async (entry) => {
      const pathBytes = encoder.encode(entry.path).length;
      written.entries += 1;
      written.pathBytes += pathBytes;
      written.longestPath = Math.max(written.longestPath, pathBytes);
      if (entry.kind === 'file') written.bytes += entry.bytes.length;
      checkSize(written);
      if (entry.kind === 'dir') await add(new ZipPassThrough(`${entry.path}/`), new Uint8Array());
      else if (entry.path.endsWith('.md'))
        await add(new ZipDeflate(entry.path, { level: 6 }), entry.bytes);
      else await add(new ZipPassThrough(entry.path), entry.bytes);
    },
  });
  zip.end();
  if (failed) throw failed;
  return summary;
}
