// The releases What's new shows (#1275): CHANGELOG.md's, read from the
// build as its text (`markdown-transformer.js`), once, when first asked for.
import { parseChangelog, type Release } from '@wikistow/client/whats-new';
import text from '../../../CHANGELOG.md';

let releases: readonly Release[] | null = null;

/** Every released version, newest first, with its highlights. */
export function changelogReleases(): readonly Release[] {
  releases ??= parseChangelog(text).releases;
  return releases;
}
