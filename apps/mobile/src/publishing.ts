// Publish and Unpublish as the web's page does them (`$pageId.tsx`,
// `unpublish-dialog.tsx`), with no screen of their own, so Node's tests
// run them. The page's bar and menu offer them (`PageActions`).
import { ApiError } from '@wikistow/client/api';
import type { Words } from './words';

/** What Publish goes through: the server and this phone's queue, and what it asks first. */
export type PublishSteps = {
  /** Online, and the session confirmed: what reads and writes the server go by (`live`). */
  live: () => boolean;
  /** Whether anything of the page waits in this phone's queue (`OfflineQueue.waiting`). */
  waiting: () => Promise<boolean>;
  /** Whether the page has a public link, as the server lists its space's now. */
  linked: () => Promise<boolean>;
  /** Publish the draft as it is on the server now (`publishPage`). */
  publish: () => Promise<void>;
  /** Publish the draft as it stands on this phone, once sent (`PageWriter.publish`). */
  queue: () => Promise<void>;
};

/**
 * A page with a public link publishes online only, updating the public
 * page with it (ADR 0005, #331), which the phone can't yet: the browser does.
 */
export class LinkedPage extends Error {
  constructor() {
    super('This page has a public link');
  }
}

/**
 * Publish, as the web's Publish does: offline, or after a change of the
 * page waiting on this phone, into the queue, sent after that change
 * (#331), where a public link is checked once it is sent; online, to the
 * server at once, unless the page has a public link (`LinkedPage`).
 */
export async function publishDraft(steps: PublishSteps): Promise<'published' | 'queued'> {
  if (!steps.live() || (await steps.waiting())) {
    await steps.queue();
    return 'queued';
  }
  if (await steps.linked()) throw new LinkedPage();
  await steps.publish();
  return 'published';
}

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : null);

/** Why Publish failed, in the phone's words, as the web says it (`errorMessage`). */
export function publishMessage(words: Words, error: unknown): string {
  const said = words.pagePublish;
  if (error instanceof LinkedPage) return said.linkedInBrowser;
  switch (codeOf(error)) {
    case 'stale-head':
      return said.staleHead;
    case 'permission-version':
      return said.permissionVersion;
    case 'forbidden':
      return said.forbidden;
    case 'not-found':
      return said.notFound;
    case 'storage-full':
      return said.storageFull;
    default:
      return said.generic;
  }
}

/** Why Unpublish failed, as the web's unpublish dialog says it (`unpublishMessage`). */
export function unpublishMessage(words: Words, error: unknown): string {
  const said = words.pagePublish;
  switch (codeOf(error)) {
    case 'stale-head':
      return said.unpublishStale;
    case 'permission-version':
      return said.unpublishPermission;
    case 'forbidden':
      return said.unpublishForbidden;
    case 'not-found':
      return said.unpublishGone;
    default:
      return said.generic;
  }
}
