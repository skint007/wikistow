import type { PropertyScalar, PropertyValue } from './properties.ts';

// A value as its field shows it to be edited, and what's typed there as
// the value it is (ADR 0006, decision 3): the web's property rows and a
// folder's table, on the web and the phone, read and write values so.

/** Whether two values are the same, list items included. */
export function sameValue(a: PropertyValue, b: PropertyValue): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
  return a.length === b.length && a.every((item, i) => sameValue(item, b[i] as PropertyValue));
}

const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;

/**
 * `text` as a number, if it is one written out as a number writes it:
 * not `02134`, a code a number would drop the zero of, nor `1.50`, `1e3`
 * or a whole number past what a number holds exactly, which would be
 * written back otherwise.
 */
export function numberIn(text: string): number | null {
  const trimmed = text.trim();
  if (!NUMBER.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isFinite(number) && String(number) === trimmed.replace(/^\+/, '') ? number : null;
}

/** A scalar as text: nothing for none. */
export const scalarText = (value: PropertyScalar) => (value === null ? '' : String(value));

/** A value as its field shows it to be edited: the text it is, nothing for none. */
export const fieldText = (value: PropertyValue) =>
  Array.isArray(value) ? '' : scalarText(value as PropertyScalar);

/**
 * What's typed in a value's field, as the value it is now: a number for a
 * number, else text as typed. A value with nothing in it yet has no type,
 * so a number or `true` typed there is that. An emptied field is an empty
 * value, unless it was empty text (`""`), which stays so.
 */
export function typedValue(text: string, was: PropertyValue): PropertyValue {
  if (text === '') return was === '' ? '' : null;
  if (typeof was === 'number' || was === null) {
    const number = numberIn(text);
    if (number !== null) return number;
  }
  if (was === null && /^(?:true|false)$/.test(text.trim())) return text.trim() === 'true';
  return text;
}

/** A list item as typed: a number in a list of numbers, else its text. */
export function typedItem(text: string, list: readonly unknown[]): PropertyScalar {
  const number = numberIn(text);
  return number !== null && list.length > 0 && list.every((item) => typeof item === 'number')
    ? number
    : text.trim();
}
