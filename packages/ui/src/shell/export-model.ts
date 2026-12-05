import type { exportOperations } from '@wikistow/client';
import { shellText } from '../lib/shell-text';

/**
 * What an export left out, which pages it wrote as they were because their
 * links couldn't be read, and with Markdown links how many wikilinks it
 * kept, as the dialog says it, or null for none of these.
 */
export function summaryStatus({
  skipped,
  unread,
  wikilinks,
}: Pick<exportOperations.ExportSummary, 'skipped' | 'unread' | 'wikilinks'>): string | null {
  const files = skipped.filter((item) => 'attachmentId' in item).length;
  const pages = skipped.length - files;
  const parts = [
    pages > 0 && shellText('export.summary.pagesLeft', { count: pages }),
    files > 0 && shellText('export.summary.attachmentsLeft', { count: files }),
    unread.length > 0 && shellText('export.summary.unread', { count: unread.length }),
    wikilinks > 0 && shellText('export.summary.wikilinks', { count: wikilinks }),
  ].filter((part) => part !== false);
  return parts.length === 0 ? null : [shellText('export.summary.downloaded'), ...parts].join(' ');
}

/** How far an export has got, as the dialog says it. */
export function exportStatus(progress: exportOperations.ExportProgress): string {
  const { phase, done, total } = progress;
  return shellText(`export.progress.${phase}`, { done, total });
}
