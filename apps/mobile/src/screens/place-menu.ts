// What a folder's or space's "…" lists on iOS, in the header's own menu,
// and a press and hold on a row (#1518): the entries their sheet lists on
// Android (`NodeSheet`), in groups.
import type { Action, Offered } from '../manage';
import type { Words } from '../words';
import type { MenuEntry, SymbolName } from '../header-menu';
import { ACTION_SYMBOLS } from './native-header';
import { actionName, heldText, type ExtraItem } from './NodeSheet';

/** The symbols of the entries that aren't the tree's own actions, by their keys. */
const EXTRA_SYMBOLS: Readonly<Record<string, SymbolName>> = {
  'new-comments': 'bubble.left',
  waiting: 'key',
  share: 'square.and.arrow.up',
  members: 'person.2',
  trash: 'trash',
  'open-folder': 'folder',
  star: 'star',
  unstar: 'star.slash',
  look: 'paintpalette',
  moveInto: 'arrow.right.square',
  copyInto: 'plus.square.on.square',
  delete: 'trash',
};

/** The entries about the place itself, which come first, apart from those that change it. */
const PLACE: ReadonlySet<string> = new Set([
  'new-comments',
  'waiting',
  'share',
  'members',
  'trash',
  'open-folder',
]);

/**
 * Whether an action chosen in the menu runs with nothing of its own to
 * show (`start` in `NodeSheet`): the header says it is running.
 */
export const runsUnseen = (start: Action | undefined): boolean =>
  start === 'sortByName' || start === 'moveUp' || start === 'moveDown';

/**
 * What a row's own menu offers: while **Filter pages** hides the rows
 * around it, nothing that would step past rows not shown (#1245).
 */
export const rowOffers = (offered: readonly Offered[], filtered: boolean): readonly Offered[] =>
  filtered ? offered.filter(({ action }) => action !== 'moveUp' && action !== 'moveDown') : offered;

export function placeSections({
  words,
  extra,
  offered,
  kind,
  choose,
}: {
  words: Words;
  extra: readonly ExtraItem[];
  offered: readonly Offered[];
  kind: 'folder' | 'page';
  /** One of the tree's own actions chosen: done, or asked about, by the sheet (`start`). */
  choose: (action: Action) => void;
}): MenuEntry[][] {
  const extraEntry = (item: ExtraItem): MenuEntry => ({
    key: `extra-${item.key}`,
    label: item.label,
    symbol: EXTRA_SYMBOLS[item.key],
    why: item.held,
    destructive: item.destructive,
    run: item.onPress,
  });
  const entry = ({ action, held }: Offered): MenuEntry => ({
    key: action,
    label: actionName(words, action, kind),
    symbol: ACTION_SYMBOLS[action],
    why: held && heldText(words, held),
    destructive: action === 'delete',
    run: () => choose(action),
  });
  return [
    extra.filter(({ key }) => PLACE.has(key)).map(extraEntry),
    [
      ...extra.filter(({ key, first }) => first && !PLACE.has(key)).map(extraEntry),
      ...offered.filter(({ action }) => action !== 'delete').map(entry),
    ],
    [
      ...offered.filter(({ action }) => action === 'delete').map(entry),
      ...extra.filter(({ key, first }) => !first && !PLACE.has(key)).map(extraEntry),
    ],
  ];
}
