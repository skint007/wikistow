import { useLocation } from '@tanstack/react-router';
import { Info } from 'lucide-react';
import {
  Children,
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { desktop } from '../desktop';
import { useNeedsConnection } from '../shell/availability';
import { sectionOf, settingOf, type SectionId, type SettingId } from './sections';

/** What a setting kept on this device only is marked with. Unmarked settings follow the account. */
export const THIS_DEVICE = desktop ? 'This computer' : 'This browser';

/** The heading over a card of settings kept on this device only. */
export const ON_THIS_DEVICE = desktop ? 'On this computer' : 'On this browser';

export function ScopePill({ children = THIS_DEVICE }: { children?: ReactNode }) {
  return (
    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold whitespace-nowrap text-subtle-foreground">
      {children}
    </span>
  );
}

/**
 * A card of rows. `here` heads it "On this browser" or "On this computer",
 * for rows kept on this device only.
 */
export function SettingsCard({ here = false, children }: { here?: boolean; children: ReactNode }) {
  const heading = useId();
  return (
    <div
      role={here ? 'group' : undefined}
      aria-labelledby={here ? heading : undefined}
      className="grid gap-1.5"
    >
      {here && (
        <p
          id={heading}
          className="px-2 pt-1.5 text-xs font-bold tracking-wide text-muted-foreground uppercase"
        >
          {ON_THIS_DEVICE}
        </p>
      )}
      {/* Hidden while its rows have nothing to show yet, as one still loading. */}
      <div className="divide-y divide-border rounded-card bg-card shadow-card empty:hidden">
        {children}
      </div>
    </div>
  );
}

/**
 * One section's page in the pane beside the sidebar: its title and note
 * from `sections.ts`, then what it holds. `action` sits beside the title,
 * and `wide` lets a page of more than rows, such as a grid, use the whole pane.
 */
export function SettingsPage({
  id,
  action,
  wide = false,
  children,
}: {
  id: SectionId;
  action?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const heading = useId();
  const { title, note } = sectionOf(id);
  return (
    <section
      aria-labelledby={heading}
      className={cn('grid content-start gap-3 pb-10', !wide && 'max-w-[45rem]')}
    >
      <div className="flex flex-wrap items-center gap-2 px-1.5">
        <div className="min-w-48 flex-1">
          <h2 id={heading} className="text-[28px] leading-tight font-extrabold">
            {title}
          </h2>
          <p className="pt-1 text-sm text-muted-foreground">{note}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

type RowProps = {
  /**
   * Which setting this is, from `sections.ts`. The row takes its name from
   * there, and search finds the row on the page by it (`settingElement`).
   */
  id?: SettingId;
  /** In place of the setting's own name, or for a row that is no setting. */
  name?: ReactNode;
  /** One line of where the setting stands now. It describes the name's heading. */
  state?: ReactNode;
  /**
   * The fuller explanation, for a row whose control acts at once and so has
   * no form or dialog to say it in. It stays behind an info button beside
   * the name until asked for.
   */
  info?: ReactNode;
  /** Drawn before the name, such as the avatar. */
  icon?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  /** The row's dialog, which takes no room in the row. */
  dialog?: ReactNode;
};

/**
 * One setting in a card: its name, one line of its current state in muted
 * text, and its control. `children` go under it, such as a form that is open.
 */
export function SettingRow({ id, name, state, info, icon, action, children, dialog }: RowProps) {
  const stateId = useId();
  const infoId = useId();
  const [told, setTold] = useState(false);
  const setting = id ? settingOf(id) : null;
  const shownName = name ?? setting?.name;
  return (
    <div data-setting={id}>
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3">
        {icon}
        <div className="min-w-44 flex-1">
          <div className="flex items-center gap-1">
            <h3 aria-describedby={state ? stateId : undefined} className="font-bold">
              {shownName}
            </h3>
            {info && (
              <button
                type="button"
                aria-label={`About ${typeof shownName === 'string' ? shownName : (setting?.name ?? 'this setting')}`}
                aria-expanded={told}
                aria-controls={told ? infoId : undefined}
                onClick={() => setTold(!told)}
                className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:tint active:tint-strong aria-expanded:text-foreground"
              >
                <Info className="size-4" strokeWidth={1.75} />
              </button>
            )}
          </div>
          {state && (
            <div id={stateId} className="text-[13px] text-muted-foreground">
              {state}
            </div>
          )}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
      {info && told && (
        <p id={infoId} className="px-4 pb-3 text-[13px] text-muted-foreground">
          {info}
        </p>
      )}
      {/* Not for children that are all false, as a row's conditional notes can be. */}
      {Children.toArray(children).length > 0 && (
        <div className="grid gap-3 px-4 pb-4">{children}</div>
      )}
      {dialog}
    </div>
  );
}

/** The row of this setting on the page, or null where the section shown doesn't hold it. */
export const settingElement = (id: SettingId): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-setting="${id}"]`);

type Opened = {
  open: string | null;
  setOpen: (id: string | null) => void;
  /** What rows keep while Settings stays open (`useKeptInSettings`). */
  kept: Map<string, unknown>;
};

const OpenedContext = createContext<Opened | null>(null);
const NONE_OPEN: Opened = { open: null, setOpen: () => {}, kept: new Map() };

/** Which row's form is open, to close it or open another's in the same section. */
export const useOpenedRow = () => use(OpenedContext) ?? NONE_OPEN;

/**
 * State a row keeps for as long as Settings stays open, whichever section
 * shows: going to another section takes the row off the page, and what
 * can't be shown again, such as new backup codes, must still be there on
 * the way back. Leaving Settings drops it. Outside Settings it is plain state.
 */
export function useKeptInSettings<T>(key: string, initial: T): [T, (value: T) => void] {
  const kept = use(OpenedContext)?.kept;
  const [value, setValue] = useState<T>(() => (kept?.has(key) ? (kept.get(key) as T) : initial));
  const set = useCallback(
    (next: T) => {
      kept?.set(key, next);
      setValue(next);
    },
    [kept, key],
  );
  return [value, set];
}

/**
 * Around the rows whose forms open in place, so only one is open at a time.
 * A link to `/settings/<section>#<row>` opens that row's form, if it has
 * one, and going to another section closes the one that was open.
 */
export function OneOpen({ children }: { children: ReactNode }) {
  const at = useLocation({ select: ({ pathname, hash }) => `${pathname}#${hash}` });
  const hash = at.slice(at.indexOf('#') + 1) || null;
  const [opened, setOpened] = useState({ at, open: hash });
  // Each new address starts afresh from its own hash.
  if (opened.at !== at) setOpened({ at, open: hash });
  const open = opened.at === at ? opened.open : hash;
  const [kept] = useState(() => new Map<string, unknown>());
  const value = useMemo(
    () => ({ open, setOpen: (id: string | null) => setOpened({ at, open: id }), kept }),
    [open, at, kept],
  );
  return <OpenedContext value={value}>{children}</OpenedContext>;
}

const FOCUSABLE = 'input, select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])';

/**
 * A row whose form opens under it on demand, one at a time inside
 * `OneOpen`. `label` opens it and moves the focus into it; the same button,
 * now `close`, or Escape closes it and puts the focus back on the button.
 * The form is drawn only while open, so closing it starts it afresh.
 */
export function FormRow({
  id,
  label = 'Change',
  close = 'Cancel',
  offline = false,
  children,
  ...row
}: {
  id: SettingId;
  label?: string;
  close?: string;
  /** Opens offline too, for a form that changes nothing on the server by itself. */
  offline?: boolean;
  children: ReactNode;
} & Omit<RowProps, 'id' | 'name' | 'action' | 'info' | 'children' | 'dialog'>) {
  const { open, setOpen } = useOpenedRow();
  const needs = useNeedsConnection();
  const { name } = settingOf(id);
  const shown = open === id;
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!shown || !panel.current) return;
    (panel.current.querySelector<HTMLElement>(FOCUSABLE) ?? panel.current).focus();
  }, [shown]);
  const hide = () => {
    setOpen(null);
    button.current?.focus();
  };
  const show = () => setOpen(id);
  return (
    <SettingRow
      {...row}
      id={id}
      action={
        <Button
          ref={button}
          // "Change email", read where the row's name isn't seen with it.
          aria-label={shown ? undefined : `${label} ${name.toLowerCase()}`}
          size="sm"
          variant={shown ? 'ghost' : 'outline'}
          aria-expanded={shown}
          aria-controls={shown ? panelId : undefined}
          // What most of these rows change is the server's: offline it waits (ADR 0009, decision 8).
          {...(shown ? { onClick: hide } : offline ? { onClick: show } : needs.click(show))}
        >
          {shown ? close : label}
        </Button>
      }
    >
      {shown && (
        <div
          ref={panel}
          id={panelId}
          tabIndex={-1}
          className="outline-none"
          onKeyDown={(event) => {
            // Not one a menu inside already took.
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            event.preventDefault();
            hide();
          }}
        >
          {children}
        </div>
      )}
    </SettingRow>
  );
}

/** A setting's fuller explanation, as the first lines of its form. */
export function Explanation({ of }: { of: SettingId }) {
  return <p className="text-sm text-muted-foreground">{settingOf(of).explanation}</p>;
}
