import {
  archiveFiles,
  cleanPath,
  importFromOf,
  importOperations,
  readImport,
  type FolderId,
  type ImportFile,
  type ImportFrom,
  type ImportSource,
  type SpaceId,
} from '@wikistow/client';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { NameTag } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { errorMessage } from '../errors';
import { ErrorLine } from '@/components/use-action';
import { useClient } from '../vault/store';
import { doneStatus, foundStatus, importStatus, skipReason, stoppedStatus } from './import-model';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';

/**
 * The largest JEX or zip the browser reads: it holds the whole file, and a
 * zip's files unpacked too. A folder is read a file at a time.
 */
const MAX_ARCHIVE_BYTES = 1024 ** 3;

/** Where an import goes: the top of the space (`folderId` null) or a folder, by the name shown. */
export type Importing = { folderId: FolderId | null; name: string };

type Stage =
  | { kind: 'choose' }
  | { kind: 'reading' }
  /** Files with no mark of either app: the person says which. */
  | { kind: 'ask'; files: ImportFile[] }
  /** `stopped` says what an import stopped by the person left, to run again. */
  | { kind: 'found'; source: ImportSource; stopped?: string }
  | {
      kind: 'importing';
      progress: importOperations.ImportProgress | null;
      /** Asking whether to stop, or stopped and waiting for the step running to end. */
      stop?: 'asking' | 'stopping';
    }
  | { kind: 'done'; summary: importOperations.ImportSummary };

/** A picked folder's files, its own name taken off their paths, as an export's. */
function folderFiles(list: FileList): ImportFile[] {
  const files: ImportFile[] = [];
  for (const file of list) {
    const path = cleanPath(file.webkitRelativePath.split('/').slice(1).join('/'));
    if (path === null) continue;
    files.push({
      path,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    });
  }
  return files;
}

/**
 * Import an Obsidian vault or a Joplin export into a space, or a folder of
 * it: a vault as its folder or a zip of it, a JEX file, or a Markdown +
 * Front Matter export as its folder or a zip of it. It reads the files
 * first, asks which app they came from when they don't say, and says what
 * it found, then makes the folders and pages (`importNotes`), showing how
 * far it has got. A click outside never closes it. While importing,
 * Cancel, Escape and the close button ask first, since stopping leaves the
 * pages not saved yet as empty drafts; stopped, it says how many, and stays
 * open to import again, which finishes an import cut short and changes
 * nothing already imported. The import also stops, silently, if the dialog
 * goes (leaving the space, or locking). At the end it says what it made,
 * and lists links it couldn't rewrite and notes left out.
 */
