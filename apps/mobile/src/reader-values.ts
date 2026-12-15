// A property's value as the phone's reader draws it, in its document
// (`reader.ts`): each type its own way, as the web's rows show them
// (`packages/ui/src/page/property-value.tsx`), and only ever text or a
// link, never HTML made from the value. Kept apart from the screen, so it
// runs in Node's tests.
import type { PropertyData, PropertyScalar, PropertyValue } from '@wikistow/client';

/** The calls this needs, from the client library. */
export interface ValueLibrary {
  propertyText: typeof import('@wikistow/client').propertyText;
  formatPropertyDate: typeof import('@wikistow/client').formatPropertyDate;
  queryDateText: typeof import('@wikistow/client').queryDateText;
  propertyLabel: typeof import('@wikistow/client').propertyLabel;
}

type Element = {
  type: 'element';
  tagName: string;
  properties: Record<string, unknown>;
  children: Content[];
};
type Content = Element | { type: 'text'; value: string };

/** Where a value's links go, in the document. */
export type ValueScope = {
  /**
   * A value that is one wikilink: the address of the page it opens and what
   * it says, or only what it says, for one this person can't open, the same
   * whether it is missing or not theirs.
   */
  wikilink: (value: string) => { href?: string; text: string };
  /** A web or mail address's link in the document (`wikistow-out:`), or null for one it doesn't open. */
  out: (href: string) => string | null;
  /** Each tag's link to its search, where the value is the page's tags; none otherwise. */
  tag?: ((item: PropertyValue) => string | null) | undefined;
  words: { empty: string };
};

const text = (value: string): Content => ({ type: 'text', value });
const element = (
  tagName: string,
  properties: Element['properties'],
  children: Content[],
): Element => ({ type: 'element', tagName, properties, children });

/** A list item's text: a list in it comma-separated. */
const itemText = (item: PropertyValue) =>
  Array.isArray(item)
    ? item.map((part) => (part === null ? '' : String(part))).join(', ')
    : item === null
      ? ''
      : String(item as PropertyScalar);

const empty = (scope: ValueScope) =>
  element('span', { className: ['empty'] }, [text(scope.words.empty)]);

/** A pill, or a tag's pill that opens its search. */
function pill(item: PropertyValue, scope: ValueScope): Element {
  const search = scope.tag?.(item) ?? null;
  return search === null
    ? element('span', { className: ['pill'] }, [text(itemText(item))])
    : element('a', { href: search, className: ['pill', 'tag'] }, [text(itemText(item))]);
}

/**
 * A property's value as the reader's rows show it: a list as pills, a
 * checkbox, a date in the phone's locale, a web address as a link, a page
 * link as a chip, a number or text as it reads. With `scope.tag`, each tag
 * opens its search, one alone a pill too. With `queryDates`, a date as a
 * query reads it back (`queryDateText`), as a query table's cell.
 */
export function valueHtml(
  { key, type, value }: PropertyData,
  scope: ValueScope,
  lib: ValueLibrary,
  { queryDates = false }: { queryDates?: boolean } = {},
): Content[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [empty(scope)];
    return [
      element(
        'span',
        { className: ['pills'] },
        value.map((item: PropertyValue) => pill(item, scope)),
      ),
    ];
  }
  if (value === null || value === '') return [empty(scope)];
  // A tag alone, unless it shows as its type: a date, say, or a checkbox.
  if (scope.tag && (type === 'text' || type === 'number') && scope.tag(value) !== null) {
    return [pill(value, scope)];
  }
  switch (type) {
    case 'boolean':
      return [
        element(
          'input',
          {
            type: 'checkbox',
            checked: value === true,
            disabled: true,
            ariaLabel: lib.propertyLabel(key),
          },
          [],
        ),
      ];
    case 'date':
      return [
        element('time', { dateTime: String(value) }, [
          text((queryDates ? lib.queryDateText : lib.formatPropertyDate)(String(value))),
        ]),
      ];
    case 'url': {
      const href = scope.out(String(value));
      return [
        href === null
          ? element('span', { className: ['url'] }, [text(String(value))])
          : element('a', { href, className: ['url'] }, [text(String(value))]),
      ];
    }
    case 'wikilink': {
      const link = scope.wikilink(String(value));
      return [
        link.href === undefined
          ? element('span', { className: ['chip', 'unresolved'] }, [text(link.text)])
          : element('a', { href: link.href, className: ['chip'] }, [text(link.text)]),
      ];
    }
    case 'number':
      return [element('span', { className: ['number'] }, [text(String(value))])];
    default:
      return [element('span', { className: ['text'] }, [text(lib.propertyText({ type, value }))])];
  }
}
