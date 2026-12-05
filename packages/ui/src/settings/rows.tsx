import { useRouterState } from '@tanstack/react-router';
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
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { desktop } from '../desktop';
import { i18n, useT } from '../i18n';
import { useNeedsConnection } from '../shell/availability';
import type { SectionId, SettingId } from './sections';
import { useSettingsText } from './text';

/**
 * What a setting kept on this device only is marked with, "This computer"
 * or "This browser", in the language shown. Unmarked settings follow the
 * account. Read at render, never kept.
 */
export const thisDevice = (): string =>
  desktop
    ? i18n.t('here.thisComputer', { ns: 'settings' })
    : i18n.t('here.thisBrowser', { ns: 'settings' });

/** The heading over a card of settings kept on this device only, as `thisDevice`. */
export const onThisDevice = (): string =>
  desktop
    ? i18n.t('here.onThisComputer', { ns: 'settings' })
    : i18n.t('here.onThisBrowser', { ns: 'settings' });

export function ScopePill({ children }: { children?: ReactNode }) {
  // Redrawn as the language changes.
  useT('settings');
  children ??= thisDevice();
  return (
    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold whitespace-nowrap text-subtle-foreground">
      {children}
    </span>
  );
}

/**
 * A card of rows. `here` heads it "On this browser" or "On this computer",
 * for rows kept on this device only; `title` heads it with words of its own.
 */
export function SettingsCard({
  here = false,
  title,
  children,
}: {
  here?: boolean;
  title?: string;
  children: ReactNode;
}) {
  const heading = useId();
  useT('settings');
  const head = title ?? (here ? onThisDevice() : null);
  return (
    <div
      role={head ? 'group' : undefined}
      aria-labelledby={head ? heading : undefined}
      className="grid gap-1.5"
    >
      {head && (
        <p
          id={heading}
          className="px-2 pt-1.5 text-xs font-bold tracking-wide text-muted-foreground uppercase"
        >
          {head}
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
 * `note` replaces the section's own, where the page has more to say there,
 * such as how many plugins are installed.
 */
export function SettingsPage({
  id,
  note: said,
  action,
  wide = false,
  children,
}: {
  id: SectionId;
  note?: ReactNode;
  action?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const heading = useId();
  const { title, note } = useSettingsText().section(id);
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
          <p className="pt-1 text-sm text-muted-foreground">{said ?? note}</p>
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
  const { t } = useT('settings');
  const text = useSettingsText();
  const setting = id ? text.setting(id) : null;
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
              <InfoButton
                label={
                  typeof shownName === 'string' || setting
                    ? t('row.about', {
                        name: typeof shownName === 'string' ? shownName : setting?.name,
                      })
                    : t('row.aboutThis')
                }
                shown={told}
                controls={told ? infoId : undefined}
                onClick={() => setTold(!told)}
              />
            )}
          </div>
          {state && (
            // Wrapped anywhere: an address is one long word, and the pane is narrower than the page was.
            <div id={stateId} className="text-[13px] wrap-anywhere text-muted-foreground">
              {state}
            </div>
          )}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
      {info && told && (
        <p id={infoId} className="px-4 pb-3 text-[13px] wrap-anywhere text-muted-foreground">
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

/**
 * The small button that shows a fuller explanation where it is asked for,
 * and hides it again: beside a row's name, or beside a short value such as
 * a plugin's kind. `controls` is the ID of what holds the explanation.
 */
export function InfoButton({
  label,
  shown,
  controls,
  onClick,
}: {
  /** What it is about, such as "About Lock when idle". */
  label: string;
  shown: boolean;
  controls: string | undefined;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={shown}
      aria-controls={controls}
      onClick={onClick}
      className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:tint active:tint-strong aria-expanded:text-foreground"
    >
      <Info className="size-4" strokeWidth={1.75} />
    </button>
  );
}

/** The row of this setting on the page, or null where the section shown doesn't hold it. */
export const settingElement = (id: SettingId): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-setting="${id}"]`);

/** What rows keep while Settings stays open, by key, telling whoever shows a value when it changes. */
type Kept = {
  get: (key: string) => unknown;
  has: (key: string) => boolean;
  set: (key: string, value: unknown) => void;
  subscribe: (listener: () => void) => () => void;
};

function keptStore(): Kept {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    get: (key) => values.get(key),
    has: (key) => values.has(key),
    set: (key, value) => {
      values.set(key, value);
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

type Opened = { open: string | null; setOpen: (id: string | null) => void; kept: Kept };

const OpenedContext = createContext<Opened | null>(null);
const NOT_OPENING = { open: null, setOpen: () => {} };

/** Which row's form is open, to close it or open another's in the same section. */
export const useOpenedRow = (): Pick<Opened, 'open' | 'setOpen'> =>
  use(OpenedContext) ?? NOT_OPENING;

/**
 * State a row keeps for as long as Settings stays open, whichever section
 * shows: going to another section, or on a phone back to the list, takes
 * the row off the page, and what can't be shown again, such as new backup
 * codes, must still be there on the way back. It is the one value for
 * every row reading `key`, so an answer that lands after its row went
 * shows in the row drawn since. Leaving Settings drops it. Outside
 * Settings it is plain state. `initial` must be the same value at every
 * render: a constant, not an object made in the caller's body.
 */
export function useKeptInSettings<T>(key: string, initial: T): [T, (value: T) => void] {
  const [own] = useState(keptStore);
  const kept = use(OpenedContext)?.kept ?? own;
  const value = useSyncExternalStore(kept.subscribe, () =>
    kept.has(key) ? (kept.get(key) as T) : initial,
  );
  const set = useCallback((next: T) => kept.set(key, next), [kept, key]);
  return [value, set];
}

/**
 * Around Settings, so only one of the forms that open in place is open at
 * a time. A link to `/settings/<section>#<row>` opens that row's form, if
 * it has one, and going to another section closes the one that was open.
 * It also holds what rows keep while Settings stays open
 * (`useKeptInSettings`), so it goes around the whole of Settings, not
 * around one section.
 */
export function OneOpen({ children }: { children: ReactNode }) {
  // By the address of what shows, not one a link has asked for and a
  // redirect may yet turn back from: the rail's Settings link, pressed in
  // Settings on a computer, comes back to the section already open.
  const pathname = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
  const hash =
    useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).hash }) || null;
  const [opened, setOpened] = useState({ pathname, hash, open: hash });
  let { open } = opened;
  if (opened.pathname !== pathname) {
    // Another section starts afresh, from its own hash.
    open = hash;
  } else if (opened.hash !== hash) {
    // In the same section a new hash opens its row. The hash going, as when
    // the section's own link is pressed, leaves what is open alone.
    open = hash ?? opened.open;
  }
  if (opened.pathname !== pathname || opened.hash !== hash) setOpened({ pathname, hash, open });
  const [kept] = useState(keptStore);
  const value = useMemo(
    () => ({
      open,
      setOpen: (id: string | null) => setOpened({ pathname, hash, open: id }),
      kept,
    }),
    [open, pathname, hash, kept],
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
  label,
  close,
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
  const { t } = useT('settings');
  label ??= t('row.change');
  close ??= t('row.cancel');
  // "Change email", read where the row's name isn't seen with it. The keys
  // are made from IDs; every row with a form has its `open`.
  const opens = t(`rows.${id}.open` as 'rows.email.open');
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
          aria-label={shown ? undefined : opens}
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
  const settingText = useSettingsText().setting;
  return <p className="text-sm text-muted-foreground">{settingText(of).explanation}</p>;
}
