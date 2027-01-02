// A page's comments on the phone (ADR 0014, #1259), as the web's comments
// panel has them (`packages/ui/src/comments`): its threads, opened against
// the region of the version on screen, Reply, Resolve, Open again, Edit
// and Delete, a new comment on the page or on a passage chosen in it, and
// New comments. The rules are the client library's (`commentRules`), the
// words the web's. Kept apart from the screens, so it runs in Node's tests.

import type {
  ClientContext,
  CommentQuote,
  ContactsPayloads,
  DirectoryEntry,
  IdentityId,
  PageId,
  QuoteText,
  Region,
  RevisionId,
  SpaceId,
  commentOperations,
  commentRules,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import {
  isCancelledError,
  type FetchQueryOptions,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { filled, type Words } from './words';

type Thread = commentOperations.ShownThread;

/** The client library's calls comments make, once libsodium is ready. */
export interface CommentsLibrary {
  rules: typeof commentRules;
  pageComments: typeof commentOperations.pageComments;
  addComment: typeof commentOperations.addComment;
  editComment: typeof commentOperations.editComment;
  deleteComment: typeof commentOperations.deleteComment;
  resolveThread: typeof commentOperations.resolveThread;
  markSeen: typeof commentOperations.markSeen;
  newComments: typeof commentOperations.newComments;
  agentAuthors: typeof commentOperations.agentAuthors;
  watchCommentChanges: typeof import('@wikistow/client').watchCommentChanges;
  /** Who wrote them, as the directory lists them (`lookupPeople`), named by `Naming`. */
  lookupPeople: typeof import('@wikistow/client').lookupPeople;
  naming: Naming;
  scalarCount: typeof import('@wikistow/client').scalarCount;
  MAX_COMMENT_TEXT: number;
}

/** What naming someone reads, from the client library. */
export type Naming = {
  pinLabel: typeof import('@wikistow/client').pinLabel;
  isUsableLabel: typeof import('@wikistow/client').isUsableLabel;
  normalizeEmail: typeof import('@wikistow/client').normalizeEmail;
  fingerprint: typeof import('@wikistow/client').fingerprint;
  agentLabelName: typeof import('@wikistow/client').agentLabelName;
};

/**
 * The page on screen, as its comments need it (the web's `CommentsPage`):
 * its view, which gives a new comment's audience, and the region of the
 * version shown, against which each comment is checked (decision 4).
 */
export type CommentsPage = {
  spaceId: SpaceId;
  pageId: PageId;
  view: 'draft' | 'published';
  /** Null until the version on screen has opened. */
  region: Region | null;
  /** That version, opened again where its comments don't open in `region`. */
  version: { revisionId: RevisionId; audience: 'draft' | 'published' };
  /** Whether this person can edit the page, and so read comments for editors. */
  editor: boolean;
  /** Whether the page is published now: comments for readers need it. */
  published: boolean;
};

const regionKey = (region: Region) => (region.kind === 'owner' ? 'owner' : region.shareId);

/**
 * A page's threads, opened against `region`, as this person may read them
 * (`editor`: editors read threads for editors too). Another region, or a
 * change of access, opens them afresh: a reader never sees what was asked
 * for when they were an editor.
 */
export const commentsKey = (pageId: PageId, region: Region | null, editor: boolean) =>
  ['comments', pageId, region && regionKey(region), editor ? 'editor' : 'reader'] as const;
/**
 * A space's tree for New comments (`newComments`'s `treeOf`): as the Pages
 * tab shows it, or `afresh`, as it lacked a page with a new comment (#1989):
 * loaded after any load running now, which may have read before the page was
 * made. A load another replaces, as a change to the space does, gives way to
 * that one: its cancellation passed on would leave New comments loading for
 * good, saying nothing. Replaced over and over, the tree is taken as it is.
 */
export async function treeForComments<T>(
  queries: QueryClient,
  tree: FetchQueryOptions<T> & { queryKey: QueryKey },
  { afresh = false }: { afresh?: boolean } = {},
): Promise<T> {
  const { queryKey } = tree;
  if (afresh) {
    const running = queries
      .getQueryCache()
      .find({ queryKey, exact: true, fetchStatus: 'fetching' });
    await running?.promise?.catch(() => {});
  }
  for (let tries = 1; ; tries++) {
    try {
      const staleTime = afresh || tries > 1 ? 0 : Number.POSITIVE_INFINITY;
      return await queries.fetchQuery({ ...tree, staleTime });
    } catch (error) {
      // Dropped, as when locking, it isn't asked for again.
      if (!isCancelledError(error) || !queries.getQueryState(queryKey)) throw error;
      if (tries < 5) continue;
      const shown = queries.getQueryData<T>(queryKey);
      if (shown === undefined) throw new Error('The tree was loaded again over and over');
      return shown;
    }
  }
}

/** New comments, which the Pages tab's row and screen read. */
export const NEW_COMMENTS = ['new-comments'] as const;

/** A passage chosen to comment on: its text, or a choice too long to quote. */
export type Chosen = QuoteText | 'too-long';

/** A selection the reader's script said, as it is (`{ type: 'selection' }`), or null for none. */
export function selectionOf(said: unknown): Chosen | null {
  if (said === 'too-long') return 'too-long';
  if (!said || typeof said !== 'object') return null;
  const { exact, prefix, suffix } = said as Record<string, unknown>;
  return typeof exact === 'string' && typeof prefix === 'string' && typeof suffix === 'string'
    ? { exact, prefix, suffix }
    : null;
}

/** Where the reader's script found each thread's passage (`{ type: 'passages' }`), by thread. */
export function passagesAt(said: unknown): Map<string, number | null> {
  const at = new Map<string, number | null>();
  if (!said || typeof said !== 'object') return at;
  for (const [key, value] of Object.entries(said)) {
    if (typeof value === 'number' || value === null) at.set(key, value);
  }
  return at;
}

/**
 * What the reader's script finds and underlines (`wikistowPassages`): each
 * thread's passage, underlined while the thread is open, as the web's
 * reader underlines them.
 */
export function passagesOf(
  threads: readonly Thread[],
  rules: Pick<typeof commentRules, 'quoteOf'>,
): { key: string; quote: QuoteText; underline: boolean }[] {
  return threads.flatMap((thread) => {
    const quote = rules.quoteOf(thread);
    return quote
      ? [
          {
            key: thread.thread,
            quote: { exact: quote.exact, prefix: quote.prefix, suffix: quote.suffix },
            underline: thread.resolved === null,
          },
        ]
      : [];
  });
}

/** A passage as a first comment's quote: the version it was chosen in, and its text. */
export const quoteIn = (revisionId: RevisionId, { exact, prefix, suffix }: QuoteText) =>
  ({ revisionId, exact, prefix, suffix }) as CommentQuote;

/** What a box says it writes to, so nobody has to choose (decision 1), as the web's `boxLabel`. */
export function boxLabel(words: Words, audience: 'draft' | 'published', kind: 'comment' | 'reply') {
  const said = words.comments;
  if (kind === 'comment')
    return audience === 'published' ? said.boxCommentReaders : said.boxCommentEditors;
  return audience === 'published' ? said.boxReplyReaders : said.boxReplyEditors;
}

/** Why a comment's write failed, in the panel's words (`commentMessage`). */
export function commentMessage(words: Words, error: unknown): string {
  const said = words.comments;
  if (error instanceof NeedsConnection) return said.needsConnection;
  if (error instanceof StillOpening) return said.stillOpening;
  if (error instanceof ApiError) {
    if (error.code === 'stale-head') return said.errorStaleHead;
    if (error.code === 'forbidden' || error.code === 'not-found') return said.errorForbidden;
    if (error.code === 'payload-too-large') return said.errorTooLarge;
    if (error.status === 0 || error.code === 'network' || error.code === 'request-timeout')
      return said.errorNetwork;
  }
  return said.errorGeneric;
}

/** Offline, or the session not confirmed yet: comments need the server (decision 9). */
export class NeedsConnection extends Error {
  constructor() {
    super('Comments need the connection');
  }
}

/** The version on screen hasn't opened yet, so there is no region to write in. */
export class StillOpening extends Error {
  constructor() {
    super('The page is still opening');
  }
}

/** Why a comment's text can't be sent, or null when it can (`MAX_COMMENT_TEXT`). */
export function textProblem(
  words: Words,
  text: string,
  { scalarCount, MAX_COMMENT_TEXT }: Pick<CommentsLibrary, 'scalarCount' | 'MAX_COMMENT_TEXT'>,
): string | null {
  if (scalarCount(text) <= MAX_COMMENT_TEXT) return null;
  return filled(words.comments.tooLongText, { max: MAX_COMMENT_TEXT.toLocaleString() });
}

/** What naming someone reads of the session: whose it is, and their contacts. */
export type Namer = {
  identity: { public: { id: string } };
  contacts: { book: { payloads: ContactsPayloads } };
};

/** An agent among the authors, as the server names it, and the person it acts for (`agentAuthors`). */
export type AgentAuthor = { name: string; personId: IdentityId | null };

/**
 * How a comment's author is named (protocol sections 8.2 and 9.5), as the
 * web's panel names them: "You"; a pinned person by the label this person
 * gave them, which the server can't change; someone new by the directory's
 * name if it could be a label; otherwise by fingerprint. An agent is
 * "agent (for person)": this person's own by their name for it, another's
 * by the server's name, in quotes, for whom it acts, named the same way.
 * `isolated` keeps a name's direction from running into what's around it.
 */
export function authorName(
  ctx: Namer,
  id: IdentityId,
  {
    people,
    agents,
    words,
    naming,
    isolated,
  }: {
    people: ReadonlyMap<string, DirectoryEntry> | undefined;
    agents: ReadonlyMap<string, AgentAuthor> | undefined;
    words: Words;
    naming: Naming;
    isolated: (name: string) => string;
  },
): string {
  const said = words.comments;
  const { shared, private: own } = ctx.contacts.book.payloads;
  const labelOf = (personId: string) => {
    const pin = shared.contacts.find((c) => c.identity.id === personId);
    return (pin && naming.pinLabel(pin, own.labels)?.name) || null;
  };
  const agent = agents?.get(id);
  if (agent) {
    const mine = naming.agentLabelName(id, shared.agents);
    if (mine !== null) return `${isolated(mine)} ${said.forYou}`;
    const label = agent.personId && labelOf(agent.personId);
    const served = agent.personId ? people?.get(agent.personId)?.name : undefined;
    const person = label
      ? isolated(label)
      : served
        ? filled(said.quoted, { name: isolated(served) })
        : null;
    const forWhom = person ? filled(said.forPerson, { person }) : said.forSomeone;
    return `${filled(said.quoted, { name: isolated(agent.name) })} ${forWhom}`;
  }
  if (id === ctx.identity.public.id) return said.you;
  const label = labelOf(id);
  if (label) return isolated(label);
  const pin = shared.contacts.find((c) => c.identity.id === id);
  const entry = people?.get(id);
  if (
    !pin &&
    entry &&
    naming.isUsableLabel({ name: entry.name, email: naming.normalizeEmail(entry.email) })
  )
    return isolated(entry.name);
  const key = pin?.identity ?? entry?.identity;
  if (key) return filled(said.unnamed, { fingerprint: naming.fingerprint(key).slice(0, 14) });
  // Not looked up yet, or the directory doesn't list them.
  return people ? said.unknown : '…';
}

/**
 * Unsent comments, replies and edits, by session, page, view and box
 * (decision 13): what was typed in one never shows in another. In memory
 * only, and gone with the session, as when the vault locks.
 */
const unsentBySession = new WeakMap<object, Map<string, string>>();
const unsentIn = (session: object) => {
  let found = unsentBySession.get(session);
  if (!found) unsentBySession.set(session, (found = new Map()));
  return found;
};

/** Where an unsent text belongs: one page, one view, and one box in it. */
export const unsentKey = (page: Pick<CommentsPage, 'pageId' | 'view'>, box: string) =>
  `${page.pageId} ${page.view} ${box}`;

export const unsent = {
  get: (session: ClientContext | object, key: string) => unsentIn(session).get(key) ?? '',
  set(session: ClientContext | object, key: string, text: string) {
    if (text) {
      unsentIn(session).set(key, text);
      return;
    }
    unsentIn(session).delete(key);
    // Why it failed goes with the text it was about.
    if (sends.get(session, key)?.failed) setSend(session, key, null);
  },
};

/** A box's send: on its way while `failed` is null, else why it failed. */
export type Send = { readonly failed: string | null };

/**
 * Boxes being sent, or whose last send failed, by session and box
 * (`unsentKey`), as the web keeps them (`commentsStore.sends`, #1536). Kept
 * here rather than in the sheet, which goes when its page does: when both
 * come back, the box is still sending, or says why it failed, so nothing is
 * sent twice (#1647).
 */
const sendsBySession = new WeakMap<object, Map<string, Send>>();
const listeners = new Set<() => void>();
const told = () => {
  for (const listener of listeners) listener();
};

function setSend(session: object, key: string, send: Send | null) {
  let all = sendsBySession.get(session);
  if (!all) sendsBySession.set(session, (all = new Map()));
  if (send) all.set(key, send);
  else all.delete(key);
  told();
}

export const sends = {
  get: (session: ClientContext | object, key: string): Send | null =>
    sendsBySession.get(session)?.get(key) ?? null,
  /** Whether any box of the page, in either view, is on its way: its sheet takes nothing else meanwhile. */
  running: (session: ClientContext | object, pageId: PageId): boolean =>
    [...(sendsBySession.get(session) ?? [])].some(
      ([key, send]) => send.failed === null && key.startsWith(`${pageId} `),
    ),
  /**
   * Send a box's text with `work`, unless it is being sent already. Its
   * unsent text stays until `work` lands, and if it fails, with why
   * (`describe`).
   */
  async send(
    session: ClientContext | object,
    key: string,
    work: () => Promise<void>,
    describe: (error: unknown) => string,
  ): Promise<void> {
    if (sends.get(session, key)?.failed === null) return;
    setSend(session, key, { failed: null });
    let failed: string | null = null;
    try {
      await work();
    } catch (caught) {
      failed = describe(caught);
    }
    if (failed === null) unsentIn(session).delete(key);
    setSend(session, key, failed === null ? null : { failed });
  },
  /** Hear of each send that starts or ends, and each passage chosen or let go. */
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/**
 * The passages unsent comments are on, kept as their text is (decision
 * 13): by session, page and view (`unsentKey(page, 'new')`), chosen in
 * that view of that page and shown in no other box.
 */
const quotesBySession = new WeakMap<object, Map<string, CommentQuote>>();
const quotesIn = (session: object) => {
  let found = quotesBySession.get(session);
  if (!found) quotesBySession.set(session, (found = new Map()));
  return found;
};

export const unsentQuotes = {
  get: (session: ClientContext | object, key: string) => quotesIn(session).get(key) ?? null,
  set(session: ClientContext | object, key: string, quote: CommentQuote | null) {
    if (quote) quotesIn(session).set(key, quote);
    else quotesIn(session).delete(key);
    told();
  },
};

/** Threads with comments from someone else since seen, and how many open, for the bar (decision 8). */
export function badgeOf(
  data: { threads: readonly Thread[]; seenAt: string | null } | undefined,
  me: IdentityId,
  rules: Pick<typeof commentRules, 'commentsBadge'>,
): { count: number; fresh: boolean } {
  return data
    ? rules.commentsBadge(data.threads, { me, seenAt: data.seenAt })
    : { count: 0, fresh: false };
}
