import type { IdentityId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import * as Y from 'yjs';
import { fromBase64, toBase64 } from '../src/encoding.ts';
import {
  decodeBytes,
  encodeBytes,
  LiveDocument,
  LOCAL_ORIGIN,
  MirrorCopy,
  MirrorHost,
  PUT_BACK_ORIGIN,
  REMOTE_ORIGIN,
  type FromMirror,
  type MirroredParticipant,
  type ParticipantStatus,
  type ToMirror,
} from '../src/live/index.ts';

const JOIN_CLIENT = 4242;
const SAM = 'sam' as IdentityId;

/** A participant as the mirror uses one: its document, its own edits, and whether it's live. */
function participant(text = 'Beds') {
  const document = new LiveDocument(JOIN_CLIENT);
  // Someone else's text, as the session started.
  const other = new LiveDocument(77);
  other.edit(() => other.text('body').insert(0, text));
  document.apply(Y.encodeStateAsUpdate(other.doc), REMOTE_ORIGIN);
  const own: Uint8Array[] = [];
  document.doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL_ORIGIN) own.push(update);
  });
  const before = new Set<(senderId: IdentityId) => void>();
  let live = true;
  const fake: MirroredParticipant = {
    document,
    localOrigin: LOCAL_ORIGIN,
    edit(change) {
      if (!live) return;
      document.edit(() => change(document), LOCAL_ORIGIN);
    },
    status: () => ({ state: { kind: live ? 'live' : 'left' } }) as ParticipantStatus,
    headPayload: null,
    onBeforeRemote(listener) {
      before.add(listener);
      return () => void before.delete(listener);
    },
  };
  return {
    fake,
    document,
    other,
    own,
    stop: () => {
      live = false;
    },
    /** Someone else's change, heard of first as the participant tells it. */
    remote(update: Uint8Array, by: IdentityId) {
      for (const listener of before) listener(by);
      document.apply(update, REMOTE_ORIGIN);
    },
  };
}

/** The two sides, with what each says to the other held until delivered. */
function pair(text?: string) {
  const app = participant(text);
  const toCopy: ToMirror[] = [];
  const toApp: FromMirror[] = [];
  const host = new MirrorHost(app.fake, (message) => toCopy.push(message));
  const copy = new MirrorCopy(host.opening(), (message) => toApp.push(message));
  const deliver = () => {
    const results: string[] = [];
    for (const message of toCopy.splice(0)) copy.take(message);
    for (const message of toApp.splice(0)) results.push(host.take(message));
    return results;
  };
  return { app, host, copy, toCopy, toApp, deliver };
}

