import { useRouter, type AnyRouter } from '@tanstack/react-router';
import { Search, X } from 'lucide-react';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { notCredential } from '@/components/ui/input';
import { composing } from '@/lib/composing';
import { cn } from '@/lib/utils';
import { settingElement } from './rows';
import { searchSettings, type SettingsResult } from './search-model';
import type { SettingId } from './sections';
import { useShownSettings } from './shown';

/**
 * How long a row may take to be drawn once its section shows. Most are
 * there at once; one that asks the server first, as AI provider does, comes
 * when the answer does.
 */
const DRAWN_WITHIN = 5000;

/** Ends the wait for the setting last asked for, where one is still going. */
let waiting: (() => void) | null = null;

const samePath = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/**
 * Bring a setting's row into view, mark it for a moment and move the focus
 * to its name, so a screen reader says which setting this is and Tab goes
 * on to its control. False where the row isn't on the page.
 */
function showSetting(id: SettingId): boolean {
  const row = settingElement(id);
  if (!row) return false;
  row.scrollIntoView({ block: 'center' });
  // The mark is an animation (`setting-found`, `styles/app.css`), started
  // again where the row was marked already.
  row.removeAttribute('data-found');
  void row.offsetWidth;
  row.setAttribute('data-found', '');
  const marked = (event: AnimationEvent) => {
    // Not an animation of something inside the row.
    if (event.target !== row) return;
    row.removeEventListener('animationend', marked);
    row.removeAttribute('data-found');
  };
  row.addEventListener('animationend', marked);
  const name = row.querySelector<HTMLElement>('h3');
  if (name) {
    name.tabIndex = -1;
    name.focus({ preventScroll: true });
    name.addEventListener('blur', () => name.removeAttribute('tabindex'), { once: true });
  }
  return true;
}

