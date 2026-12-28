import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import {
  changeLine,
  endingMessage,
  endingSummary,
  finder,
  previewRows,
  sharingMessage,
  sourcesText,
  submitted,
  unreadableIn,
  type Refusals,
} from '../src/sharing.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en').sharing;

// Stand-ins for the client's own classes, which the messages tell apart.
class CryptoError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
class UnreadableComment extends Error {
  readonly newerFormat: boolean;
  constructor(newerFormat: boolean) {
    super('comment');
    this.newerFormat = newerFormat;
  }
}
class UnreadableInShare extends Error {
  readonly nodeId: string;
  constructor(nodeId: string) {
    super('unreadable');
    this.nodeId = nodeId;
  }
}
const refusals = { CryptoError, UnreadableComment, UnreadableInShare } as unknown as Refusals;
const isolate = (text: string) => `⁨${text}⁩`;

describe('sharingMessage', () => {
  it('says each of the server’s refusals in the phone’s own words', () => {
    const codes = [
      'request-timeout',
      'rate-limited',
      'stale-head',
      'key-version',
      'permission-version',
      'recipients-mismatch',
      'region-mismatch',
      'share-nesting',
      'last-owner',
      'duplicate',
      'not-found',
      'payload-too-large',
      'storage-full',
      'forbidden',
      'unauthenticated',
      'contacts-invalid',
      'bad-signature',
      'binding-mismatch',
      'invalid-request',
      'missing-blob',
      'blob-label-mismatch',
      'internal',
      'network',
      'unreadable-response',
    ] as const;
    const said = codes.map((code) =>
      sharingMessage(words, new ApiError(400, code, 'the server’s words'), refusals),
    );
    for (const text of said) {
      expect(text).not.toBe(words.failed);
      expect(text).not.toContain('the server’s words');
    }
    expect(said[codes.indexOf('stale-head')]).toBe(words.refusedStaleHead);
  });

  it('says what this app refused before sending, and a comment that stops it', () => {
    for (const code of [
      'identity-key-changed',
      'binding-mismatch',
      'contacts-unconfirmed',
      'contacts-conflict',
      'contacts-rollback',
      'contacts-fork',
      'bad-key',
      'fingerprint-mismatch',
      'malformed',
    ]) {
      expect(sharingMessage(words, new CryptoError(code), refusals)).not.toBe(words.failed);
    }
    // As any owner write meets it, in the web's `stopMessage` words.
    expect(sharingMessage(words, new CryptoError('unaccepted-owner'), refusals)).toBe(
      words.cryptoUnacceptedOwner,
    );
    expect(sharingMessage(words, new CryptoError('key-version'), refusals)).toBe(
      words.cryptoKeyVersion,
    );
    expect(sharingMessage(words, new CryptoError('something-else'), refusals)).toBe(words.failed);
    expect(sharingMessage(words, new UnreadableComment(true), refusals)).toBe(words.commentNewer);
    expect(sharingMessage(words, new UnreadableComment(false), refusals)).toBe(words.commentBroken);
    expect(sharingMessage(words, new Error('boom'), refusals)).toBe(words.failed);
  });

  it('gives Stop sharing its own words, naming what can’t be opened', () => {
    const named = endingMessage(words, new UnreadableInShare('p1'), refusals, () => 'Beds');
    expect(named).toBe('Beds');
    expect(endingMessage(words, new UnreadableInShare('p1'), refusals)).toBe(words.stopUnreadable);
    expect(endingMessage(words, new ApiError(409, 'stale-head', ''), refusals)).toBe(
      words.stopStaleHead,
    );
    expect(endingMessage(words, new ApiError(429, 'rate-limited', ''), refusals)).toBe(
      words.refusedRateLimited,
    );
  });
});

const opened = (name: string) => ({ opened: { kind: 'current', metadata: { name } } }) as never;

