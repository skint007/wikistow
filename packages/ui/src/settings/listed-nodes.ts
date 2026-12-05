import { createElement, Fragment, isValidElement, type ReactNode } from 'react';
import { textLocale } from '../i18n';

/**
 * Things drawn, such as names in their own style, joined as a list in the
 * language shown ("a, b and c", "a、b、c"), for a list inside a translated
 * sentence. Read at render: the language may change between renders.
 * `unit` joins without "and" ("a, b, c"), for lists that never had one.
 */
export function listedInText(
  items: readonly ReactNode[],
  type: 'conjunction' | 'unit' = 'conjunction',
): ReactNode[] {
  let next = 0;
  return new Intl.ListFormat(textLocale(), { type })
    .formatToParts(items.map((_, i) => String(i)))
    .map((part, i) => {
      if (part.type !== 'element') return createElement(Fragment, { key: `, ${i}` }, part.value);
      const index = next++;
      const item = items[index];
      // An item keeps its own key, so one moved by a change is the same node.
      const key = isValidElement(item) && item.key !== null ? `: ${item.key}` : `# ${index}`;
      return createElement(Fragment, { key }, item);
    });
}