/** Show a setting's row now, or as soon as its section draws it. */
function showWhenDrawn(router: AnyRouter, id: SettingId) {
  if (showSetting(id)) return;
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    left();
    if (waiting === stop) waiting = null;
  };
  const observer = new MutationObserver(() => {
    if (showSetting(id)) stop();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const timer = window.setTimeout(stop, DRAWN_WITHIN);
  // Another page takes the row with it. The same page loading again doesn't.
  const left = router.subscribe('onBeforeNavigate', ({ pathChanged }) => {
    if (pathChanged) stop();
  });
  waiting = stop;
}

/**
 * Open what search found. A section opens as its link in the sidebar
 * does. A setting opens its section, and once the section is on the
 * screen its row comes into view, marked for a moment (`showSetting`).
 * Its form stays closed: the row says where the setting stands, and its
 * own button opens the form.
 *
 * The row is shown after the router has drawn the section and put the
 * pane, or on a phone the window, back at its top: this listens after the
 * router's own scrolling does, so it runs after it. It doesn't depend on
 * the sidebar staying on the screen, which on a phone it doesn't.
 */
export function openResult(router: AnyRouter, { to, row }: SettingsResult) {
  waiting?.();
  waiting = null;
  if (row === null) {
    void router.navigate({ to });
    return;
  }
  // The section is on the screen already, and nothing is on its way to replace it.
  const { status, location } = router.state;
  if (status === 'idle' && samePath(location.pathname, to)) {
    showWhenDrawn(router, row);
    return;
  }
  const rendered = router.subscribe('onRendered', ({ toLocation }) => {
    rendered();
    waiting = null;
    // Not where something else went in the meantime.
    if (samePath(toLocation.pathname, to)) showWhenDrawn(router, row);
  });
  waiting = rendered;
  void router.navigate({ to });
}

/**
 * The search box at the top of Settings' sidebar. With nothing typed it
 * shows `children`, the list of sections. Typing replaces the list with
 * what `searchSettings` finds among the settings this device shows
 * (`useShownSettings`): each result is a setting's name over its section.
 * The arrow keys move through the results and Enter opens one
 * (`openResult`), which clears the box and brings the list back. So do
 * Escape and the box's own Clear button.
 *
 * The focus stays in the box while the results change, so a screen reader
 * hears how many there are from a status line, and which one the arrow
 * keys are on from the box itself.
 */
export function SettingsSearch({ children }: { children: ReactNode }) {
  const router = useRouter();
  const sections = useShownSettings();
  const [query, setQuery] = useState('');
  const results = useMemo(() => searchSettings(sections, query), [sections, query]);
  const searching = query.trim() !== '';
  // The result the keys are on, by its key: the first, until an arrow key or
  // the pointer chooses another. Typing starts again from the first.
  const [chosen, setChosen] = useState<string | null>(null);
  const active = Math.max(
    results.findIndex((result) => result.key === chosen),
    0,
  );
  const type = (text: string) => {
    setQuery(text);
    setChosen(null);
  };
  const ids = useId();
  const listId = `${ids}-results`;
  const optionId = (key: string) => `${ids}-${key}`;
  const box = useRef<HTMLInputElement>(null);

  const clear = () => {
    type('');
    box.current?.focus();
  };
  const open = (result: SettingsResult) => {
    // The list is back before the focus moves, so a section's link can take it.
    flushSync(() => type(''));
    if (result.row === null)
      box.current
        ?.closest('nav')
        ?.querySelector<HTMLElement>(`[data-section="${result.section}"]`)
        ?.focus();
    openResult(router, result);
  };
  const step = (by: 1 | -1) => {
    const next = results[Math.min(Math.max(active + by, 0), results.length - 1)];
    if (!next) return;
    setChosen(next.key);
    // Only for a key: results that change under the pointer mustn't scroll the list.
    document.getElementById(optionId(next.key))?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <>
      <div className="relative mt-3">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-[15px] -translate-y-1/2 text-muted-foreground"
          strokeWidth={1.75}
        />
        <input
          ref={box}
          role="combobox"
          aria-label="Search settings"
          aria-expanded={results.length > 0}
          aria-controls={results.length > 0 ? listId : undefined}
          aria-activedescendant={results[active] ? optionId(results[active].key) : undefined}
          aria-autocomplete="list"
          {...notCredential}
          spellCheck={false}
          enterKeyHint="search"
          maxLength={100}
          placeholder="Search settings"
          value={query}
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => {
            // A key that ends an IME's composition is the IME's.
            if (composing(event)) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (results.length === 0) return;
              event.preventDefault();
              step(event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'Enter') {
              const result = results[active];
              if (!result) return;
              event.preventDefault();
              open(result);
            } else if (event.key === 'Escape' && query !== '') {
              event.preventDefault();
              type('');
            }
          }}
          className="h-9 w-full min-w-0 rounded-row bg-muted pr-9 pl-[34px] text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-[899px]:h-11 max-[899px]:text-base"
        />
        {query !== '' && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={clear}
            className="absolute top-1/2 right-1 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:tint active:tint-strong max-[899px]:size-9"
          >
            <X className="size-4" strokeWidth={1.75} />
          </button>
        )}
      </div>
      {/* Always here, so a screen reader hears it change. Seen only when nothing matches. */}
      <p
        role="status"
        className={
          searching && results.length === 0
            ? 'px-2.5 pt-3 pb-1 text-[13px] text-muted-foreground'
            : 'sr-only'
        }
      >
        {searching &&
          (results.length === 0
            ? 'Nothing in Settings matches.'
            : results.length === 1
              ? '1 result'
              : `${results.length} results`)}
      </p>
      {!searching && children}
      {results.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Results" className="grid gap-0.5 pt-2">
          {results.map((result, index) => (
            <li
              key={result.key}
              id={optionId(result.key)}
              role="option"
              aria-selected={index === active}
              // The focus stays in the box.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => open(result)}
              onMouseMove={() => {
                if (index !== active) setChosen(result.key);
              }}
              className={cn(
                'grid min-h-11 cursor-pointer content-center rounded-row px-2.5 py-1',
                index === active && 'bg-primary-soft',
              )}
            >
              <span
                className={cn(
                  'truncate text-[14.5px] font-semibold',
                  index === active && 'text-primary-ink',
                )}
              >
                {result.name}
              </span>
              <span className="truncate text-xs text-muted-foreground">{result.under}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
