import {
  Autosave,
  checkPayloadSize,
  extensionsOver,
  goOnOutside,
  heldExtensions,
  linkTableOf,
  newPayload,
  parsePayload,
  revisePayload,
  withoutLinkTable,
  type PagePayload,
} from '@wikistow/client';
import type { LiveParticipant } from '@wikistow/client/live';
import { describe, expect, it } from 'vite-plus/test';
import { EditSession, type EditBase, type SaveDraft } from '../src/editing.ts';
import { EditorHolds, goOnFrom, handedText, handOverOf } from '../src/hand-over.ts';
import type { LiveOver, PhoneLive } from '../src/live.ts';

// The hand-over out of a live session on the phone: one snapshot, the
// editor held while anything holds it, its text read once.

let made = 0;
const library = {
  Autosave,
  revisePayload,
  checkPayloadSize,
  withoutLinkTable,
  maxAttachments: 200,
  linkTableOf,
  parsePayload,
  newRevisionId: () => `new-${(made += 1)}` as EditBase['revisionId'],
};
const REGION = { kind: 'owner' } as const;
const page = (markdown: string) => newPayload({ title: 'Beds', markdown });
const before: EditBase = {
  revisionId: 'opened' as EditBase['revisionId'],
  region: REGION,
  payload: page('Start'),
};

/** A phone whose session is over: its participant says what `settle` would, its copy what it holds. */
function phoneOf({
  document,
  copy = null,
  settle,
}: {
  document: PagePayload;
  copy?: string | null;
  settle?: () => Promise<unknown>;
}) {
  const calls: string[] = [];
  const participant = {
    currentPayload: () => document,
    settle:
      settle ??
      (async () => ({
        base: null,
        payload: document,
        saved: false,
        mine: true,
        provisional: false,
        atHead: false,
      })),
    putBack: () => ({
      sessionId: 's',
      joinId: 'j',
      ours: document,
      outside: null,
      outsideSeq: 0,
      uncertain: false,
      seq: 0,
      unsealed: false,
      inSession: () => null,
    }),
    sessionDrafts: () => [],
    headDraft: async () => null,
    status: () => ({ checked: 'checked', head: null }),
    close: () => calls.push('close'),
  } as unknown as LiveParticipant;
  const phone = {
    participant,
    copyPayload: () => (copy === null ? null : { ...document, markdown: copy }),
    unsavedChoices: () => [],
  } as unknown as PhoneLive;
  return { phone, calls };
}

function editingOf() {
  const sent: Parameters<SaveDraft>[0][] = [];
  const save: SaveDraft = async (input) => {
    sent.push(input);
    return {
      revisionId: input.revisionId,
      repaired: false,
      region: REGION,
      payload: input.payload,
      inUse: input.payload,
      renamed: [],
      linksKept: false,
    };
  };
  const editing = new EditSession(
    library,
    before,
    save,
    async () => before,
    () => {},
    {
      quietMs: 0,
      atMostMs: 0,
    },
  );
  return { editing, sent };
}

const stopped: LiveOver = {
  kind: 'state',
  state: { kind: 'stopped', why: 'offline', saveOver: null, rejoin: false },
};

function ports(
  editing: EditSession,
  read: () => Promise<string | null>,
  said: string | null = null,
) {
  const shown: { markdown: string }[] = [];
  return {
    shown,
    ports: {
      editing: () => editing,
      read,
      said: () => said,
      going: {
        library: { goOnOutside, heldExtensions, extensionsOver, revisePayload },
        before,
        replace: (markdown: string) => shown.push({ markdown }),
        picks: () => [],
      },
    },
  };
}

describe('the editor held through a hand-over', () => {
  it('stays held while leaving or any hand-over holds it, let go once none does', () => {
    const said: boolean[] = [];
    const holds = new EditorHolds((on) => said.push(on));
    const leaving = Symbol('leaving');
    const handing = Symbol('hand-over');
    holds.by(leaving);
    holds.by(handing);
    holds.release(handing);
    // Leaving still holds it: an editor drawn afresh now is held too.
    expect(holds.held).toBe(true);
    expect(said).toEqual([true, true]);
    holds.release(leaving);
    expect(holds.held).toBe(false);
    expect(said).toEqual([true, true, false]);
    // Let go again by one that no longer holds it: nothing said.
    holds.release(leaving);
    expect(said).toEqual([true, true, false]);
  });
});