describe('a participant’s document mirrored in an editor’s copy', () => {
  it('starts the copy from the document, under the join’s own client ID', () => {
    const { copy } = pair('Peas');
    expect(copy.document.text('body').toJSON()).toBe('Peas');
    expect(copy.document.doc.clientID).toBe(JOIN_CLIENT);
  });

  it('puts the person’s typing in the copy into the document as their own', () => {
    const { app, copy, deliver } = pair('Beds');
    copy.edit((document) => document.text('body').insert(4, ' and peas'));
    expect(deliver()).toEqual(['taken']);
    expect(app.document.text('body').toJSON()).toBe('Beds and peas');
    // Sent by the participant as the person's own, under the join's ID.
    expect(app.own).toHaveLength(1);
    expect(Y.parseUpdateMeta(app.own[0]!).from.get(JOIN_CLIENT)).toBe(0);
    expect(app.document.doc.clientID).toBe(JOIN_CLIENT);
  });

  it('never says the copy’s own edit back to it', () => {
    const { copy, toCopy, deliver } = pair();
    copy.edit((document) => document.text('body').insert(0, '# '));
    deliver();
    expect(toCopy).toHaveLength(0);
  });

  it('gives the copy someone else’s change, with who made it heard first', () => {
    const { app, copy, toCopy, deliver } = pair('Beds');
    const heard: (IdentityId | null)[] = [];
    copy.onBeforeRemote((sender) => {
      // Heard before it goes in, as an editor puts an edit it holds in first.
      heard.push(sender);
      expect(copy.document.text('body').toJSON()).toBe('Beds');
    });
    const update = (() => {
      const updates: Uint8Array[] = [];
      app.other.doc.on('update', (u: Uint8Array) => updates.push(u));
      app.other.edit(() => app.other.text('body').insert(4, '!'));
      return updates[0]!;
    })();
    app.remote(update, SAM);
    expect(toCopy).toEqual([expect.objectContaining({ type: 'liveUpdate', sender: SAM })]);
    deliver();
    expect(heard).toEqual([SAM]);
    expect(copy.document.text('body').toJSON()).toBe('Beds!');
  });

  it('keeps the copy’s client ID when the participant puts back items of the person’s own', () => {
    const { app, copy, deliver } = pair('Beds');
    // As `#putBackSince` writes, under the join's ID.
    app.document.edit(() => app.document.text('body').insert(0, 'x'), PUT_BACK_ORIGIN);
    deliver();
    expect(copy.document.text('body').toJSON()).toBe('xBeds');
    expect(copy.document.doc.clientID).toBe(JOIN_CLIENT);
    // Typing after it goes on where the person's items stand.
    copy.edit((document) => document.text('body').insert(5, '!'));
    expect(deliver()).toEqual(['taken']);
    expect(app.document.text('body').toJSON()).toBe('xBeds!');
  });

  it('gives the copy the participant’s own change, as taking in a gone join’s link choices, and goes on', () => {
    const { app, copy, deliver } = pair('Beds');
    // As `#takeGoneChoices` makes one, through the participant's own edit.
    app.fake.edit((document) => document.map('links').set('plan', '"page-1"'));
    deliver();
    expect(copy.document.map('links').get('plan')).toBe('"page-1"');
    expect(copy.document.doc.clientID).toBe(JOIN_CLIENT);
    copy.edit((document) => document.text('body').insert(0, '# '));
    expect(deliver()).toEqual(['taken']);
    expect(app.document.text('body').toJSON()).toBe('# Beds');
  });

  it('writes bytes as base64url, as the client library does, without libsodium', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 31, 32, 33, 300]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) & 255);
      expect(encodeBytes(bytes)).toBe(toBase64(bytes));
      expect([...decodeBytes(toBase64(bytes))]).toEqual([...bytes]);
      expect([...decodeBytes(encodeBytes(bytes))]).toEqual([...fromBase64(encodeBytes(bytes))]);
    }
    expect(() => decodeBytes('a+b/')).toThrow();
    expect(() => decodeBytes('abcde')).toThrow();
  });

  it('takes no edit made while the participant made items of the person’s own: a clash', () => {
    const { app, copy, toApp, host } = pair('Beds');
    copy.edit((document) => document.text('body').insert(4, ' typed'));
    // Before the copy's edit reaches it, the participant puts something back.
    app.document.edit(() => app.document.text('body').insert(0, 'x'), PUT_BACK_ORIGIN);
    const before = app.document.text('body').toJSON();
    expect(host.take(toApp[0]!)).toBe('clash');
    expect(app.document.text('body').toJSON()).toBe(before);
  });

  it('makes a change the app asks for in the copy, which comes back as the person’s own', () => {
    const { app, host, deliver } = pair('Beds');
    host.change({ entries: [{ root: 'attachments', key: 'file-1', value: '{"id":"file-1"}' }] });
    expect(deliver()).toEqual(['taken']);
    expect(app.document.map('attachments').get('file-1')).toBe('{"id":"file-1"}');
    expect(app.own).toHaveLength(1);
  });

  it('takes nothing once the participant is out of the session', () => {
    const { app, copy, deliver } = pair('Beds');
    app.stop();
    copy.edit((document) => document.text('body').insert(0, 'Late '));
    expect(deliver()).toEqual(['not-live']);
    expect(app.document.text('body').toJSON()).toBe('Beds');
  });

  it('says a change it handed the copy is the document’s only once the copy’s edit making it is in', () => {
    const { app, host, copy, toCopy, toApp } = pair('Beds');
    const taken: string[] = [];
    host.change({ entries: [{ root: 'links', key: 'Plan', value: '"plan-1"' }] }, () =>
      taken.push('plan'),
    );
    expect(host.handed()).toHaveLength(1);
    for (const message of toCopy.splice(0)) copy.take(message);
    expect(taken).toEqual([]);
    expect(toApp).toEqual([expect.objectContaining({ type: 'liveEdit', applied: [1] })]);
    expect(host.take(toApp.shift()!)).toBe('taken');
    expect(taken).toEqual(['plan']);
    expect(app.document.map('links').get('Plan')).toBe('"plan-1"');
    expect(host.handed()).toEqual([]);
  });

  it('says a handed change that changed nothing in the copy is made all the same', () => {
    const { host, copy, toCopy, toApp } = pair('Beds');
    const taken: number[] = [];
    // The body as it is: nothing to change.
    host.change({ texts: { body: 'Beds' } }, () => taken.push(1));
    for (const message of toCopy.splice(0)) copy.take(message);
    expect(toApp).toEqual([{ type: 'liveEdit', update: '', applied: [1] }]);
    expect(host.take(toApp.shift()!)).toBe('taken');
    expect(taken).toEqual([1]);
  });

  it('never says a handed change made once the participant is out of the session', () => {
    const { app, host, copy, toCopy, toApp } = pair('Beds');
    const taken: number[] = [];
    host.change({ entries: [{ root: 'links', key: 'Plan', value: '"plan-1"' }] }, () =>
      taken.push(1),
    );
    for (const message of toCopy.splice(0)) copy.take(message);
    app.stop();
    expect(host.take(toApp.shift()!)).toBe('not-live');
    expect(taken).toEqual([]);
    expect(host.handed()).toHaveLength(1);
  });

  it('can’t tell the copy’s text once an edit that came after the session clashed', () => {
    const { app, host, copy, toApp } = pair('Beds');
    copy.edit((document) => document.text('body').insert(4, '!'));
    // The participant made an item of the person's own meanwhile, then stopped.
    app.document.edit(() => app.document.text('body').insert(0, 'x'), PUT_BACK_ORIGIN);
    app.stop();
    expect(host.take(toApp.shift()!)).toBe('not-live');
    expect(host.untakenClash).toBe(true);
    expect(host.copyPayload()).toBeNull();
  });

  it('tells the copy’s text with its edits that came once the participant was out of the session', () => {
    const { app, host, copy, toApp } = pair('Beds');
    copy.edit((document) => document.text('body').insert(4, ' and peas'));
    app.stop();
    host.close();
    expect(host.take(toApp.shift()!)).toBe('not-live');
    expect(app.document.text('body').toJSON()).toBe('Beds');
    expect(host.copyPayload()?.markdown).toBe('Beds and peas');
  });

  it('says nothing and takes nothing once closed', () => {
    const { app, host, copy, toCopy } = pair('Beds');
    host.close();
    app.document.edit(() => app.document.text('body').insert(0, 'x'), PUT_BACK_ORIGIN);
    expect(toCopy).toHaveLength(0);
    copy.close();
    copy.edit((document) => document.text('body').insert(0, 'y'));
    expect(copy.document.text('body').toJSON()).toBe('Beds');
  });
});
