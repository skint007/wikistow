import {
  Banner,
  CoverIcon,
  CoverSymbol,
  pageMerge,
  PageEmoji,
  type AttachmentRef,
  type ClientContext,
  type pageOperations,
  type PagePayload,
} from '@wikistow/client';
import { pageRoutes } from '@wikistow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Picture } from '@/components/symbol-icon';
import { cn } from '@/lib/utils';
import { decryptedQuery } from '../attachments';
import { coverStyle } from '../cover/cover-style';
import {
  fieldLine,
  foldSame,
  keptChoices,
  mergeKind,
  offerOf,
  overlapPlace,
  summaryOf,
  theirsValues,
  typedAt,
  typedPlaces,
  type TypedAt,
  yoursValues,
  type Choice,
  type Choices,
  type Theirs,
  type Yours,
} from './merge-model';
import { useT } from '../../i18n';

type Merge = pageMerge.Merge;
type Overlap = pageMerge.Overlap;
type Review = pageMerge.Review;

const YOU: Yours = { kind: 'you' };

const MONO = 'font-mono text-[13px] leading-relaxed whitespace-pre-wrap wrap-anywhere';

/**
 * Where the merge view finds the pictures a banner or icon overlap shows:
 * the page's draft attachments, decrypted here, or asked for (`url`), as
 * the phone's editor asks its app for them.
 */
export type MergePictures =
  | {
      ctx: ClientContext;
      page: pageOperations.PageRef;
      attachments: readonly AttachmentRef[];
    }
  | {
      url: (ref: AttachmentRef) => Promise<string | null>;
      attachments: readonly AttachmentRef[];
    };

/**
 * Review of a note in a live session (ADR 0015 decision 8): the merge
 * view offers only the parts the note names, ours being the live page,
 * and hands the choices to `onApply` as they are, with no review step,
 * since they go in as changes to those parts alone.
 */
export type ReviewMode = {
  onApply: (merge: Merge, choices: Choices) => void;
};

/**
 * Merging the person's edit with theirs (ADR 0013, decisions 6 and 7), in
 * place of the editor: choosing at each place both changed, then reviewing
 * what saving changes in theirs. Nothing is saved before **Save merged
 * draft**, which hands the payload to `onSave`; **Cancel** leaves
 * everything as it was. A merge that keeps more files than a version may
 * list can't be saved (#1291). Where no choice would change that, it says so
 * at once, with nothing to choose, before the person does work it would
 * lose. Nothing is dropped for them, as a file of theirs that no version
 * lists yet would be gone for good. With `review`, Review of a live session's note.
 * `yours` names the side merged in, by default the person's own.
 */
