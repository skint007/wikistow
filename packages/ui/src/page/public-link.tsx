// Public links (ADR 0005): the dialog that turns a page's link on and off,
// the Publish confirmation for a page with one, and the marker that shows
// which pages are public. A readable copy goes up only from a button in
// one of these dialogs, never in the background.
import { publicLinkOperations, type pageOperations, type RevisionId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Globe } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { Trans } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { installationQuery } from '../api';
import { errorMessage } from '../errors';
import { connection } from '../data/connection';
import { dialogLinksQuery, publicLinksChanged, publicLinksQuery, treeQuery } from '../data/queries';
import { useRevisionQuery } from '../data/trust-now';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { i18n, useT } from '../i18n';
import { useClient } from '../vault/store';
import { diagramPng } from './diagrams';
import { publicLinkMessage } from './messages';
import { Named } from './named';

/** A version just published, which the Publish confirmation uploads without opening it again. */
type Published = NonNullable<
  NonNullable<Parameters<typeof publicLinkOperations.shareCopy>[2]>['published']
>;

/** The page's public link as the server lists it to this person, or null if it has none. */
export function usePublicLink(page: pageOperations.PageRef) {
  const ctx = useClient();
  const { data } = useQuery(publicLinksQuery(ctx, page.spaceId));
  return data?.find((link) => link.pageId === page.pageId) ?? null;
}

/** Said, rather than uploading, when a version shows values from other pages the dialog hadn't noted. */
const unnotedMessage = () => i18n.t('publicLink.unnoted', { ns: 'page' });

const fromOthers = (markdown: string | null | undefined) =>
  markdown == null ? null : publicLinkOperations.fromOtherPages(markdown);

/** Whether a copy of `markdown` shows anything of other pages. */
const showsOthers = (markdown: string | null | undefined) => {
  const shows = fromOthers(markdown);
  return !!shows && (shows.values || shows.lists);
};

/** Whether a copy of `markdown` shows something of other pages a note for `noted` doesn't say. */
const unnoted = (markdown: string, noted: string | null | undefined) => {
  const [shows, said] = [fromOthers(markdown), fromOthers(noted)];
  return !!shows && ((shows.values && !said?.values) || (shows.lists && !said?.lists));
};

/**
 * What a public copy of `markdown` shows of other pages, said where a copy
 * is made: anyone with the link can read it too, as it was at the publish.
 * Nothing while `markdown` isn't known, or shows nothing of them.
 */
function FromOtherPages({ markdown }: { markdown: string | null | undefined }) {
  const { t } = useT('page');
  const shows = useMemo(() => fromOthers(markdown), [markdown]);
  if (!shows || (!shows.values && !shows.lists)) return null;
  const what = shows.values && shows.lists ? 'valuesAndLists' : shows.values ? 'values' : 'lists';
  return (
    <p role="note" className="rounded-control bg-muted p-3 text-sm">
      <Trans t={t} i18nKey={`publicLink.fromOthers.${what}`} components={{ strong: <strong /> }} />
    </p>
  );
}

/**
 * The page's published version's Markdown, once opened, or null if it has
 * none this app can read; `settled` once that is known, so nothing goes up
 * before the dialog can say what the copy shows. A version that doesn't
 * open can't be uploaded either.
 */
function usePublishedMarkdown(page: pageOperations.PageRef, head: RevisionId | null | undefined) {
  const ctx = useClient();
  const { data, isError } = useQuery({
    ...useRevisionQuery(ctx, page, 'published', head ?? ('' as RevisionId)),
    enabled: !!head,
  });
  if (head === undefined) return { markdown: null, settled: false };
  if (head === null || isError) return { markdown: null, settled: true };
  if (!data) return { markdown: null, settled: false };
  return {
    markdown: data.opened.kind === 'current' ? data.opened.payload.markdown : null,
    settled: true,
  };
}

/** Load the space's public links again, after this person changed one. */
function useRefreshLinks(page: pageOperations.PageRef) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  return () => publicLinksChanged(queryClient, publicLinksQuery(ctx, page.spaceId).queryKey);
}

