import {
  matchMentions,
  mentionKey,
  mentionQuery,
  mentionsOf,
  messageText,
  shownName,
  type ChatMessage,
  type Mention,
} from '@wikistow/client/assistant';
import { baseKeymap, splitBlock } from '@milkdown/kit/prose/commands';
import { closeHistory, history, redo, undo } from '@milkdown/kit/prose/history';
import { keydownHandler } from '@milkdown/kit/prose/keymap';
import { Fragment, type Node, Schema, Slice } from '@milkdown/kit/prose/model';
import { EditorState, Selection, type Transaction } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { showHint } from '@/components/ui/tooltip';
import { composingKey } from '@/lib/composing';
import { cn } from '@/lib/utils';
import { useT } from '../i18n';
import { MentionBadge } from './mention-badge';
import { MentionList, optionId } from './mention-list';

// The page chat's message box (#1982): plain text, with each page or folder
// chosen with `@` a badge in it. A small ProseMirror document, since a text
// area can't hold one: lines of text, and the badge a node that acts as one
// character, so cutting, pasting and undoing take it with the text around
// it. Loaded with the chat, not with the app (`useMentionBox`).

/** What stands for a badge where the text before the cursor is read for an `@`. */
const OBJECT = '\ufffc';

/**
 * The box's document, for one box. A badge is pasted back only if `known`
 * here: another app's text can't make one, and the clipboard holds only
 * which page or folder it is, and its name.
 */
function schemaFor(known: ReadonlyMap<string, Mention>, untitled: () => string) {
  const text = (node: Node) => `@${shownName(node.attrs['mention'] as Mention, untitled())}`;
  return new Schema({
    nodes: {
      doc: { content: 'line+' },
      line: {
        content: '(text | mention)*',
        toDOM: () => ['p', 0],
        parseDOM: [{ tag: 'p' }, { tag: 'div' }],
      },
      mention: {
        inline: true,
        atom: true,
        // Never selected on its own, where typing would replace it: the cursor goes past it.
        selectable: false,
        attrs: { mention: {} },
        leafText: text,
        toDOM: (node) => [
          'span',
          { 'data-mention': mentionKey(node.attrs['mention'] as Mention) },
          text(node),
        ],
        parseDOM: [
          {
            tag: 'span[data-mention]',
            getAttrs: (dom) => {
              const mention = known.get(dom.getAttribute('data-mention') ?? '');
              return mention ? { mention } : false;
            },
          },
        ],
      },
      text: {},
    },
  });
}

const textLines = (schema: Schema, text: string) =>
  text.split(/\r\n?|\n/).map((line) => schema.node('line', null, line ? [schema.text(line)] : []));

function docOf(schema: Schema, message: ChatMessage): Node {
  const lines: Node[][] = [[]];
  for (const part of message) {
    if (typeof part !== 'string') {
      lines.at(-1)!.push(schema.node('mention', { mention: part }));
      continue;
    }
    part.split('\n').forEach((line, index) => {
      if (index > 0) lines.push([]);
      if (line) lines.at(-1)!.push(schema.text(line));
    });
  }
  return schema.node(
    'doc',
    null,
    lines.map((line) => schema.node('line', null, line)),
  );
}

function messageOf(doc: Node): ChatMessage {
  const message: (string | Mention)[] = [];
  const add = (text: string) => {
    const last = message.at(-1);
    if (typeof last === 'string') message[message.length - 1] = last + text;
    else message.push(text);
  };
  doc.forEach((line, _offset, index) => {
    if (index > 0) add('\n');
    line.forEach((node) => {
      if (node.isText) add(node.text ?? '');
      else message.push(node.attrs['mention'] as Mention);
    });
  });
  return message;
}

/** The text in `data`, or null for what was copied from a box with a badge in it. */
const textIn = (data: DataTransfer | null) =>
  !data || data.getData('text/html').includes('data-mention=') ? null : data.getData('text/plain');

/** The badge just before or after the cursor, with nothing selected. */
function besideCursor(state: EditorState, side: -1 | 1) {
  const { $from, empty } = state.selection;
  const node = side < 0 ? $from.nodeBefore : $from.nodeAfter;
  if (!empty || node?.type.name !== 'mention') return null;
  const from = side < 0 ? $from.pos - node.nodeSize : $from.pos;
  return { from, to: from + node.nodeSize };
}

