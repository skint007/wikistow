import { apartFrom, isHeading, markedAs, topBlocks, type TopBlocks } from './top-blocks';
import { byHeading, onlyWords, versions } from './versions';
import { placed, withWords } from './with-words';

/**
 * Text the visual editor is to be given, which its check still holds back,
 * with what the person writes in the editor meanwhile (#1602), by top-level
 * block: a whole list, quote, table or paragraph. One only they changed is as
 * they have it, and one only the text given did as that has it. Where both
 * did, words they changed in lines that are there still go in those
 * (`withWords`); else both versions stay, whole, theirs after the one given.
 * What's in a list or table is never put in among the other's: twice is
 * plain to see, and what's under the wrong item isn't.
 */
export class GivenText {
  readonly #given: TopBlocks;
  readonly #lineBreak: string;
  /** The editor's text as this was given, whose edits it has; null until the editor is there. */
  #base: TopBlocks | null = null;
  /** Which of the blocks of `#base` each of the text given is, or -1, and so by their headings (`byHeading`). */
  #from: readonly number[] = [];
  #fromByHeading: readonly number[] = [];
  /** The editor's text as last told. */
  #written: string | null = null;
  #merged: string;
  /** Where each block written is in `#merged`, and what it is there. */
  #spots: readonly Spot[] = [];

  /** `text`, for an editor that shows `shown`, or null while it's being made. */
  constructor(text: string, shown: string | null) {
    this.#lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    this.#given = topBlocks(text);
    this.#merged = text;
    if (shown !== null) this.shows(shown);
  }

  /** The editor's text, with the line breaks of the text given. */
  #broken(text: string): string {
    return text.replace(/\r?\n/g, this.#lineBreak);
  }

  /** What the page holds: the text given, with what was written meanwhile. */
  get text(): string {
    return this.#merged;
  }

  /** `text`, given in its place before the editor had this one, by someone who saw what was written so far. */
  replaced(text: string): GivenText {
    return new GivenText(text, this.#written);
  }

  /** The editor shows `written`, whose edits, if it has any, the text given has. */
  shows(written: string): void {
    this.#written = this.#broken(written);
    this.#base = topBlocks(this.#written);
    const [was, now] = [this.#base.blocks.map(read), this.#given.blocks.map(read)];
    this.#from = versions(was, now);
    this.#fromByHeading = byHeading(was, now, this.#from);
    this.#merge(this.#base, this.#base);
  }

  /** The editor's text as last told, as far as it's known. */
  get written(): string | null {
    return this.#written;
  }

  /** Whether the editor is still being made, so what's written in it can't be told. */
  get unshown(): boolean {
    return this.#base === null;
  }

  /** The editor's text is now `written`: what's new in it goes into `text`. Whether that changed. */
  write(written: string): boolean {
    const now = this.#broken(written);
    if (this.#base === null || now === this.#written) return false;
    this.#written = now;
    const was = this.#merged;
    this.#merge(this.#base, topBlocks(now));
    return this.#merged !== was;
  }

  #merge(base: TopBlocks, mine: TopBlocks): void {
    const out: Put[] = this.#given.blocks.map(({ text }, given) => ({
      text,
      given,
      mine: -1,
      whole: false,
    }));
    const [old, now] = [base.blocks.map(read), mine.blocks.map(read)];
    // What each block the editor had is in the text given, and what each written was.
    const was = versions(old, now);
    // Which of two that read the same was written in is told by order, so they
    // only go by their headings while each block is where it was.
    const from = onlyWords(old, now, was) ? this.#fromByHeading : this.#from;
    const there: (Put | undefined)[] = old.map(() => undefined);
    for (const [at, i] of from.entries()) if (i >= 0) there[i] = out[at];
    // The one last written or passed, which the next goes after.
    let last: Put | undefined;
    const putIn = (text: string) => {
      // In a page that was empty, after all that was given.
      let at = last ? out.indexOf(last) + 1 : old.length > 0 ? 0 : out.length;
      // Not into code nothing closes.
      if (this.#given.open && at > 0 && out[at - 1]?.given === this.#given.blocks.length - 1) at--;
      const put = { text, given: -1, mine: -1, whole: true };
      out.splice(at, 0, put);
      return put;
    };
    /** The same, put in there too in the text given, as once it's saved. */
    const known = (reads: string) => {
      for (const each of out.slice(last ? out.indexOf(last) + 1 : 0)) {
        if (each.given < 0 || (from[each.given] ?? -1) >= 0) return undefined;
        if (read(each) === reads) return each;
      }
      return undefined;
    };
    /**
     * The version given of the block that `text`, a new one, is a part of, as
     * where they made one list two: all of theirs goes after it.
     */
    const partOf = (text: string, at: number) => {
      const next = was.findIndex((from, k) => k > at && from >= 0);
      const [from, one] = [was[next] ?? -1, there[was[next] ?? -1]];
      const changed = one && now[next] !== old[from] && read(one) !== old[from];
      const lines = new Set(old[from]?.split('\n'));
      const has = read({ text })
        .split('\n')
        .some((line) => line.trim() !== '' && lines.has(line));
      return changed && has ? one : undefined;
    };
    /** After `one`, or what of theirs is after it already. */
    const after = (one: Put) => {
      if (!last || out.indexOf(last) < out.indexOf(one)) last = one;
    };
    const spots = mine.blocks.map(({ text }, at): Put | undefined => {
      const [from, reads] = [was[at] ?? -1, now[at] ?? ''];
      const one = there[from];
      // Taken out of the text given, and nothing was written in it.
      if (from >= 0 && !one && reads === old[from]) return undefined;
      const part = from < 0 && partOf(text, at);
      if (part) after(part);
      let put = one ?? known(reads) ?? putIn(text);
      if (one && reads !== old[from] && reads !== read(one)) {
        after(one);
        const same = read(one) === old[from];
        const words = same ? text : withWords(base.blocks[from]?.text ?? '', text, one.text);
        if (words === null) put = putIn(text);
        else Object.assign(one, { text: words, whole: same });
      }
      put.mine = at;
      return (last = put);
    });
    // Those taken out go if they're just as they were.
    const kept = new Set(was);
    for (const [i, one] of there.entries())
      if (one && !kept.has(i) && read(one) === old[i]) out.splice(out.indexOf(one), 1);
    keepApart(out);
    this.#write(out, mine, spots);
  }

