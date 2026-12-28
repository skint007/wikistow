import { useLayoutEffect, type RefObject } from 'react';

/** On an element that stays over the expanded editor, as Find on page and a corner's notice do. */
export const OVER_EDITOR = { 'data-over-editor': '' };

/**
 * While `on`, what the expanded editor in `ref` covers can't be reached by
 * keyboard, pointer or screen reader (#1764): everything beside it, and
 * beside each element it's in, up to the app's own (`data-region="app"`),
 * and whatever comes there meanwhile. Not dialogs, which open over it, nor
 * what's marked `OVER_EDITOR`; and the app's notices are beside the app's
 * element, so they stay as they are.
 */
export function useCovering(ref: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!on || !element) return;
    const covered = new Set<HTMLElement>();
    const cover = (node: Node, inside: Node) => {
      if (!(node instanceof HTMLElement) || node === inside || node.inert) return;
      if (node instanceof HTMLDialogElement || 'overEditor' in node.dataset) return;
      node.inert = true;
      covered.add(node);
    };
    const watching: MutationObserver[] = [];
    let inside: HTMLElement = element;
    while (inside.parentElement && inside.dataset['region'] !== 'app') {
      const child = inside;
      const parent = inside.parentElement;
      for (const node of parent.children) cover(node, child);
      const watch = new MutationObserver((changes) => {
        for (const { addedNodes } of changes) for (const node of addedNodes) cover(node, child);
      });
      watch.observe(parent, { childList: true });
      watching.push(watch);
      inside = parent;
    }
    return () => {
      for (const watch of watching) watch.disconnect();
      for (const node of covered) node.inert = false;
    };
  }, [ref, on]);
}
