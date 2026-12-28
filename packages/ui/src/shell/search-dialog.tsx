import {
  searchOperations,
  type ClientContext,
  type Marked,
  type SearchHit,
} from '@wikistow/client';
import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Search } from 'lucide-react';
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { notCredential } from '@/components/ui/input';
import { ariaShortcut, shortcutLabel } from '@/lib/shortcuts';
import { isEnter } from '@/lib/composing';
import { cn } from '@/lib/utils';
import { usePaletteList } from '../commands/palette-entries';
import {
  isPaletteKey,
  paletteRows,
  recentCommands,
  useRecentCommands,
  type PaletteRow,
} from '../commands/palette';
import { usePageIndex } from '../data/page-index';
import { errorMessage } from '../errors';
import type { MeaningHit } from '../meaning/meaning-index';
import { passageSnippet, useMeaningSearch } from '../meaning/search';
import { Replaceable } from '../plugins/places';
import { usePlugins } from '../plugins/runtime';
import {
  breadcrumb,
  commandStatus,
  isApple,
  isSearchKey,
  looksFor,
  markedParts,
  searchStatus,
} from './search-model';
import {
  ListedIcon,
  listedName,
  listedPlace,
  listedRoute,
  useListedFavourites,
  useListedRecent,
  type ShownNode,
} from './sidebar-lists';
import { useT } from '../i18n';

type Hit = SearchHit<searchOperations.SearchPage>;

const hitKey = ({ doc }: Hit) => `${doc.spaceId}/${doc.pageId}`;

/**
 * A page found by meaning, as a row shows it: no word marked, and the start
 * of its passage, or of the page while its passages are another text's.
 */
const meaningRow = ({ page, passage, current, score }: MeaningHit): Hit => ({
  doc: page.doc,
  score,
  title: { text: page.title, highlights: [] },
  snippet: () => ({
    text: passageSnippet(page.text, current ? passage.start : 0),
    highlights: [],
  }),
});

/**
 * Search across every space, from the rail or Ctrl+K (Cmd+K on Apple), or
 * opened with `query` from a link (`SearchLink`). Words search titles and
 * text, and filters properties: `tag:soup`, `status:"in progress"`
 * (`parseSearch`). The index is built on this device from the pages this
 * person can read (`usePageIndex`), with its progress shown until it is
 * ready. Up and down move through the results, Enter or a click opens one:
 * its draft, for a draft hit. A copy unpublished where it is opens as its
 * page does, at its last publication.
 *
 * Where search by meaning is on (ADR 0016), a **By meaning** section
 * below the word matches lists up to five other pages close in meaning
 * (`useMeaningSearch`), narrowed by the same filters, with how far the
 * vectors have got on the status line while pages are left. Up and down
 * move through both, its label naming its group, not a stop.
 *
 * Before anything is typed it lists the person's favourites, then the pages
 * opened lately on this device (#1733), each opened the same way.
 *
 * Typed first, `>` turns it into the command palette (`paletteRows`): the
 * commands offered where the person is (`usePaletteEntries`), recent ones
 * first. Ctrl+Shift+P (Cmd+Shift+P on Apple) or F1 opens it so.
 *
 * A plugin can draw the results of a word search in place of the list
 * (`search.results`, ADR 0011); the box, the line under it, the commands
 * and **By meaning**, below the plugin's view, stay the app's. The view opens a result with
 * `host.app.navigate`, which closes search (`AppShell`).
 */
