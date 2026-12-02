import { findQuote, type QuoteText } from '@wikistow/client';
import { useEffect } from 'react';
import { offsetsOf, rangeOf, readOwnText, selectedIn } from '../comments/passages';

/** How much of the text around a selection is kept to find it again by. */
const AROUND = 64;

/**
 * Keep what is selected in the reader's body (`root`) selected as a newer
 * version is drawn in place (#820). React Markdown keys blocks by their
 * place, so a block added above the selection reuses its nodes for other
 * text, and the browser drops or moves the selection. What is selected is
 * noted as the page's own text (`readOwnText`), with the text around it,
 * and once the body changes it is selected again where the page still has
 * it, unless the person pressed since, which may be what ended it.
 */
export function keepSelection(root: Element): () => void {
  let kept: QuoteText | null = null;
  // Where the selection is in the page's own text, and the text.
  const selected = () => {
    const range = selectedIn(root);
    if (!range) return null;
    const own = readOwnText(root);
    const at = offsetsOf(own, range);
    return at && at.to > at.from ? { own, ...at } : null;
  };
  const quoted = ({ own, from, to }: NonNullable<ReturnType<typeof selected>>): QuoteText => ({
    exact: own.text.slice(from, to),
    prefix: own.text.slice(Math.max(0, from - AROUND), from),
    suffix: own.text.slice(to, to + AROUND),
  });
  const note = () => {
    const now = selected();
    kept = now && quoted(now);
  };
  // Noted once a frame, as the selection changes many times while dragged:
  // a change drawn before then finds it as last noted.
  let frame: number | null = null;
  const noteSoon = () => {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      note();
    });
  };
  const forget = () => {
    kept = null;
  };
  const changed = () => {
    if (!kept) return;
    const now = selected();
    // Still on the same text, after the same text, as when the text after
    // it changed: left as it is, though another alike may come first. With
    // the text before it changed, as a block added above reuses its nodes
    // for the block that took its place, it's found again.
    const still = now && quoted(now);
    if (still?.exact === kept.exact && still.prefix === kept.prefix) return;
    const own = now?.own ?? readOwnText(root);
    const match = findQuote(own.text, kept);
    if (!match || (now && now.from === match.from && now.to === match.to)) return;
    const range = rangeOf(own, match.from, match.to);
    if (!range) return;
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  const observer = new MutationObserver(changed);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  document.addEventListener('selectionchange', noteSoon);
  document.addEventListener('pointerdown', forget, true);
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    document.removeEventListener('selectionchange', noteSoon);
    document.removeEventListener('pointerdown', forget, true);
  };
}

/** `keepSelection` in `root` while it shows, none while it's null. */
export function useSelectionKept(root: Element | null) {
  useEffect(() => (root ? keepSelection(root) : undefined), [root]);
}

/**
 * Keep the place being read in the reader's body (`root`) as a newer
 * version is drawn in place (#820). Blocks added above the place leave the
 * scroll where it was, but as React Markdown reuses blocks by their place,
 * other text takes the place of what was read. The first block in view
 * with text is noted, by its text, its place among the blocks and how far
 * it is from the top of what scrolls: the page's card, or on a narrow
 * window, where the card doesn't scroll, the window; a list's item or a
 * table's row rather than the list or table, with the text of the blocks
 * around it. Once the body changes so that the block holds other text, it
 * scrolls so the block with that text among mostly the same blocks around
 * it, the one needing the least scroll, is that far again. Where the
 * block still holds its text, it is put back only if it moved in the page:
 * a jump to a heading, which draws links afresh, scrolls without moving
 * it. At the very top, nothing is kept: what is added there shows.
 */
