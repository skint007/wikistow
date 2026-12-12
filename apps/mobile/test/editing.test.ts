import { Autosave, newPayload, revisePayload, type SaveStatus } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it } from 'vite-plus/test';
import { EditSession, type EditBase, type SaveDraft } from '../src/editing.ts';

let made = 0;
const library = {
  Autosave,
  revisePayload,
  newRevisionId: () => `new-${(made += 1)}` as EditBase['revisionId'],
};
const REGION = { kind: 'owner' } as const;
const base = (revisionId: string, markdown: string): EditBase => ({
  revisionId: revisionId as EditBase['revisionId'],
  region: REGION,
  payload: newPayload({ title: 'Beds', markdown }),
});

/** A save that answers as the server would, recording what it was sent. */
function server(answer: (call: number) => Error | null = () => null) {
  const sent: Parameters<SaveDraft>[0][] = [];
  const save: SaveDraft = async (input) => {
    sent.push(input);
    const refusal = answer(sent.length);
    if (refusal) throw refusal;
    const { revisionId, payload } = input;
    return {
      revisionId,
      repaired: false,
      region: REGION,
      payload,
      inUse: payload,
      renamed: [],
      linksKept: false,
    };
  };
  return { sent, save };
}

function session(save: SaveDraft) {
  const statuses: SaveStatus[] = [];
  const editing = new EditSession(library, base('draft-0', '# Beds'), save, (status) =>
    statuses.push(status),
  );
  return { editing, statuses };
}

describe('editing a page on the phone', () => {
  it('saves each edit on top of the last, keeping the rest of the page', async () => {
    const { sent, save } = server();
    const { editing } = session(save);
    editing.edit('# Beds\n\nPeas');
    await editing.flush();
    editing.edit('# Beds\n\nPeas and beans');
    await editing.flush();
    expect(sent.map((input) => input.basedOn)).toEqual(['draft-0', sent[0]!.revisionId]);
    expect(sent.map((input) => input.payload.markdown)).toEqual([
      '# Beds\n\nPeas',
      '# Beds\n\nPeas and beans',
    ]);
    expect(sent[1]!.payload.title).toBe('Beds');
    expect(editing.status).toBe('saved');
    expect(editing.base).toBe(sent[1]!.revisionId);
    expect(editing.unsaved()).toBeNull();
  });

  it('stops at a save someone else made first, keeping the text', async () => {
    const { sent, save } = server(() => new ApiError(409, 'stale-head', 'Saved elsewhere'));
    const { editing } = session(save);
    editing.edit('# Mine');
    await editing.flush();
    expect(editing.status).toBe('conflict');
    expect(editing.unsaved()).toBe('# Mine');
    // Nothing is tried again over the other save.
    await editing.retry();
    editing.edit('# Mine, more');
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(editing.unsaved()).toBe('# Mine, more');
  });

  it('takes a save whose answer was lost as saved, once it is sent again', async () => {
    // The first save landed, but its answer never came; sent again, it is a duplicate.
    const { sent, save } = server((call) =>
      call === 1
        ? new ApiError(0, 'network', 'No answer')
        : call === 2
          ? new ApiError(409, 'duplicate', 'That version exists')
          : null,
    );
    const { editing } = session(save);
    editing.edit('# Landed');
    await editing.flush();
    expect(editing.status).toBe('error');
    expect(editing.unsaved()).toBe('# Landed');
    await editing.retry();
    expect(editing.status).toBe('saved');
    expect(sent[1]!.revisionId).toBe(sent[0]!.revisionId);
    expect(editing.base).toBe(sent[0]!.revisionId);
    // The next edit builds on it, not on the base before.
    editing.edit('# Landed, and more');
    await editing.flush();
    expect(sent[2]!.basedOn).toBe(sent[0]!.revisionId);
  });

  it('sends nothing once closed', async () => {
    const { sent, save } = server();
    const { editing } = session(save);
    editing.edit('# Gone');
    editing.close();
    await editing.flush();
    expect(sent).toHaveLength(0);
  });

  it('tries again after a failure, on the same base', async () => {
    const { sent, save } = server((call) =>
      call === 1 ? new ApiError(0, 'network', 'No answer') : null,
    );
    const { editing, statuses } = session(save);
    editing.edit('# Offline');
    await editing.flush();
    expect(editing.status).toBe('error');
    await editing.retry();
    expect(editing.status).toBe('saved');
    expect(sent.map((input) => [input.basedOn, input.payload.markdown])).toEqual([
      ['draft-0', '# Offline'],
      ['draft-0', '# Offline'],
    ]);
    expect(statuses).toContain('error');
  });
});