describe('previewRows', () => {
  it('nests what will be shared under its folder, unreadable names as null', () => {
    const rows = previewRows(
      {
        rootId: 'root' as never,
        folders: [
          { id: 'root', parentId: null, metadata: opened('Garden') },
          { id: 'beds', parentId: 'root', metadata: opened('Beds') },
          { id: 'odd', parentId: 'root', metadata: null },
          // A loop the server should never send ends the walk.
          { id: 'x', parentId: 'y', metadata: opened('X') },
          { id: 'y', parentId: 'x', metadata: opened('Y') },
        ] as never,
        pages: [
          { id: 'p1', parentId: 'beds', title: 'Tomatoes' },
          { id: 'p2', parentId: 'root', title: '  ' },
          { id: 'p3', parentId: 'root', title: null },
        ] as never,
      },
      'Untitled',
    );
    expect(rows.map((r) => [r.depth, r.kind, r.name])).toEqual([
      [0, 'folder', 'Garden'],
      [1, 'folder', 'Beds'],
      [2, 'page', 'Tomatoes'],
      [1, 'folder', null],
      [1, 'page', 'Untitled'],
      [1, 'page', null],
    ]);
  });

  it('counts what this app can’t read, which stops the share', () => {
    expect(
      unreadableIn({
        folders: [{ metadata: null }, { metadata: opened('A') }],
        pages: [{ title: null }, { title: 'B' }],
      } as never),
    ).toBe(2);
  });
});

type Lookup = Parameters<Parameters<typeof finder>[3]>[0];
const lookup = (id: string, name: string, email: string): Lookup =>
  ({ identity: { id }, name, email, foundBy: email }) as never;
const person = (l: Lookup, over: object = {}) =>
  ({
    id: l.identity.id,
    name: l.name,
    email: l.email,
    nameless: false,
    self: false,
    entry: l,
    status: 'pinned',
    pinnedKey: null,
    pinned: null,
    ...over,
  }) as never;

describe('finder', () => {
  const fern = lookup('fern', 'Fern', 'fern@example.org');
  const sam = lookup('sam', 'Sam', 'sam@example.org');
  const me = lookup('me', 'Me', 'me@example.org');
  const listing = { people: [sam, fern, me], withoutVault: [{ name: 'Ash', email: 'ash@x.org' }] };
  const describe_ = (l: Lookup) => person(l, l === me ? { self: true, name: 'You' } : {});
  const groups = [{ groupId: 'g1' as never, name: 'Family', people: 2 }];

  it('lists by name or email, sorted, with why someone can’t be picked', () => {
    const found = finder(words, listing, '', describe_, () => null, groups);
    expect(found.people.map((p) => p.name)).toEqual(['Fern', 'Sam', 'You']);
    expect(found.people[2]?.refusal).toBe(words.finderSelf);
    const typed = finder(words, listing, 'FERN@', describe_, () => 'owns it', groups);
    expect(typed.people.map((p) => [p.name, p.refusal])).toEqual([['Fern', 'owns it']]);
    expect(typed.groups).toEqual([]);
    expect(typed.withoutVault).toEqual([]);
  });

  it('picks as the web’s Next does', () => {
    const at = (query: string) =>
      submitted(
        words,
        query,
        finder(words, listing, query, describe_, () => null, groups),
        listing,
        (email) => email.trim().toLowerCase(),
      );
    expect(at('  ')).toEqual({ kind: 'none' });
    // A whole email picks the listed person with it, or is looked up.
    expect(at('FERN@example.org')).toEqual({ kind: 'pick', lookup: fern });
    expect(at('new@example.org')).toEqual({ kind: 'lookup', email: 'new@example.org' });
    // Someone's or a group's whole name picks them without asking the server.
    expect(at(' sAM ')).toEqual({ kind: 'pick', lookup: sam });
    expect(at('Family')).toEqual({ kind: 'group', group: groups[0] });
    // Anything else may be the whole name of someone who isn't listed (#1732):
    // the server is asked first, so they never come out as whoever it matches in part.
    const asks = (name: string, otherwise: object) => ({ kind: 'named', name, otherwise });
    expect(at('Sa')).toEqual(asks('Sa', { kind: 'pick', lookup: sam }));
    expect(at('fam')).toEqual(asks('fam', { kind: 'group', group: groups[0] }));
    expect(at('e')).toEqual(asks('e', { kind: 'say', message: words.finderPickOne }));
    expect(at('ash')).toEqual(asks('ash', { kind: 'say', message: words.finderNoVault }));
    expect(at('zzz')).toEqual(asks('zzz', { kind: 'say', message: words.finderNoMatch }));
    expect(
      submitted(
        words,
        'zzz',
        finder(words, undefined, 'zzz', describe_, () => null, []),
        undefined,
        (e) => e,
      ),
    ).toEqual(asks('zzz', { kind: 'say', message: words.finderTypeEmail }));
  });
});

