import type { PropertyData } from '@wikistow/client';
import type { EditorState } from '@milkdown/kit/prose/state';
import { Plugin, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import {
  linkOptions,
  matching,
  TYPING_LINK,
  type LinkOption,
  type LinkOptions,
} from '../link-completions';
import type { OtherPages } from '../../other-pages';
import {
  matchingProperties,
  REFERENCE_PAGE,
  referenceOptions,
  TYPING_REFERENCE,
} from '../property-completions';
import type { LinkAssist } from '../surface';
import { said } from '../said';

// What an atom (a link, an image, a line break) reads as in the text before the cursor.
const ATOM = '￼';

/**
 * What's being typed, the cursor at `to`: a link, `[[` at `from` and the
 * text between, `inReference` when it is a reference's page, typed after
 * `` `= ``; or a reference to a value, typed as text after `` `= `` or
 * `` `=[[Page]]. `` (`prefix`, from its backtick on, the link `match`ed),
 * its name from `from`. Code already a span isn't completed: the cursor is
 * only ever in one as it's put there, not as a reference is typed.
 */
type Typing =
  | { kind: 'link'; from: number; to: number; typed: string; inReference: boolean }
  | {
      kind: 'reference';
      from: number;
      to: number;
      typed: string;
      prefix: string;
      match: RegExpExecArray;
    };

function typingAt(state: EditorState): Typing | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const { parent } = $from;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  if ($from.marks().some((mark) => mark.type.spec.code)) return null;
  const offset = $from.parentOffset;
  const before = parent.textBetween(Math.max(0, offset - 500), offset, undefined, ATOM);
  const match = TYPING_LINK.exec(before);
  // Not an embed (`![[`), nor across an atom.
  if (match && before[match.index - 1] !== '!' && !match[0].includes(ATOM)) {
    const opening = before.slice(0, match.index);
    return {
      kind: 'link',
      from: $from.pos - (before.length - match.index),
      to: $from.pos,
      typed: match[0],
      inReference: REFERENCE_PAGE.test(opening) && !/``=[ \t]*$/.test(opening),
    };
  }
  // Not after another backtick, which opens a longer code span.
  const reference = TYPING_REFERENCE.exec(before);
  if (!reference || before[reference.index - 1] === '`' || reference[0].includes(ATOM)) return null;
  const name = reference.groups?.['name'] ?? '';
  return {
    kind: 'reference',
    from: $from.pos - name.length,
    to: $from.pos,
    typed: name,
    prefix: reference[0].slice(0, reference[0].length - name.length),
    match: reference,
  };
}

/**
 * What the options for `typing` are found for: its kind and where it
 * starts, and for a link, the page its heading is of, after `#`. Typing
 * on in the same list keeps it.
 */
function forTyping(typing: Typing): string {
  const hash = typing.kind === 'link' ? typing.typed.indexOf('#') : -1;
  return `${typing.kind}:${typing.from}:${hash < 0 ? '' : typing.typed.slice(0, hash + 1)}`;
}

/** The list on screen: its options, the one Enter takes, and where the link starts. */
export type CompletionList = {
  id: string;
  /** What the options are for: a link, or a property. */
  label: string;
  options: readonly LinkOption[];
  active: number;
  at: { left: number; top: number; bottom: number };
} | null;

let lists = 0;

/**
 * Wikilink completion in the visual editor, as the source editor has it
 * (`linkOptions`): after `[[`, the pages a link here may name, then
 * "Create page"; after `#`, headings. Arrow keys move through the list,
 * Enter or Tab writes the link as its atom, Escape closes it.
 */
export class LinkCompletion {
  readonly id = `link-options-${++lists}`;
  readonly #links: () => LinkAssist;
  readonly #markdown: () => string;
  readonly #properties: () => readonly PropertyData[] | null;
  readonly #others: () => OtherPages | null;
  #list: CompletionList = null;
  readonly #listeners = new Set<() => void>();
  #view: EditorView | null = null;
  #typing: Typing | null = null;
  #start = 0;
  // Where the person closed the list, which stays closed until they type another link.
  #dismissed: number | null = null;
  #asked = 0;
  // The headings found for the link typed at `from` up to its `#`, kept
  // while only the heading is typed: they may take a while to read (#87).
  // Never when they're cheap to look up again (`LinkAssist.headingsNow`).
  #headings: { from: number; target: string; found: Promise<LinkOptions | null> } | null = null;
  // What the list shown is for (`forTyping`): typing it isn't for closes it at once.
  #shownFor: string | null = null;
  // Whether options are still being found for the typing now.
  #finding = false;

