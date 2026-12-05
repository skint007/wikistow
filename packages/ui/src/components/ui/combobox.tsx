import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { composing, isEnter } from '@/lib/composing';
import { cn } from '@/lib/utils';
import { formatLocale, useT } from '../../i18n';
import { shellText } from '../../lib/shell-text';
import { Input } from './input';

/** `marks` show after the label, such as pills; typing doesn't match them. */
export type ComboboxOption = { value: string; label: string | null; marks?: ReactNode };

/** The default `match`: the value or the label holds the query. */
export const matchesText = (option: ComboboxOption, query: string) =>
  option.value.toLowerCase().includes(query) || !!option.label?.toLowerCase().includes(query);

/** The most options drawn at once; typing narrows the rest. */
const SHOWN = 100;

/** Pixels between the field and the list (`mt-1`), and kept clear at the window's edge. */
const GAP = 4;
const MARGIN = 8;

/** Bars over the page (z-10), drawn over the list: the phone's top bar and a page's toolbar. */
const BARS = '[data-region=topbar], [data-region="page.toolbar"]';

/**
 * Where the list goes: under the field or over it, and how tall it may be.
 * `tight` once the room would leave the list less than a row and a half
 * under the count, which then only screen readers hear, until it is placed
 * again: hiding the count can make the rows shorter, as a scrollbar goes.
 */
type Place = { above: boolean; room: number; tight: boolean };

/**
 * The room the window has for a list at `anchor`, under it and over it:
 * the part of the window that shows (the visual viewport, which the
 * keyboard shortens), inside any box that would clip the list, and below
 * the bars drawn over the list, such as the phone's top bar. The list goes
 * under the field when the whole of it fits there, else where there is
 * more room. `chrome` is the popup's height less the list's: its count,
 * padding and border. The list is taken as `count` rows, all the options,
 * not what typing leaves, so it doesn't move as a word is typed.
 */