export function SearchDialog({
  ctx,
  open,
  query = '',
  onOpenChange,
}: {
  ctx: ClientContext;
  open: boolean;
  /** What it opens with. */
  query?: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT('shell');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dialogClassName="sm:max-w-xl" className="grid gap-3 p-4 pt-5">
        <DialogTitle className="sr-only">{t('search.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('search.description')}</DialogDescription>
        {/* Opened again with another query, as by a link, it starts over with it. */}
        <SearchBody key={query} ctx={ctx} initial={query} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function SearchBody({
  ctx,
  initial,
  onDone,
}: {
  ctx: ClientContext;
  initial: string;
  onDone: () => void;
}) {
  const { t } = useT('shell');
  const navigate = useNavigate();
  const { index, progress, error, updating, retry } = usePageIndex(ctx);
  const [query, setQuery] = useState(initial);
  const deferred = useDeferredValue(query);
  // `>` first lists commands instead; deleting it searches again.
  const commanding = query.startsWith('>');
  const searching = deferred.startsWith('>') ? '' : deferred;
  const results = useMemo(
    () => (searching ? (index?.search(searching, { limit: 50 }) ?? []) : []),
    [index, searching],
  );
  const listed = useMemo(() => results.map(hitKey), [results]);
  const meaning = useMeaningSearch(index, searching, listed);
  const byMeaning = useMemo(() => (meaning?.hits ?? []).map(meaningRow), [meaning?.hits]);
  // What a plugin drawing the results is given of them.
  const searchResults = useMemo(
    () =>
      results.map(({ doc, title }) => ({
        spaceId: doc.spaceId,
        pageId: doc.pageId,
        title: title.text,
        draft: doc.draft,
      })),
    [results],
  );
  const offered = usePaletteList();
  const recent = useRecentCommands();
  const commands = commanding ? paletteRows(offered, query.slice(1), recent) : [];
  const chosenCommand = useChosen(
    commands.map(({ entry }) => entry.command.id),
    query,
  );
  // Up, down and Enter move through the app's own list, not a plugin's drawn in its place.
  // Set as the list mounts (`Own`), so search opened with a query a plugin draws never has it.
  const [ownShown, setOwnShown] = useState(false);
  // One list for the keys: the word matches, then those by meaning.
  const rows = useMemo(
    () => [...(ownShown ? results : []), ...byMeaning],
    [ownShown, results, byMeaning],
  );
  const hits = useChosen(rows.map(hitKey), deferred);
  // Before anything is typed: favourites, then the pages opened lately. Both
  // may have one page, so each row's key says which it is in.
  const resting = query.trim() === '';
  const favourites = useListedFavourites(ctx, resting);
  const opened = useListedRecent(ctx, resting);
  const kept = useMemo(
    () =>
      resting
        ? [
            { label: t('favourites.title'), nodes: favourites },
            { label: t('recent.title'), nodes: opened },
          ].map(({ label, nodes }, group) => ({
            label,
            rows: nodes.flatMap((node) =>
              node.kind === 'loading' ? [] : [{ key: `${group} ${node.id}`, node }],
            ),
          }))
        : [],
    [resting, favourites, opened, t],
  );
  const keptRows = kept.flatMap(({ rows }) => rows);
  const chosenKept = useChosen(
    keptRows.map(({ key }) => key),
    query,
  );
  const list = commanding ? chosenCommand : resting ? chosenKept : hits;
  const count = commanding ? commands.length : resting ? keptRows.length : rows.length;
  const { active } = list;
  const ids = useId();
  const optionId = (i: number) => `${ids}-${i}`;
  // Only when the row chosen changes: a rebuild or progress mustn't scroll the list.
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [list.shown]);

  // Opened with a query, as `>` from Ctrl+Shift+P, typing goes on after it.
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const end = box.current?.value.length ?? 0;
    box.current?.setSelectionRange(end, end);
  }, []);

  // A word search's results, which a plugin may draw in place of the list (`search.results`).
  const replaced =
    usePlugins().replaced['search.results'] !== null &&
    !commanding &&
    index !== undefined &&
    index.size > 0 &&
    looksFor(deferred);

  function openHit({ doc }: Hit) {
    onDone();
    void navigate({
      to: '/s/$spaceId/p/$pageId',
      params: { spaceId: doc.spaceId, pageId: doc.pageId },
      search: doc.draft ? { view: 'draft' } : {},
    });
  }

  function openKept(node: ShownNode) {
    onDone();
    void navigate(listedRoute(node));
  }

  function runCommandRow({ entry }: PaletteRow) {
    // Dimmed, it does nothing, as its own control doesn't.
    if (entry.waiting) return;
    recentCommands.used(entry.command.id);
    onDone();
    // Once this box has closed and put the focus back: what the command
    // opens then gives it back there too.
    setTimeout(entry.run);
  }

  const listProps = {
    id: `${ids}-results`,
    role: 'listbox',
    className: '-mx-1 grid max-h-[min(60vh,28rem)] gap-0.5 overflow-y-auto px-1',
  };
  const rowOf = (hit: Hit, i: number) => (
    <ResultRow
      key={hitKey(hit)}
      hit={hit}
      id={optionId(i)}
      active={!commanding && i === active}
      onOpen={() => openHit(hit)}
      onHover={() => hits.choose(hitKey(hit))}
    />
  );
  // After the word matches the app lists, or alone below a plugin's.
  const meaningFrom = ownShown ? results.length : 0;
  // Which lists show: the app's own, unless a plugin draws in its place, and
  // **By meaning** in one of its own below a plugin's view.
  const ownListed = results.length > 0 || (!replaced && byMeaning.length > 0);
  const meaningApart = replaced && byMeaning.length > 0;
  // The box names only those, not a plugin's, which isn't a listbox of the app's.
  const controls =
    commanding || resting
      ? count > 0 && `${ids}-results`
      : [ownShown && ownListed && `${ids}-results`, meaningApart && `${ids}-meaning`]
          .filter(Boolean)
          .join(' ');
  const meaningGroup = byMeaning.length > 0 && (
    <Group label={t('search.byMeaning')}>
      {byMeaning.map((hit, i) => rowOf(hit, meaningFrom + i))}
    </Group>
  );
  const resultList = (
    <Own onShown={setOwnShown}>
      {ownListed && (
        <ul {...listProps} aria-label={t('search.resultsLabel')}>
          {results.map(rowOf)}
          {!replaced && meaningGroup}
        </ul>
      )}
    </Own>
  );

  const status = commanding
    ? commandStatus(commands.length)
    : error
      ? null
      : searchStatus({
          index,
          progress,
          query: deferred,
          results: results.length,
          meaning: byMeaning.length,
        });
  // Not announced: it changes with each page indexed.
  const meaningProgress =
    !commanding && !error && index && index.size > 0 && meaning?.asks ? meaning.progress : null;
  return (
    <>
      <div className="relative mr-8">
        {commanding ? (
          <ChevronRight
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
          />
        ) : (
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
          />
        )}
        <input
          role="combobox"
          aria-label={commanding ? t('search.runCommand') : t('search.searchPages')}
          aria-expanded={count > 0}
          aria-controls={controls || undefined}
          aria-activedescendant={count > 0 ? optionId(active) : undefined}
          aria-autocomplete="list"
          ref={box}
          autoFocus
          {...notCredential}
          spellCheck={false}
          maxLength={1000}
          placeholder={t('search.searchPages')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // The palette's keys in search turn to commands, and search's
            // key among commands back to pages; the shell leaves them be.
            const apple = isApple();
            if (isPaletteKey(event, apple) || isSearchKey(event, apple)) {
              event.preventDefault();
              setQuery(
                isPaletteKey(event, apple) ? (commanding ? query : '>') : commanding ? '' : query,
              );
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              list.step(event.key === 'ArrowDown' ? 1 : -1);
            } else if (isEnter(event) && count > 0) {
              const row = commanding ? commands[active] : resting ? keptRows[active] : rows[active];
              if (!row) return;
              event.preventDefault();
              if ('entry' in row) runCommandRow(row);
              else if ('node' in row) openKept(row.node);
              else openHit(row);
            }
          }}
          className="h-10 w-full rounded-control border border-input bg-transparent pr-3 pl-9 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
      </div>
      <p className="text-sm text-muted-foreground">
        <span role="status">
          {status}
          {/* Once a rebuild, not at each step: pages others change rebuild it. */}
          {!commanding && index && updating && (
            <span className="sr-only">{t('search.updating')}</span>
          )}
        </span>
        {meaningProgress && <span> · {meaningProgress}</span>}
      </p>
      {!commanding && error && (
        <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
          <span className="flex-1">{t('search.indexFailed', { error: errorMessage(error) })}</span>
          <Button variant="outline" size="sm" onClick={retry}>
            {t('search.tryAgain')}
          </Button>
        </div>
      )}
      {commanding ? (
        commands.length > 0 && (
          <ul {...listProps} aria-label={t('search.commandsLabel')}>
            {commands.map((row, i) => (
              <CommandRow
                key={row.entry.command.id}
                row={row}
                id={optionId(i)}
                active={i === active}
                onRun={() => runCommandRow(row)}
                onHover={() => chosenCommand.choose(row.entry.command.id)}
              />
            ))}
          </ul>
        )
      ) : resting ? (
        keptRows.length > 0 && (
          <ul {...listProps} aria-label={t('search.keptLabel')}>
            {kept.map(
              ({ label, rows }) =>
                rows.length > 0 && (
                  <Group key={label} label={label}>
                    {rows.map((row) => {
                      const i = keptRows.indexOf(row);
                      return (
                        <KeptRow
                          key={row.key}
                          node={row.node}
                          id={optionId(i)}
                          active={i === active}
                          onOpen={() => openKept(row.node)}
                          onHover={() => chosenKept.choose(row.key)}
                        />
                      );
                    })}
                  </Group>
                ),
            )}
          </ul>
        )
      ) : replaced ? (
        <>
          <div className="-mx-1 flex max-h-[min(60vh,28rem)] min-h-0 flex-col px-1 empty:hidden">
            <Replaceable
              name="search.results"
              inputs={{ query: deferred, results: searchResults }}
              keep
            >
              {resultList}
            </Replaceable>
          </div>
          {meaningApart && (
            <ul
              {...listProps}
              id={`${ids}-meaning`}
              aria-label={t('search.moreResults')}
              className="-mx-1 grid max-h-[min(30vh,16rem)] gap-0.5 overflow-y-auto px-1"
            >
              {meaningGroup}
            </ul>
          )}
        </>
      ) : (
        resultList
      )}
    </>
  );
}

