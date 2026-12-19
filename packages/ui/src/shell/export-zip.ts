import {
  ENTRY_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  safeName,
  zipExport,
  zipFits,
  type ClientContext,
  type exportOperations,
  type LinkStyle,
} from '@wikistow/client';
import { shellText } from '../lib/shell-text';
import { MarkdownWorker, READ_BUDGET_MS } from '../page/markdown-worker';

export { ENTRY_BYTES, MAX_ZIP_BYTES, MAX_ZIP_ENTRIES };

/** An export too large for the browser to zip. */
export class ExportTooLarge extends Error {
  constructor() {
    super(shellText('export.tooLarge'));
    this.name = 'ExportTooLarge';
  }
}

/** Refuse an export past what a zip, or a tab, can hold (`zipFits`). */
export function checkZipSize(size: exportOperations.ExportSize): void {
  if (!zipFits(size)) throw new ExportTooLarge();
}

/**
 * What `scope` exports (`exportMarkdown`), as a zip built in memory
 * (`zipExport`). Each page's links are read in a worker of the export's
 * own, given `READ_BUDGET_MS` a read, so no page holds up the tab or
 * Cancel; a page past that is exported as written. Nothing is kept
 * anywhere but the returned Blob.
 */
export async function exportZip(
  ctx: ClientContext,
  scope: exportOperations.ExportScope,
  options: {
    onProgress?: (progress: exportOperations.ExportProgress) => void;
    signal?: AbortSignal;
    links?: LinkStyle;
  } = {},
): Promise<{ zip: Blob; summary: exportOperations.ExportSummary }> {
  const chunks: Uint8Array[] = [];
  const reader = new MarkdownWorker();
  const { signal } = options;
  let summary: exportOperations.ExportSummary;
  try {
    summary = await zipExport(ctx, scope, {
      ...options,
      out: (chunk) => chunks.push(chunk),
      tooLarge: () => new ExportTooLarge(),
      read: (markdown) =>
        reader.run('spans', markdown, { budgetMs: READ_BUDGET_MS, ...(signal && { signal }) }),
    });
  } finally {
    reader.close();
  }
  // The Blob copies the chunks, which go once this returns.
  return {
    zip: new Blob(chunks as Uint8Array<ArrayBuffer>[], { type: 'application/zip' }),
    summary,
  };
}

/** A zip's file name, from what was exported: a name every system takes. */
export const zipName = (name: string) =>
  `${safeName(name, { fallback: shellText('export.fileName') }).stem}.zip`;

/**
 * Hand `blob` to the browser to save as `name`. Its object URL is revoked
 * as soon as the download has it, so the decrypted zip isn't left reachable.
 */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Once the click's download has started from it.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