describe('endingSummary', () => {
  const preview = (over: object) =>
    ({ people: [], groups: [], agents: [], links: [], ...over }) as never;
  const name = (id: string) => ({ fern: 'Fern', sam: 'Sam' })[id] ?? id;
  const say = (p: object) =>
    endingSummary(
      words,
      preview(p),
      name,
      (g) => (g === 'g1' ? 'Family' : null),
      (id) => `Page ${id}`,
    );

  it('names who loses access, with their agents, and what they keep', () => {
    expect(say({})).toEqual([words.stopNobodyLoses]);
    expect(say({ people: ['fern'] })).toEqual([
      `${isolate('Fern')} loses access. ${words.stopKeep}`,
    ]);
    expect(say({ people: ['fern', 'sam'], groups: ['g1'], agents: [{}, {}] })[0]).toBe(
      `${isolate('Fern')}, ${isolate('Sam')}, the group ${isolate('Family')}, with 2 agents, lose access. ${words.stopKeep}`,
    );
    expect(say({ groups: ['gone'] })[0]).toContain(
      `The group ${isolate(words.unnamedGroup)} loses`,
    );
    expect(say({ agents: [{}] })[0]).toBe(`${words.stopAgentLoses} ${words.stopKeep}`);
  });

  it('says which public links end, and that the others stay', () => {
    const lines = say({
      people: ['fern'],
      links: [
        { pageId: 'a', ends: true },
        { pageId: 'b', ends: false },
      ],
    });
    expect(lines[0]).toContain(words.stopKeepLinks);
    expect(lines[1]).toBe(`The public link of ${isolate('Page a')} ends.`);
  });
});

describe('what a change leaves someone with', () => {
  const state = {
    groups: [{ groupId: 'g1', name: opened('Family') }],
  } as never;
  const sources = [
    { kind: 'direct', role: 'reader', canPublish: false },
    { kind: 'group', groupId: 'g1', role: 'editor', canPublish: true },
  ] as never;

  it('says where access comes from', () => {
    expect(
      sourcesText(words, state, [{ kind: 'direct', role: 'reader', canPublish: false }] as never),
    ).toBe(words.direct);
    expect(sourcesText(words, state, sources)).toBe(
      `Reader direct · Editor + publish via ${isolate('Family')}`,
    );
  });

  it('marks who gets keys now, who waits, and who keeps nothing', () => {
    const change = {
      after: state,
      seals: [{ person: { identity: { id: 'fern' } }, shares: [{ shareId: 's1' }] }],
      waits: [{ person: { identity: { id: 'sam' } }, shareIds: ['s1'] }],
    } as never;
    const now = (waiting = false) =>
      ({ access: { role: 'editor', canPublish: false }, sources: [sources[1]], waiting }) as never;
    expect(changeLine(words, change, 's1', 'fern', now())).toEqual({
      text: `Editor · via ${isolate('Family')}, gets the keys now`,
      warn: false,
    });
    expect(changeLine(words, change, 's1', 'sam', now()).warn).toBe(true);
    expect(changeLine(words, change, 's1', 'ash', now(true)).text).toContain('still waits');
    expect(changeLine(words, change, 's1', 'ash', undefined)).toEqual({
      text: words.reviewNoAccess,
      warn: true,
    });
  });
});
