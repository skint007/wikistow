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
  type SaveStatus,
} from '@wikistow/client';
import type { LiveParticipant, ParticipantState, PutBack } from '@wikistow/client/live';
import { describe, expect, it } from 'vite-plus/test';
import { EditSession, type EditBase, type SaveDraft } from '../src/editing.ts';
import { goOnFromSession } from '../src/going-on.ts';

// Going on outside a live session on the phone: the client library's
// rules (`goOnOutside`), which the web's draft view goes by too, applied to
// the phone's saving. The participant is a stand-in saying what `settle`
// and the rest would.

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
const id = (revisionId: string) => revisionId as EditBase['revisionId'];
const page = (markdown: string, title = 'Beds') => newPayload({ title, markdown });
const at = (revisionId: string, payload: PagePayload): EditBase => ({
  revisionId: id(revisionId),
  region: REGION,
  payload,
});

type Settled = Awaited<ReturnType<LiveParticipant['settle']>>;

/** A participant whose session is over, saying what it would. */
function participant({
  document,
  settled,
  head = null,
  putBack = {},
  status = {},
}: {
  document: PagePayload;
  settled: Partial<Settled>;
  head?: { revisionId: EditBase['revisionId']; payload: PagePayload } | null;
  putBack?: Partial<PutBack>;
  status?: { checked?: string; head?: string | null };
}): LiveParticipant {
  return {
    currentPayload: () => document,
    settle: async () => ({
      base: null,
      payload: document,
      saved: false,
      mine: true,
      provisional: false,
      atHead: false,
      ...settled,
    }),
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
      ...putBack,
    }),
    sessionDrafts: () => [],
    headDraft: async () => head,
    status: () => ({ checked: status.checked ?? 'checked', head: status.head ?? null }),
  } as unknown as LiveParticipant;
}

function phone(
  before: EditBase,
  read: () => Promise<string | null>,
  picks: [string, string][] = [],
) {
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
  const statuses: SaveStatus[] = [];
  const editing = new EditSession(
    library,
    before,
    save,
    async () => before,
    (status) => statuses.push(status),
    { quietMs: 0, atMostMs: 0 },
  );
  const shown: string[] = [];
  const going = {
    library: { goOnOutside, heldExtensions, extensionsOver, revisePayload },
    editing,
    before,
    read,
    replace: (markdown: string) => shown.push(markdown),
    picks: () => picks,
  };
  return { editing, sent, statuses, shown, going };
}

const left: ParticipantState = { kind: 'left' };

/**
 * Go on as the editor's screen does: from one snapshot taken as the session
 * was over, the document then and the editor's text read once (`read`).
 */
async function goOn(
  live: LiveParticipant,
  state: ParticipantState,
  going: ReturnType<typeof phone>['going'],
) {
  let document: PagePayload | null;
  try {
    document = live.currentPayload();
  } catch {
    document = null;
  }
  const text = await going.read();
  return goOnFromSession(live, state, { document, text }, going);
}