describe('the editor’s text at a hand-over', () => {
  it('is the text read, else the copy’s as the app can tell it, never older', () => {
    const { phone } = phoneOf({ document: page('Doc'), copy: 'Doc and untaken' });
    const over = handOverOf(phone, stopped);
    expect(handedText(over, 'said')).toBe('Doc and untaken');
    over.text = 'Read';
    expect(handedText(over, 'said')).toBe('Read');
  });

  it('is the text the editor said once its copy was closed, over the copy’s as the app tells it', () => {
    const { phone } = phoneOf({ document: page('Pat'), copy: 'Pat' });
    const over = handOverOf(phone, stopped);
    // A property's edit said as the read blurred it, the read never answered.
    over.saidAfter = 'Sam';
    expect(handedText(over, 'Pat')).toBe('Sam');
  });

  it('is the text the editor last said when the copy’s can’t be built here', () => {
    const { phone } = phoneOf({ document: page('Beds'), copy: null });
    (phone as { copyClashed: boolean }).copyClashed = true;
    expect(handedText(handOverOf(phone, stopped), 'Beds!')).toBe('Beds!');
  });

  it('is the text the editor last said after a clash, which the document lacks', () => {
    const { phone } = phoneOf({ document: page('Doc'), copy: 'Doc' });
    const over = handOverOf(phone, { kind: 'clash' });
    expect(over.state).toEqual({ kind: 'stopped', why: 'clash', saveOver: null, rejoin: false });
    expect(handedText(over, 'Doc and clashed')).toBe('Doc and clashed');
  });

  it('keeps the document as it was over, whatever the participant holds later', () => {
    let document = page('Then');
    const { phone } = phoneOf({ document: page('Then') });
    (phone.participant as { currentPayload: () => PagePayload }).currentPayload = () => document;
    const over = handOverOf(phone, stopped);
    document = page('Later');
    expect(over.document?.markdown).toBe('Then');
  });
});

describe('going on from a hand-over', () => {
  it('goes on with the text read once, and closes the participant', async () => {
    const { phone, calls } = phoneOf({ document: page('Start') });
    const { editing, sent } = editingOf();
    const reads: string[] = [];
    const { ports: given } = ports(editing, async () => {
      reads.push('read');
      return 'Start and typed';
    });
    const over = handOverOf(phone, stopped);
    await goOnFrom(over, given);
    await editing.flush();
    expect(reads).toEqual(['read']);
    expect(over.text).toBe('Start and typed');
    expect(sent.at(-1)?.payload.markdown).toBe('Start and typed');
    expect(calls).toEqual(['close']);
  });

  it('goes on with what the editor said as the read blurred a field, though the read never answered', async () => {
    const { phone } = phoneOf({ document: page('Pat'), copy: 'Pat' });
    const { editing, sent } = editingOf();
    const over = handOverOf(phone, stopped);
    const { ports: given } = ports(editing, async () => {
      // Said with its copy closed, while the read was under way.
      over.saidAfter = 'Sam';
      return null;
    });
    await goOnFrom(over, given);
    await editing.flush();
    expect(over.text).toBe('Sam');
    expect(sent.at(-1)?.payload.markdown).toBe('Sam');
  });

  it('goes on with the copy’s typing the session never took when the editor can’t say', async () => {
    const { phone } = phoneOf({ document: page('Start'), copy: 'Start and untaken' });
    const { editing, sent } = editingOf();
    const { ports: given } = ports(editing, async () => null, 'Start and stale');
    await goOnFrom(handOverOf(phone, stopped), given);
    await editing.flush();
    expect(sent.at(-1)?.payload.markdown).toBe('Start and untaken');
  });

  it('decides nothing for an editing session closed meanwhile, as by a recovery', async () => {
    const { phone, calls } = phoneOf({ document: page('Start') });
    const { editing, sent } = editingOf();
    const { ports: given, shown } = ports(editing, async () => {
      editing.close();
      return 'Start and typed';
    });
    await goOnFrom(handOverOf(phone, stopped), given);
    expect(sent).toEqual([]);
    expect(shown).toEqual([]);
    expect(calls).toEqual(['close']);
  });

  it('saves the text on the draft it joined from when the session can’t say where to go on', async () => {
    const { phone } = phoneOf({
      document: page('Start'),
      settle: async () => {
        throw new Error('gone');
      },
    });
    const { editing, sent } = editingOf();
    const { ports: given } = ports(editing, async () => 'Start and typed');
    await goOnFrom(handOverOf(phone, stopped), given);
    await editing.flush();
    expect(sent.at(-1)?.basedOn).toBe('opened');
    expect(sent.at(-1)?.payload.markdown).toBe('Start and typed');
  });
});
