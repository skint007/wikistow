/** Who can do what in a share, and where shares sit in a tree, in this app's words. */

import type { Access } from '@wikistow/client/sharing-model';
import { sharingT } from './text';

export {
  accessChange,
  accessOf,
  grantOf,
  isAccess,
  shareCovering,
  shareTarget,
  type Access,
  type AccessChange,
  type Grant,
  type ShareRef,
  type ShareTarget,
} from '@wikistow/client/sharing-model';

/** Each kind of access by name, in the language shown when read. */
export const ACCESS_LABELS: Readonly<Record<Access, string>> = {
  get reader() {
    return sharingT()('access.reader');
  },
  get editor() {
    return sharingT()('access.editor');
  },
  get publisher() {
    return sharingT()('access.publisher');
  },
};

/**
 * The key of what a new member receives along with access (section 7.3),
 * a sentence about `<name/>`: a share keeps its history, and every key
 * version goes to them.
 */
export const historyNotice = (access: Access) =>
  access === 'reader' ? 'model.historyReader' : 'model.historyEditor';