  /** `out` as the text, and where in it each of `mine` is, as `spots` says. */
  #write(out: readonly Put[], mine: TopBlocks, spots: readonly (Put | undefined)[]): void {
    const { blocks, lead } = this.#given;
    const starts = new Map<Put, number>();
    const last = blocks.at(-1);
    let text = out[0]?.given === 0 ? lead : mine.lead;
    for (const [i, put] of out.entries()) {
      const next = out[i + 1];
      starts.set(put, text.length);
      const body = put.text.replace(/\r?\n$/, '');
      text += body;
      const [one, own] = [blocks[put.given], mine.blocks[put.mine]];
      if (!next) {
        // As the text given ends.
        if (one && one === last) text += lineEnd(one.text) + one.gap;
        else text += lineEnd(last ? last.text + last.gap : put.text) && this.#lineBreak;
        continue;
      }
      text += (one && lineEnd(one.text)) || this.#lineBreak;
      // The blank lines between two that are side by side somewhere are as
      // there: none, if it's a heading that ends there still.
      const gap =
        one && next.given === put.given + 1
          ? one.gap
          : own && next.mine === put.mine + 1
            ? own.gap
            : null;
      const none = gap === '' && (isHeading(put.text) || isHeading(next.text));
      text += none ? '' : gap || this.#lineBreak;
    }
    this.#merged = text;
    let from = mine.lead.length;
    this.#spots = mine.blocks.map(({ text, gap }, at) => {
      const put = spots[at];
      const spot = {
        from,
        text,
        to: put && starts.get(put),
        reads: put?.text ?? '',
        whole: !!put?.whole,
      };
      from += text.length + gap.length;
      return spot;
    });
  }

  /** The block a place in the editor's text, `written`, as last told, is in, and where in it that is. */
  #spotAt(written: string, place: number): { spot: Spot; inside: number } | null {
    if (this.#broken(written) !== this.#written) return null;
    // In the line breaks of the text given.
    const at = this.#broken(written.slice(0, place)).length;
    const spot = this.#spots.findLast(({ from }) => from <= at);
    if (!spot) return null;
    return { spot, inside: Math.min(at - spot.from, spot.text.replace(/\r?\n$/, '').length) };
  }

  /** Where a place in the editor's text, `written`, as last told, is in `text`, if its line is there. */
  placeOf(written: string, place: number): number | null {
    const { spot, inside } = this.#spotAt(written, place) ?? {};
    if (spot?.to === undefined || inside === undefined) return null;
    const there = spot.whole ? inside : placed(spot.text, spot.reads, inside);
    return there === null ? null : spot.to + there;
  }

  /**
   * Whether the lines the editor's text, `written`, has from `from` to `to`
   * are in `text` just so, with nothing put in between them.
   */
  keeps(written: string, from: number, to: number): boolean {
    // Their own version of a block is just what they wrote, but for a list's marker.
    const [one, other] = [from, to].map((place) => this.#spotAt(written, place)?.spot);
    if (one?.whole && one === other) return true;
    const end = written.indexOf('\n', to);
    const [start, stop] = [written.lastIndexOf('\n', from - 1) + 1, end < 0 ? written.length : end];
    const [first, last] = [this.placeOf(written, start), this.placeOf(written, stop)];
    if (first === null || last === null) return false;
    const [before, after] = [this.#merged.slice(0, first), this.#merged.slice(last)];
    return (
      /(?:^|\n)$/.test(before) &&
      /^\r?(?:\n|$)/.test(after) &&
      this.#merged.slice(first, last) === this.#broken(written.slice(start, stop))
    );
  }
}

/** A block of the merged text: which it is of the text given, and of what's written, or -1. */
type Put = {
  text: string;
  readonly given: number;
  mine: number;
  /** Whether it's as it was written, whatever was given. */
  whole: boolean;
};

/**
 * Two lists now side by side are two still: one written has another marker,
 * or goes after the next, if both a numbered list has are taken.
 */
function keepApart(out: Put[]): void {
  for (let i = 0; i < out.length; i++) {
    const [put, next] = [out[i] as Put, out[i + 1]];
    const last = out[i - 1];
    // Two given stay as they are, unless what was between them is gone.
    const beside = put.whole || (last && !last.whole && last.given !== put.given - 1);
    const text = apartFrom(
      put.text,
      beside && last ? last.text : '',
      next && !next.whole ? next.text : '',
    );
    if (text !== null) put.text = text;
    // The next is one given, so this ends.
    else if (next && put.whole) [out[i], out[i + 1], i] = [next, put, i - 1];
  }
}

/** Where a block written, `text`, from `from` on, is in the merged text, and what it reads there. */
type Spot = Pick<Put, 'text' | 'whole'> & { from: number; to: number | undefined; reads: string };

/** What a block reads, whichever line breaks and marker for its list it has, and whether one ends it. */
const read = ({ text }: { text: string }) =>
  markedAs(text.replace(/\r\n/g, '\n').replace(/\n$/, ''), '-');

const lineEnd = (text: string) => /(?:\r?\n)?$/.exec(text)?.[0] ?? '';