  constructor(
    links: () => LinkAssist,
    markdown: () => string,
    properties: () => readonly PropertyData[] | null = () => null,
    others: () => OtherPages | null = () => null,
  ) {
    this.#links = links;
    this.#markdown = markdown;
    this.#properties = properties;
    this.#others = others;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  list = (): CompletionList => this.#list;

  #show(list: CompletionList) {
    this.#list = list;
    const dom = this.#view?.dom;
    if (dom) {
      dom.setAttribute('aria-expanded', String(list !== null));
      const active = list && list.options.length > 0 ? `${this.id}-${list.active}` : null;
      if (active) dom.setAttribute('aria-activedescendant', active);
      else dom.removeAttribute('aria-activedescendant');
    }
    for (const listener of this.#listeners) listener();
  }

  /** Work the options out again: the pages or link table changed. */
  refresh() {
    this.#typing = null;
    this.#headings = null;
    if (this.#view) this.#update(this.#view);
  }

  #update(view: EditorView) {
    // Nothing is worked out while the editor hasn't focus, as when the
    // pages or the index change after it lost it: typing there works them
    // out again, from what the page offers then (#1355).
    if (!view.hasFocus()) {
      this.#asked++;
      this.#typing = null;
      this.#finding = false;
      // Out of the link the person closed the list of, as when Find
      // selects a match: the next link gets its list.
      if (!typingAt(view.state)) [this.#dismissed, this.#headings] = [null, null];
      if (this.#list) this.#show(null);
      return;
    }
    const typing = typingAt(view.state);
    const was = this.#typing;
    if (typing && was && typing.from === was.from && typing.typed === was.typed) return;
    this.#typing = typing;
    // Options still being found are for typing that's gone.
    const asked = ++this.#asked;
    this.#finding = false;
    if (!typing || this.#dismissed === typing.from) {
      if (!typing) [this.#dismissed, this.#headings] = [null, null];
      if (this.#list) this.#show(null);
      return;
    }
    // A list for other typing, as the pages listed before the link's `#`,
    // or another link's headings, goes at once, so Enter can't write one of
    // its options while this typing's are found, which may take a while, as
    // on the phone (#1355). So does a link's headings' list when they are
    // looked up again (`LinkAssist.headingsNow`): what the lookup finds
    // now may have none of them.
    const shownFor = forTyping(typing);
    const again =
      typing.kind === 'link' &&
      typing.typed.includes('#') &&
      this.#links().headingsNow !== undefined;
    if (this.#list && (this.#shownFor !== shownFor || again)) this.#show(null);
    this.#finding = true;
    void this.#options(typing).then((found) => {
      if (asked !== this.#asked || this.#view !== view) return;
      this.#finding = false;
      const typed = typing.typed.slice(found?.start ?? 0);
      const options = !found
        ? []
        : typing.kind === 'link'
          ? matching(found.options, typed)
          : matchingProperties(found.options, typed);
      if (!found || options.length === 0) {
        this.#show(null);
        return;
      }
      this.#start = found.start;
      const { left, top, bottom } = view.coordsAtPos(
        typing.kind === 'reference' ? typing.from - typing.prefix.length : typing.from,
      );
      const label = typing.kind === 'link' ? said('completion.link') : said('completion.property');
      this.#shownFor = shownFor;
      this.#show({ id: this.id, label, options, active: 0, at: { left, top, bottom } });
    });
  }

  #options(typing: Typing): Promise<LinkOptions | null> {
    if (typing.kind !== 'link') {
      const options = referenceOptions(typing.match, this.#properties(), this.#others());
      return Promise.resolve({ start: 0, options });
    }
    const hash = typing.typed.indexOf('#');
    // A reference's page is a page by its title alone, one that exists.
    if (typing.inReference) {
      if (hash >= 0) return Promise.resolve(null);
      return linkOptions(typing.typed, this.#links(), this.#markdown).then(
        (found) =>
          found && { ...found, options: found.options.filter((option) => option.type === 'page') },
      );
    }
    const links = this.#links();
    if (hash < 0 || links.headingsNow) return linkOptions(typing.typed, links, this.#markdown);
    const target = typing.typed.slice(0, hash + 1);
    const kept = this.#headings;
    if (kept?.from === typing.from && kept.target === target) return kept.found;
    const found = linkOptions(typing.typed, links, this.#markdown);
    this.#headings = { from: typing.from, target, found };
    return found;
  }

  #move(by: number) {
    const list = this.#list;
    if (!list) return;
    const count = list.options.length;
    this.#show({ ...list, active: (list.active + by + count) % count });
  }

  /** Write option `index` as the link or reference being typed. */
  accept(index: number) {
    const [view, typing, list] = [this.#view, this.#typing, this.#list];
    const option = list?.options[index];
    if (view && typing && option && typing.kind !== 'link') {
      this.#reference(view, typing, option.text);
      return;
    }
    const type = view?.state.schema.nodes['wikilink'];
    if (!view || typing?.kind !== 'link' || !option || !type) return;
    const source = `${typing.typed.slice(0, this.#start)}${option.text}]]`;
    const { doc } = view.state;
    const closed = doc.textBetween(typing.to, Math.min(typing.to + 2, doc.content.size)) === ']]';
    // A reference's page is text in its code, not a link of its own.
    const tr = view.state.tr.replaceWith(
      typing.from,
      closed ? typing.to + 2 : typing.to,
      typing.inReference ? view.state.schema.text(source) : type.create({ source }),
    );
    tr.setSelection(
      TextSelection.create(tr.doc, typing.from + (typing.inReference ? source.length : 1)),
    );
    view.dispatch(tr.scrollIntoView());
    view.focus();
    // Refused, as while text the session gave is checked: nothing else happens either.
    if (view.state.doc === doc) return;
    option.accepted?.();
  }

  /**
   * Write `name` as the reference being typed, as inline code from its
   * backtick on, the closing one included if it's there, the cursor after it.
   */
  #reference(view: EditorView, typing: Extract<Typing, { kind: 'reference' }>, name: string) {
    const { state } = view;
    const code = state.schema.marks['inlineCode'];
    if (!code) return;
    const start = typing.from - typing.prefix.length;
    const closed =
      state.doc.textBetween(typing.to, Math.min(typing.to + 1, state.doc.content.size)) === '`';
    const text = `${typing.prefix.slice(1)}${name}`;
    const tr = state.tr.replaceWith(
      start,
      closed ? typing.to + 1 : typing.to,
      state.schema.text(text, [code.create()]),
    );
    tr.setSelection(TextSelection.create(tr.doc, start + text.length));
    view.dispatch(tr.removeStoredMark(code).scrollIntoView());
    view.focus();
  }

  #key(event: KeyboardEvent): boolean {
    const list = this.#list;
    // Escape while the options are still found: they aren't shown when
    // they are, and the key is the editor's.
    if (!list && event.key === 'Escape' && this.#typing && this.#finding) {
      this.#dismissed = this.#typing.from;
      this.#asked++;
      this.#finding = false;
      return false;
    }
    if (!list || event.altKey || event.ctrlKey || event.metaKey) return false;
    switch (event.key) {
      case 'ArrowDown':
        this.#move(1);
        return true;
      case 'ArrowUp':
        this.#move(-1);
        return true;
      case 'Enter':
      case 'Tab':
        this.accept(list.active);
        return true;
      case 'Escape':
        this.#dismissed = this.#typing?.from ?? null;
        // Nor shown once found.
        this.#asked++;
        this.#show(null);
        return true;
      default:
        return false;
    }
  }

  readonly plugin = $prose(
    () =>
      new Plugin({
        view: (view) => {
          this.#view = view;
          view.dom.setAttribute('aria-autocomplete', 'list');
          view.dom.setAttribute('aria-controls', this.id);
          view.dom.setAttribute('aria-expanded', 'false');
          return {
            update: (view) => this.#update(view),
            destroy: () => {
              this.#view = null;
              this.#asked++;
              this.#list = null;
            },
          };
        },
        props: {
          handleKeyDown: (_view, event) => this.#key(event),
          handleDOMEvents: {
            blur: () => {
              this.#asked++;
              this.#finding = false;
              if (this.#list) this.#show(null);
              this.#typing = null;
              return false;
            },
          },
        },
      }),
  );
}
