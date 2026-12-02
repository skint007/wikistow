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