/** The small globe that marks a page with a public link, in the tree and on the page. */
export function PublicMarker({ className }: { className?: string }) {
  const { t } = useT('page');
  return (
    <span
      data-hint={t('publicLink.marker')}
      className={cn('shrink-0 text-muted-foreground', className)}
    >
      <Globe aria-hidden className="size-3.5" strokeWidth={1.75} />
      <span className="sr-only">{t('publicLink.marker')}</span>
    </span>
  );
}

/**
 * Share public link…: before the first link, what a link means and a
 * button that turns it on and uploads the published version; with one,
 * the link, Copy link, Turn off the link, and Update public page when the
 * public page is out of date. For people who can publish the page.
 */
export function PublicLinkDialog({
  page,
  title,
  open,
  onOpenChange,
}: {
  page: pageOperations.PageRef;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { locked, hold } = useHoldOpen();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent locked={locked}>
        <HoldOpen value={hold}>
          <LinkSteps page={page} title={title} onClose={() => onOpenChange(false)} />
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

function LinkSteps({
  page,
  title,
  onClose,
}: {
  page: pageOperations.PageRef;
  title: string;
  onClose: () => void;
}) {
  const ctx = useClient();
  const { t } = useT('page');
  // A link is offered, or offered to be turned on, only from this dialog's
  // own answer, once it has come and stands: never from an earlier list
  // while a check runs or after one failed. A link turned off could be
  // copied from it, and a public page be taken for private.
  const links = useQuery(dialogLinksQuery(ctx, page.spaceId, useId()));
  const listed = links.isSuccess && !links.isFetching ? links.data : undefined;
  // Unpublished while the dialog is open: it can have no link now.
  const { data: tree } = useQuery(treeQuery(ctx, page.spaceId));
  const publishedHead = tree?.pages.find((p) => p.id === page.pageId)?.publishedHead;
  const unpublished = publishedHead === null;
  const opened = usePublishedMarkdown(page, publishedHead);
  // A version opened to upload that the note hadn't been worked out from, once shown.
  const [seen, setSeen] = useState<{ revisionId: RevisionId; markdown: string } | null>(null);
  const showsSeen = !!seen && (seen.revisionId !== publishedHead || opened.markdown === null);
  const published = showsSeen ? { markdown: seen.markdown, settled: true } : opened;
  // The note on screen was worked out from this version: only the one it
  // shows, so a version published meanwhile never goes up under another's note.
  const noted = (revisionId: RevisionId) =>
    showsSeen
      ? seen.revisionId === revisionId
      : revisionId === publishedHead && opened.markdown !== null;
  const refresh = useRefreshLinks(page);
  const { busy, error, run } = useAction(publicLinkMessage);
  // What's running, said as it goes.
  const [step, setStep] = useState<string | null>(null);
  const link = listed?.find((each) => each.pageId === page.pageId);

  // Each ends by loading the links again, so a link turned on whose upload failed shows as on.
  const upload = (turnOn: boolean) =>
    run(async () => {
      try {
        // Opened first, so a version this app can't read turns no link on.
        const published = await publicLinkOperations.openPublished(ctx, page);
        // The version the note was worked out from may not be this one.
        const { markdown } = published.payload;
        if (showsOthers(markdown) && !noted(published.revisionId)) {
          setSeen({ revisionId: published.revisionId, markdown });
          throw new Error(unnotedMessage());
        }
        if (turnOn) {
          setStep(t('publicLink.step.turningOn'));
          await publicLinkOperations.turnOn(ctx, page.pageId);
        }
        setStep(t('publicLink.step.uploading'));
        await publicLinkOperations.shareCopy(ctx, page, { published, drawDiagram: diagramPng });
      } finally {
        setStep(null);
        await refresh();
      }
    });
  const turnOff = () =>
    run(async () => {
      try {
        setStep(t('publicLink.step.turningOff'));
        await publicLinkOperations.turnOff(ctx, page.pageId);
        onClose();
      } finally {
        setStep(null);
        await refresh();
      }
    });

  const status = (
    <>
      {step && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {step}
        </p>
      )}
      <ErrorLine error={error} />
    </>
  );

  if (!listed) {
    const failed = links.isError && !links.isFetching;
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>
            <Trans t={t} i18nKey="publicLink.title" components={{ name: <Named text={title} /> }} />
          </DialogTitle>
          <DialogDescription>
            {failed
              ? t('publicLink.unchecked', { why: errorMessage(links.error) })
              : t('publicLink.checking')}
          </DialogDescription>
        </DialogHeader>
        {status}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('publicLink.close')}
          </Button>
          {failed && (
            <Button
              disabled={busy}
              // Offline, asked whether the server is back first, as nothing goes until then.
              onClick={() => void connection.check().then(() => links.refetch())}
            >
              {t('publicLink.tryAgain')}
            </Button>
          )}
        </DialogFooter>
      </div>
    );
  }

  if (!link && unpublished) {
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>
            <Trans t={t} i18nKey="publicLink.title" components={{ name: <Named text={title} /> }} />
          </DialogTitle>
          <DialogDescription>{t('publicLink.unpublished')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('publicLink.close')}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (!link) {
    return (
      <div className="grid gap-4">
        <DialogHeader>
          <DialogTitle>
            <Trans
              t={t}
              i18nKey="publicLink.share.title"
              components={{ name: <Named text={title} /> }}
            />
          </DialogTitle>
          <DialogDescription>{t('publicLink.share.description')}</DialogDescription>
        </DialogHeader>
        <p role="note" className="rounded-control bg-muted p-3 text-sm">
          <Trans
            t={t}
            i18nKey="publicLink.share.readableCopy"
            components={{ strong: <strong /> }}
          />
        </p>
        <FromOtherPages markdown={published.markdown} />
        {status}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('publicLink.cancel')}
          </Button>
          <Button disabled={busy || !published.settled} onClick={() => void upload(true)}>
            {t('publicLink.share.turnOn')}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans t={t} i18nKey="publicLink.title" components={{ name: <Named text={title} /> }} />
        </DialogTitle>
        <DialogDescription>{t('publicLink.on.description')}</DialogDescription>
      </DialogHeader>
      {link.id ? (
        <LinkField id={link.id} />
      ) : (
        <p className="text-sm text-muted-foreground">{t('publicLink.on.hidden')}</p>
      )}
      {!link.live && (
        <div role="note" className="grid justify-items-start gap-2 rounded-control bg-muted p-3">
          <p className="text-sm">
            <Trans t={t} i18nKey="publicLink.on.outOfDate" components={{ strong: <strong /> }} />
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !published.settled}
            onClick={() => void upload(false)}
          >
            {t('publicLink.update')}
          </Button>
        </div>
      )}
      <FromOtherPages markdown={published.markdown} />
      <p className="text-sm text-muted-foreground">{t('publicLink.on.offNote')}</p>
      {status}
      <DialogFooter>
        <Button variant="destructive" disabled={busy} onClick={() => void turnOff()}>
          {t('publicLink.on.turnOff')}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('publicLink.on.done')}
        </Button>
      </DialogFooter>
    </div>
  );
}

