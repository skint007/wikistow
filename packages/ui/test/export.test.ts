import type { SpaceId } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { summaryStatus } from '../src/shell/export-model.ts';
import { checkZipSize, ExportTooLarge, MAX_ZIP_ENTRIES } from '../src/shell/export-zip.ts';

describe('the web export’s size limit', () => {
  it('refuses past what a zip holds, in the web’s words', () => {
    const size = (entries: number) => () =>
      checkZipSize({ entries, bytes: 0, pathBytes: 0, longestPath: 0 });
    expect(size(MAX_ZIP_ENTRIES)).not.toThrow();
    expect(size(MAX_ZIP_ENTRIES + 1)).toThrow(ExportTooLarge);
  });
});

describe('what the export dialog says it left out, or wrote as it was', () => {
  const page = { spaceId: 's' as SpaceId, pageId: 'p' as never };

  it('counts pages and attachments apart', () => {
    expect(summaryStatus({ skipped: [], unread: [], wikilinks: 0 })).toBeNull();
    expect(summaryStatus({ skipped: [page], unread: [], wikilinks: 0 })).not.toBeNull();
    // Only an export with Markdown links counts them.
    expect(summaryStatus({ skipped: [], unread: [], wikilinks: 2 })).toMatch(
      /2 links stay wikilinks/,
    );
  });
});
