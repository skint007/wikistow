import {
  COLORS,
  MAX_QUOTE,
  type AttachmentRef,
  type ColorName,
  type QuoteText,
} from '@wikistow/client';
import type { TFunction } from 'i18next';
import { Plugin, PluginKey, type Command, type EditorState } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import {
  Bold,
  ChevronDown,
  Code,
  FileImage,
  FileText,
  FileUp,
  Highlighter,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  MessageSquare,
  Paperclip,
  SquareCode,
  Table,
  TextQuote,
  type LucideIcon,
} from 'lucide-react';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import { ariaShortcut, shortcutLabel } from '@/lib/shortcuts';
import { isApple } from '@/shell/search-model';
import { ALERT_ICONS, QUOTE_KINDS } from '../../alert-title';
import { useT } from '../../../i18n';
import type { Hold } from '../hold';
import {
  FORMATS,
  heading,
  headingShortcut,
  HEADINGS,
  quoteAs,
  quoteKind,
  SHORTCUTS,
  type FormatName,
  type QuoteKind,
} from './formatting';
import {
  attachable,
  destination,
  insertAttachment,
  insertLink,
  linkable,
  linkAround,
  removeLink,
  setLink,
} from './links';
import { colorAt, setColor, type ColorShown } from './highlight-marks';
import { quoteIn, textSelected } from './passages';
import type { Upload } from './plugins';
import { insertTable, MOST_COLUMNS, MOST_ROWS, tableInsertable } from './tables';
import { bytes } from '../../../lib/format';
import { usePickFiles } from '../../pick-files';

let bars = 0;

// How often, at most, Comment reads what the selection quotes.
const READ_MS = 120;

/** A text style: text (0), a heading's level, or code. */
type Style = number | 'code';

const styleLabel = (t: TFunction<'editor'>, style: Style) =>
  style === 'code'
    ? t('toolbar.styles.code')
    : style === 0
      ? t('toolbar.styles.text')
      : t('toolbar.styles.heading', { level: style });
const LEVELS = HEADINGS.map((level) => ({ level, format: heading(level) }));
// Every style the text style menu's button can show: text, each heading
// level Markdown has (the menu offers fewer), and code.
const STYLES: readonly Style[] = [0, 1, 2, 3, 4, 5, 6, 'code'];

const toQuote = quoteAs(null);

/** What the toolbar shows: the text style, and whether each format is on and applies. */
type Status = {
  style: Style;
  level: number | null;
  formats: Record<FormatName, { active: boolean; applies: boolean }>;
  headings: boolean[];
  /** The kind of quote the selection is in, if any, and whether the quote menu applies. */
  quote: { kind: QuoteKind | undefined; applies: boolean };
  /** The highlight and text colour all of the selection has (null if it mixes them), and whether each can be given. */
  colors: {
    highlight: ColorShown | null;
    text: ColorShown | null;
    highlights: boolean;
    texts: boolean;
  };
  link: { active: boolean; applies: boolean };
  /** Whether an attachment can go in at the selection. */
  attachment: boolean;
  /** Whether a table can go in at the selection. */
  table: boolean;
  /** What the selection quotes for a comment: text, too much of it, or none. */
  passage: 'text' | 'too-long' | 'none';
};

function statusOf(state: EditorState, passage: Status['passage']): Status {
  const block = state.selection.$from.parent;
  const style: Style =
    block.type.name === 'heading'
      ? Number(block.attrs['level'])
      : block.type.spec.code
        ? 'code'
        : 0;
  const level = LEVELS.find(({ format }) => format.active(state))?.level ?? null;
  const formats = Object.fromEntries(
    Object.entries(FORMATS).map(([name, format]) => [
      name,
      { active: format.active(state), applies: format.run(state) },
    ]),
  ) as Status['formats'];
  const headings = LEVELS.map(({ level: option, format }) => option === level || format.run(state));
  const link = { active: linkAround(state) !== null, applies: linkable(state) };
  const quote = { kind: quoteKind(state), applies: toQuote.run(state) };
  const colors = {
    highlight: colorAt(state, 'highlight'),
    text: colorAt(state, 'text'),
    highlights: setColor('highlight', 'plain')(state),
    texts: setColor('text', 'red')(state),
  };
  return {
    style,
    level,
    formats,
    headings,
    quote,
    colors,
    link,
    attachment: attachable(state),
    table: tableInsertable(state),
    passage,
  };
}

/** Whether `a` and `b` show the same, for the status: their text, selection and marks to type with. */
const sameShown = (a: EditorState, b: EditorState) =>
  a.doc === b.doc && a.selection.eq(b.selection) && a.storedMarks === b.storedMarks;

type Range = { from: number; to: number };

/**
 * What the link control edits as it opens, over `range`: the link the
 * selection is in, the selected text, or a new link at the cursor.
 */
export type LinkTarget = Range &
  ({ kind: 'link'; href: string; removable: boolean } | { kind: 'selection' | 'cursor' });

function linkTargetOf(state: EditorState): LinkTarget | null {
  if (!linkable(state)) return null;
  const around = linkAround(state);
  if (around) {
    const { from, to, mark } = around;
    return {
      kind: 'link',
      from,
      to,
      href: String(mark.attrs['href']),
      removable: removeLink(state),
    };
  }
  const { from, to, empty } = state.selection;
  return { kind: empty ? 'cursor' : 'selection', from, to };
}