/** The app's own list, saying while it is shown, so the box's keys move through it then. */
function Own({ onShown, children }: { onShown: (shown: boolean) => void; children: ReactNode }) {
  useLayoutEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  return children;
}

/**
 * The row chosen among `keys` for `query`, by its key, so a list changing
 * under it (the index rebuilding as pages change) doesn't move it; a new
 * query starts at its first row. `shown` changes only when the row shown
 * chosen does.
 */
function useChosen(keys: readonly string[], query: string) {
  const [chosen, setChosen] = useState<{ query: string; key: string } | null>(null);
  const found = chosen?.query === query ? keys.indexOf(chosen.key) : -1;
  const active = Math.max(found, 0);
  const choose = (key: string | undefined) => {
    if (key !== undefined) setChosen({ query, key });
  };
  return {
    active,
    choose,
    step: (by: 1 | -1) => choose(keys[Math.min(Math.max(active + by, 0), keys.length - 1)]),
    shown: `${query}\n${keys[active] ?? ''}`,
  };
}

/** Rows of a list under a label of their own, which isn't a stop for the keys. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li role="group" aria-label={label} className="grid gap-0.5">
      <span
        aria-hidden
        className="px-2.5 pt-2 pb-0.5 text-xs font-bold tracking-wide text-muted-foreground uppercase"
      >
        {label}
      </span>
      <ul role="presentation" className="grid gap-0.5">
        {children}
      </ul>
    </li>
  );
}

/** A favourite, or a page opened lately: its look and name as they are now, and its space. */
function KeptRow({
  node,
  id,
  active,
  onOpen,
  onHover,
}: {
  node: ShownNode;
  id: string;
  active: boolean;
  onOpen: () => void;
  onHover: () => void;
}) {
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      onClick={onOpen}
      onMouseMove={onHover}
      className={cn(
        'flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-row px-2.5 py-1.5',
        active && 'bg-primary-soft',
      )}
    >
      <ListedIcon node={node} />
      <span className={cn('min-w-0 flex-1 truncate font-bold', active && 'text-primary-ink')}>
        <bdi>{plainText(listedName(node))}</bdi>
      </span>
      <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
        <bdi>{plainText(listedPlace(node))}</bdi>
      </span>
    </li>
  );
}