export function MergeView({
  merge: merged,
  theirs,
  yours = YOU,
  pictures,
  onSave,
  onCancel,
  review: reviewMode,
  onTyped,
}: {
  merge: Merge;
  theirs: Theirs;
  yours?: Yours;
  pictures: MergePictures;
  onSave: (payload: PagePayload) => void;
  onCancel: () => void;
  review?: ReviewMode;
  /**
   * What the person typed in **Edit…** so far (`typedPlaces`), each time it
   * changes, for a host that keeps it should the merge go unsaved, as the
   * phone's recovery does (#1290).
   */
  onTyped?: (typed: { place: string; text: string }[]) => void;
}) {
  const { t } = useT('editor');
  const named = { ...theirsValues(theirs), ...yoursValues(yours) };
  // With nothing to choose, straight to the review.
  const [state, setState] = useState(() => {
    const resolved = merged.overlaps.length === 0 ? pageMerge.resolve(merged, {}) : null;
    return {
      merge: resolved?.ok === false ? resolved.merge : merged,
      review: resolved?.ok ? resolved : null,
      unfit: resolved?.ok === false,
    };
  });
  const [choices, setChoices] = useState<Choices>({});
  const { merge, review } = state;
  // More files than a version may list: whatever is chosen, or as chosen.
  const max = pageRoutes.MAX_ATTACHMENTS;
  const reviewing = reviewMode !== undefined;
  const fewest = useMemo(() => (reviewing ? 0 : pageMerge.fewestFiles(merge)), [merge, reviewing]);
  const files = Math.max(fewest, review?.payload.attachments.length ?? 0);
  const canGoBack = merge.overlaps.length > 0;
  const tooMany =
    files <= max
      ? null
      : fewest <= max && canGoBack
        ? t('merge.tooManyFiles.back', { files, max })
        : yours.kind === 'you'
          ? t('merge.tooManyFiles.cancel', { files, max })
          : t('merge.tooManyFiles.askAgain', { files, max });
  const heading = useRef<HTMLHeadingElement>(null);
  const step = review ? 'review' : 'choose';
  useLayoutEffect(() => heading.current?.focus(), [step]);

  const toReview = () => {
    // Review puts the choices in part by part, with no review of the whole,
    // and within a second: one too large to settle here goes as chosen.
    let resolved: pageMerge.Resolved;
    try {
      resolved = reviewMode
        ? pageMerge.withinTime(1_000, () => pageMerge.resolve(merge, choices, { review: false }))
        : pageMerge.resolve(merge, choices);
    } catch {
      return reviewMode?.onApply(merge, choices);
    }
    if (resolved.ok && reviewMode) reviewMode.onApply(merge, choices);
    else if (resolved.ok) setState({ merge, review: resolved, unfit: false });
    else {
      // Some blocks didn't read as chosen where they went: choose there.
      setChoices(keptChoices(resolved.merge, choices));
      setState({ merge: resolved.merge, review: null, unfit: true });
    }
  };
  const chosen = merge.overlaps.filter((overlap) => choices[overlap.id] !== undefined).length;
  // What was typed in each place's Edit…, by overlap, kept as its card keeps it.
  const [typed, setTyped] = useState<Readonly<Record<string, TypedAt>>>({});
  const typedTo = useRef(onTyped);
  typedTo.current = onTyped;
  useEffect(() => {
    typedTo.current?.(typedPlaces(t, merge, typed));
  }, [t, merge, typed]);

  return (
    <section aria-labelledby="merge-heading" className="grid gap-4">
      <div className="grid gap-2">
        <h2
          id="merge-heading"
          ref={heading}
          tabIndex={-1}
          className="text-xl font-extrabold outline-none"
        >
          {reviewMode
            ? t(`merge.reviewHeading.${theirs.kind}`, named)
            : t(`merge.heading.${yours.kind}.${mergeKind(theirs)}`, named)}
        </h2>
        <ol
          aria-label={t('merge.steps')}
          className={cn('flex gap-2 text-sm', (reviewMode || fewest > max) && 'hidden')}
        >
          {(['choose', 'review'] as const).map((name, index) => (
            <li
              key={name}
              aria-current={step === name ? 'step' : undefined}
              className={cn(
                'rounded-full px-3 py-0.5',
                step === name ? 'bg-primary-soft font-bold text-primary-ink' : 'bg-muted',
              )}
            >
              {index + 1} · {t(`merge.${name}`)}
            </li>
          ))}
        </ol>
      </div>
      {fewest > max ? (
        <>
          <p role="alert" className="text-sm text-destructive">
            {tooMany}
          </p>
          <div className="flex justify-end border-t pt-3">
            <Button variant="outline" onClick={onCancel}>
              {t('merge.cancel')}
            </Button>
          </div>
        </>
      ) : review ? (
        <ReviewStep
          review={review.review}
          summary={merge.overlaps.length === 0 ? summaryOf(t, merge, theirs, yours) : null}
          theirs={theirs}
          onBack={canGoBack ? () => setState({ ...state, review: null }) : null}
          onCancel={onCancel}
          onSave={() => onSave(review.payload)}
          tooMany={tooMany}
        />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {state.unfit
              ? t('merge.unfit')
              : reviewMode
                ? t('merge.reviewIntro')
                : summaryOf(t, merge, theirs, yours)}
          </p>
          <ol className="grid gap-3">
            {merge.overlaps.map((overlap, index) => (
              <OverlapCard
                key={overlap.id}
                overlap={overlap}
                number={t('merge.number', { number: index + 1, total: merge.overlaps.length })}
                theirs={theirs}
                yours={yours}
                pictures={pictures}
                live={reviewMode !== undefined}
                choice={choices[overlap.id]}
                onChoose={(choice) => setChoices((before) => ({ ...before, [overlap.id]: choice }))}
                onTyped={(text) =>
                  setTyped((before) => ({
                    ...before,
                    [overlap.id]: typedAt(t, merge, overlap, text),
                  }))
                }
              />
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <p className="text-sm text-muted-foreground">
              {t('merge.chosen', { chosen, total: merge.overlaps.length })}
            </p>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" onClick={onCancel}>
                {t('merge.cancel')}
              </Button>
              <Button disabled={chosen < merge.overlaps.length} onClick={toReview}>
                {reviewMode ? t('merge.apply') : t('merge.reviewDraft')}
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/** One place both changed: yours and theirs side by side, and the choices it offers. */
function OverlapCard({
  overlap,
  number,
  theirs,
  yours,
  pictures,
  live = false,
  choice,
  onChoose,
  onTyped,
}: {
  overlap: Overlap;
  number: string;
  theirs: Theirs;
  yours: Yours;
  pictures: MergePictures;
  /** Ours is the live page, as Review shows it. */
  live?: boolean;
  choice: Choice | undefined;
  onChoose: (choice: Choice) => void;
  /** Text typed in Edit…, kept by the view whichever choice is pressed later. */
  onTyped?: (text: string) => void;
}) {
  const { t } = useT('editor');
  const named = { ...theirsValues(theirs), ...yoursValues(yours) };
  // What was typed in Edit…, kept while another choice is tried.
  const [edited, setEdited] = useState<string | null>(null);
  const place = overlapPlace(t, overlap);
  const label = [place, number].filter(Boolean).join(' · ');
  const unfit = overlap.part === 'body' && !overlap.fits;
  const offered = (offer: pageMerge.Offer) => overlap.offers.includes(offer);
  const editing = choice !== undefined && offerOf(choice) === 'edit';
  const button = (offer: pageMerge.Offer, text: string, make: () => Choice) =>
    offered(offer) && (
      <ChoiceButton
        pressed={choice !== undefined && offerOf(choice) === offer}
        onClick={() => onChoose(make())}
      >
        {text}
      </ChoiceButton>
    );
  const draft = 'draft' in overlap ? overlap.draft : '';

  return (
    <li aria-label={label} className="grid gap-2 rounded-control border p-3">
      <p className="text-sm text-muted-foreground">{label}</p>
      {unfit && <p className="text-sm">{t('merge.overlapUnfit')}</p>}
      {overlap.part === 'body' && overlap.before !== null && (
        <p className={cn(MONO, 'text-muted-foreground')}>{overlap.before}</p>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Side title={live ? t('merge.livePage') : t(`merge.side.${yours.kind}`, named)}>
          <Value overlap={overlap} side="yours" pictures={pictures} />
        </Side>
        <Side title={t(`merge.side.${theirs.kind}`, named)}>
          <Value overlap={overlap} side="theirs" pictures={pictures} />
        </Side>
      </div>
      {editing && (
        <textarea
          aria-label={t('merge.editPlace', { place: label })}
          value={typeof choice === 'object' ? choice.edit : ''}
          spellCheck={false}
          onChange={(event) => {
            setEdited(event.target.value);
            onTyped?.(event.target.value);
            onChoose({ edit: event.target.value });
          }}
          className={cn(
            MONO,
            'field-sizing-content min-h-16 w-full resize-y rounded-control border border-input bg-background px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring',
          )}
        />
      )}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {button(
          'yours',
          live ? t('merge.keepLive') : t(`merge.use.${yours.kind}`, named),
          () => 'yours',
        )}
        {button('theirs', t(`merge.use.${theirs.kind}`, named), () => 'theirs')}
        {button('both', t('merge.useBoth'), () => 'both')}
        {button('edit', editing ? t('merge.edited') : t('merge.edit'), () => ({
          edit: edited ?? draft,
        }))}
      </div>
    </li>
  );
}

function ChoiceButton({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(pressed && 'border-primary bg-primary-soft text-primary-ink')}
    >
      {pressed && <Check aria-hidden />}
      {children}
    </Button>
  );
}

function Side({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1 rounded-control bg-muted p-3">
      <p className="text-sm font-bold">{title}</p>
      {children}
    </div>
  );
}

/** One side of an overlap: its text with the words it changed from the base marked, or its picture. */
function Value({
  overlap,
  side,
  pictures,
}: {
  overlap: Overlap;
  side: 'yours' | 'theirs';
  pictures: MergePictures;
}) {
  const { t } = useT('editor');
  switch (overlap.part) {
    case 'banner':
    case 'icon':
      return <CoverValue part={overlap.part} value={overlap[side]} pictures={pictures} />;
    case 'data':
      return (
        <p className={MONO}>
          {overlap[side] === null ? t('merge.none') : JSON.stringify(overlap[side], null, 1)}
        </p>
      );
    default:
      return (
        <p className={MONO}>
          {overlap[side] === '' ? (
            <span className="font-sans text-muted-foreground">{t('merge.nothingHere')}</span>
          ) : (
            <Marked marks={pageMerge.wordMarks(overlap.base, overlap[side])} />
          )}
        </p>
      );
  }
}

/** Text with its added and taken out words marked. */
function Marked({ marks }: { marks: readonly pageMerge.Mark[] }) {
  return marks.map((mark, index) =>
    mark.change === 'added' ? (
      <ins key={index} className="bg-diff-added text-diff-added-foreground no-underline">
        {mark.text}
      </ins>
    ) : mark.change === 'removed' ? (
      <del key={index} className="bg-diff-removed text-diff-removed-foreground line-through">
        {mark.text}
      </del>
    ) : (
      <span key={index}>{mark.text}</span>
    ),
  );
}

type Json = PagePayload['extensions'][string];

/** A banner or icon as the page would show it. */
function CoverValue({
  part,
  value,
  pictures,
}: {
  part: 'banner' | 'icon';
  value: Json | null;
  pictures: MergePictures;
}) {
  const banner = part === 'banner' ? Banner.safeParse(value) : null;
  const icon = part === 'icon' && isObject(value) ? value : null;
  const image = banner?.success
    ? banner.data.kind === 'image'
      ? banner.data.attachmentId
      : null
    : icon && CoverIcon.safeParse(icon.icon).data?.attachmentId;
  const ref = pictures.attachments.find((a) => a.id === image);
  return (
    <WithPicture pictures={pictures} attachment={ref}>
      {(url) => <Cover banner={banner} icon={icon} image={image} url={url} />}
    </WithPicture>
  );
}

/** A banner or icon, its picture at `url` once read. */
function Cover({
  banner,
  icon,
  image,
  url,
}: {
  banner: ReturnType<typeof Banner.safeParse> | null;
  icon: Record<string, Json> | null;
  image: string | null | undefined;
  url: string | undefined;
}) {
  const { t } = useT('editor');
  if (banner?.success)
    return (
      <div
        role="img"
        aria-label={t('merge.banner')}
        className="bg-cover-band h-12 w-full max-w-48 rounded-row"
        style={coverStyle(banner.data, url)}
      />
    );
  const emoji = icon && PageEmoji.safeParse(icon.emoji).data;
  const symbol = icon && CoverSymbol.safeParse(icon.symbol).data?.name;
  if (!emoji && !symbol && !image)
    return <p className="text-sm text-muted-foreground">{t('merge.none')}</p>;
  return (
    <span
      role="img"
      aria-label={t('merge.icon')}
      className="grid size-10 place-items-center text-2xl"
    >
      <Picture image={url ?? null} symbol={symbol ?? null} emoji={emoji ?? null} />
    </span>
  );
}

/** `children` drawn with the address of `attachment`'s picture, once it is read; none without one. */
function WithPicture({
  pictures,
  attachment,
  children,
}: {
  pictures: MergePictures;
  attachment: AttachmentRef | undefined;
  children: (url: string | undefined) => ReactNode;
}) {
  return 'url' in pictures ? (
    <AskedPicture ask={pictures.url} attachment={attachment}>
      {children}
    </AskedPicture>
  ) : (
    <DecryptedPicture pictures={pictures} attachment={attachment}>
      {children}
    </DecryptedPicture>
  );
}

function DecryptedPicture({
  pictures,
  attachment,
  children,
}: {
  pictures: Extract<MergePictures, { ctx: ClientContext }>;
  attachment: AttachmentRef | undefined;
  children: (url: string | undefined) => ReactNode;
}) {
  const { data: url } = useQuery(
    decryptedQuery({ ctx: pictures.ctx, page: pictures.page, audience: 'draft' }, attachment),
  );
  return children(url);
}

function AskedPicture({
  ask,
  attachment,
  children,
}: {
  ask: (ref: AttachmentRef) => Promise<string | null>;
  attachment: AttachmentRef | undefined;
  children: (url: string | undefined) => ReactNode;
}) {
  const [answer, setAnswer] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!attachment) return;
    let current = true;
    void ask(attachment).then(
      (url) => current && setAnswer({ id: attachment.id, url }),
      () => current && setAnswer({ id: attachment.id, url: null }),
    );
    return () => {
      current = false;
    };
  }, [ask, attachment]);
  return children(answer && answer.id === attachment?.id ? (answer.url ?? undefined) : undefined);
}

const isObject = (value: Json | null): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What saving changes in theirs, block by block: changed blocks with their
 * words marked, added ones in green, taken out ones in red, and unchanged
 * runs folded.
 */
function ReviewStep({
  review,
  summary,
  theirs,
  onBack,
  onCancel,
  onSave,
  tooMany,
}: {
  review: Review;
  summary: string | null;
  theirs: Theirs;
  onBack: (() => void) | null;
  onCancel: () => void;
  onSave: () => void;
  /** Why it can't be saved, where it keeps more files than a version may list. */
  tooMany: string | null;
}) {
  const { t } = useT('editor');
  const { lines, fields } = review;
  const changes = lines.some((line) => line.kind !== 'same') || fields.length > 0;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {summary && `${summary} `}
        {t(
          `merge.saving.${changes ? 'changes' : 'nothing'}.${mergeKind(theirs)}`,
          theirsValues(theirs),
        )}
      </p>
      {changes && (
        <ol
          aria-label={t('merge.changes')}
          className="grid grid-cols-1 overflow-hidden rounded-control border bg-card text-[13px]"
        >
          {lines.map((line, index) => (
            <ReviewRow
              key={index}
              line={line}
              first={index === 0}
              last={index === lines.length - 1}
            />
          ))}
        </ol>
      )}
      {fields.length > 0 && (
        <ul className="grid gap-1 text-sm">
          {fields.map((field) => (
            <li key={field.part === 'data' ? `data:${field.namespace}` : field.part}>
              {fieldLine(t, field)}
            </li>
          ))}
        </ul>
      )}
      {tooMany && (
        <p role="alert" className="text-sm text-destructive">
          {tooMany}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
        {onBack && (
          <Button variant="outline" onClick={onBack}>
            {t('merge.back')}
          </Button>
        )}
        <Button variant="outline" onClick={onCancel}>
          {t('merge.cancel')}
        </Button>
        <Button disabled={tooMany !== null} onClick={onSave}>
          {t('merge.save')}
        </Button>
      </div>
    </>
  );
}

function ReviewRow({
  line,
  first,
  last,
}: {
  line: pageMerge.ReviewLine;
  first: boolean;
  last: boolean;
}) {
  const { t } = useT('editor');
  const [open, setOpen] = useState(false);
  const row = (sign: string, children: ReactNode, className?: string) => (
    <li className={cn('flex gap-3 px-3 py-0.5', className)}>
      <span aria-hidden className="w-3 shrink-0 font-mono text-muted-foreground">
        {sign}
      </span>
      <span className={cn(MONO, 'min-w-0 flex-1')}>{children}</span>
    </li>
  );
  switch (line.kind) {
    case 'changed':
      return row('~', <Marked marks={line.marks} />);
    case 'added':
      return row(
        '+',
        <ins className="no-underline">{line.text.replace(/\n+$/, '')}</ins>,
        'bg-diff-added text-diff-added-foreground',
      );
    case 'removed':
      return row(
        '−',
        <del className="no-underline">{line.text.replace(/\n+$/, '')}</del>,
        'bg-diff-removed text-diff-removed-foreground',
      );
    case 'same': {
      const { before, folded, after } = foldSame(line.text, { first, last });
      const shown = (lines: string[]) =>
        lines.length > 0 && row('', lines.join('\n'), 'text-subtle-foreground');
      return (
        <>
          {shown(before)}
          {folded.length > 0 &&
            (open ? (
              shown(folded)
            ) : (
              <li className="bg-muted">
                <button
                  type="button"
                  onClick={() => setOpen(true)}
                  className="w-full px-3 py-0.5 text-left text-xs text-muted-foreground hover:tint"
                >
                  {t('merge.unchanged', { count: folded.length })}
                </button>
              </li>
            ))}
          {shown(after)}
        </>
      );
    }
  }
}
