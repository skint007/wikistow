import { describePerson, fingerprint, type DirectoryEntry } from '@wikistow/client';
import {
  decodeBytes,
  LiveDocument,
  LOCAL_ORIGIN,
  MirrorCopy,
  MirrorHost,
  PUT_BACK_ORIGIN,
  REMOTE_ORIGIN,
  type FromMirror,
  type LiveParticipant,
  type ParticipantStatus,
} from '@wikistow/client/live';
import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, describe, expect, it } from 'vite-plus/test';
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
    headPayload: null,
    setCursor: (cursor: unknown) => calls.push(cursor ? 'cursor' : 'no cursor'),
    presenceChanged: () => calls.push('presence'),
    leave: async () => {
      calls.push('leave');
      return true;
    },
    close: () => {
      calls.push('close');
      status = { ...status, state: { kind: 'left' } };
      for (const listener of listeners) listener(status);
    },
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
  /** The editor's copy, opened as the page is drawn, with what it says held until delivered. */
  const draw = () => {
    const said: FromMirror[] = [];
    const copy = new MirrorCopy(live.attach()!, (message) => said.push(message));
    let heard = posted.length;
    const deliver = () => {
      for (const message of posted.slice(heard)) {
        if (message.type === 'liveUpdate' || message.type === 'liveChange') copy.take(message);
      }
      heard = posted.length;
      for (const message of said.splice(0)) live.take(message);
    };
    return { copy, said, deliver };
  };
  return { app, live, posted, over, statuses, draw };
}

describe('the phone in a page’s live session', () => {
  it('opens the editor’s copy on the document, and puts the person’s typing in as theirs', () => {
    const { app, live, posted } = phone('Beds');
    const opening = live.attach();
    expect(opening?.clientId).toBe(JOIN_CLIENT);
    const sent: FromMirror[] = [];
    const copy = new MirrorCopy(opening!, (message) => sent.push(message));
    copy.edit((document) => document.text('body').insert(4, '!'));
    for (const message of sent) live.take(message);
    expect(app.document.text('body').toJSON()).toBe('Beds!');
    expect(posted.filter((message) => message.type === 'liveEnd')).toHaveLength(0);
  });

  it('carries only the person’s own picks outside the session, one still on its way included', async () => {
    const { app, live, draw } = phone('Beds');
    const { deliver } = draw();
    await Promise.resolve();
    const choose = (key: string, pageId: string) =>
      app.document.edit(
        () => app.document.map('links').set(key, JSON.stringify(pageId)),
        REMOTE_ORIGIN,
      );
    // Someone else's choice, not saved yet: theirs to save.
    choose('Plan', 'plan-theirs');
    expect(live.unsavedChoices(new Map())).toEqual([]);
    // The person's own, before the copy's edit making it came back.
    live.pick('Notes', 'notes-mine');
    expect(live.unsavedChoices(new Map())).toEqual([['Notes', 'notes-mine']]);
    // In the document, the person's while it holds it.
    deliver();
    expect(app.document.map('links').get('Notes')).toBe('"notes-mine"');
    expect(live.unsavedChoices(new Map())).toEqual([['Notes', 'notes-mine']]);
    // One a saved table holds already isn't carried.
    expect(live.unsavedChoices(new Map([['Notes', 'notes-mine']]))).toEqual([]);
    // Someone else chose over it since: theirs stands.
    choose('Notes', 'notes-third');
    expect(live.unsavedChoices(new Map())).toEqual([]);
  });

  it('lets a collaborator’s choice of the earlier page stand over the person’s pick once it is in', async () => {
    const { app, live, draw } = phone('Beds');
    const { deliver } = draw();
    await Promise.resolve();
    const choose = (pageId: string) =>
      app.document.edit(
        () => app.document.map('links').set('Plan', JSON.stringify(pageId)),
        REMOTE_ORIGIN,
      );
    choose('plan-1');
    live.pick('Plan', 'plan-2');
    deliver();
    // Someone else chooses the first page back: their choice, not the person's still on its way.
    choose('plan-1');
    expect(live.unsavedChoices(new Map())).toEqual([]);
  });

  it('makes a pick the editor drawn before never made in the copy drawn after it', async () => {
    const { app, live, draw } = phone('Beds');
    draw();
    await Promise.resolve();
    live.pick('Plan', 'plan-2');
    // Drawn again before the first copy took the pick in.
    const { deliver } = draw();
    await Promise.resolve();
    deliver();
    expect(app.document.map('links').get('Plan')).toBe('"plan-2"');
    // In, and still the document's: the person's to save.
    expect(live.unsavedChoices(new Map([['Plan', 'plan-1']]))).toEqual([['Plan', 'plan-2']]);
  });

  it('tells the copy’s text once over, its typing the session never took included', async () => {
    const { app, live, draw } = phone('Beds');
    const { copy, deliver } = draw();
    await Promise.resolve();
    app.tell({ state: { kind: 'stopped', why: 'offline', saveOver: null, rejoin: true } });
    copy.edit((document) => document.text('body').insert(4, ' and peas'));
    deliver();
    expect(app.document.text('body').toJSON()).toBe('Beds');
    expect(live.copyPayload()?.markdown).toBe('Beds and peas');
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

  it('is over at a clash, the copy’s edit left out, the participant closed at once', () => {
    const { app, live, over } = phone('Beds');
    const opening = live.attach();
    const sent: FromMirror[] = [];
    const copy = new MirrorCopy(opening!, (message) => sent.push(message));
    copy.edit((document) => document.text('body').insert(0, 'typed '));
    // The participant puts something back under the person's own ID meanwhile.
    app.document.edit(() => app.document.text('body').insert(0, 'x'), PUT_BACK_ORIGIN);
    live.take(sent[0]!);
    expect(over).toEqual([{ kind: 'clash' }]);
    expect(app.document.text('body').toJSON()).toBe('xBeds');
    // Closed before anything else: nothing anyone sends later goes in, and
    // it never leaves saving, as its document lacks the edit that clashed.
    expect(app.calls).toEqual(['close']);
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
  // Someone named by their key's fingerprint, which libsodium works out.
  beforeAll(() => sodium.ready);
  const words = { you: 'You', unnamed: 'Unnamed {{fingerprint}}…', unknown: 'Someone' };
  const identity = (id: string) => ({
    id,
    kind: 'human' as const,
    keyVersion: 1,
    signPublicKey: 'A'.repeat(43),
    boxPublicKey: `${'B'.repeat(42)}A`,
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
    trust: { check: () => ({ kind: 'unknown' }) },
  };

  it('names the person, someone the directory lists, and someone it doesn’t', async () => {
    const entries: DirectoryEntry[] = [
      { identity: identity('sam') as never, name: 'Sam Phone', email: 'sam@example.com' },
    ];
    const naming = {
      lookupPeople: async () => entries,
      describePerson,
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
      describePerson,
    };
    const names = await namesOf(naming, viewer as never, ['pat'], words);
    expect(names.get('pat')).toBe(`Unnamed ${fingerprint(identity('pat') as never).slice(0, 14)}…`);
  });

  it('names people by pins alone when the directory can’t be read', async () => {
    const naming = {
      lookupPeople: async () => {
        throw new Error('offline');
      },
      describePerson,
    };
    const names = await namesOf(naming, viewer as never, ['sam'], words);
    expect(names.get('sam')).toBe('Someone');
  });
});