/**
 * The toolbar's status as the editor changes, kept the same object while
 * it shows the same, and the view to run commands on. Alt+F10 in the
 * editor moves to the toolbar.
 */
export class FormatWatch {
  readonly id = `format-toolbar-${++bars}`;
  #view: EditorView | null = null;
  #status: Status | null = null;
  #shown = '';
  // Whether the status says what the selection quotes, for Comment, which
  // reads the page's whole text: only while the toolbar shows it, and at
  // most once a while (`#reading`), not on each update as it's dragged.
  #quoting = false;
  #passage: Status['passage'] = 'none';
  #reading: ReturnType<typeof setTimeout> | undefined;
  // The editor state `#passage` was read from, and the state and passage
  // the status was made from, so a move of the focus alone does no work.
  #readFrom: EditorState | null = null;
  #madeFrom: [EditorState | null, Status['passage']] | null = null;
  // Whether the focus in the toolbar came there from the editor.
  #carried = false;
  readonly #listeners = new Set<() => void>();
  // The selection shown while a form of the toolbar's has the focus (`hold`).
  readonly #held = new PluginKey<DecorationSet>();

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  status = () => this.#status;

  readonly #texts = new Set<() => void>();

  /** Hear once the editor's text has changed, the person's edit or not. */
  onText = (listener: () => void) => {
    this.#texts.add(listener);
    return () => void this.#texts.delete(listener);
  };

  // A selection counts for Comment while it shows: the focus (`focused`)
  // is on the editor's text, not a control in it such as a checkbox, or in
  // the toolbar, reached from there. The editor keeps a selection it's
  // left, as the title or the source beside it takes one.
  #shows(focused: Element | null) {
    if (focused === null) return false;
    if (focused === this.#view?.dom) return true;
    return this.#carried && document.getElementById(this.id)?.contains(focused) === true;
  }

