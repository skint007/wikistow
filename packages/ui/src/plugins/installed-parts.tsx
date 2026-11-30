import { AlertTriangle } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { Standing } from './installed';

const TONES = {
  // A tint of the destructive colour over the card's, so the text keeps the card's contrast.
  attention: 'bg-[color-mix(in_srgb,var(--destructive)_12%,var(--card))]',
  update: 'bg-status-draft text-status-draft-foreground',
  plain: 'bg-card shadow-card',
};

/**
 * A notice in Settings → Installed, above the list or in a plugin's pane:
 * what it says, and the buttons that act on it. `attention` is for a
 * plugin that needs the person, `update` for a newer version waiting.
 * Its buttons are described by what it says (`describes`), so "Update…"
 * is read with the plugin it updates.
 */
export function Notice({
  tone = 'plain',
  children,
  actions,
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
  actions?: (describes: string) => ReactNode;
}) {
  const said = useId();
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card px-4 py-2.5 text-sm',
        TONES[tone],
      )}
    >
      {tone === 'attention' && (
        <AlertTriangle
          aria-hidden
          className="size-4 shrink-0 text-destructive"
          strokeWidth={1.75}
        />
      )}
      <div id={said} className="min-w-48 flex-1 wrap-anywhere">
        {children}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions(said)}</div>}
    </div>
  );
}

/**
 * One group of a plugin's pane in Settings → Installed, such as Runs on or
 * Page access: a card under a small uppercase heading. `label` names the
 * group where its heading alone doesn't say whose it is; `pill` sits
 * beside the heading.
 */
export function PaneCard({
  title,
  label,
  pill,
  className,
  children,
}: {
  title: string;
  label?: string;
  pill?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <section
      aria-label={label}
      aria-labelledby={label ? undefined : heading}
      className="rounded-card bg-card px-4 pt-3 pb-3.5 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <h3
          id={heading}
          className="text-xs font-bold tracking-wide text-muted-foreground uppercase"
        >
          {title}
        </h3>
        {pill}
      </div>
      <div className={cn('grid gap-2 text-sm', className)}>{children}</div>
    </section>
  );
}

/** A line of a card: what it is, a muted line about it, and its control on the right. */
export function PaneLine({
  name,
  note,
  children,
}: {
  name: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="min-w-40 flex-1">
        <div className="font-bold">{name}</div>
        {note && <div className="text-[13px] wrap-anywhere text-muted-foreground">{note}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

const STANDING: Record<Standing, { label: string; className: string }> = {
  installed: { label: 'Installed', className: 'bg-primary-soft text-primary-ink' },
  update: { label: 'Update', className: 'bg-status-draft text-status-draft-foreground' },
  attention: {
    label: 'Needs attention',
    className: 'bg-[color-mix(in_srgb,var(--destructive)_16%,transparent)] text-destructive',
  },
};

/**
 * How a plugin the person installed stands (`standingOf`), beside its name
 * wherever it is listed: Installed, Update when a newer version waits, or
 * Needs attention.
 */
export function StandingBadge({ standing }: { standing: Standing }) {
  const { label, className } = STANDING[standing];
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-md px-1.5 text-[10.5px] font-extrabold tracking-wider whitespace-nowrap uppercase',
        className,
      )}
    >
      {label}
    </span>
  );
}
