import { byteSize, type importOperations, type ImportSource } from '@wikistow/client';
import { pageRoutes } from '@wikistow/contracts';
import { shellText } from '../lib/shell-text';

/** What an export or vault holds, as the dialog says it before importing. */
export function foundStatus({ format, notes, folders, files, encrypted }: ImportSource): string {
  const found =
    format === 'obsidian'
      ? shellText('import.found.obsidian', {
          notes: shellText('import.found.notes', { count: notes.length }),
          folders: shellText('import.found.inFolders', { count: folders.length }),
          files: shellText('import.found.withFiles', { count: files.size }),
        })
      : shellText('import.found.joplin', {
          notes: shellText('import.found.notes', { count: notes.length }),
          notebooks: shellText('import.found.inNotebooks', { count: folders.length }),
          attachments: shellText('import.found.withAttachments', { count: files.size }),
        });
  return encrypted === 0
    ? found
    : `${found} ${shellText('import.found.encrypted', { count: encrypted })}`;
}

/** How far an import has got, as the dialog says it. */
export function importStatus({ phase, done, total }: importOperations.ImportProgress): string {
  return shellText(`import.progress.${phase}`, { done, total });
}

/** What an import stopped partway left, as the dialog says it. */
export function stoppedStatus(unfinished: number): string {
  return unfinished === 0
    ? shellText('import.stoppedAll')
    : shellText('import.stopped', { count: unfinished });
}

/** What an import made, as the dialog says it once it has finished. */
export function doneStatus(summary: importOperations.ImportSummary): string {
  const { folders, pages, existing, attachments } = summary;
  const made = shellText('import.done.made', {
    pages: shellText('import.done.pages', { count: pages.length }),
    folders: shellText('import.done.folders', { count: folders }),
    attachments: shellText('import.done.attachments', { count: attachments }),
  });
  return existing === 0
    ? made
    : `${made} ${shellText('import.done.existing', { count: existing })}`;
}

/** Why a note or file was left out, in words. */
export const skipReason = (reason: importOperations.ImportSkipped['reason']) =>
  reason === 'encrypted'
    ? shellText('import.skip.encrypted')
    : reason === 'unused'
      ? shellText('import.skip.unused')
      : shellText('import.skip.tooLarge', { size: byteSize(pageRoutes.MAX_MARKDOWN_BYTES) });
