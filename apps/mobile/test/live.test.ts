import { fingerprint, personNaming, type DirectoryEntry } from '@wikistow/client';
import {
  decodeBytes,
  LiveDocument,
  LOCAL_ORIGIN,
  MirrorCopy,
  MirrorHost,
  PUT_BACK_ORIGIN,
  REMOTE_ORIGIN,
  type LiveParticipant,
  type ParticipantStatus,
} from '@wikistow/client/live';
import { describe, expect, it } from 'vite-plus/test';
import {
  namesOf,
  PhoneLive,
  type LiveLibrary,
  type LiveOver,
  type ToEditorLive,
} from '../src/live.ts';

const JOIN_CLIENT = 5151;

/** A participant as the phone uses one, with its status told as the real one tells it. */
function participant(text = 'Beds') {
  const document = new LiveDocument(JOIN_CLIENT);
  // Someone else's text, as the session started.
  const other = new LiveDocument(78);
  const made: Uint8Array[] = [];
  other.doc.on('update', (update: Uint8Array) => made.push(update));
  other.edit(() => other.text('body').insert(0, text));
  for (const update of made) document.apply(update, REMOTE_ORIGIN);
  const listeners = new Set<(status: ParticipantStatus) => void>();
  let status = {
    state: { kind: 'live' },
    saved: true,
    people: [] as ParticipantStatus['people'],
  } as unknown as ParticipantStatus;
  const calls: string[] = [];
  const fake = {
    document,
    localOrigin: LOCAL_ORIGIN,
    edit(change: (document: LiveDocument) => void) {
      if (status.state.kind !== 'live') return;
      document.edit(() => change(document), LOCAL_ORIGIN);
    },
    status: () => status,
    subscribe(listener: (status: ParticipantStatus) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onBeforeRemote: () => () => {},
    setCursor: (cursor: unknown) => calls.push(cursor ? 'cursor' : 'no cursor'),
    presenceChanged: () => calls.push('presence'),
    leave: async () => {
      calls.push('leave');
      return true;
    },
    close: () => calls.push('close'),
  };
  return {
    participant: fake as unknown as LiveParticipant,
    document,
    calls,
    tell(change: Partial<ParticipantStatus>) {
      status = { ...status, ...change };
      for (const listener of listeners) listener(status);
    },
  };
}

const library = { MirrorHost, decodeBytes } as unknown as LiveLibrary;

function phone(text?: string) {
  const app = participant(text);
  const posted: ToEditorLive[] = [];
  const over: LiveOver[] = [];
  const statuses: ParticipantStatus[] = [];
  const live = new PhoneLive(library, app.participant, {
    post: (message) => posted.push(message),
    over: (why) => over.push(why),
    status: (status) => statuses.push(status),
  });
  return { app, live, posted, over, statuses };
}

describe('the phone in a page’s live session', () => {
  it('opens the editor’s copy on the document, and puts the person’s typing in as theirs', () => {
    const { app, live, posted } = phone('Beds');
    const opening = live.attach();
    expect(opening?.clientId).toBe(JOIN_CLIENT);
    const sent: string[] = [];
    const copy = new MirrorCopy(opening!, (message) => sent.push(message.update));
    copy.edit((document) => document.text('body').insert(4, '!'));
    for (const update of sent) live.take({ type: 'liveEdit', update });
    expect(app.document.text('body').toJSON()).toBe('Beds!');
    expect(posted.filter((message) => message.type === 'liveEnd')).toHaveLength(0);
  });

  it('carries only the person’s own picks outside the session, one still on its way included', () => {
    const { app, live } = phone('Beds');
    const choose = (key: string, pageId: string) =>
      app.document.edit(
        () => app.document.map('links').set(key, JSON.stringify(pageId)),
        REMOTE_ORIGIN,
      );
    // Someone else's choice, not saved yet: theirs to save.
    choose('Plan', 'plan-theirs');
    expect(live.unsavedChoices(new Map())).toEqual([]);
    // The person's own, before the copy's change came back.
    live.pick('Notes', 'notes-mine');
    expect(live.unsavedChoices(new Map())).toEqual([['Notes', 'notes-mine']]);
    // One a saved table holds already isn't carried.
    expect(live.unsavedChoices(new Map([['Notes', 'notes-mine']]))).toEqual([]);
    // Someone else chose over it since: theirs stands.
    choose('Notes', 'notes-third');
    expect(live.unsavedChoices(new Map())).toEqual([]);
  });

  it('is over once the participant stops, saying so to the editor once', () => {
    const { app, live, posted, over } = phone();
    live.attach();
    app.tell({ state: { kind: 'stopped', why: 'refused', saveOver: null, rejoin: false } });
    app.tell({ state: { kind: 'left' } });
    expect(over).toEqual([
      { kind: 'state', state: { kind: 'stopped', why: 'refused', saveOver: null, rejoin: false } },
    ]);
    expect(posted.filter((message) => message.type === 'liveEnd')).toHaveLength(1);
    expect(live.live).toBe(false);
  });

  it('is over at a clash, the copy’s edit left out', () => {
    const { app, live, over } = phone('Beds');
    const opening = live.attach();
    const sent: string[] = [];
    const copy = new MirrorCopy(opening!, (message) => sent.push(message.update));
    copy.edit((document) => document.text('body').insert(0, 'typed '));
    // The participant puts something back under the person's own ID meanwhile.
    app.document.edit(() => app.document.text('body').insert(0, 'x'), PUT_BACK_ORIGIN);
    live.take({ type: 'liveEdit', update: sent[0]! });
    expect(over).toEqual([{ kind: 'clash' }]);
    expect(app.document.text('body').toJSON()).toBe('xBeds');
  });

  it('tells the editor who else is editing, by the names the app found', async () => {
    const { app, live, posted } = phone();
    live.attach();
    await Promise.resolve();
    app.tell({
      people: [{ id: 'sam', joins: [{ joinId: 'j1', editor: 'source', cursor: null }] }],
    } as unknown as Partial<ParticipantStatus>);
    live.names((id) => (id === 'sam' ? 'Sam' : null));
    const people = posted.filter((message) => message.type === 'livePeople');
    expect(people.at(-1)).toEqual({
      type: 'livePeople',
      people: [{ id: 'sam', name: 'Sam', joins: [{ joinId: 'j1', cursor: null }] }],
    });
  });

  it('says the person’s presence changed when their cursor moves to the other editor', () => {
    const { app, live } = phone();
    live.cursor('source', { anchor: 'AQ', head: 'AQ' });
    live.cursor('visual', null);
    expect(app.calls).toEqual(['cursor', 'no cursor', 'presence']);
    expect(live.editor).toBe('visual');
  });

  it('leaves, saving, and is over', async () => {
    const { app, live, over } = phone();
    live.attach();
    expect(await live.leave()).toBe(true);
    expect(app.calls).toContain('leave');
    expect(over).toEqual([{ kind: 'state', state: { kind: 'left' } }]);
  });
});

describe('naming the people in a session', () => {
  const words = { you: 'You', unnamed: 'Unnamed {{fingerprint}}…', unknown: 'Someone' };
  const identity = (id: string) => ({
    id,
    kind: 'human' as const,
    keyVersion: 1,
    signingKey: 'A'.repeat(43),
    encryptionKey: 'B'.repeat(43),
  });
  const viewer = {
    identity: { public: { id: 'me' } },
    contacts: {
      book: {
        payloads: {
          shared: { contacts: [] },
          private: { labels: [] },
        },
      },
    },
  };

  it('names the person, someone the directory lists, and someone it doesn’t', async () => {
    const entries: DirectoryEntry[] = [
      { identity: identity('sam') as never, name: 'Sam Phone', email: 'sam@example.com' },
    ];
    const naming = {
      lookupPeople: async () => entries,
      personNaming,
      fingerprint: () => 'ABCDEF0123456789ABCDEF',
    };
    const names = await namesOf(naming, viewer as never, ['me', 'sam', 'gone'], words);
    expect([...names]).toEqual([
      ['me', 'You'],
      ['sam', 'Sam Phone'],
      ['gone', 'Someone'],
    ]);
  });

  it('names someone by their key when the directory’s name couldn’t be their label', async () => {
    const naming = {
      lookupPeople: async () => [
        { identity: identity('pat') as never, name: '', email: 'pat@example.com' },
      ],
      personNaming,
      fingerprint: () => 'ABCDEF0123456789ABCDEF',
    };
    const names = await namesOf(naming, viewer as never, ['pat'], words);
    expect(names.get('pat')).toBe('Unnamed ABCDEF01234567…');
  });

  it('names people by pins alone when the directory can’t be read', async () => {
    const naming = {
      lookupPeople: async () => {
        throw new Error('offline');
      },
      personNaming,
      fingerprint,
    };
    const names = await namesOf(naming, viewer as never, ['sam'], words);
    expect(names.get('sam')).toBe('Someone');
  });
});
