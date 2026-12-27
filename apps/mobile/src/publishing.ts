// Publish and Unpublish as the web's page does them (`$pageId.tsx`,
// `unpublish-dialog.tsx`), with no screen of their own, so Node's tests
// run them. The page's bar and menu offer them (`PageActions`).
import { ApiError } from '@wikistow/client/api';
import type { queueOperations } from '@wikistow/client';
import type { Words } from './words';

type QueueFailure = queueOperations.QueueFailure;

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
 * page with it (ADR 0005, #331), asked first in its own sheet
 * (`PublishLinkedSheet`). Thrown when the link was found only as Publish
 * went, so nothing was published unasked: Publish again asks.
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

/** Offline, or the session not confirmed, as the action was to go: it needs the server. */
export class NeedsConnection extends Error {
  constructor() {
    super('Needs the connection');
  }
}

/** A Publish of this phone's waits to be sent: Unpublish goes once it has, or it is cancelled. */
export class PublishFirst extends Error {
  constructor() {
    super('A Publish waits to be sent');
  }
}

/**
 * Why a Publish waiting here wasn't sent, as the web's offline note says
 * it: the page gone or out of reach, someone else's save first, or the
 * server's refusal.
 */
export function publishFailedText(words: Words, failure: QueueFailure): string {
  const said = words.pagePublish;
  if (failure.kind === 'gone') return said.publishGone;
  if (failure.kind === 'conflict') return `${said.publishNotSent} ${said.staleHead}`;
  return `${said.publishNotSent} ${failure.message}`.trim();
}

/**
 * Why a Publish waiting here wasn't let go of: one that may already be on
 * its way to readers isn't cancelled (`PublishSending`, #1310), told by its
 * name, as the client's root loads only once libsodium is ready.
 */
export const letGoMessage = (words: Words, error: unknown): string =>
  error instanceof Error && error.name === 'PublishSending'
    ? words.pagePublish.publishSending
    : words.pagePublish.generic;

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : null);

/**
 * What an action refused for a change waiting on this phone says, one it
 * couldn't take up (`ChangesHeld`, #1549) or one that goes first
 * (`SendsFirst`, #1656), or null for any other failure. Told by its
 * name, as the client's root loads only once libsodium is ready.
 */
export function heldText(words: Words, error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if (error.name === 'ChangesHeld') return words.offlineChanges.heldFirst;
  return error.name === 'SendsFirst' ? words.pagePublish.sendsFirst : null;
}

/** Why Publish failed, in the phone's words, as the web says it (`errorMessage`). */
export function publishMessage(words: Words, error: unknown): string {
  const said = words.pagePublish;
  if (error instanceof LinkedPage) return words.pageLinks.linkedNow;
  if (error instanceof NeedsConnection) return said.needsConnection;
  const held = heldText(words, error);
  if (held) return held;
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
/**
 * What a failed detach says, as the web's `detachMessage`: the server's
 * refusals in its words, else that something went wrong.
 */
export function detachMessage(words: Words, error: unknown): string {
  if (error instanceof NeedsConnection) return words.pagePublish.needsConnection;
  const said = words.pageDetach;
  switch (codeOf(error)) {
    case 'stale-head':
      return said.stale;
    case 'permission-version':
      return said.permission;
    case 'forbidden':
      return said.forbidden;
    case 'not-found':
      return said.gone;
    // No answer: as the web says it.
    case 'network':
      return words.sharing.refusedNetwork;
    // Answered, but in a way that can't be read: it may have gone through.
    case 'unreadable-response':
      return said.unclear;
    // Its files are sealed again for the draft, which may not fit.
    case 'storage-full':
      return words.pagePublish.storageFull;
    default:
      return words.pagePublish.generic;
  }
}

export function unpublishMessage(words: Words, error: unknown): string {
  const said = words.pagePublish;
  if (error instanceof NeedsConnection) return said.needsConnection;
  if (error instanceof PublishFirst) return words.pagePublish.sendsFirst;
  const held = heldText(words, error);
  if (held) return held;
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