export function keepPlace(root: Element, card: Element): () => void {
  let place: {
    block: Element;
    text: string;
    index: number;
    around: (string | null)[];
    from: number;
    at: number;
  } | null = null;
  // The blocks a place is kept by: the body's own, and the items and rows
  // in them, as a long list or table is one block, which a newer version
  // changes when it adds an item anywhere in it.
  const blocks = () => [...root.querySelectorAll('.page-body > *, .page-body li, .page-body tr')];
  const page = () => document.scrollingElement ?? document.documentElement;
  const scrolling = () => (card.scrollHeight > card.clientHeight ? card : page());
  const topOf = (scroller: Element) =>
    scroller === page() ? 0 : scroller.getBoundingClientRect().top;
  const note = () => {
    place = null;
    const scroller = scrolling();
    if (scroller.scrollTop <= 0) return;
    const top = topOf(scroller);
    const bottom = top + (scroller === page() ? window.innerHeight : scroller.clientHeight);
    // The body's block in view, then its item or row in view, each found by
    // halves, as a page may hold a table of thousands of rows.
    const body = root.querySelector('.page-body');
    let block = body ? firstWithText([...body.children], top, bottom) : undefined;
    const inner = block
      ? firstWithText([...block.querySelectorAll('li, tr')], top, bottom)
      : undefined;
    block = inner ?? block;
    const list = blocks();
    if (block) {
      const index = list.indexOf(block);
      const from = block.getBoundingClientRect().top - top;
      place = {
        block,
        text: block.textContent ?? '',
        index,
        around: aroundOf(list, index),
        from,
        at: from + scroller.scrollTop,
      };
    }
  };
  const restore = () => {
    if (place) {
      const scroller = scrolling();
      const top = topOf(scroller);
      let shift = 0;
      if (place.block.isConnected && place.block.textContent === place.text) {
        // Still there with its text, as when React kept its node: put back
        // only if it moved in the page, not as the page scrolled, as a jump
        // to a heading scrolls it, and not if the browser's own scroll
        // anchoring already has, which Safari's doesn't do.
        const from = place.block.getBoundingClientRect().top - top;
        if (Math.abs(from + scroller.scrollTop - place.at) >= 1) shift = from - place.from;
      } else {
        // The same text among mostly the same blocks around it, give or take
        // one added or taken away beside it: not the same words in another
        // section, as a heading or a task two share. The one needing the
        // least scroll, of those most alike.
        const list = blocks();
        const wanted = place.around.filter((text): text is string => text !== null);
        let best: { score: number; shift: number } | null = null;
        list.forEach((block, index) => {
          if (!place || block.textContent !== place.text) return;
          const near = nearOf(list, index);
          const score = wanted.filter((text) => {
            const at = near.indexOf(text);
            if (at >= 0) near.splice(at, 1);
            return at >= 0;
          }).length;
          const by = block.getBoundingClientRect().top - top - place.from;
          if (
            score * 3 >= wanted.length * 2 &&
            (!best ||
              score > best.score ||
              (score === best.score && Math.abs(by) < Math.abs(best.shift)))
          )
            best = { score, shift: by };
        });
        shift = (best as { shift: number } | null)?.shift ?? 0;
      }
      if (Math.abs(shift) >= 1) scroller.scrollTop += shift;
    }
    note();
  };
  // After layout, and the browser's own scroll anchoring, once a frame: a
  // change to the body is put right before the place is noted again.
  let frame: number | null = null;
  let changed = false;
  const soon = (change: boolean) => () => {
    changed ||= change;
    frame ??= requestAnimationFrame(() => {
      frame = null;
      const then = changed ? restore : note;
      changed = false;
      then();
    });
  };
  const observer = new MutationObserver(soon(true));
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  const scrolled = soon(false);
  card.addEventListener('scroll', scrolled, { passive: true });
  window.addEventListener('scroll', scrolled, { passive: true });
  note();
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    card.removeEventListener('scroll', scrolled);
    window.removeEventListener('scroll', scrolled);
  };
}

/** How many blocks either side of the one kept are noted, to tell it from another of the same text. */
const AROUND_BLOCKS = 3;

/** The start of the text of the blocks either side of `list[index]`, null past either end. */
function aroundOf(list: readonly Element[], index: number): (string | null)[] {
  const around: (string | null)[] = [];
  for (let step = 1; step <= AROUND_BLOCKS; step++) {
    const before = list[index - step];
    const after = list[index + step];
    around.push(before ? textStart(before) : null, after ? textStart(after) : null);
  }
  return around;
}

/** The start of the text of the blocks near `list[index]`, one further each side than `aroundOf`. */
function nearOf(list: readonly Element[], index: number): string[] {
  const near: string[] = [];
  for (let step = 1; step <= AROUND_BLOCKS + 1; step++)
    for (const block of [list[index - step], list[index + step]])
      if (block) near.push(textStart(block));
  return near;
}

/** How much of a block's text tells it from others, read without reading a whole table's. */
const TEXT_START = 200;

function textStart(element: Element): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node && text.length < TEXT_START; node = walker.nextNode())
    text += node.nodeValue ?? '';
  return text.slice(0, TEXT_START);
}

/**
 * The first of `list`, in order down the page, in view between `top` and
 * `bottom` and with text; none where the first after `top` starts below it.
 */
function firstWithText(list: readonly Element[], top: number, bottom: number): Element | undefined {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle]!.getBoundingClientRect().bottom > top) high = middle;
    else low = middle + 1;
  }
  for (const element of list.slice(low)) {
    if (element.getBoundingClientRect().top >= bottom) return undefined;
    if (hasText(element)) return element;
  }
  return undefined;
}

/** Whether `element` holds any text but spaces, found without reading all of it. */
function hasText(element: Element): boolean {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (node.nodeValue?.trim()) return true;
  return false;
}

/** `keepPlace` in `root`, in the page's `card`, while both show. */
export function usePlaceKept(root: Element | null, card: Element | null) {
  useEffect(() => (root && card ? keepPlace(root, card) : undefined), [root, card]);
}