/** A command: its title, with what the query matched marked, why it can't run now, its plugin and its keys. */
function CommandRow({
  row: { entry, title },
  id,
  active,
  onRun,
  onHover,
}: {
  row: PaletteRow;
  id: string;
  active: boolean;
  onRun: () => void;
  onHover: () => void;
}) {
  const waiting = entry.waiting ?? undefined;
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={waiting ? true : undefined}
      onClick={onRun}
      onMouseMove={onHover}
      className={cn(
        'flex min-w-0 cursor-pointer items-center gap-3 rounded-row px-2.5 py-2',
        active && 'bg-primary-soft',
        waiting && 'cursor-default',
      )}
    >
      <span
        className={cn(
          'min-w-0 flex-1 truncate font-bold',
          active && 'text-primary-ink',
          waiting && 'opacity-60',
        )}
      >
        <Highlighted {...title} />
      </span>
      {/* Written out, not a hint: the focus stays in the box, so a hint would show only on hover. */}
      {waiting && <span className="shrink-0 text-xs text-muted-foreground">{waiting}</span>}
      {entry.plugin && (
        <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
          <bdi>{plainText(entry.plugin)}</bdi>
        </span>
      )}
      {entry.keys && (
        <kbd
          aria-keyshortcuts={ariaShortcut(entry.keys)}
          className="shrink-0 font-sans text-xs text-muted-foreground"
        >
          {shortcutLabel(entry.keys)}
        </kbd>
      )}
    </li>
  );
}

