import {
  agentLabelName,
  commentRules,
  fingerprint,
  isUsableLabel,
  MAX_COMMENT_TEXT,
  normalizeEmail,
  pinLabel,
  scalarCount,
  type commentOperations,
  type IdentityId,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import {
  authorName,
  badgeOf,
  boxLabel,
  commentMessage,
  NeedsConnection,
  passagesAt,
  passagesOf,
  quoteIn,
  selectionOf,
  textProblem,
  unsent,
  unsentKey,
  unsentQuotes,
  pendingSends,
} from '../src/comments.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const naming = { pinLabel, isUsableLabel, normalizeEmail, fingerprint, agentLabelName };
const brackets = (name: string) => `[${name}]`;

type Thread = commentOperations.ShownThread;
type Comment = commentOperations.ShownComment;

const ME = 'id-me' as IdentityId;
const SAM = 'id-sam' as IdentityId;

const comment = (
  id: string,
  authorId: IdentityId,
  createdAt: string,
  extra: Partial<{
    quote: { revisionId: string; exact: string; prefix: string; suffix: string };
  }> = {},
): Comment =>
  ({
    commentId: id,
    createdAt,
    editedAt: null,
    state: {
      kind: 'opened',
      authorId,
      edited: false,
      payload: { text: `text of ${id}`, audience: 'published', ...extra },
      versionId: `v-${id}`,
      region: { kind: 'owner' },
    },
  }) as unknown as Comment;

const thread = (first: Comment, rest: Partial<Thread> = {}): Thread =>
  ({
    thread: first.commentId,
    audience: 'published',
    first,
    replies: [],
    resolved: null,
    beforeUnpublish: false,
    ...rest,
  }) as Thread;

describe('what the reader’s script says', () => {
  it('reads a selection’s quote, too long, or nothing', () => {
    expect(selectionOf({ exact: 'beds', prefix: 'Raised ', suffix: ' in spring' })).toEqual({
      exact: 'beds',
      prefix: 'Raised ',
      suffix: ' in spring',
    });
    expect(selectionOf('too-long')).toBe('too-long');
    expect(selectionOf(null)).toBeNull();
    expect(selectionOf({ exact: 3 })).toBeNull();
  });

  it('reads where each passage is, by thread, leaving out what isn’t a place', () => {
    expect([...passagesAt({ a: 12, b: null, c: 'x' })]).toEqual([
      ['a', 12],
      ['b', null],
    ]);
    expect(passagesAt(undefined).size).toBe(0);
  });

  it('gives the script each thread’s passage, underlined while the thread is open', () => {
    const quote = { revisionId: 'r1', exact: 'beds', prefix: 'Raised ', suffix: '' };
    const open = thread(comment('c1', SAM, '2026-12-01T10:00:00Z', { quote }));
    const done = thread(comment('c2', SAM, '2026-12-01T11:00:00Z', { quote }), {
      resolved: { by: ME, at: '2026-12-02T00:00:00Z' },
    });
    const onPage = thread(comment('c3', SAM, '2026-12-01T12:00:00Z'));
    expect(passagesOf([open, done, onPage], commentRules)).toEqual([
      { key: 'c1', quote: { exact: 'beds', prefix: 'Raised ', suffix: '' }, underline: true },
      { key: 'c2', quote: { exact: 'beds', prefix: 'Raised ', suffix: '' }, underline: false },
    ]);
  });

  it('makes a passage chosen in a version into its quote', () => {
    expect(quoteIn('r9' as never, { exact: 'a', prefix: 'b', suffix: 'c' })).toEqual({
      revisionId: 'r9',
      exact: 'a',
      prefix: 'b',
      suffix: 'c',
    });
  });
});

describe('what the sheet says', () => {
  it('says whom a box writes for, by the view', () => {
    expect(boxLabel(words, 'published', 'comment')).toBe(
      'Comment for everyone who reads this page',
    );
    expect(boxLabel(words, 'draft', 'reply')).toBe('Reply for editors');
  });

  it('says why a write failed, in the web panel’s words', () => {
    expect(commentMessage(words, new ApiError(409, 'stale-head', 'x'))).toBe(
      words.comments.errorStaleHead,
    );
    expect(commentMessage(words, new ApiError(404, 'not-found', 'x'))).toBe(
      words.comments.errorForbidden,
    );
    expect(commentMessage(words, new ApiError(0, 'network', 'x'))).toBe(
      words.comments.errorNetwork,
    );
    expect(commentMessage(words, new NeedsConnection())).toBe(words.comments.needsConnection);
    expect(commentMessage(words, new Error('boom'))).toBe(words.comments.errorGeneric);
  });

  it('refuses a comment longer than a comment holds, counting characters as the protocol does', () => {
    const library = { scalarCount, MAX_COMMENT_TEXT };
    expect(textProblem(words, '😀'.repeat(MAX_COMMENT_TEXT), library)).toBeNull();
    expect(textProblem(words, 'a'.repeat(MAX_COMMENT_TEXT + 1), library)).toContain('at most');
  });

  it('counts open threads, and says something is new only for someone else’s since seen', () => {
    const mine = thread(comment('c1', ME, '2026-12-03T10:00:00Z'));
    const theirs = thread(comment('c2', SAM, '2026-12-01T10:00:00Z'));
    expect(
      badgeOf({ threads: [mine, theirs], seenAt: '2026-12-02T00:00:00Z' }, ME, commentRules),
    ).toEqual({
      count: 2,
      fresh: false,
    });
    expect(badgeOf({ threads: [mine, theirs], seenAt: null }, ME, commentRules).fresh).toBe(true);
    expect(badgeOf(undefined, ME, commentRules)).toEqual({ count: 0, fresh: false });
  });
});

describe('unsent text', () => {
  it('keeps what was typed for one box of one page and view, and per session', () => {
    const session = {};
    const other = {};
    const page = { pageId: 'p1' as never, view: 'published' as const };
    const key = unsentKey(page, 'new');
    unsent.set(session, key, 'half a thought');
    expect(unsent.get(session, key)).toBe('half a thought');
    expect(unsent.get(session, unsentKey({ ...page, view: 'draft' }, 'new'))).toBe('');
    expect(unsent.get(other, key)).toBe('');
    unsent.set(session, key, '');
    expect(unsent.get(session, key)).toBe('');
  });
});

describe('unsent passages', () => {
  it('keeps the passage chosen for one page and view, beside its text, per session', () => {
    const session = {};
    const page = { pageId: 'p2' as never, view: 'published' as const };
    const key = unsentKey(page, 'new');
    const quote = quoteIn('r1' as never, { exact: 'beds', prefix: '', suffix: '' });
    unsentQuotes.set(session, key, quote);
    expect(unsentQuotes.get(session, key)).toEqual(quote);
    expect(unsentQuotes.get(session, unsentKey({ ...page, view: 'draft' }, 'new'))).toBeNull();
    expect(unsentQuotes.get({}, key)).toBeNull();
    unsentQuotes.set(session, key, null);
    expect(unsentQuotes.get(session, key)).toBeNull();
  });
});

describe('comments on their way', () => {
  it('holds a send for its box until it settles, landed or refused, and only that send', async () => {
    const session = {};
    let land!: () => void;
    const first = new Promise<void>((resolve) => (land = resolve));
    void pendingSends.hold(session, 'box', first);
    expect(pendingSends.get(session, 'box')).toBe(first);
    expect(pendingSends.get({}, 'box')).toBeNull();
    land();
    await first;
    await Promise.resolve();
    expect(pendingSends.get(session, 'box')).toBeNull();
    const refused = Promise.reject(new Error('no'));
    await pendingSends.hold(session, 'box', refused).catch(() => {});
    await Promise.resolve();
    expect(pendingSends.get(session, 'box')).toBeNull();
  });
});

describe('naming authors', () => {
  const identity = { id: SAM, signingKey: 'k'.repeat(43), encryptionKey: 'e'.repeat(43) };
  const ctx = (contacts: unknown[] = [], labels: unknown[] = [], agents: unknown[] = []) => ({
    identity: { public: { id: ME } },
    contacts: { book: { payloads: { shared: { contacts, agents }, private: { labels } } } },
  });
  const named = (
    id: IdentityId,
    over: Partial<Parameters<typeof authorName>[2]> = {},
    session = ctx(),
  ) =>
    authorName(session as never, id, {
      people: new Map(),
      agents: new Map(),
      words,
      naming,
      isolated: brackets,
      ...over,
    });

  it('says You for this person', () => {
    expect(named(ME)).toBe('You');
  });

  it('names someone new by the directory’s name, if it could be a label', () => {
    const people = new Map([[SAM, { identity, name: 'Sam Reyes', email: 'sam@example.com' }]]);
    expect(named(SAM, { people } as never)).toBe('[Sam Reyes]');
  });

  it('names someone the directory doesn’t list as unknown, and waits while looking', () => {
    expect(named(SAM)).toBe(words.comments.unknown);
    expect(named(SAM, { people: undefined })).toBe('…');
  });

  it('names someone else’s agent by the server’s name, quoted, for whom it acts', () => {
    const agents = new Map([['agent-1', { name: 'Helper', personId: SAM }]]);
    const people = new Map([[SAM, { identity, name: 'Sam Reyes', email: 'sam@example.com' }]]);
    expect(named('agent-1' as IdentityId, { agents, people } as never)).toBe(
      '“[Helper]” (for “[Sam Reyes]”)',
    );
    expect(named('agent-1' as IdentityId, { agents, people: new Map() } as never)).toBe(
      '“[Helper]” (for someone)',
    );
  });
});