describe('going on outside a live session on the phone', () => {
  it('holds a document that may hold text nobody typed for Merge…, never saving it over the draft', async () => {
    const before = at('opened', page('Start'));
    const { editing, sent, going } = phone(before, async () => 'Start and mine');
    const live = participant({
      document: page('Start and mine'),
      settled: { provisional: true, mine: true, base: null },
      status: { head: 'theirs' },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent).toEqual([]);
    expect(editing.status).toBe('conflict');
    expect(editing.base).toBe('opened');
    expect(editing.mergeVersions().yours.markdown).toBe('Start and mine');
  });

  it('saves over a differing session draft what differs only in its title', async () => {
    const before = at('opened', page('Same text', 'Old'));
    const { editing, sent, going } = phone(before, async () => 'Same text');
    const live = participant({
      document: page('Same text', 'New'),
      settled: { base: { revisionId: id('session-2'), payload: page('Same text', 'Old') } },
    });
    await goOn(
      live,
      { kind: 'stopped', why: 'x', saveOver: id('session-2'), rejoin: false },
      going,
    );
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.basedOn).toBe('session-2');
    expect(sent[0]?.payload.title).toBe('New');
  });

  it('goes on with the document’s text when nothing can tell the editor’s, never an older one', async () => {
    const before = at('opened', page('Old'));
    const { editing, sent, going } = phone(before, async () => null);
    editing.edit('Old and stale');
    const live = participant({
      document: page('Newest'),
      settled: {
        atHead: true,
        saved: false,
        base: { revisionId: id('session-3'), payload: page('Saved') },
      },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent.at(-1)?.payload.markdown).toBe('Newest');
    expect(sent.at(-1)?.basedOn).toBe('session-3');
  });

  it('goes back to the head, saving nothing, when nothing of the person’s is in it', async () => {
    const before = at('opened', page('Start'));
    const { editing, sent, going, shown } = phone(before, async () => 'Start');
    const head = { revisionId: id('session-4'), payload: page('Theirs') };
    const live = participant({
      document: page('Start'),
      settled: { mine: false, atHead: true, saved: true, base: head },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent).toEqual([]);
    expect(editing.base).toBe('session-4');
    expect(shown).toEqual(['Theirs']);
  });

  it('puts the person’s typing back by block onto a head the document doesn’t hold', async () => {
    const before = at('opened', page('One\n\nTwo\n'));
    const { editing, sent, going, shown } = phone(before, async () => 'One mine\n\nTwo\n');
    const head = { revisionId: id('outsider'), payload: page('One\n\nTwo theirs\n') };
    const live = participant({
      document: page('One mine\n\nTwo\n'),
      settled: {
        atHead: false,
        base: { revisionId: id('checked'), payload: page('One\n\nTwo\n') },
      },
      head,
      putBack: { outside: page('One\n\nTwo\n') },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent.at(-1)?.basedOn).toBe('outsider');
    expect(sent.at(-1)?.payload.markdown).toBe('One mine\n\nTwo theirs\n');
    expect(shown).toEqual(['One mine\n\nTwo theirs\n']);
  });

  it('keeps the head’s link table when it puts typing back by block', async () => {
    const before = at('opened', page('One\n\nTwo [[Plan]]\n'));
    const { editing, sent, going } = phone(before, async () => 'One mine\n\nTwo [[Plan]]\n');
    const table = { 'wikistow.links': { format: 1, links: [{ key: 'Plan', pageId: 'plan-2' }] } };
    const headPayload = { ...page('One\n\nTwo [[Plan]] theirs\n'), extensions: table };
    const live = participant({
      document: page('One mine\n\nTwo [[Plan]]\n'),
      settled: { atHead: false, base: { revisionId: id('checked'), payload: page('x') } },
      head: { revisionId: id('outsider'), payload: headPayload },
      putBack: { outside: page('One\n\nTwo [[Plan]]\n') },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent.at(-1)?.payload.markdown).toBe('One mine\n\nTwo [[Plan]] theirs\n');
    expect(sent.at(-1)?.payload.extensions['wikistow.links']).toEqual(table['wikistow.links']);
  });

  it('saves over a differing session draft even what reads the same', async () => {
    const before = at('opened', page('Same'));
    const { editing, sent, going } = phone(before, async () => 'Same');
    const live = participant({
      document: page('Same'),
      settled: { saved: true, base: { revisionId: id('checked'), payload: page('Same') } },
    });
    await goOn(live, { kind: 'stopped', why: 'x', saveOver: id('outsider'), rejoin: false }, going);
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.basedOn).toBe('outsider');
  });

  it('goes back to the head with the person’s own pick still to save', async () => {
    const before = at('opened', page('Start [[Plan]]'));
    const { editing, sent, going } = phone(before, async () => 'Start [[Plan]]', [
      ['Plan', 'plan-2'],
    ]);
    const head = { revisionId: id('session-5'), payload: page('Start [[Plan]]') };
    const live = participant({
      document: page('Start [[Plan]]'),
      settled: { mine: false, atHead: true, saved: true, base: head },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.basedOn).toBe('session-5');
    expect(sent[0]?.payload.markdown).toBe('Start [[Plan]]');
    expect([...(sent[0]?.linkChoices ?? [])]).toEqual([['Plan', 'plan-2']]);
  });

  it('merges typing that overlaps the head from the base the session kept', async () => {
    const before = at('opened', page('One\n'));
    const { editing, going } = phone(before, async () => 'One mine\n');
    const live = participant({
      document: page('One mine\n'),
      settled: { atHead: false, base: { revisionId: id('checked'), payload: page('One\n') } },
      head: { revisionId: id('outsider'), payload: page('One theirs\n') },
      putBack: { outside: page('One\n') },
    });
    await goOn(live, left, going);
    expect(editing.mergeVersions().basePayload?.markdown).toBe('One\n');
  });

  it('keeps the session’s base for a Merge… a save going on from it may meet', async () => {
    const before = at('opened', page('One\n'));
    const { editing, going } = phone(before, async () => 'One mine\n\nSam’s\n');
    const live = participant({
      document: page('One mine\n\nSam’s\n'),
      settled: {
        atHead: true,
        saved: false,
        base: { revisionId: id('session-6'), payload: page('One\n') },
      },
      putBack: { outside: page('One\n\nSam’s\n') },
    });
    await goOn(live, left, going);
    expect(editing.mergeVersions().basePayload?.markdown).toBe('One\n\nSam’s\n');
  });

  it('lets go of the session’s base once its change landed from the queue', async () => {
    const before = at('opened', page('One\n'));
    const { editing, going } = phone(before, async () => 'One mine\n');
    const live = participant({
      document: page('One mine\n'),
      settled: {
        atHead: true,
        saved: false,
        base: { revisionId: id('session-7'), payload: page('One\n') },
      },
      putBack: { outside: page('One\n') },
    });
    await goOn(live, left, going);
    expect(editing.mergeVersions().basePayload).toBeDefined();
    editing.landed(id('queued-landed'));
    expect(editing.mergeVersions().basePayload).toBeUndefined();
  });

  it('holds typing that overlaps the head for Merge… from the draft it compared', async () => {
    const before = at('opened', page('One\n'));
    const { editing, sent, going } = phone(before, async () => 'One mine\n');
    const head = { revisionId: id('outsider'), payload: page('One theirs\n') };
    const live = participant({
      document: page('One mine\n'),
      settled: { atHead: false, base: { revisionId: id('checked'), payload: page('One\n') } },
      head,
      putBack: { outside: page('One\n') },
      status: { checked: 'checked' },
    });
    await goOn(live, left, going);
    await editing.flush();
    expect(sent).toEqual([]);
    expect(editing.status).toBe('conflict');
    expect(editing.base).toBe('checked');
    expect(editing.mergeVersions().yours.markdown).toBe('One mine\n');
  });
});
