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
 * Keep the place being read in the reader's body (`root`), in the card that
 * scrolls it (`scroller`), as a newer version is drawn in place (#820).
 * Blocks added above the place leave the card's scroll where it was, but as
 * React Markdown reuses blocks by their place, other text takes the place
 * of what was read. The first block in view with text is noted, by its text
 * and how far it is from the card's top, and once the body changes, the
 * card scrolls so the same block, nearest where it was, is that far again.
 * At the very top, nothing is kept: what is added there shows.
 */
export function keepPlace(root: Element, scroller: Element): () => void {
  let place: { text: string; index: number; from: number } | null = null;
  const blocks = () => [...(root.querySelector('.page-body')?.children ?? [])];
  const top = () => scroller.getBoundingClientRect().top;
  const note = () => {
    place = null;
    if (scroller.scrollTop <= 0) return;
    const at = top();
    const list = blocks();
    const index = list.findIndex(
      (block) => block.getBoundingClientRect().bottom > at && block.textContent,
    );
    const block = list[index];
    if (block)
      place = {
        text: block.textContent ?? '',
        index,
        from: block.getBoundingClientRect().top - at,
      };
  };
  const restore = () => {
    if (place) {
      const list = blocks();
      let found = -1;
      list.forEach((block, index) => {
        if (block.textContent !== place?.text) return;
        if (found < 0 || Math.abs(index - place.index) < Math.abs(found - place.index))
          found = index;
      });
      const block = list[found];
      if (block) {
        const shift = block.getBoundingClientRect().top - top() - place.from;
        if (Math.abs(shift) >= 1) scroller.scrollTop += shift;
      }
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
  scroller.addEventListener('scroll', scrolled, { passive: true });
  note();
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    scroller.removeEventListener('scroll', scrolled);
  };
}

/** `keepPlace` in `root`, scrolled by `scroller`, while both show. */
export function usePlaceKept(root: Element | null, scroller: Element | null) {
  useEffect(() => (root && scroller ? keepPlace(root, scroller) : undefined), [root, scroller]);
}
