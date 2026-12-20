// The merge view's words and bookkeeping (ADR 0013, decisions 6 and 7),
// apart from drawing it.
import type { pageMerge } from '@wikistow/client';
import type { TFunction } from 'i18next';

type Merge = pageMerge.Merge;
type Overlap = pageMerge.Overlap;
type Offer = pageMerge.Offer;
export type Choice = pageMerge.Choice;
export type Choices = Readonly<Record<string, Choice>>;

/**
 * Whose the other version is: a person by name, the person's own (saved in
 * another tab, on another device, or as a chat edit they approved), this
 * device's other window, a live session's draft (ADR 0015, **Naming the
 * other side**), or one the app can't tell.
 */
export type Theirs =
  | { kind: 'person'; name: string }
  | { kind: 'self' }
  | { kind: 'window' }
  | { kind: 'live' }
  | { kind: 'unknown' }
  /** Who wrote a live note's draft, as only Review names them (`NoteBy`). */
  | { kind: 'yourAgent' }
  | { kind: 'agentOf'; name: string }
  | { kind: 'agent' }
  | { kind: 'someone' };

/**
 * Theirs as the merge's own sentences name it, which a live note's writer
 * never reaches (Review says only its heading, sides and choices): else
 * "the other version".
 */
export const mergeKind = (theirs: Theirs) =>
  theirs.kind === 'yourAgent' ||
  theirs.kind === 'agentOf' ||
  theirs.kind === 'agent' ||
  theirs.kind === 'someone'
    ? 'unknown'
    : theirs.kind;

/** Whose the side being merged in is: the person's own, or a chat assistant's edit they approved. */
export type Yours = { kind: 'you' } | { kind: 'assistant'; name: string };

/**
 * How the merge view names each side: the values its sentences take, and
 * whose they are, which picks the sentence (`merge.*` keys by side).
 */
export const yoursValues = (yours: Yours) =>
  yours.kind === 'assistant' ? { assistant: yours.name } : {};

export const theirsValues = (theirs: Theirs) =>
  theirs.kind === 'person' || theirs.kind === 'agentOf' ? { name: theirs.name } : {};

/** "4 of your changes and 3 of Sam’s combined. You both changed 2 places." */
export function summaryOf(
  t: TFunction<'editor'>,
  merge: Merge,
  theirs: Theirs,
  mine: Yours = { kind: 'you' },
): string {
  const { yours, theirs: other } = merge.combined;
  const values = { ...theirsValues(theirs), ...yoursValues(mine), yours, theirs: other };
  const parts: string[] = [];
  const kind = mergeKind(theirs);
  if (yours > 0 && other > 0) parts.push(t(`merge.summary.both.${mine.kind}.${kind}`, values));
  else if (yours > 0) parts.push(t(`merge.summary.yours.${mine.kind}`, values));
  else if (other > 0) parts.push(t(`merge.summary.theirs.${kind}`, values));
  const places = merge.overlaps.length;
  if (places > 0) parts.push(t(`merge.summary.places.${mine.kind}`, { count: places }));
  return parts.join(' ');
}

/** What an overlap is about, for its heading: the heading it sits under, or the field. */
export function overlapPlace(t: TFunction<'editor'>, overlap: Overlap): string | null {
  switch (overlap.part) {
    case 'body':
      return overlap.under;
    case 'title':
      return t('merge.place.title');
    case 'property':
      return overlap.key;
    case 'frontmatter':
      return t('merge.place.properties');
    case 'banner':
      return t('merge.place.banner');
    case 'icon':
      return t('merge.place.icon');
    case 'data':
      return overlap.namespace
        ? t('merge.place.dataOf', { namespace: overlap.namespace })
        : t('merge.place.data');
  }
}

/** What was typed at one place's **Edit…**: the text, and the place as its card named it then. */
export type TypedAt = { text: string; began: string; place: string };

/** The label of an overlap's card: what it is about, and its number. */
export const placeLabel = (t: TFunction<'editor'>, merge: Merge, overlap: Overlap): string =>
  [
    overlapPlace(t, overlap),
    t('merge.number', {
      number: merge.overlaps.indexOf(overlap) + 1,
      total: merge.overlaps.length,
    }),
  ]
    .filter(Boolean)
    .join(' · ');

/** What was typed at `overlap`'s Edit…, as `typedPlaces` keeps it. */
export const typedAt = (
  t: TFunction<'editor'>,
  merge: Merge,
  overlap: Overlap,
  text: string,
): TypedAt => ({
  text,
  began: 'draft' in overlap ? overlap.draft : '',
  place: placeLabel(t, merge, overlap),
});

/**
 * Where the person typed in **Edit…**, and what, as a merge's host keeps it
 * should the merge go unsaved (the phone's recovery, #1290): the text last
 * typed at each place (`typed`, by overlap), whichever choice is pressed
 * now, as the card keeps it to come back to. Never dropped while the merge
 * is open, even when a choice that didn't fit replaces the place: a place
 * still in the merge is labelled as its card is now, one replaced as it was
 * when typed. Only text that differs from what Edit… began with, since that
 * alone is the person's own.
 */
export function typedPlaces(
  t: TFunction<'editor'>,
  merge: Merge,
  typed: Readonly<Record<string, TypedAt>>,
): { place: string; text: string }[] {
  return Object.entries(typed).flatMap(([id, { text, began, place }]) => {
    // A text box gives its text in \n line breaks, whatever the page's are.
    if (text === began.replace(/\r\n?/g, '\n')) return [];
    const overlap = merge.overlaps.find((each) => each.id === id);
    return [{ place: overlap ? placeLabel(t, merge, overlap) : place, text }];
  });
}

/** Which choice a button makes. */
export const offerOf = (choice: Choice): Offer => (typeof choice === 'object' ? 'edit' : choice);

/** The choices made that the merge still asks for, as `resolve` may replace some overlaps. */
export function keptChoices(merge: Merge, choices: Choices): Record<string, Choice> {
  const kept: Record<string, Choice> = {};
  for (const overlap of merge.overlaps) {
    const choice = choices[overlap.id];
    if (choice !== undefined && overlap.offers.includes(offerOf(choice))) kept[overlap.id] = choice;
  }
  return kept;
}

/** One line under the review for what else the merge changes in theirs. */
export function fieldLine(t: TFunction<'editor'>, field: pageMerge.ReviewField): string {
  switch (field.part) {
    case 'title':
      return t('merge.field.title', { title: field.to });
    case 'banner':
      return t('merge.field.banner');
    case 'icon':
      return t('merge.field.icon');
    case 'attachments': {
      const { added, removed } = field;
      if (added > 0 && removed > 0) return t('merge.field.addedRemoved', { added, removed });
      return added > 0 ? t('merge.field.added', { added }) : t('merge.field.removed', { removed });
    }
    case 'data':
      return t('merge.field.data', { namespace: field.namespace });
  }
}

/**
 * An unchanged run of the review, folded: the line next to each change
 * stays shown, for context, and the rest is one "⋯ N unchanged lines".
 */
export function foldSame(
  text: string,
  { first, last }: { first: boolean; last: boolean },
): { before: string[]; folded: string[]; after: string[] } {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines.length <= 3) return { before: lines, folded: [], after: [] };
  const before = first ? [] : lines.slice(0, 1);
  const after = last ? [] : lines.slice(-1);
  return { before, folded: lines.slice(before.length, lines.length - after.length), after };
}
