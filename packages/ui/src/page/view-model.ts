/**
 * What a page shows and offers, from who is looking and the page's heads
 * (`pageView`, in the client library, which the phone shares), with its
 * pills in the `page` catalog's `pills.*` words, in the language shown.
 */
import {
  pageView,
  type PageHeads,
  type PageViewOf,
  type PillOf,
  type View,
  type Viewer,
} from '@wikistow/client';
import { i18n } from '../i18n';

export {
  isUnpublishedCopy,
  showsDraftChanges,
  type PageHeads,
  type View,
  type Viewer,
} from '@wikistow/client';

const say = i18n.getFixedT(null, 'page', 'pills');

export type Pill = PillOf<string>;
export type PageViewModel = PageViewOf<string>;

export function pageViewModel(input: {
  viewer: Viewer;
  heads: PageHeads;
  /** From the URL: `?view=` and `?rev=` (a published version from history). */
  requested: { view?: View | undefined; rev?: string | undefined };
  /** For an unpublished copy (`isUnpublishedCopy`), the newest version in its history. */
  lastPublished?: string | null;
}): PageViewModel {
  return pageView({ ...input, say: (word, n) => say(word, { n }) });
}