function placeFor(
  anchor: HTMLElement,
  list: HTMLElement | null,
  chrome: number,
  count: number,
): Place {
  const view = window.visualViewport;
  let top = view?.offsetTop ?? 0;
  let bottom = view ? view.offsetTop + view.height : window.innerHeight;
  for (let box = anchor.parentElement; box && box !== document.body; box = box.parentElement) {
    const style = getComputedStyle(box);
    if (style.overflowY !== 'visible') {
      const rect = box.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    // Boxes around a fixed one, as a modal dialog is, don't clip what's in it.
    if (style.position === 'fixed') break;
  }
  const field = anchor.getBoundingClientRect();
  for (const bar of document.querySelectorAll(BARS)) {
    const rect = bar.getBoundingClientRect();
    // A bar over the field, even in part, leaves no room over it.
    if (rect.height > 0 && rect.top < field.top) top = Math.max(top, rect.bottom);
  }
  // Only room the whole list can be in: none on a side of the field the
  // window leaves out, as the list starts at the field.
  const under = field.bottom + GAP < top ? 0 : Math.max(0, bottom - field.bottom - GAP - MARGIN);
  const over = field.top - GAP > bottom ? 0 : Math.max(0, field.top - top - GAP - MARGIN);
  // All of the list, up to its 16rem, with the count and padding around it.
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const row = (list?.firstElementChild as HTMLElement | null)?.offsetHeight ?? 2.25 * rem;
  const whole = Math.min(16 * rem, count * row) + chrome;
  const above = under < whole && over > under;
  return { above, room: Math.floor(above ? over : under), tight: false };
}

/**
 * A text field with a list of `options` under it, as the search dialog's
 * (not Radix's, whose scroll lock injects a `<style>` the CSP refuses).
 * It is always a plain text field too: any text can be typed, listed or
 * not. Typing filters the list by value and label, ignoring case and
 * matching anywhere, or by `match` when given, and it draws only the first
 * 100 matches. Up and down
 * move through it, and Enter picks the option they reach; otherwise Enter
 * is the form's, with the text as typed. Escape closes it, keeping the text.
 * `status` shows under the field, such as why the list couldn't be had.
 * `onPick` hears of an option picked, after `onChange`; `field` goes on the
 * text field, its key and blur handlers after the list's own.
 */
/** How many options there are (`all`), and how many match what was typed (`matched`, null while nothing was). */
type Counted = (all: number, matched: number | null) => string;

/**
 * What the list says above its options: how many, and how many of those
 * match (`counted`), and, past `SHOWN`, that only the first are listed.
 */
function countLine(matched: number | null, all: number, counted: Counted) {
  const line = counted(all, matched);
  return (matched ?? all) > SHOWN ? shellText('combobox.first', { line, shown: SHOWN }) : line;
}

export function Combobox({
  id,
  value,
  onChange,
  options,
  status,
  onFocus,
  placeholder,
  noun,
  counted,
  onPick,
  match,
  field,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Undefined while there is no list. */
  options: readonly ComboboxOption[] | undefined;
  status?: ReactNode;
  onFocus?: () => void;
  placeholder?: string;
  /**
   * How many options there are, and how many match, as whole sentences in
   * the language shown: "340 models", or "12 of 340 models".
   */
  counted?: Counted;
  /** What the options are, in English, for an area whose text hasn't moved yet: "models". */
  noun?: string;
  onPick?: (value: string) => void;
  /** Whether `option` is listed for `query`, typed text trimmed and lowercased, never empty. */
  match?: (option: ComboboxOption, query: string) => boolean;
  field?: Omit<
    ComponentProps<typeof Input>,
    'id' | 'value' | 'onChange' | 'onFocus' | 'placeholder' | 'role'
  >;
}) {
  const { t } = useT('shell');
  const ids = useId();
  const [open, setOpen] = useState(false);
  // What was typed since the list opened; the field's own value doesn't filter.
  const [filter, setFilter] = useState('');
  // None until an arrow key picks one, so Enter keeps what was typed.
  const [active, setActive] = useState(-1);
  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!options || !query) return options ?? [];
    return options.filter((option) => (match ?? matchesText)(option, query));
  }, [options, filter, match]);
  const shown = matches.slice(0, SHOWN);
  const listed = open && shown.length > 0;
  useEffect(() => setActive(-1), [matches]);
  const optionId = (i: number) => `${ids}-${i}`;
  const anchor = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  // The count and padding, as last measured with the count showing.
  const chrome = useRef(0);
  const measureChrome = (list: HTMLElement | null) => {
    if (!popup.current || popup.current.querySelector('[role=status].sr-only')) return;
    // With no list, nor the gap over it.
    chrome.current = popup.current.offsetHeight - (list ? list.offsetHeight : -GAP);
  };
  const [place, setPlace] = useState<Place | null>(null);
  const tight = !!place?.tight;
  const drawn = open && !!options;
  const count = Math.min(options?.length ?? 0, SHOWN);
  // The list fits the room the window has, kept as the window resizes, the
  // keyboard opens or the page scrolls, so the option the arrows reach
  // shows without the page scrolling to it.
  useLayoutEffect(() => {
    if (!drawn) return setPlace(null);
    const measure = () => {
      if (!anchor.current) return;
      const list = document.getElementById(`${ids}-list`);
      measureChrome(list);
      const next = placeFor(anchor.current, list, chrome.current, count);
      // Placed again, it measures with the count showing.
      setPlace((was) => (was?.above === next.above && was.room === next.room ? was : next));
    };
    measure();
    // Any scroll that moves the field, but not the list's own.
    const scrolled = (event: Event) => {
      if (!(event.target instanceof Node && popup.current?.contains(event.target))) measure();
    };
    const view = window.visualViewport;
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', scrolled, true);
    view?.addEventListener('resize', measure);
    view?.addEventListener('scroll', measure);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', scrolled, true);
      view?.removeEventListener('resize', measure);
      view?.removeEventListener('scroll', measure);
    };
  }, [drawn, ids, count]);
  // Whether the count must give the list its room, after every change to
  // what the list shows: typing can make its rows or the count taller.
  useLayoutEffect(() => {
    const list = document.getElementById(`${ids}-list`);
    if (!place || !list) return;
    measureChrome(list);
    const first = list.firstElementChild as HTMLElement | null;
    const reached = active >= 0 ? document.getElementById(optionId(active)) : null;
    const row = Math.max(first?.offsetHeight ?? 0, reached?.offsetHeight ?? 0);
    // A row and a half, or the one row there is.
    const rows = Math.min(list.children.length, 1.5);
    if (!place.tight && place.room < chrome.current + row * rows) {
      // Unless it was placed again meanwhile.
      setPlace((was) => (was === place ? { ...place, tight: true } : was));
    }
  });
  // The option the arrows reach scrolls into the list's view, and only
  // the list scrolls: moving the page could take the field under a bar.
  useEffect(() => {
    const list = document.getElementById(`${ids}-list`);
    const item = listed && active >= 0 ? document.getElementById(optionId(active)) : null;
    if (!list || !item) return;
    const box = list.getBoundingClientRect();
    const at = item.getBoundingClientRect();
    if (at.top < box.top) list.scrollTop -= box.top - at.top;
    else if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom;
  });

  function pick(option: ComboboxOption) {
    onChange(option.value);
    setOpen(false);
    onPick?.(option.value);
  }

  return (
    <div className="grid gap-2">
      <div ref={anchor} className="relative">
        <Input
          {...field}
          id={id}
          role="combobox"
          aria-expanded={listed}
          aria-controls={`${ids}-list`}
          aria-activedescendant={listed && active >= 0 ? optionId(active) : undefined}
          aria-autocomplete="list"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          onFocus={() => {
            setFilter('');
            setOpen(true);
            onFocus?.();
          }}
          onClick={() => setOpen(true)}
          onBlur={(event) => {
            setOpen(false);
            setActive(-1);
            field?.onBlur?.(event);
          }}
          onChange={(event) => {
            onChange(event.target.value);
            setFilter(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            // Keys that compose text, such as Enter taking a Japanese word, aren't the list's.
            if (composing(event)) return field?.onKeyDown?.(event);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!open) return setOpen(true);
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setActive((at) => Math.min(Math.max(at + step, 0), shown.length - 1));
            } else if (event.key === 'Escape' && open && options) {
              event.preventDefault();
              setOpen(false);
              // Opened again, it starts with none, so Enter keeps what was typed.
              setActive(-1);
            }
            // Enter on the option the arrows reached is the list's, before the field's.
            const picking = isEnter(event) && listed && shown[active] !== undefined;
            if (!event.defaultPrevented && !picking) field?.onKeyDown?.(event);
          }}
          // The option the arrows reached, else the field's own Enter.
          onEnter={(event) => {
            const option = listed ? shown[active] : undefined;
            if (!option) return field?.onEnter?.(event);
            event.preventDefault();
            pick(option);
          }}
        />
        {drawn && (
          <div
            ref={popup}
            // Keeps focus in the field, so the list stays open until a click
            // on an option lands, and its scrollbar can be dragged.
            onMouseDown={(event) => event.preventDefault()}
            // Over the page, but under its sticky bars (z-10), such as the
            // phone's top bar, so a list scrolled under one doesn't take its taps.
            // The list shrinks to the room, the count over it kept, and
            // nothing in it spills over the field when the room is less.
            className={cn(
              'absolute right-0 left-0 z-5 flex flex-col gap-1 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md',
              place?.above ? 'bottom-full mb-1' : 'top-full mt-1',
            )}
            style={place ? { maxHeight: place.room } : undefined}
          >
            <p
              role="status"
              className={cn(
                'shrink-0 px-2 pt-1 text-xs text-muted-foreground',
                tight && shown.length > 0 && 'sr-only',
              )}
            >
              {countLine(
                filter.trim() ? matches.length : null,
                options.length,
                counted ??
                  (noun === undefined
                    ? (count, matched) =>
                        matched === null
                          ? t('combobox.options', { count })
                          : t('combobox.optionsMatched', { count, matched })
                    : (count, matched) => {
                        const all = `${count.toLocaleString(formatLocale())} ${noun}`;
                        return matched === null
                          ? all
                          : `${matched.toLocaleString(formatLocale())} of ${all}`;
                      }),
              )}
            </p>
            {shown.length > 0 && (
              // Not a tab stop, as Chromium makes a scrolling box: leaving
              // the field closes it, which would drop the focus.
              <ul
                id={`${ids}-list`}
                role="listbox"
                tabIndex={-1}
                className="max-h-64 min-h-0 overflow-y-auto"
              >
                {shown.map((option, i) => (
                  <li
                    key={option.value}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    onClick={() => pick(option)}
                    onMouseMove={() => setActive(i)}
                    className={cn(
                      // Its parts wrap on a narrow window, rather than each losing its end.
                      'flex cursor-pointer flex-wrap items-baseline gap-x-2 gap-y-1 rounded-row px-2 py-1.5 text-sm',
                      i === active && 'bg-primary-soft text-primary-ink',
                    )}
                  >
                    <span className="min-w-0 truncate font-mono">{option.value}</span>
                    {option.label && option.label !== option.value && (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {option.label}
                      </span>
                    )}
                    {option.marks}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {status}
    </div>
  );
}
