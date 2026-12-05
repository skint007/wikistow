import { exportOperations, type FolderId, type SpaceId } from '@wikistow/client';
import { useEffect, useRef, useState } from 'react';
import { NameTag } from '@/components/name';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { runCommand } from '../commands/command';
import { exportMarkdown, requirementsHere } from '../commands/ui-commands';
import { errorMessage } from '../errors';
import { ErrorLine } from '@/components/use-action';
import { useClient } from '../vault/store';
import { exportStatus, summaryStatus } from './export-model';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';

/** What is being exported: the whole space (`folderId` null) or a folder, by the name shown. */
export type Exporting = { folderId: FolderId | null; name: string };

/**
 * Export a space, or a folder of it, as a zip of Markdown files the
 * browser downloads. It shows how far it has got, and stops if the dialog
 * is closed. Nothing decrypted is stored: the zip is built in memory and
 * its download URL revoked once the browser has it.
 */
export function ExportDialog({
  spaceId,
  exporting,
  onOpenChange,
}: {
  spaceId: SpaceId;
  /** Null while closed. */
  exporting: Exporting | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const [progress, setProgress] = useState<exportOperations.ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string | null>(null);
  // Off by default: wikilinks, which Obsidian reads.
  const [markdownLinks, setMarkdownLinks] = useState(false);
  const running = useRef<AbortController | null>(null);
  const opened = exporting === null ? null : `${exporting.folderId}`;
  useEffect(() => {
    if (opened === null) return;
    setProgress(null);
    setError(null);
    setSkipped(null);
    setMarkdownLinks(false);
    // Closing the dialog, or leaving the space, stops the export.
    return () => running.current?.abort();
  }, [opened]);

  const start = async (target: Exporting) => {
    const controller = new AbortController();
    running.current = controller;
    setError(null);
    setSkipped(null);
    setProgress({ phase: 'pages', done: 0, total: 0 });
    let left: string | null = null;
    try {
      await runCommand(
        exportMarkdown,
        {
          spaceId,
          folderId: target.folderId,
          name: target.name,
          links: markdownLinks ? 'markdown' : 'wiki',
        },
        {
          satisfies: requirementsHere(),
          ctx,
          // What is left running once it has finished says nothing more.
          onProgress: (next) => {
            if (!controller.signal.aborted) setProgress(next);
          },
          onExported: (summary) => {
            left = summaryStatus(summary);
          },
          signal: controller.signal,
        },
      );
    } catch (caught) {
      if (controller.signal.aborted || caught instanceof exportOperations.ExportAbandoned) return;
      setError(errorMessage(caught));
      return;
    } finally {
      // Stop what is left running: once one download fails the export, the others.
      controller.abort();
      if (running.current === controller) running.current = null;
      setProgress(null);
    }
    if (left !== null) setSkipped(left);
    else onOpenChange(false);
  };

  const busy = progress !== null;
  return (
    <Dialog open={exporting !== null} onOpenChange={onOpenChange}>
      <DialogContent className="grid gap-4">
        <DialogHeader>
          <DialogTitle>
            <Trans
              t={t}
              i18nKey="export.title"
              components={{ 1: <NameTag text={exporting?.name ?? ''} /> }}
            />
          </DialogTitle>
          <DialogDescription>{t('export.description')}</DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-3">
          <div className="grid flex-1 gap-1">
            <label htmlFor="export-markdown-links" className="text-sm font-bold">
              {t('export.markdownLinks')}
            </label>
            <p id="export-markdown-links-about" className="text-sm text-muted-foreground">
              {t('export.markdownLinksAbout')}
            </p>
          </div>
          <Switch
            id="export-markdown-links"
            aria-describedby="export-markdown-links-about"
            checked={markdownLinks}
            disabled={progress !== null || skipped !== null}
            onCheckedChange={setMarkdownLinks}
          />
        </div>
        <p className="text-sm text-muted-foreground">{t('export.unencrypted')}</p>
        {progress !== null && (
          <div className="grid gap-2">
            <p role="status" className="text-sm font-bold">
              {exportStatus(progress)}
            </p>
            <div
              role="progressbar"
              aria-label={t('export.progressLabel')}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              className="h-2 overflow-hidden rounded-full bg-muted"
            >
              {/* Set through the CSSOM, which the style policy allows. */}
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{
                  width: `${progress.total > 0 ? (100 * progress.done) / progress.total : 0}%`,
                }}
              />
            </div>
          </div>
        )}
        {skipped !== null && (
          <p role="status" className="text-sm font-bold">
            {skipped}
          </p>
        )}
        <ErrorLine error={error} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {skipped !== null ? t('export.close') : t('export.cancel')}
          </Button>
          {skipped === null && (
            <Button disabled={busy} onClick={() => exporting && void start(exporting)}>
              {busy ? t('export.exporting') : t('export.export')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