/** One result. Its snippet is built here, once per hit, so only rows shown pay for one. */
function ResultRow({
  hit,
  id,
  active,
  onOpen,
  onHover,
}: {
  hit: Hit;
  id: string;
  active: boolean;
  onOpen: () => void;
  onHover: () => void;
}) {
  const { t } = useT('shell');
  const snippet = useMemo(() => hit.snippet(), [hit]);
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      onClick={onOpen}
      onMouseMove={onHover}
      className={cn(
        'grid cursor-pointer gap-0.5 rounded-row px-2.5 py-2',
        active && 'bg-primary-soft',
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cn('min-w-0 flex-1 truncate font-extrabold', active && 'text-primary-ink')}
        >
          {hit.title.text.trim() ? <Highlighted {...hit.title} /> : t('sidebar.untitled')}
        </span>
        {(searchOperations.showsDraft(hit.doc) || hit.doc.unpublished) && (
          <span
            data-hint={hit.doc.unpublished ? t('search.unpublishedHint') : undefined}
            aria-description={hit.doc.unpublished ? t('search.unpublishedHint') : undefined}
            className="shrink-0 rounded-full bg-status-draft px-2 text-xs font-bold text-status-draft-foreground"
          >
            {hit.doc.draft ? t('search.draft') : t('search.unpublished')}
          </span>
        )}
      </span>
      {hit.doc.path.length > 0 && (
        <span className="truncate text-xs text-muted-foreground">
          <bdi>{plainText(breadcrumb(hit.doc.path))}</bdi>
        </span>
      )}
      {snippet.text && (
        <span className="line-clamp-2 text-sm text-subtle-foreground">
          <Highlighted {...snippet} />
        </span>
      )}
    </li>
  );
}

/** Page text with its matches marked: text, never HTML, with its controls shown. */
function Highlighted(marked: Marked) {
  return (
    <bdi>
      {markedParts(marked).map((part, i) =>
        part.mark ? (
          <mark key={i} className="rounded-xs bg-note px-px text-note-foreground">
            {plainText(part.text)}
          </mark>
        ) : (
          <span key={i}>{plainText(part.text)}</span>
        ),
      )}
    </bdi>
  );
}