  #update(state: EditorState | null, focused = document.activeElement) {
    if (!state || !this.#quoting || !this.#shows(focused) || !textSelected(state)) {
      clearTimeout(this.#reading);
      this.#reading = undefined;
      this.#readFrom = null;
      this.#passage = 'none';
    } else if (!this.#readFrom || !sameShown(state, this.#readFrom))
      // Not put off again by each change, which in a live session may
      // come from others faster than this.
      this.#reading ??= setTimeout(() => {
        this.#reading = undefined;
        const view = this.#view;
        if (!view) return;
        const quoted = quoteIn(view.state)?.kind;
        this.#readFrom = view.state;
        this.#passage = quoted === 'quote' ? 'text' : quoted === 'too-long' ? quoted : 'none';
        this.#show(view.state);
      }, READ_MS);
    this.#show(state);
  }

  #show(state: EditorState | null) {
    if (this.#madeFrom) {
      const [made, passage] = this.#madeFrom;
      const same = made === null || state === null ? made === state : sameShown(state, made);
      if (same && passage === this.#passage) return;
    }
    this.#madeFrom = [state, this.#passage];
    const status = state && statusOf(state, this.#passage);
    const shown = JSON.stringify(status);
    if (shown === this.#shown) return;
    [this.#status, this.#shown] = [status, shown];
    for (const listener of this.#listeners) listener();
  }

  /** Say in the status what the selection quotes (`on`), as Comment needs, or stop. */
  quoting(on: boolean) {
    if (on === this.#quoting) return;
    this.#quoting = on;
    this.#update(this.#view?.state ?? null);
  }

  /** Run `command` on the editor, which then has the focus again. */
  run(command: Command) {
    const view = this.#view;
    if (!view) return;
    command(view.state, view.dispatch, view);
    view.focus();
  }

  focusEditor() {
    this.#view?.focus();
  }

  /**
   * Highlight `range` while the focus is out of the editor, which then
   * shows no selection, as a form of the toolbar's works on it; null to stop.
   */
  hold(range: Range | null) {
    const view = this.#view;
    const shown = range && range.from < range.to ? range : null;
    view?.dispatch(view.state.tr.setMeta(this.#held, shown));
  }

  /** What the link control would edit now, or null if it doesn't apply. */
  linkTarget(): LinkTarget | null {
    return this.#view && linkTargetOf(this.#view.state);
  }

  /** What the selection quotes for a comment now, if it shows and is text it can quote. */
  quote(): QuoteText | null {
    const view = this.#view;
    const quoted = view && this.#shows(document.activeElement) ? quoteIn(view.state) : null;
    return quoted?.kind === 'quote' ? quoted.quote : null;
  }

  /** The selection now, or null without an editor. */
  selection(): Range | null {
    const selection = this.#view?.state.selection;
    return selection ? { from: selection.from, to: selection.to } : null;
  }

  #upload: Upload | null = null;

  /** Given to `pasting`, which hands over its `Upload` once the editor's made. */
  readonly uploads = (upload: Upload | null) => {
    this.#upload = upload;
  };

  /** Upload `files` and put them in at the cursor, as pasted ones go. */
  upload(files: File[]) {
    if (files.length > 0) this.#upload?.(files);
  }

  readonly plugin = $prose(
    () =>
      new Plugin({
        key: this.#held,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, held) => {
            const range: Range | null | undefined = tr.getMeta(this.#held);
            if (range === undefined) return held.map(tr.mapping, tr.doc);
            if (range === null) return DecorationSet.empty;
            const shown = Decoration.inline(range.from, range.to, { class: 'bg-primary-soft' });
            return DecorationSet.create(tr.doc, [shown]);
          },
        },
        view: (view) => {
          this.#view = view;
          this.#update(view.state);
          // Where the focus goes from and to, which `focusout` names before it's there.
          const moved = (event: FocusEvent) => {
            if (this.#view !== view) return;
            const [from, to] = (
              event.type === 'focusin'
                ? [event.relatedTarget, event.target]
                : [event.target, event.relatedTarget]
            ) as [Element | null, Element | null];
            const bar = document.getElementById(this.id);
            const within = (element: Element | null) =>
              element !== null && bar?.contains(element) === true;
            this.#carried = within(to) && (from === view.dom || (within(from) && this.#carried));
            this.#update(view.state, to);
          };
          document.addEventListener('focusin', moved);
          document.addEventListener('focusout', moved);
          return {
            update: (view, previous) => {
              if (!sameShown(view.state, previous)) this.#update(view.state);
              // After the change, as a listener may make one of its own.
              if (view.state.doc !== previous.doc)
                queueMicrotask(() => {
                  for (const listener of [...this.#texts]) listener();
                });
            },
            destroy: () => {
              document.removeEventListener('focusin', moved);
              document.removeEventListener('focusout', moved);
              if (this.#view !== view) return;
              clearTimeout(this.#reading);
              this.#reading = undefined;
              this.#view = null;
              this.#update(null);
            },
          };
        },
        props: {
          decorations: (state) => this.#held.getState(state),
          handleKeyDown: (_view, event) => {
            if (event.key !== 'F10' || !event.altKey) return false;
            document.getElementById(this.id)?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
            return true;
          },
        },
      }),
  );
}

const BUTTONS: { name: FormatName; icon: LucideIcon }[][] = [
  [
    { name: 'bold', icon: Bold },
    { name: 'italic', icon: Italic },
    { name: 'code', icon: Code },
    { name: 'highlight', icon: Highlighter },
  ],
  [
    { name: 'quote', icon: TextQuote },
    { name: 'codeBlock', icon: SquareCode },
  ],
  [
    { name: 'bulletList', icon: List },
    { name: 'orderedList', icon: ListOrdered },
    { name: 'taskList', icon: ListChecks },
  ],
];

// A control's look: compact, muted until hovered, filled while it applies.
export const CONTROL =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-row text-muted-foreground outline-none hover:tint active:tint-strong hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-none aria-disabled:hover:text-muted-foreground aria-disabled:active:bg-none aria-pressed:bg-primary-soft aria-pressed:text-primary-ink';

// Each control is its own memoized component: the status changes with
// most edits, and only the controls it changes for draw again.
type Roving = { tabbable: boolean; onFocus: (key: string) => void };

const roving = (key: string, { tabbable, onFocus }: Roving) => ({
  'data-control': key,
  tabIndex: tabbable ? 0 : -1,
  onFocus: () => onFocus(key),
});

/**
 * A toolbar menu's or popover's content handlers: as it closes, focus goes
 * back to the text, not the control, though not after a click outside it,
 * which took focus where it clicked (as Radix leaves it for its trigger).
 */
function useBackToText(watch: FormatWatch) {
  const outside = useRef(false);
  return {
    onInteractOutside: () => void (outside.current = true),
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      if (!outside.current) watch.focusEditor();
      outside.current = false;
    },
  };
}

// Shift+Enter, as a Mac's menus write it there (#878).
const LINE_BREAK_KEYS = typeof navigator !== 'undefined' && isApple() ? '⇧↩' : 'Shift+Enter';

// The text style menu: text or a heading level, those that don't apply off,
// and a note of the key for a line break, which has no control.
const TextStyle = memo(
  function TextStyle({
    watch,
    style,
    level,
    headings,
    ...focus
  }: Roving & {
    watch: FormatWatch;
    style: Style;
    level: number | null;
    headings: readonly boolean[];
  }) {
    const { t } = useT('editor');
    const backToText = useBackToText(watch);
    const label = styleLabel(t, style);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          {...roving('heading', focus)}
          aria-label={t('toolbar.textStyleOf', { style: label })}
          data-hint={t('toolbar.textStyle')}
          className={cn(CONTROL, 'max-w-44 min-w-28 justify-between px-2 text-sm')}
        >
          {/* As wide as the longest style in the language shown, so it keeps its width as
              the style changes: every label in one cell, all but the style's unseen. Placed
              by inline style, as the layout around them hangs on it. */}
          <span className="min-w-0" style={{ display: 'inline-grid' }}>
            {STYLES.map((each) => (
              <span
                key={each}
                aria-hidden={each !== style}
                data-style={each === style ? 'shown' : undefined}
                className="truncate text-start"
                style={{
                  gridArea: '1 / 1',
                  visibility: each === style ? undefined : 'hidden',
                }}
              >
                {styleLabel(t, each)}
              </span>
            ))}
          </span>
          <ChevronDown className="size-3.5" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" {...backToText}>
          <DropdownMenuRadioGroup value={level === null ? '' : String(level)}>
            {LEVELS.map(({ level: option, format }, i) => (
              <DropdownMenuRadioItem
                key={option}
                value={String(option)}
                disabled={!headings[i]}
                onSelect={() => watch.run(format.run)}
              >
                {styleLabel(t, option)}
                <DropdownMenuShortcut>
                  {shortcutLabel(headingShortcut(option))}
                </DropdownMenuShortcut>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          {/* Not an item, so arrow keys pass it by: the key works in the text. */}
          <div className="flex items-center gap-4 px-2 py-1.5 text-sm text-muted-foreground">
            {t('toolbar.lineBreak')}
            <DropdownMenuShortcut>{LINE_BREAK_KEYS}</DropdownMenuShortcut>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  },
  (a, b) =>
    a.style === b.style &&
    a.level === b.level &&
    a.tabbable === b.tabbable &&
    a.headings.join() === b.headings.join(),
);

const FormatButton = memo(function FormatButton({
  watch,
  name,
  icon: Icon,
  active,
  applies,
  className,
  ...focus
}: Roving & {
  watch: FormatWatch;
  name: FormatName;
  icon: LucideIcon;
  active: boolean;
  applies: boolean;
  className?: string | undefined;
}) {
  const { t } = useT('editor');
  const label = t(`toolbar.formats.${name}`);
  return (
    <button
      type="button"
      {...roving(name, focus)}
      aria-label={label}
      data-hint={label}
      data-hint-keys={shortcutLabel(SHORTCUTS[name])}
      aria-keyshortcuts={ariaShortcut(SHORTCUTS[name])}
      aria-pressed={active}
      // Not `disabled`, which would drop the focus as the selection moves.
      aria-disabled={!applies}
      // The editor keeps the focus and its selection.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => applies && watch.run(FORMATS[name].run)}
      className={cn(CONTROL, 'w-8', className)}
    >
      <Icon className="size-4" strokeWidth={1.75} />
    </button>
  );
});

/** The address the form opens with for `target`. */
const hrefOf = (target: LinkTarget | null) => (target?.kind === 'link' ? target.href : '');

const never = () => () => {};

/** Whether text the editor is to be given is being checked now (`Hold`). */
function useHeld(hold: Hold | undefined): boolean {
  const on = useCallback(() => hold?.checking() ?? false, [hold]);
  return useSyncExternalStore(hold?.subscribe ?? never, on);
}

/**
 * The link control: pressed in a link, it opens a form to send the link
 * elsewhere or take it off, its text kept; on selected text, to link it;
 * at a cursor, to insert a link with its text. The editor keeps its
 * selection while the form is open, and has the focus again as it closes,
 * unless the person clicked elsewhere; cancelled, nothing changes. While
 * the editor takes no edit (`hold`), the form stays open, what's typed in
 * it kept, and can't be sent (#1593). As the text changes, it looks again
 * at what it edits, as there may be another link there now, or none; but
 * one opened to insert a link still does, beside any that's there now.
 */
const LinkControl = memo(function LinkControl({
  watch,
  hold,
  active,
  applies,
  ...focus
}: Roving & { watch: FormatWatch; hold: Hold | undefined; active: boolean; applies: boolean }) {
  const [target, setTarget] = useState<LinkTarget | null>(null);
  const [text, setText] = useState('');
  const [href, setHref] = useState('');
  const { t } = useT('editor');
  const backToText = useBackToText(watch);

  // What it's open for now, drawn so yet or not, and its form once it is.
  const opened = useRef<LinkTarget['kind'] | null>(null);
  // Whether the address is the person's, not the link's.
  const typed = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const onOpenChange = (open: boolean) => {
    const next = open ? watch.linkTarget() : null;
    opened.current = next?.kind ?? null;
    typed.current = false;
    watch.hold(next);
    setTarget(next);
    setText('');
    setHref(hrefOf(next));
  };
  const held = useHeld(hold);
  useEffect(() => {
    if (!target) return;
    return watch.onText(() => {
      const found = opened.current ? watch.linkTarget() : null;
      // Where no link can go now, it can't be sent either (`applies`).
      if (!found) return;
      const at = opened.current === 'cursor' && watch.selection();
      const next: LinkTarget = at ? { kind: 'cursor', ...at } : found;
      // Once it has turned to inserting one, it stays so too.
      opened.current = next.kind;
      const focused = form.current?.contains(document.activeElement);
      watch.hold(next);
      flushSync(() => {
        setTarget(next);
        if (!typed.current) setHref(hrefOf(next));
      });
      // What had the focus may be gone, or off, as the form edits something else.
      const { activeElement } = document;
      if (
        focused &&
        (!form.current?.contains(activeElement) || activeElement?.matches(':disabled'))
      )
        field.current?.focus();
    });
  }, [target, watch]);
  // Off: not `disabled`, which would drop the focus.
  const takes = applies && !held;
  const done = (command: Command) => {
    // It may be held since this was drawn.
    if (!takes || hold?.checking()) return;
    onOpenChange(false);
    watch.run(command);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const to = destination(href);
    if (!target || !to) return;
    done(target.kind === 'cursor' ? insertLink(text.trim() || href.trim(), to) : setLink(to));
  };

  return (
    <Popover open={target !== null} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...roving('link', focus)}
          aria-label={t('toolbar.link.button')}
          data-hint={t('toolbar.link.button')}
          aria-pressed={active}
          aria-disabled={!applies}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => !applies && event.preventDefault()}
          className={cn(CONTROL, 'w-8')}
        >
          <Link className="size-4" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80"
        aria-label={target ? t(`toolbar.link.${target.kind}`) : undefined}
        // Back to the text, its selection as it was, not the control.
        {...backToText}
      >
        <form ref={form} onSubmit={submit} className="grid gap-3">
          {target?.kind === 'cursor' && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${watch.id}-link-text`}>{t('toolbar.link.text')}</Label>
              <Input
                id={`${watch.id}-link-text`}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={t('toolbar.link.textPlaceholder')}
              />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${watch.id}-link-href`}>{t('toolbar.link.to')}</Label>
            <Input
              ref={field}
              id={`${watch.id}-link-href`}
              value={href}
              onChange={(event) => {
                typed.current = true;
                setHref(event.target.value);
              }}
              placeholder="https://example.com"
              spellCheck={false}
            />
          </div>
          <div className="flex items-center gap-2">
            {target?.kind === 'link' && target.removable && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-disabled={!takes}
                onClick={() => done(removeLink)}
              >
                {t('toolbar.link.remove')}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={() => onOpenChange(false)}
            >
              {t('toolbar.link.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!href.trim()} aria-disabled={!takes}>
              {target?.kind === 'link' ? t('toolbar.link.save') : t('toolbar.link.add')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
});

// The quote menu: the kind of quote the selection is in, and each to turn
// it into, or to quote the selection as.
const QuoteKindMenu = memo(function QuoteKindMenu({
  watch,
  kind,
  applies,
  ...focus
}: Roving & { watch: FormatWatch; kind: QuoteKind | undefined; applies: boolean }) {
  const current = QUOTE_KINDS.find((option) => option.kind === kind);
  const { t } = useT('editor');
  const backToText = useBackToText(watch);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        {...roving('quoteKind', focus)}
        aria-label={
          current
            ? t('toolbar.quoteTypeOf', { kind: t(`quoteKinds.${current.kind ?? 'quote'}`) })
            : t('toolbar.quoteType')
        }
        data-hint={t('toolbar.quoteType')}
        className={cn(CONTROL, 'w-4 rounded-l-none')}
      >
        <ChevronDown className="size-3.5" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" {...backToText}>
        <DropdownMenuRadioGroup value={current?.label ?? ''}>
          {QUOTE_KINDS.map(({ kind: option, label, icon: Icon }) => (
            <DropdownMenuRadioItem
              key={label}
              value={label}
              disabled={!applies}
              onSelect={() => watch.run(quoteAs(option).run)}
            >
              <Icon strokeWidth={1.75} />
              {t(`quoteKinds.${option ?? 'quote'}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

// Each colour's swatch, as a highlight's background and as text: whole
// class names, which Tailwind finds here.
const HIGHLIGHT_SWATCHES: Record<ColorName | 'plain', string> = {
  plain: 'bg-(--highlight)',
  red: 'bg-(--highlight-red)',
  orange: 'bg-(--highlight-orange)',
  yellow: 'bg-(--highlight-yellow)',
  green: 'bg-(--highlight-green)',
  blue: 'bg-(--highlight-blue)',
  purple: 'bg-(--highlight-purple)',
};
const TEXT_SWATCHES: Record<ColorName, string> = {
  red: 'text-(--text-red)',
  orange: 'text-(--text-orange)',
  yellow: 'text-(--text-yellow)',
  green: 'text-(--text-green)',
  blue: 'text-(--text-blue)',
  purple: 'text-(--text-purple)',
};

const Swatch = ({ className }: { className: string }) => (
  <span
    aria-hidden
    className={cn(
      'grid size-4 shrink-0 place-items-center rounded-[4px] text-xs font-bold',
      className,
    )}
  />
);

/**
 * The highlight's menu, beside its button: a plain highlight (`==text==`,
 * as the button and Ctrl+Shift+H give), one in a theme colour, or none;
 * then the text's colour, the theme's or one of its colours. Each choice
 * replaces the selection's highlight or colour, or gives what's typed next
 * at a cursor. Checked: what all of the selection has.
 */
const ColorMenu = memo(function ColorMenu({
  watch,
  highlight,
  text,
  highlights,
  texts,
  ...focus
}: Roving & { watch: FormatWatch } & Status['colors']) {
  const { t } = useT('editor');
  const backToText = useBackToText(watch);
  const colorLabel = (color: ColorName) => t(`toolbar.colors.${color}`);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        {...roving('colors', focus)}
        aria-label={t('toolbar.colors.menu')}
        data-hint={t('toolbar.colors.menu')}
        className={cn(CONTROL, 'w-4 rounded-l-none')}
      >
        <ChevronDown className="size-3.5" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      {/* Two columns, the highlight's and the text's, side by side. */}
      <DropdownMenuContent
        align="start"
        className="grid w-auto grid-cols-[auto_auto] gap-x-1"
        {...backToText}
      >
        <DropdownMenuRadioGroup aria-label={t('toolbar.colors.highlight')} value={highlight ?? ''}>
          <DropdownMenuLabel>{t('toolbar.colors.highlight')}</DropdownMenuLabel>
          <DropdownMenuRadioItem
            value="plain"
            disabled={!highlights}
            onSelect={() => watch.run(setColor('highlight', 'plain'))}
          >
            <Swatch className={HIGHLIGHT_SWATCHES.plain} />
            {t('toolbar.colors.highlight')}
            <DropdownMenuShortcut>{shortcutLabel(SHORTCUTS.highlight)}</DropdownMenuShortcut>
          </DropdownMenuRadioItem>
          {COLORS.map((color) => (
            <DropdownMenuRadioItem
              key={color}
              value={color}
              disabled={!highlights}
              onSelect={() => watch.run(setColor('highlight', color))}
            >
              <Swatch className={HIGHLIGHT_SWATCHES[color]} />
              {colorLabel(color)}
            </DropdownMenuRadioItem>
          ))}
          <DropdownMenuRadioItem
            value="none"
            disabled={!highlights}
            onSelect={() => watch.run(setColor('highlight', null))}
          >
            <Swatch className="border border-border" />
            {t('toolbar.colors.noHighlight')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuRadioGroup aria-label={t('toolbar.colors.text')} value={text ?? ''}>
          <DropdownMenuLabel>{t('toolbar.colors.text')}</DropdownMenuLabel>
          <DropdownMenuRadioItem
            value="none"
            disabled={!texts}
            onSelect={() => watch.run(setColor('text', null))}
          >
            <Swatch className="text-foreground after:content-['A']" />
            {t('toolbar.colors.default')}
          </DropdownMenuRadioItem>
          {COLORS.map((color) => (
            <DropdownMenuRadioItem
              key={color}
              value={color}
              disabled={!texts}
              onSelect={() => watch.run(setColor('text', color))}
            >
              <Swatch className={cn(TEXT_SWATCHES[color], "after:content-['A']")} />
              {colorLabel(color)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

/**
 * **Comment** (ADR 0014, decision 13): it opens the comments panel with
 * what the selection quotes (`onComment`). Dimmed, it says why: nothing
 * selected, or too much.
 */
const CommentControl = memo(function CommentControl({
  watch,
  passage,
  onComment,
  ...focus
}: Roving & {
  watch: FormatWatch;
  passage: Status['passage'];
  onComment: (quote: QuoteText) => Promise<void>;
}) {
  const { t } = useT('editor');
  const [busy, setBusy] = useState(false);
  const applies = passage === 'text' && !busy;
  const hint =
    passage === 'text'
      ? t('toolbar.comment.label')
      : passage === 'too-long'
        ? t('toolbar.comment.tooLong', { count: MAX_QUOTE })
        : t('toolbar.comment.none');
  return (
    <button
      type="button"
      {...roving('comment', focus)}
      aria-label={t('toolbar.comment.label')}
      data-hint={hint}
      {...(passage !== 'text' && { 'aria-description': hint })}
      // Not `disabled`, which would drop the focus as the selection moves.
      aria-disabled={!applies}
      // The editor keeps the focus and its selection.
      onMouseDown={(event) => event.preventDefault()}
      // What it quotes is read again as it's pressed, as the status may lag the selection.
      onClick={() => {
        const quote = !busy && watch.quote();
        if (!quote) return;
        setBusy(true);
        void onComment(quote).finally(() => setBusy(false));
      }}
      className={cn(CONTROL, 'px-2 text-sm')}
    >
      <MessageSquare className="size-4" strokeWidth={1.75} />
      <span className="max-sm:sr-only">{t('toolbar.comment.button')}</span>
    </button>
  );
});

// What tells attachments apart in the picker, beside their names: their
// kind and size.
function described(t: TFunction<'editor'>, ref: AttachmentRef) {
  const size = bytes(ref.size);
  if (ref.mediaType.startsWith('image/')) return t('toolbar.attachment.image', { size });
  const type = /\.(\w{1,8})$/.exec(ref.name)?.[1]?.toUpperCase();
  return type
    ? t('toolbar.attachment.typed', { type, size })
    : t('toolbar.attachment.file', { size });
}

/**
 * The attachment picker: the page's attachments, each put in at the cursor
 * as often as wanted with no new upload, an image shown inline and any
 * other file a link to download it; and a file uploaded and put in at the
 * cursor, as one pasted is. The editor keeps its selection while it's open.
 */
const AttachmentControl = memo(function AttachmentControl({
  watch,
  attachments,
  applies,
  ...focus
}: Roving & { watch: FormatWatch; attachments: readonly AttachmentRef[]; applies: boolean }) {
  const [open, setOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const { t } = useT('editor');
  const backToText = useBackToText(watch);
  const pickFiles = usePickFiles((files) => watch.upload(files));
  const onOpenChange = (next: boolean) => {
    if (next && !applies) return;
    watch.hold(next ? watch.selection() : null);
    setOpen(next);
  };
  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          {...roving('attachment', focus)}
          aria-label={t('toolbar.attachment.insert')}
          data-hint={t('toolbar.attachment.insert')}
          aria-disabled={!applies}
          className={cn(CONTROL, 'w-8')}
        >
          <Paperclip className="size-4" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72" {...backToText}>
          <DropdownMenuLabel>{t('toolbar.attachment.heading')}</DropdownMenuLabel>
          {attachments.length === 0 && (
            <DropdownMenuItem disabled>{t('toolbar.attachment.none')}</DropdownMenuItem>
          )}
          {attachments.map((ref) => {
            const Icon = ref.mediaType.startsWith('image/') ? FileImage : FileText;
            return (
              <DropdownMenuItem key={ref.id} onSelect={() => watch.run(insertAttachment(ref))}>
                <Icon strokeWidth={1.75} />
                <span className="grid min-w-0">
                  <span className="truncate">
                    <Name>{ref.name}</Name>
                  </span>
                  <span className="text-xs text-muted-foreground">{described(t, ref)}</span>
                </span>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => file.current?.click()}>
            <FileUp strokeWidth={1.75} />
            {t('toolbar.attachment.upload')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={file}
        type="file"
        multiple
        hidden
        aria-label={t('toolbar.attachment.uploadInput')}
        onClick={pickFiles}
        onChange={(event) => {
          watch.upload(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
    </>
  );
});

/**
 * **Insert table**: a grid picker of its size, up to `MOST_COLUMNS` by
 * `MOST_ROWS`, under a header row it always has. Pointing at a cell, or
 * moving to it with the arrow keys, shows that size; a click, Enter or
 * Space puts the table in at the cursor. One tab stop in the picker.
 */
const TableControl = memo(function TableControl({
  watch,
  applies,
  ...focus
}: Roving & { watch: FormatWatch; applies: boolean }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState({ columns: 3, rows: 2 });
  const { t } = useT('editor');
  const backToText = useBackToText(watch);
  const grid = useRef<HTMLDivElement>(null);
  const onOpenChange = (next: boolean) => {
    if (next && !applies) return;
    watch.hold(next ? watch.selection() : null);
    setOpen(next);
  };
  const choose = (columns: number, rows: number) => {
    onOpenChange(false);
    watch.run(insertTable(columns, rows));
  };
  const moveTo = (columns: number, rows: number) => {
    const next = {
      columns: Math.min(Math.max(columns, 1), MOST_COLUMNS),
      rows: Math.min(Math.max(rows, 1), MOST_ROWS),
    };
    setSize(next);
    grid.current?.querySelector<HTMLElement>(`[data-size="${next.columns}x${next.rows}"]`)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { columns, rows } = size;
    const to = {
      ArrowRight: [columns + 1, rows],
      ArrowLeft: [columns - 1, rows],
      ArrowDown: [columns, rows + 1],
      ArrowUp: [columns, rows - 1],
      Home: [1, rows],
      End: [MOST_COLUMNS, rows],
    }[event.key];
    // The size shown, which pointing may have changed from the cell focused.
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      return choose(columns, rows);
    }
    if (!to) return;
    event.preventDefault();
    moveTo(to[0] ?? 1, to[1] ?? 1);
  };
  const described = t('toolbar.table.chosen', size);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...roving('table', focus)}
          aria-label={t('toolbar.table.insert')}
          data-hint={t('toolbar.table.insert')}
          aria-disabled={!applies}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => !applies && event.preventDefault()}
          className={cn(CONTROL, 'w-8')}
        >
          <Table className="size-4" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-3"
        aria-label={t('toolbar.table.insert')}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          moveTo(size.columns, size.rows);
        }}
        {...backToText}
      >
        <div
          ref={grid}
          role="grid"
          aria-label={t('toolbar.table.size')}
          aria-description={t('toolbar.table.sizeNote')}
          onKeyDown={onKeyDown}
          // MOST_COLUMNS of them.
          className="grid grid-cols-[repeat(8,1.5rem)] gap-0.5"
        >
          {/* The header row each table has, as the size chosen shows it. */}
          <div role="row" aria-hidden className="contents">
            {Array.from({ length: MOST_COLUMNS }, (_, i) => (
              <span
                key={i}
                className={cn(
                  'h-3 rounded-[3px] border border-border',
                  i < size.columns && 'border-primary bg-primary',
                )}
              />
            ))}
          </div>
          {Array.from({ length: MOST_ROWS }, (_, row) => (
            <div key={row} role="row" className="contents">
              {Array.from({ length: MOST_COLUMNS }, (_, column) => {
                const [columns, rows] = [column + 1, row + 1];
                const chosen = columns <= size.columns && rows <= size.rows;
                const here = columns === size.columns && rows === size.rows;
                return (
                  <button
                    key={column}
                    type="button"
                    role="gridcell"
                    data-size={`${columns}x${rows}`}
                    aria-label={t('toolbar.table.cell', { columns, rows })}
                    aria-selected={here}
                    tabIndex={here ? 0 : -1}
                    onPointerEnter={() => setSize({ columns, rows })}
                    onFocus={() => setSize({ columns, rows })}
                    onClick={() => choose(columns, rows)}
                    className={cn(
                      'size-6 rounded-[3px] border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      chosen && 'border-primary bg-primary-soft',
                    )}
                  />
                );
              })}
            </div>
          ))}
        </div>
        <p aria-hidden className="mt-2 text-center text-sm text-muted-foreground">
          {described}
        </p>
      </PopoverContent>
    </Popover>
  );
});

/**
 * Formatting for the visual editor: a heading menu, then bold, italic,
 * inline code, highlight (with a menu of the theme's colours for it and
 * for text), quote (with a menu of its kinds: an ordinary quote or one
 * of GitHub's alerts), code block and lists, each pressed while the
 * selection has it and taking it off then, a link, an attachment
 * picker (`attachments`, the page's) and Insert table. One stop in the tab order:
 * arrow keys, Home and End move along it, Escape goes back to the text.
 * **Comment** follows, where the page takes comments on passages
 * (`onComment`). Plugins' buttons (`plugins`) come last, each a tab stop
 * of its own. It stays above the text as that scrolls, and wraps on a
 * narrow window.
 */
export function FormatToolbar({
  watch,
  hold,
  attachments,
  onComment,
  plugins,
}: {
  watch: FormatWatch;
  /** When the editor takes no edit. */
  hold?: Hold | undefined;
  attachments: readonly AttachmentRef[];
  onComment?: ((quote: QuoteText) => Promise<void>) | null | undefined;
  plugins?: ReactNode;
}) {
  const { t } = useT('editor');
  const status = useSyncExternalStore(watch.subscribe, watch.status);
  const commenting = Boolean(onComment);
  useLayoutEffect(() => {
    watch.quoting(commenting);
    return () => watch.quoting(false);
  }, [watch, commenting]);
  const bar = useRef<HTMLDivElement>(null);
  // The control Tab reaches, the last one focused.
  const [last, setCurrent] = useState('heading');
  // Comment, gone as the page stops taking comments, leaves the tab stop at the start.
  const current = last === 'comment' && !onComment ? 'heading' : last;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys in the heading menu, which is elsewhere in the page, are its own.
    if (!bar.current?.contains(event.target as Node)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      return watch.focusEditor();
    }
    const controls = [...bar.current.querySelectorAll<HTMLElement>('[data-control]')];
    const at = controls.indexOf(event.target as HTMLElement);
    const next = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      Home: 0,
      End: controls.length - 1,
    }[event.key];
    if (at < 0 || next === undefined) return;
    event.preventDefault();
    controls[(next + controls.length) % controls.length]?.focus();
  };

  return (
    <div
      ref={bar}
      id={watch.id}
      role="toolbar"
      aria-label={t('toolbar.label')}
      aria-controls="page-visual"
      onKeyDown={onKeyDown}
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-input px-1.5 py-1"
    >
      <TextStyle
        watch={watch}
        style={status?.style ?? 0}
        level={status?.level ?? null}
        headings={status?.headings ?? []}
        tabbable={current === 'heading'}
        onFocus={setCurrent}
      />
      {BUTTONS.map((group, i) => (
        <Fragment key={i}>
          <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5" />
          {group.map((button) => {
            const kind = button.name === 'quote' ? status?.quote.kind : undefined;
            const control = (
              <FormatButton
                key={button.name}
                watch={watch}
                {...button}
                // In a quote, its kind's icon.
                icon={kind ? ALERT_ICONS[kind] : button.icon}
                active={status?.formats[button.name].active ?? false}
                applies={status?.formats[button.name].applies ?? false}
                tabbable={current === button.name}
                onFocus={setCurrent}
                className={
                  button.name === 'quote' || button.name === 'highlight'
                    ? 'rounded-r-none'
                    : undefined
                }
              />
            );
            // A split button: the highlight's toggle, then its colours and the text's.
            if (button.name === 'highlight')
              return (
                <span key={button.name} className="flex">
                  {control}
                  <ColorMenu
                    watch={watch}
                    highlight={status?.colors.highlight ?? 'none'}
                    text={status?.colors.text ?? 'none'}
                    highlights={status?.colors.highlights ?? false}
                    texts={status?.colors.texts ?? false}
                    tabbable={current === 'colors'}
                    onFocus={setCurrent}
                  />
                </span>
              );
            if (button.name !== 'quote') return control;
            // A split button: the quote's toggle, then its kinds.
            return (
              <span key={button.name} className="flex">
                {control}
                <QuoteKindMenu
                  watch={watch}
                  kind={kind}
                  applies={status?.quote.applies ?? false}
                  tabbable={current === 'quoteKind'}
                  onFocus={setCurrent}
                />
              </span>
            );
          })}
        </Fragment>
      ))}
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5" />
      <LinkControl
        watch={watch}
        hold={hold}
        active={status?.link.active ?? false}
        applies={status?.link.applies ?? false}
        tabbable={current === 'link'}
        onFocus={setCurrent}
      />
      <AttachmentControl
        watch={watch}
        attachments={attachments}
        applies={status?.attachment ?? false}
        tabbable={current === 'attachment'}
        onFocus={setCurrent}
      />
      <TableControl
        watch={watch}
        applies={status?.table ?? false}
        tabbable={current === 'table'}
        onFocus={setCurrent}
      />
      {onComment && (
        <>
          <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5" />
          <CommentControl
            watch={watch}
            passage={status?.passage ?? 'none'}
            onComment={onComment}
            tabbable={current === 'comment'}
            onFocus={setCurrent}
          />
        </>
      )}
      {plugins}
    </div>
  );
}
