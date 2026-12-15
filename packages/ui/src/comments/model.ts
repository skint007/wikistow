import { commentRules, type Audience } from '@wikistow/client';
import { sharingT } from '../sharing/text';

// The rules are the client library's (`commentRules`), which the phone
// follows too; the words are the web's.
export const {
  audienceOfView,
  canComment,
  authorOf,
  shownAuthor,
  pillOf,
  canReply,
  canResolve,
  canEdit,
  canDelete,
  quoteOf,
  ordered,
  commentsBadge,
  newestOf,
} = commentRules;

/** Who is looking, and at which view of the page (ADR 0014, decisions 1 and 6). */
export type Viewer = commentRules.Viewer;

/** What a box says it writes to, so nobody has to choose (decision 1). */
export const boxLabel = (audience: Audience, kind: 'comment' | 'reply') =>
  sharingT()(`comments.box.${kind}${audience === 'published' ? 'Readers' : 'Editors'}` as const);

/** "3 open", as the button's name says it. */
export const countLabel = (count: number) =>
  count === 0 ? sharingT()('comments.button') : sharingT()('comments.openThreads', { count });
