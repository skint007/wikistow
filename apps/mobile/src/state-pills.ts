// The page's state as the page screen says it (#1502): a pill under the
// title for the version shown, green for a publication and amber for a
// draft, and the Published / Draft switch as the header's "…" menu offers
// it. Both from the web's pills (`pageView`), so they say what the web's
// do. Pure, so Node's tests run it.
import { pageView, type View } from '@wikistow/client/page-view';
import { pillWords } from './page-notes';
import type { PageState } from './page-state';
import type { Words } from './words';

/** What `statePills` and `otherViews` read of the page's state. */
export type StateOf = Pick<PageState, 'viewer' | 'heads' | 'audience' | 'lastPublished'>;

/**
 * A pill under the title: the version shown, as `published` or `draft`; or
 * a `note`, muted: that readers can't see the page, whose hint a tap says,
 * or that the draft has changes, which the menu switches to.
 */
export type StatePill =
  | { kind: 'published' | 'draft'; label: string }
  | { kind: 'note'; label: string; hint: string | null };

const pillsOf = (words: Words, state: StateOf) => {
  const model = pageView({
    viewer: state.viewer,
    heads: state.heads,
    requested: { view: state.audience },
    lastPublished: state.lastPublished,
    say: pillWords(words),
  });
  return model.found ? model.pills : [];
};

/**
 * The pills under the title, as the web's pills say them, but not as a
 * switch, which the menu has (`otherViews`): the version shown's; then a
 * note that readers can't see the page, where they can't, or of the other
 * version: that the draft has changes, or which publication there is.
 */
export function statePills(words: Words, state: StateOf): StatePill[] {
  return pillsOf(words, state).flatMap((pill): StatePill[] => {
    if (pill.kind === 'not-published')
      return [{ kind: 'note', label: pill.label, hint: pill.hint }];
    if (pill.current) return [{ kind: pill.kind, label: pill.label }];
    // The other version, muted, as the web's other pill says it: the
    // publication's draft where it has changes, the draft's publication
    // with its number. The menu switches to it.
    return [{ kind: 'note', label: pill.label, hint: null }];
  });
}

/**
 * The versions the page can switch to from the one shown, as the web's
 * other pill switches: the draft, where it has changes, from the
 * publication; the publication from the draft.
 */
export function otherViews(words: Words, state: StateOf): View[] {
  return pillsOf(words, state).flatMap((pill) =>
    pill.kind !== 'not-published' && !pill.current ? [pill.kind] : [],
  );
}