/** The name being typed after an `@` up to the cursor, and where that is. */
function typedName(state: EditorState) {
  const { $from, empty } = state.selection;
  if (!empty) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, OBJECT);
  const found = mentionQuery(before);
  return found && { from: $from.start() + found.at, to: $from.pos, query: found.query };
}
type Typed = NonNullable<ReturnType<typeof typedName>>;

/** A page or folder list being read for the box, or why there is none. */
type Listed = { all: readonly Mention[] | null; failed: boolean };

export type MentionBoxProps = {
  message: ChatMessage;
  onMessage: (message: ChatMessage) => void;
  /** Enter, but not the one that ends an IME's composition, nor with Shift. */
  onSend: () => void;
  /** What `@` offers, read again each time the list opens. */
  load: () => Promise<readonly Mention[]>;
  label: string;
  placeholder: string;
  disabled: boolean;
  /** The box, which scrolls, and its text, whose lines are its children. */
  box: Ref<HTMLElement | null>;
  content: Ref<HTMLElement | null>;
  style: CSSProperties | undefined;
  className: string;
};

export function MentionBox({
  message,
  onMessage,
  onSend,
  load,
  label,
  placeholder,
  disabled,
  box,
  content,
  style,
  className,
}: MentionBoxProps) {
  const { t } = useT('settings');
  const listId = useId();
  const outer = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  useImperativeHandle<HTMLElement | null, HTMLElement | null>(box, () => outer.current);
  // Each badge's element in the document, which React draws the badge into, with a key of its own.
  const [drawn, setDrawn] = useState<ReadonlyMap<HTMLElement, { key: string; mention: Mention }>>(
    new Map(),
  );
  const drawings = useRef(0);
  const [typed, setTyped] = useState<Typed | null>(null);
  const [listed, setListed] = useState<Listed>({ all: null, failed: false });
  const [active, setActive] = useState(0);
  const untitled = t('chat.untitled');
  const query = typed?.query ?? null;
  const options = useMemo(
    () => (query === null || !listed.all ? [] : matchMentions(listed.all, query, untitled)),
    [query, listed.all, untitled],
  );
  // What was typed goes on past a name nothing has: it's only text, as is an `@` the list failed for.
  const loading = typed !== null && listed.all === null && !listed.failed;
  const open = typed !== null && (loading || options.length > 0 || !/\s/u.test(typed.query));
  const at = Math.min(active, Math.max(0, options.length - 1));
  const status = !open
    ? null
    : loading
      ? t('chat.mention.loading')
      : listed.all === null
        ? t('chat.mention.failed')
        : options.length > 0
          ? null
          : query
            ? t('chat.mention.none', { query })
            : t('chat.mention.empty');

  // Badges this box can take back from the clipboard: those listed, and those in it so far.
  const [known] = useState(() => new Map<string, Mention>());
  useLayoutEffect(() => {
    for (const mention of mentionsOf(message)) known.set(mentionKey(mention), mention);
  }, [known, message]);

  const pick = (mention: Mention) => {
    const editor = view.current;
    if (!editor || !typed) return;
    const { schema, doc, tr } = editor.state;
    known.set(mentionKey(mention), mention);
    const next = doc.resolve(typed.to).nodeAfter;
    const spaced = next?.isText && /^\s/u.test(next.text ?? '');
    const nodes = [schema.node('mention', { mention }), ...(spaced ? [] : [schema.text(' ')])];
    // An undo of its own, back to the `@` as typed.
    const change = closeHistory(tr).replaceWith(typed.from, typed.to, nodes);
    // After the space, whether it was there or is new.
    change.setSelection(Selection.near(change.doc.resolve(typed.from + 2)));
    editor.dispatch(change.scrollIntoView());
    editor.focus();
  };

  // What the editor's handlers read as it is now: they are given to it once.
  const now = useRef({ onMessage, onSend, load, open, loading, options, at, pick, untitled });
  useLayoutEffect(() => {
    now.current = { onMessage, onSend, load, open, loading, options, at, pick, untitled };
  });
  // The message as last reported: any other is the chat's own, as after sending.
  const reported = useRef(message);
  // Where an `@` is whose list was closed with Escape, until it is gone.
  const closed = useRef<number | null>(null);
  const typing = useRef<Typed | null>(null);
  const fresh = useRef<(message: ChatMessage) => EditorState>(null);

  useLayoutEffect(() => {
    if (!outer.current) return;
    const schema = schemaFor(known, () => now.current.untitled);
    const plugins = [history()];
    const keys = keydownHandler({
      ...baseKeymap,
      'Mod-z': undo,
      'Mod-y': redo,
      'Shift-Mod-z': redo,
    });
    fresh.current = (message) => {
      const doc = docOf(schema, message);
      return EditorState.create({ doc, plugins, selection: Selection.atEnd(doc) });
    };
    const linesOf = (text: string) => new Slice(Fragment.from(textLines(schema, text)), 1, 1);
    let gone = false;
    const read = () => {
      now.current.load().then(
        (all) => {
          if (gone) return;
          for (const mention of all) known.set(mentionKey(mention), mention);
          setListed({ all, failed: false });
        },
        () => {
          // A list read before is still a good one to choose from: sending checks each.
          if (!gone) setListed(({ all }) => ({ all, failed: true }));
        },
      );
    };
    const offer = (next: Typed | null) => {
      const before = typing.current;
      typing.current = next;
      setTyped(next);
      if (next && next.from !== before?.from) {
        setListed(({ all }) => ({ all, failed: false }));
        read();
      }
      if (next?.query !== before?.query) setActive(0);
    };
    const follow = (editor: EditorView, tr: Transaction) => {
      if (closed.current !== null) {
        const { pos, deleted } = tr.mapping.mapResult(closed.current);
        closed.current = deleted ? null : pos;
      }
      const name = editor.editable ? typedName(editor.state) : null;
      if (!name) return offer(null);
      if (closed.current === name.from) return offer(null);
      // Typing opens it; the cursor only passing by an `@` doesn't.
      if (tr.docChanged || typing.current?.from === name.from) offer(name);
      else offer(null);
    };
    const press = (editor: EditorView, event: KeyboardEvent): boolean => {
      if (composingKey(event)) return false;
      const { open, loading, options, at, pick, onSend } = now.current;
      const plain = !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
      if (open && event.key === 'Escape') {
        // The list's own, not the sheet's the chat may be in.
        event.preventDefault();
        event.stopPropagation();
        closed.current = typing.current?.from ?? null;
        offer(null);
        return true;
      }
      if (open && plain && options.length > 0) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const step = event.key === 'ArrowDown' ? 1 : options.length - 1;
          setActive((at + step) % options.length);
          return true;
        }
        const option = options[at];
        if ((event.key === 'Enter' || event.key === 'Tab') && option) {
          pick(option);
          return true;
        }
      }
      if (event.key === 'Enter') {
        // A name typed faster than the list came waits for it, rather than go as text.
        if (!(open && loading)) onSend();
        return true;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey) {
        const badge = besideCursor(editor.state, event.key === 'Backspace' ? -1 : 1);
        if (badge) {
          editor.dispatch(editor.state.tr.delete(badge.from, badge.to).scrollIntoView());
          return true;
        }
      }
      return keys(editor, event);
    };
    const editor = new EditorView(outer.current, {
      state: fresh.current(reported.current),
      nodeViews: {
        mention: (node) => {
          const dom = document.createElement('span');
          // Its line's whole width at most, so a long name is cut short in it.
          dom.className = 'inline-block max-w-full align-bottom';
          const mention = node.attrs['mention'] as Mention;
          const key = String(++drawings.current);
          setDrawn((drawn) => new Map(drawn).set(dom, { key, mention }));
          return {
            dom,
            destroy: () =>
              setDrawn((drawn) => {
                const left = new Map(drawn);
                left.delete(dom);
                return left;
              }),
          };
        },
      },
      dispatchTransaction(tr) {
        // Each paste and cut is undone on its own, as in a text area.
        if (tr.getMeta('paste') || tr.getMeta('uiEvent') === 'cut') closeHistory(tr);
        editor.updateState(editor.state.apply(tr));
        follow(editor, tr);
        if (tr.docChanged) {
          reported.current = messageOf(editor.state.doc);
          now.current.onMessage(reported.current);
        } else if (tr.selectionSet && editor.hasFocus()) {
          // A badge can't take the focus itself: the cursor moved beside it shows its path.
          const badge = besideCursor(editor.state, -1) ?? besideCursor(editor.state, 1);
          const dom = badge && editor.nodeDOM(badge.from);
          const hinted =
            dom instanceof HTMLElement && dom.querySelector<HTMLElement>('[data-hint]');
          if (hinted) showHint(hinted);
        }
      },
      handleKeyDown: press,
      handleDOMEvents: {
        // The key itself: on iPads and Android, ProseMirror gives `handleKeyDown` an Enter
        // of its own making later, which doesn't say that Shift was down.
        keydown: (editor, event) => {
          if (composingKey(event)) return false;
          // Kept from ProseMirror, which would take it from the sheet the chat may be in.
          if (event.key === 'Escape') return !now.current.open;
          if (event.key !== 'Enter' || !event.shiftKey) return false;
          event.preventDefault();
          // In place of what is selected, which all of it selected isn't split as.
          if (!editor.state.selection.empty) editor.dispatch(editor.state.tr.deleteSelection());
          splitBlock(editor.state, editor.dispatch);
          return true;
        },
        blur: () => {
          offer(null);
          return false;
        },
      },
      // Text alone, as in a text area, but for what was copied here with a badge in it.
      handlePaste(editor, event) {
        const text = textIn(event.clipboardData);
        if (text === null) return false;
        const { tr } = editor.state;
        if (text) tr.replaceSelection(linesOf(text)).scrollIntoView();
        editor.dispatch(tr.setMeta('paste', true));
        return true;
      },
      handleDrop(editor, event, _slice, moved) {
        const text = moved ? null : textIn(event.dataTransfer);
        const at = editor.posAtCoords({ left: event.clientX, top: event.clientY });
        if (text === null || !at) return false;
        const { tr } = editor.state;
        // In the line nearest, when it is dropped beside one.
        const { from } = Selection.near(tr.doc.resolve(at.pos));
        if (text) editor.dispatch(closeHistory(tr).replace(from, from, linesOf(text)));
        editor.focus();
        return true;
      },
      // In the line it goes into, even when whole lines were copied.
      transformPasted: (slice) => Slice.maxOpen(slice.content),
      clipboardTextParser: linesOf,
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, '\n'),
    });
    view.current = editor;
    return () => {
      gone = true;
      view.current = null;
      editor.destroy();
    };
  }, [known]);
  useImperativeHandle<HTMLElement | null, HTMLElement | null>(
    content,
    () => view.current?.dom ?? null,
  );

  useLayoutEffect(() => {
    if (message === reported.current || !view.current || !fresh.current) return;
    reported.current = message;
    closed.current = null;
    typing.current = null;
    setTyped(null);
    // What was sent can't be undone back into the box.
    view.current.updateState(fresh.current(message));
  }, [message]);

  const expanded = open && options.length > 0;
  useLayoutEffect(() => {
    view.current?.setProps({
      editable: () => !disabled,
      attributes: {
        // The whole box, its padding too, so a click, a drop or a menu anywhere in it is the text's.
        class: 'min-h-full px-3 py-2 whitespace-pre-wrap wrap-anywhere outline-none',
        'aria-label': label,
        'aria-placeholder': placeholder,
        ...(disabled && { 'aria-disabled': 'true' }),
        'aria-autocomplete': 'list',
        'aria-haspopup': 'listbox',
        // A box for lines of text, and while it offers a list, a combobox with it.
        ...(open
          ? {
              role: 'combobox',
              'aria-expanded': String(expanded),
              ...(expanded && {
                'aria-controls': listId,
                'aria-activedescendant': optionId(listId, at),
              }),
            }
          : { role: 'textbox', 'aria-multiline': 'true' }),
      },
    });
  }, [disabled, label, placeholder, open, expanded, listId, at]);

  return (
    <div
      ref={outer}
      style={style}
      // Its width is the column's, never a long name's, which is cut short in it.
      className={cn(className, 'relative cursor-text overflow-y-auto p-0 contain-inline-size')}
    >
      {messageText(message, untitled) === '' && (
        <span aria-hidden className="pointer-events-none absolute inset-x-3 top-2 opacity-50">
          {placeholder}
        </span>
      )}
      {[...drawn].map(([element, { key, mention }]) =>
        createPortal(<MentionBadge mention={mention} />, element, key),
      )}
      {open && outer.current && (
        <MentionList
          id={listId}
          anchor={outer.current}
          options={options}
          active={at}
          status={status}
          onActive={setActive}
          onPick={pick}
        />
      )}
    </div>
  );
}
