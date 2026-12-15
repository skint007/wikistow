import {
  findProperty,
  isPropertyName,
  numberIn,
  readProperties,
  scalarText,
  setProperty,
  type Property,
  type PropertyScalar,
  type PropertyType,
  type PropertyValue,
} from '@wikistow/client';

// Property rows as the reader and the draft view show them (ADR 0006,
// decisions 2 and 3): what a key reads as, what a typed value is, and
// what a row's Type can turn a value into.

/** A key in sentence case (`propertyLabel`), which a public copy's query table writes too. */
export { propertyLabel } from '@wikistow/client';

/** The types a row's Type menu offers, in the order it lists them, each named by the `page` catalog's `properties.types`. */
export const PROPERTY_TYPES: readonly PropertyType[] = [
  'text',
  'list',
  'number',
  'boolean',
  'date',
  'url',
  'wikilink',
];

/** What `value` reads as, written as a property: the type a row shows it as. */
export function typeOfValue(value: PropertyValue): PropertyType | null {
  const edit = setProperty(null, 'value', value);
  const read = edit.ok ? readProperties(edit.frontmatter) : null;
  return read?.ok ? (read.properties[0]?.type ?? null) : null;
}

export { fieldText, sameValue, typedItem, typedValue } from '@wikistow/client';

// `value` written as `to`, or null when it can't be without losing what it
// says. A list of one item converts as that item.
function converted(value: PropertyValue, to: PropertyType): PropertyValue | null {
  if (to === 'list')
    return Array.isArray(value) ? null : value === null ? [] : [value as PropertyScalar];
  if (Array.isArray(value)) {
    if (to === 'text') {
      return value
        .map((item: PropertyValue) =>
          Array.isArray(item)
            ? item.map(scalarText).join(', ')
            : scalarText(item as PropertyScalar),
        )
        .join(', ');
    }
    const [only] = value;
    return value.length === 1 && !Array.isArray(only) ? converted(only ?? null, to) : null;
  }
  const scalar = value as PropertyScalar;
  // An item out of a list that is one already.
  if (scalar !== null && typeOfValue(scalar) === to) return scalar;
  switch (to) {
    case 'text':
      return scalarText(scalar);
    case 'number':
      return typeof scalar === 'string' ? numberIn(scalar) : null;
    case 'boolean':
      if (scalar === null || scalar === '') return false;
      return typeof scalar === 'string' && /^(?:true|false)$/i.test(scalar.trim())
        ? scalar.trim().toLowerCase() === 'true'
        : null;
    case 'wikilink':
      return typeof scalar === 'string' && scalar.trim() !== '' ? `[[${scalar.trim()}]]` : null;
    case 'date':
    case 'url':
      // A text that is one reads as one already; nothing else turns into one.
      return typeof scalar === 'string' ? scalar.trim() : null;
  }
}

/**
 * `value` written so that it reads as `to`, or null when it can't be: a
 * number `35` as text is `"35"`, text `soup` as a list is `[soup]`, text
 * `Tomato soup` as a page link is `"[[Tomato soup]]"`. Text reads as a date
 * or a web address only if it is one, and a date or a web address stays one
 * written as text.
 */
export function convertValue(value: PropertyValue, to: PropertyType): PropertyValue | null {
  const next = converted(value, to);
  return next !== null && typeOfValue(next) === to ? next : null;
}

/**
 * Whether `property` can go in the page as a reference, `` `=key` ``: its
 * key is a name a reference can hold, and the first key that name finds.
 */
export function referable(property: Property, properties: readonly Property[]): boolean {
  const name = property.key.trim();
  return isPropertyName(name) && findProperty(properties, name) === property;
}
