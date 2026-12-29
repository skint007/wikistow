import { applyTo, Mapping, type TextChange } from './visual/live-text';

/**
 * Text the visual editor is to be given, which its check still holds back,
 * and what the person writes in the editor meanwhile, carried onto it: each
 * edit beside the same words (`wordPieces`), as a live session carries one
 * onto what others wrote (`live-text.ts`). An edit takes out only what the
 * text given still has just as the editor showed it, so nothing newer goes
 * with it (#1602).
 */
export class GivenText {
  /** Both texts here end with a line break, or a last line without one would seem to go on in what was given after it. */
  #text: string;
  /** The editor's text whose edits `#text` has; null until the editor is there. */
  #base: string | null;
  /** How `#base` became `#text`, once it's been worked out. */
  #map: Mapping | null = null;
  readonly #lineBreak: string;
  /** Whether the text given ends without a line break. */
  readonly #open: boolean;

  /** `text`, for an editor that shows `shown`, or null while it's being made. */
  constructor(text: string, shown: string | null) {
    this.#lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    this.#open = !text.endsWith('\n');
    this.#text = this.#closed(text);
    this.#base = shown === null ? null : this.#shown(shown);
  }

  #closed(text: string): string {
    return text.endsWith('\n') ? text : text + this.#lineBreak;
  }

  /** The editor's text, with the line breaks of the text given. */
  #shown(text: string): string {
    return this.#closed(text.replace(/\r?\n/g, this.#lineBreak));
  }

  /** What the page holds: the text given, with what was written meanwhile. */
  get text(): string {
    const last = this.#lineBreak.length;
    return this.#open && this.#text.endsWith(this.#lineBreak)
      ? this.#text.slice(0, -last)
      : this.#text;
  }

  /** `text`, given in its place before the editor had this one. */
  replaced(text: string): GivenText {
    const next = new GivenText(text, null);
    next.#base = this.#base === null ? null : next.#shown(this.#base);
    return next;
  }

  /** The editor shows `written`, whose edits, if it has any, `text` has. */
  shows(written: string): void {
    this.#base = this.#shown(written);
    this.#map = null;
  }

  /** Whether the editor is still being made, so what's written in it can't be told. */
  get unshown(): boolean {
    return this.#base === null;
  }

  #mapped(base: string): Mapping {
    return (this.#map ??= Mapping.byWords(base, this.#text));
  }

  /** The editor's text is now `written`: what's new in it goes into `text`. Whether anything was. */
  write(written: string): boolean {
    const base = this.#base;
    const now = this.#shown(written);
    if (base === null || now === base) return false;
    const own = Mapping.byWords(base, now, true).changes(base, now);
    for (const { from, remove } of own) this.#spare(base, from, from + remove);
    const changes = own.map((change) => this.#placed(base, change));
    const map = this.#mapped(base);
    const text = applyTo(this.#text, map.carry(changes));
    this.#map = map.afterOwn(changes);
    this.#base = now;
    this.#text = text;
    // What's written took the place of the last line break given.
    if (!text.endsWith('\n')) this.#insert(text.length, this.#lineBreak);
    return true;
  }

  /**
   * Of what goes from `from` to `to` in `base`, leave each line, or part of
   * one, that isn't just the same in the text given: what's there is newer.
   */
  #spare(base: string, from: number, to: number) {
    for (let start = from; start < to;) {
      const line = base.indexOf('\n', start);
      const end = line < 0 || line >= to ? to : line + 1;
      const map = this.#mapped(base);
      if (!map.keeps(start, end)) this.#map = map.without(start, end);
      start = end;
    }
  }

  /**
   * `change`, of `base`, where what it puts in goes in the text given: beside
   * the character before it, if that's still there, or starting a line, at
   * the end of the line that's on now. Beside words that are gone, or in a
   * page that was empty, on lines of its own.
   */
  #placed(base: string, change: TextChange): TextChange {
    const { from, remove, insert } = change;
    const map = this.#mapped(base);
    const end = from + remove;
    // Put in place of what's still there, or some of it, it goes there.
    if (insert === '' || map.hasAny(from, end)) return change;
    // A table's padding, as the editor writes it, goes after what's in the cell.
    if (
      /^[ -]+$/.test(insert) &&
      /^[ \t]*\|/.test(base.slice(base.lastIndexOf('\n', from - 1) + 1))
    )
      return change;
    const [before, after] = [from - 1, end].map((at) => /[^\r\n]/.test(base.charAt(at)));
    if (before && map.has(from - 1)) {
      const beside = map.toBody(from - 1) + 1;
      if (!/^[\r\n]/.test(insert) || after) return { ...change, at: beside };
      const line = this.#text.slice(beside).search(/[\r\n]/);
      return { ...change, at: Math.min(beside + Math.max(line, 0), map.toBody(from)) };
    }
    if (after && map.has(end)) return change;
    // Lines of their own, after the line they were written after.
    if (remove === 0 && !before && insert.endsWith('\n') && from > 0 && map.has(from - 1))
      return { ...change, at: map.toBody(from - 1) + 1 };
    // The line's other words are there still: among them.
    const line = base.lastIndexOf('\n', from - 1) + 1;
    if (map.hasAny(line, Math.max(line, base.indexOf('\n', end)))) return change;
    const alone = before || after || remove > 0 || base === this.#lineBreak;
    return alone ? { ...change, at: this.#apart(map.toBody(from)) } : change;
  }

  /** `at` in the text given, if that's at either end of a line, with an empty line put in on each side that has none. */
  #apart(at: number): number {
    const text = this.#text;
    const before = /(?:^|\n)\r?\n$/.test(text.slice(0, at)) || at === 0;
    const starts = at === 0 || text[at - 1] === '\n';
    const ends = /^(?:\r?\n|$)/.test(text.slice(at));
    // In the middle of a line, or among a table's rows, it goes as it is.
    if ((!starts && !ends) || /^[ \t]*\|/.test(text.slice(at))) return at;
    if (!ends) this.#insert(at, this.#lineBreak.repeat(2));
    if (before) return at;
    const breaks = this.#lineBreak.repeat(starts ? 1 : 2);
    this.#insert(at, breaks, true);
    return at + breaks.length;
  }

  /** Put `insert` in the text given at `at`, as if it had been given so, before or after what was taken out there. */
  #insert(at: number, insert: string, first = false) {
    this.#map = this.#map?.remote([{ retain: at }, { insert }], false, first) ?? null;
    this.#text = this.#text.slice(0, at) + insert + this.#text.slice(at);
  }

  /** Whether what the editor shows from `from` to `to` in its text, `written`, is there still just so, nothing put in it. */
  keeps(written: string, from: number, to: number): boolean {
    const base = this.#base;
    if (base === null || base !== this.#shown(written)) return false;
    const breaks = (at: number) => written.slice(0, at).replace(/\r?\n/g, this.#lineBreak).length;
    const [start, end] = [breaks(from), breaks(to)];
    const map = this.#mapped(base);
    const at = map.toBody(start);
    return map.keeps(start, end) && this.#text.startsWith(base.slice(start, end), at);
  }
}
