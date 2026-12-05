import { createElement, Fragment, isValidElement, type ReactNode } from 'react';
import { textLocale } from '../i18n';

/**
 * Things drawn, such as names in their own style, joined as a list in the
 * language of the text around them ("a, b, and c"), for a list inside a
 * translated sentence.
 */
export function listedNodes(items: readonly ReactNode[]): ReactNode[] {
  const conjunction = new Intl.ListFormat(textLocale(), { type: 'conjunction' });
  let next = 0;
  return conjunction.formatToParts(items.map((_, i) => String(i))).map((part, i) => {
    if (part.type !== 'element') return createElement(Fragment, { key: `, ${i}` }, part.value);
    const index = next++;
    const item = items[index];
    // An item keeps its own key, so one moved by a change is the same node.
    const key = isValidElement(item) && item.key !== null ? `: ${item.key}` : `# ${index}`;
    return createElement(Fragment, { key }, item);
  });
}