export function ImportDialog({
  spaceId,
  importing,
  onOpenChange,
}: {
  spaceId: SpaceId;
  /** Null while closed. */
  importing: Importing | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const [stage, setStage] = useState<Stage>({ kind: 'choose' });
  const [error, setError] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const opened = importing === null ? null : `${importing.folderId}`;
  useEffect(() => {
    if (opened === null) return;
    setStage({ kind: 'choose' });
    setError(null);
    // Closing the dialog, or leaving the space, stops the import, with nothing to say so.
    return () => {
      running.current?.abort();
      running.current = null;
    };
  }, [opened]);
  useEffect(() => {
    // Not in React's attribute types: set on the element itself.
    if (folderInput.current) folderInput.current.webkitdirectory = true;
  });

  const read = async (files: () => Promise<ImportFile[]>, from?: ImportFrom) => {
    setError(null);
    setStage({ kind: 'reading' });
    try {
      const listed = await files();
      const app = from ?? (await importFromOf(listed));
      if (app === null) {
        setStage({ kind: 'ask', files: listed });
        return;
      }
      const source = await readImport(listed, app);
      if (source.notes.length === 0 && source.encrypted === 0) {
        setError(app === 'obsidian' ? t('import.noObsidian') : t('import.noJoplin'));
        setStage({ kind: 'choose' });
        return;
      }
      setStage({ kind: 'found', source });
    } catch (caught) {
      setError(errorMessage(caught));
      setStage({ kind: 'choose' });
    }
  };

  const start = async (target: Importing, source: ImportSource) => {
    const controller = new AbortController();
    running.current = controller;
    setError(null);
    setStage({ kind: 'importing', progress: null });
    try {
      const summary = await importOperations.importNotes(ctx, {
        scope: { spaceId, ...(target.folderId === null ? {} : { folderId: target.folderId }) },
        source,
        onProgress: (progress) => {
          // An answer pending to Stop importing? stays: progress only moves on under it.
          if (!controller.signal.aborted) {
            setStage((now) => ({
              ...(now.kind === 'importing' ? now : {}),
              kind: 'importing',
              progress,
            }));
          }
        },
        signal: controller.signal,
      });
      if (running.current === controller) setStage({ kind: 'done', summary });
    } catch (caught) {
      // Gone with the dialog: nobody to tell.
      if (running.current !== controller) return;
      if (caught instanceof importOperations.ImportStopped) {
        setStage({ kind: 'found', source, stopped: stoppedStatus(caught.unfinished) });
        return;
      }
      setError(t('import.failed', { error: errorMessage(caught) }));
      setStage({ kind: 'found', source });
    } finally {
      if (running.current === controller) running.current = null;
    }
  };

  const busy = stage.kind === 'reading' || stage.kind === 'importing';
  const { progress, stop } =
    stage.kind === 'importing' ? stage : { progress: null, stop: undefined };
  // Asked whether to stop, the safe answer has the focus, for Enter.
  const asking = stop === 'asking';
  useEffect(() => {
    if (asking) keepButton.current?.focus();
  }, [asking]);
  const ask = () => {
    if (stage.kind === 'importing' && !stage.stop) setStage({ ...stage, stop: 'asking' });
  };
  const keepGoing = () => {
    if (stage.kind === 'importing' && stage.stop === 'asking')
      setStage({ kind: 'importing', progress: stage.progress });
  };
  const stopNow = () => {
    if (stage.kind !== 'importing') return;
    setStage({ ...stage, stop: 'stopping' });
    running.current?.abort();
  };
  return (
    <Dialog open={importing !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="grid gap-4"
        closesOnBackdrop={false}
        onDismiss={stage.kind === 'importing' ? (stop === 'asking' ? keepGoing : ask) : undefined}
      >
        <DialogHeader>
          <DialogTitle>
            <Trans
              t={t}
              i18nKey="import.title"
              components={{ 1: <NameTag text={importing?.name ?? ''} /> }}
            />
          </DialogTitle>
          <DialogDescription>{t('import.description')}</DialogDescription>
        </DialogHeader>
        {(stage.kind === 'choose' || stage.kind === 'reading') && (
          <>
            <p className="text-sm text-muted-foreground">{t('import.how')}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                {t('import.chooseFile')}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => folderInput.current?.click()}
              >
                {t('import.chooseFolder')}
              </Button>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".jex,.zip,.tar"
              hidden
              aria-label={t('import.fileLabel')}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file && file.size > MAX_ARCHIVE_BYTES) {
                  setError(t('import.tooLarge'));
                } else if (file) {
                  void read(async () => archiveFiles(new Uint8Array(await file.arrayBuffer())));
                }
              }}
            />
            <input
              ref={folderInput}
              type="file"
              hidden
              aria-label={t('import.folderLabel')}
              onChange={(event) => {
                const list = event.currentTarget.files;
                const files = list ? folderFiles(list) : [];
                event.currentTarget.value = '';
                void read(async () => files);
              }}
            />
            {stage.kind === 'reading' && (
              <p role="status" className="flex items-center gap-2 text-sm font-bold">
                <Spinner />
                {t('import.reading')}
              </p>
            )}
          </>
        )}
        {stage.kind === 'ask' && (
          <div className="grid gap-2">
            <p className="text-sm font-bold">{t('import.askTitle')}</p>
            <p className="text-sm text-muted-foreground">{t('import.askNote')}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => void read(async () => stage.files, 'obsidian')}
              >
                {t('import.obsidian')}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void read(async () => stage.files, 'joplin')}
              >
                {t('import.joplin')}
              </Button>
            </div>
          </div>
        )}
        {stage.kind === 'found' && (
          <p role="status" className="text-sm font-bold">
            {stage.stopped ?? foundStatus(stage.source)}
          </p>
        )}
        {stage.kind === 'importing' && (
          <div className="grid gap-2">
            <p role="status" className="flex items-center gap-2 text-sm font-bold">
              <Spinner />
              {stop === 'stopping'
                ? t('import.stopping')
                : progress
                  ? importStatus(progress)
                  : t('import.starting')}
            </p>
            <div
              role="progressbar"
              aria-label={t('import.progressLabel')}
              aria-valuemin={0}
              aria-valuemax={progress?.total ?? 0}
              aria-valuenow={progress?.done ?? 0}
              className="h-2 overflow-hidden rounded-full bg-muted"
            >
              {/* Set through the CSSOM, which the style policy allows. */}
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{
                  width: `${progress && progress.total > 0 ? (100 * progress.done) / progress.total : 0}%`,
                }}
              />
            </div>
            {stop === 'asking' && (
              <div className="grid gap-1">
                <p className="text-sm font-bold">{t('import.stopTitle')}</p>
                <p className="text-sm text-muted-foreground">{t('import.stopNote')}</p>
              </div>
            )}
          </div>
        )}
        {stage.kind === 'done' && <Report summary={stage.summary} />}
        <ErrorLine error={error} />
        {stop === 'asking' ? (
          <DialogFooter>
            <Button variant="outline" onClick={stopNow}>
              {t('import.stop')}
            </Button>
            {/* The safe answer, as Enter or Escape gives it. */}
            <Button ref={keepButton} onClick={keepGoing}>
              {t('import.keep')}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <Button
              variant="outline"
              disabled={stop === 'stopping'}
              onClick={() => (stage.kind === 'importing' ? ask() : onOpenChange(false))}
            >
              {stage.kind === 'done' ? t('import.close') : t('import.cancel')}
            </Button>
            {(stage.kind === 'found' || stage.kind === 'importing') && (
              <Button
                disabled={busy}
                onClick={() =>
                  importing && stage.kind === 'found' && void start(importing, stage.source)
                }
              >
                {busy ? t('import.importing') : t('import.import')}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Says work is going on; holds still with reduced motion. */
function Spinner() {
  return (
    <LoaderCircle
      aria-hidden
      className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
    />
  );
}

/** What an import made, then each link it left as written and each note or file it left out. */
function Report({ summary }: { summary: importOperations.ImportSummary }) {
  const { t } = useT('shell');
  const { unresolved, skipped } = summary;
  return (
    <div className="grid gap-3">
      <p role="status" className="text-sm font-bold">
        {doneStatus(summary)}
      </p>
      {unresolved.length > 0 && (
        <section className="grid gap-1">
          <h3 className="text-sm font-bold">{t('import.report.links')}</h3>
          <p className="text-sm text-muted-foreground">{t('import.report.linksNote')}</p>
          <ul className="max-h-40 overflow-y-auto rounded-control bg-muted px-3 py-2 text-sm">
            {unresolved.map(({ path, link }, i) => (
              <li key={i} className="truncate">
                <Trans
                  t={t}
                  i18nKey="import.report.link"
                  components={{ 1: <NameTag text={path} />, 2: <NameTag text={link} /> }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {skipped.length > 0 && (
        <section className="grid gap-1">
          <h3 className="text-sm font-bold">{t('import.report.skipped')}</h3>
          <ul className="max-h-40 overflow-y-auto rounded-control bg-muted px-3 py-2 text-sm">
            {skipped.map(({ path, reason }, i) => (
              <li key={i} className="truncate">
                <Trans
                  t={t}
                  i18nKey="import.report.skip"
                  values={{ reason: skipReason(reason) }}
                  components={{ 1: <NameTag text={path} /> }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {summary.encrypted > 0 && (
        <p className="text-sm text-muted-foreground">{t('import.report.encrypted')}</p>
      )}
    </div>
  );
}