/**
 * The link as `<origin>/p/<id>`, by the server's own origin, which the
 * desktop app isn't on. Empty, with nothing to copy, until that is known.
 */
function LinkField({ id }: { id: string }) {
  const { data } = useQuery(installationQuery);
  const url = data ? `${data.origin}/p/${id}` : '';
  const [copied, setCopied] = useState(false);
  const { t } = useT('page');
  return (
    <div className="flex gap-2">
      <Input
        readOnly
        aria-label={t('publicLink.marker')}
        value={url}
        className="font-mono text-sm"
      />
      <Button
        variant="outline"
        disabled={!url}
        onClick={() =>
          void navigator.clipboard.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? <Check strokeWidth={1.75} /> : <Copy strokeWidth={1.75} />}
        {copied ? t('publicLink.copied') : t('publicLink.copyLink')}
      </Button>
    </div>
  );
}

/**
 * Publish on a page with a public link asks first, then publishes and
 * uploads the version just published at once. If the upload fails, the
 * page stays published, and the dialog offers to try the upload again.
 * `onDone` runs once it closes after a publish.
 */
export function PublishWithLinkDialog({
  page,
  title,
  markdown,
  open,
  onOpenChange,
  publish,
  onDone,
}: {
  page: pageOperations.PageRef;
  title: string;
  /** The draft as it is when Publish is clicked, for what the copy will show; the version published once it is. */
  markdown?: string | null | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Publish the draft, answering the version published. */
  publish: () => Promise<Published>;
  onDone: () => void;
}) {
  const { locked, hold } = useHoldOpen();
  // The version published, kept while its upload is tried again.
  const [published, setPublished] = useState<Published | null>(null);
  useEffect(() => {
    if (open) setPublished(null);
  }, [open]);
  const close = () => {
    onOpenChange(false);
    if (published) onDone();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent locked={locked}>
        <HoldOpen value={hold}>
          <PublishSteps
            page={page}
            title={title}
            markdown={published?.payload.markdown ?? markdown}
            published={published}
            publish={async () => {
              const version = await publish();
              setPublished(version);
              return version;
            }}
            onUploaded={() => {
              onOpenChange(false);
              onDone();
            }}
            onClose={close}
          />
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

function PublishSteps({
  page,
  title,
  markdown,
  published,
  publish,
  onUploaded,
  onClose,
}: {
  page: pageOperations.PageRef;
  title: string;
  markdown: string | null | undefined;
  published: Published | null;
  publish: () => Promise<Published>;
  onUploaded: () => void;
  onClose: () => void;
}) {
  const ctx = useClient();
  const { t } = useT('page');
  const refresh = useRefreshLinks(page);
  const { busy, error, run } = useAction(errorMessage);
  const [step, setStep] = useState<string | null>(null);
  // Once the page is published again, its link is off, or the person can't
  // publish it, the version kept here can't be sent: only Close is left.
  const [stale, setStale] = useState(false);
  const confirm = () =>
    run(async () => {
      let version = published;
      if (!version) {
        setStep(t('publicLink.step.publishing'));
        try {
          version = await publish();
        } finally {
          setStep(null);
        }
        // Published, but its copy waits until the note is on screen for it.
        if (unnoted(version.payload.markdown, markdown)) {
          throw new Error(t('publicLink.publishedUnnoted'));
        }
      }
      setStep(t('publicLink.step.updating'));
      try {
        await publicLinkOperations.shareCopy(ctx, page, {
          published: version,
          drawDiagram: diagramPng,
        });
      } catch (caught) {
        // A newer publication can't be sent from here, which has only this one.
        const code = caught instanceof ApiError ? caught.code : null;
        setStale(code === 'stale-head' || code === 'not-found' || code === 'forbidden');
        const why =
          code === 'stale-head' || code === 'not-found'
            ? t('publicLink.changedMeanwhile')
            : publicLinkMessage(caught);
        throw new Error(t('publicLink.notUpdated', { why }), {
          cause: caught,
        });
      } finally {
        setStep(null);
        await refresh();
      }
      onUploaded();
    });
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans
            t={t}
            i18nKey="publicLink.publish.title"
            components={{ name: <Named text={title} /> }}
          />
        </DialogTitle>
        <DialogDescription>{t('publicLink.publish.description')}</DialogDescription>
      </DialogHeader>
      <FromOtherPages markdown={markdown} />
      {step && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {step}
        </p>
      )}
      <ErrorLine error={error} />
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {published ? t('publicLink.close') : t('publicLink.cancel')}
        </Button>
        {!stale && (
          <Button disabled={busy} onClick={() => void confirm()}>
            {published ? t('publicLink.update') : t('publicLink.publish.button')}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}
