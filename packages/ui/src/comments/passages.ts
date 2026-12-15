import {
  DIAGRAM_LANGUAGE,
  findQuote,
  QUERY_LANGUAGE,
  quoteAt,
  type QuoteAt,
  type QuoteText,
} from '@wikistow/client';
import { offsetsOf, rangeOf, readOwnText, selectedIn } from './own-text';
import { claimedBlock } from '@wikistow/plugin-sdk';
import { sharingT } from '../sharing/text';

/** Why a selection can't be quoted for a comment, in the language shown. */
export const tooLongToQuote = () => sharingT()('comments.tooLong', { count: 500 });

/**
 * Where a page's text shows, for comments on passages (ADR 0014, decision
 * 5): the app's own reader in the published view, or the visual editor in
 * the draft view. The source editor and a plugin's view give none.
 */
export type Passages = {
  /** The element the text is in, which a selection must be inside. */
  root(): Element | null;
  /** What the selection there quotes now, or null with nothing selected there. */
  quote(): QuoteAt | null;
  /**
   * Where `quote` is in the page's own text, as an offset to order threads
   * by; null when it isn't there now, and undefined while the text isn't
   * shown to tell.
   */
  find(quote: QuoteText): number | null | undefined;
  /** Select the passage and bring it into view; false when it isn't there now. */
  show(quote: QuoteText): boolean;
};

export {
  QUOTE_BLOCK,
  QUOTE_ROOT,
  QUOTE_SOURCE,
  clearUnderlines,
  offsetsOf,
  pointAt,
  rangeOf,
  readOwnText,
  selectedIn,
  underline,
  type OwnText,
} from './own-text';

/**
 * Whether a code block in `language` is drawn from outside the version, as
 * a query table, a diagram or a plugin block is, and so reads as its fence.
 * A claimed block reads so whether its plugin runs or not.
 */
export const fencedAsSource = (language: string | undefined) =>
  !!language &&
  (language === QUERY_LANGUAGE || language === DIAGRAM_LANGUAGE || claimedBlock(language) !== null);

/** Passages in the app's own reader, whose body is `root()`. */
export function readerPassages(root: () => Element | null): Passages {
  const found = (quote: QuoteText) => {
    const at = root();
    if (!at) return undefined;
    const own = readOwnText(at);
    return { own, match: findQuote(own.text, quote) };
  };
  return {
    root,
    quote() {
      const at = root();
      const range = at && selectedIn(at);
      if (!at || !range) return null;
      const own = readOwnText(at);
      const offsets = offsetsOf(own, range);
      return offsets ? quoteAt(own.text, offsets.from, offsets.to) : null;
    },
    find(quote) {
      const passage = found(quote);
      return passage && (passage.match?.from ?? null);
    },
    show(quote) {
      const passage = found(quote);
      const range = passage?.match && rangeOf(passage.own, passage.match.from, passage.match.to);
      if (!range) return false;
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
      return true;
    },
  };
}
