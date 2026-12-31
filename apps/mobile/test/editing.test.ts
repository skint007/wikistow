import {
  Autosave,
  checkPayloadSize,
  coverOf,
  reviseCover,
  linkTableOf,
  newPayload,
  pageMerge,
  parsePayload,
  PageTooLarge,
  revisePayload,
  withoutLinkTable,
  type SaveStatus,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { pageRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { EditSession, type EditBase, type SaveDraft } from '../src/editing.ts';

let made = 0;
const library = {
  Autosave,
  revisePayload,
  checkPayloadSize,
  withoutLinkTable,
  maxAttachments: 2,
  linkTableOf,
  linksChosen: pageMerge.linksChosen,
  parsePayload,
  coverOf,
  reviseCover,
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
    const { revisionId, linkChoices } = input;
    // The links picked go in its table, as `writeLinks` puts those the text uses.
    const payload = linkChoices
      ? {
          ...input.payload,
          extensions: {
            ...input.payload.extensions,
            'wikistow.links': {
              format: 1,
              links: [...linkChoices].map(([key, pageId]) => ({ key, pageId })),
            },
          },
        }
      : input.payload;
    landed.set(revisionId, { revisionId, region: REGION, payload });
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

/** What the server keeps of each version saved, read back by ID. */
const landed = new Map<string, EditBase>();
const reopen = async (revisionId: EditBase['revisionId']) => {
  const found = landed.get(revisionId);
  if (!found) throw new ApiError(404, 'not-found', 'No such version');
  return found;
};

function session(save: SaveDraft, from: EditBase = base('draft-0', '# Beds')) {
  const statuses: SaveStatus[] = [];
  const editing = new EditSession(library, from, save, reopen, (status) => statuses.push(status));
  return { editing, statuses };
}

describe('editing a page on the phone', () => {
  it('still holds the text as it says the session ended, to be kept at once (#1707)', async () => {
    const { save, sent } = server(() => new ApiError(401, 'unauthenticated', 'Sign in'));
    let held: string | null = null;
    const editing = new EditSession(
      library,
      base('draft-0', '# Beds'),
      save,
      reopen,
      (_status, error) => {
        if (!(error instanceof ApiError)) return;
        // As the server's sign-out does (`rescueEdits`), before the save's end is heard.
        held = editing.unsaved();
        editing.close();
      },
    );
    editing.edit('# Beds and carrots');
    await editing.flush();
    expect(held).toBe('# Beds and carrots');
    expect(sent).toHaveLength(1);
  });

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

  it('saves a plugin’s change on top of what was typed, its data alone too', async () => {
    const { sent, save } = server();
    const { editing } = session(save);
    editing.edit('# Beds\n\nPeas');
    editing.setTitle('Garden');
    await editing.flush();
    await editing.revise({ extensions: { 'plugin.counter': { n: 1 } } });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.basedOn).toBe(sent[0]!.revisionId);
    expect(sent[1]!.payload).toMatchObject({
      title: 'Garden',
      markdown: '# Beds\n\nPeas',
      extensions: { 'plugin.counter': { n: 1 } },
    });
    await editing.revise({ markdown: '# Beds\n\nPeas and beans' });
    expect(sent[2]!.payload.extensions['plugin.counter']).toEqual({ n: 1 });
    expect(editing.savedVersion()?.revisionId).toBe(sent[2]!.revisionId);
    // Too large to save: refused, nothing changed or sent.
    expect(() =>
      editing.revise({ markdown: 'x'.repeat(pageRoutes.MAX_MARKDOWN_BYTES + 1) }),
    ).toThrow(PageTooLarge);
    expect(sent).toHaveLength(3);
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
    // It landed, with the link table the server worked out.
    const kept = newPayload({ title: 'Beds', markdown: '# Landed' });
    kept.extensions = { 'wikistow.links': { table: 'as the server wrote it' } };
    landed.set(sent[0]!.revisionId, {
      revisionId: sent[0]!.revisionId,
      region: REGION,
      payload: kept,
    });
    await editing.retry();
    expect(editing.status).toBe('saved');
    expect(sent[1]!.revisionId).toBe(sent[0]!.revisionId);
    expect(editing.base).toBe(sent[0]!.revisionId);
    // The next edit builds on it, not on the base before.
    editing.edit('# Landed, and more');
    await editing.flush();
    expect(sent[2]!.basedOn).toBe(sent[0]!.revisionId);
    expect(sent[2]!.payload.extensions).toEqual(kept.extensions);
  });

  it('sends again under its own ID a save answered unreadably', async () => {
    const { sent, save } = server((call) =>
      call === 1 ? new ApiError(200, 'unreadable-response', 'Garbled') : null,
    );
    const { editing } = session(save);
    editing.edit('# Garbled');
    await editing.flush();
    await editing.retry();
    expect(sent.map((input) => input.revisionId)).toEqual([
      sent[0]!.revisionId,
      sent[0]!.revisionId,
    ]);
    // Said to have gone before, so the queue keeps its ID if it goes there (#1049).
    expect(sent.map((input) => input.sent ?? false)).toEqual([false, true]);
    expect(editing.status).toBe('saved');
  });

  it('never sends again a draft too large to save', async () => {
    const { sent, save } = server((call) =>
      call === 1 ? new PageTooLarge('markdown', 2, 1) : null,
    );
    const { editing } = session(save);
    editing.edit('# Far too long');
    await editing.flush();
    expect(editing.status).toBe('too-large');
    editing.edit('# Fits');
    await editing.flush();
    expect(sent.map((input) => input.payload.markdown)).toEqual(['# Far too long', '# Fits']);
    expect(editing.status).toBe('saved');
  });

  it('lists a file added in the next save, even with the text unchanged', async () => {
    const { sent, save } = server();
    const { editing } = session(save);
    const file = { id: 'file-1', name: 'dot.png', mediaType: 'image/png' } as never;
    editing.attach(file);
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.markdown).toBe('# Beds');
    expect(sent[0]!.payload.attachments).toEqual([file]);
    // The next save builds on it: listed once, not again.
    editing.edit('# Beds\n\n![dot](attachment:file-1)');
    await editing.flush();
    expect(sent[1]!.payload.attachments).toEqual([file]);
  });

  it('takes no more files than a version may list', async () => {
    const { save } = server();
    const { editing } = session(save);
    const file = (id: string) => ({ id, name: `${id}.png`, mediaType: 'image/png' }) as never;
    expect(editing.canAttach(file('a'))).toBe(true);
    editing.attach(file('a'));
    expect(editing.canAttach()).toBe(true);
    editing.attach(file('b'));
    // Two is this test's most.
    expect(editing.canAttach()).toBe(false);
    expect(editing.canAttach(file('c'))).toBe(false);
  });

  it('takes no file whose link would make the text too large', () => {
    const { save } = server();
    const { editing } = session(save);
    // Room for a few bytes more, not the link.
    editing.edit('x'.repeat(pageRoutes.MAX_MARKDOWN_BYTES - 5));
    const file = { id: 'a', name: 'a.png', mediaType: 'image/png' } as never;
    expect(editing.canAttach()).toBe(true);
    expect(editing.canAttach(file)).toBe(false);
    editing.close();
  });

  it('keeps room for the links of files added before, not yet in the text', () => {
    const { save } = server();
    const { editing } = session(save);
    // Room for one link (25 bytes at the most), not two.
    editing.edit('x'.repeat(pageRoutes.MAX_MARKDOWN_BYTES - 30));
    const file = (id: string) => ({ id, name: `${id}.png`, mediaType: 'image/png' }) as never;
    expect(editing.canAttach(file('a'))).toBe(true);
    editing.attach(file('a'));
    expect(editing.canAttach(file('b'))).toBe(false);
    editing.close();
  });

  it('keeps no room for a link the text had and lost', () => {
    const { save } = server();
    const { editing } = session(save);
    const text = 'x'.repeat(pageRoutes.MAX_MARKDOWN_BYTES - 30);
    const file = (id: string) => ({ id, name: `${id}.png`, mediaType: 'image/png' }) as never;
    editing.attach(file('a'));
    editing.edit(`${text}(attachment:a)`);
    // The link taken out again: its room is free for the next file.
    editing.edit(text);
    expect(editing.canAttach(file('b'))).toBe(true);
    editing.close();
  });

  it('sends a link picked with the next save, the text unchanged, until a saved table holds it', async () => {
    const { sent, save } = server();
    const { editing } = session(save);
    const peas = 'page-peas' as never;
    editing.chooseLink('peas', peas);
    expect(editing.links(new Set([peas])).get('peas')).toBe(peas);
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.linkChoices?.get('peas')).toBe(peas);
    // The saved table holds it: the next save doesn't send it, and nothing more is saved for it.
    editing.edit('# Beds\n\n[[Peas]]');
    await editing.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.linkChoices).toBeUndefined();
    expect(editing.links(new Set([peas])).get('peas')).toBe(peas);
    editing.edit('# Beds\n\n[[Peas]]');
    await editing.flush();
    expect(sent).toHaveLength(2);
  });

  it('sends a pick again on retry after a save refused it, the text unchanged', async () => {
    const { sent, save } = server((call) =>
      call === 1 ? new ApiError(429, 'rate-limited', 'Slow down') : null,
    );
    const { editing } = session(save);
    const peas = 'page-peas' as never;
    editing.chooseLink('peas', peas);
    await editing.flush();
    expect(editing.done).toBe(false);
    await editing.retry();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.linkChoices?.get('peas')).toBe(peas);
    expect(editing.done).toBe(true);
  });

  it('counts a pick unsaved while a save carried the links as they were', async () => {
    const sent: Parameters<SaveDraft>[0][] = [];
    const save: SaveDraft = async (input) => {
      sent.push(input);
      const { revisionId, payload } = input;
      // The tree couldn't be loaded: the table carried, the pick not in it.
      return {
        revisionId,
        repaired: false,
        region: REGION,
        payload,
        inUse: payload,
        renamed: [],
        linksKept: sent.length === 1,
      };
    };
    const { editing } = session(save);
    editing.chooseLink('peas', 'page-peas' as never);
    await editing.flush();
    expect(sent).toHaveLength(1);
    expect(editing.done).toBe(false);
    await editing.retry();
    expect(sent).toHaveLength(2);
    expect(editing.done).toBe(true);
  });

  it('saves a pick once when the save that took it lost its answer', async () => {
    const { sent, save: landing } = server();
    let calls = 0;
    const save: SaveDraft = async (input) => {
      calls += 1;
      // Landed, then the answer was lost; sent again, it was made already.
      if (calls === 1) {
        await landing(input);
        throw new ApiError(0, 'network', 'No answer');
      }
      if (calls === 2) throw new ApiError(409, 'duplicate', 'Made already');
      return landing(input);
    };
    const { editing } = session(save);
    editing.chooseLink('peas', 'page-peas' as never);
    await editing.flush();
    await editing.retry();
    expect(calls).toBe(2);
    expect(sent).toHaveLength(1);
    expect(editing.done).toBe(true);
  });

  it('sends a pick again when the save found made carried the old entry', async () => {
    const { sent, save: landing } = server();
    let calls = 0;
    const save: SaveDraft = async (input) => {
      calls += 1;
      // Landed with the table carried as it was, the pick not in it; its answer lost.
      if (calls === 1) {
        landed.set(input.revisionId, {
          revisionId: input.revisionId,
          region: REGION,
          payload: input.payload,
        });
        throw new ApiError(0, 'network', 'No answer');
      }
      if (calls === 2) throw new ApiError(409, 'duplicate', 'Made already');
      return landing(input);
    };
    const opened = base('draft-0', '# Beds\n\n[[Peas]]');
    opened.payload = {
      ...opened.payload,
      extensions: {
        'wikistow.links': { format: 1, links: [{ key: 'peas', pageId: 'page-old' }] },
      },
    };
    const editing = new EditSession(library, opened, save, reopen, () => {});
    editing.chooseLink('peas', 'page-new' as never);
    await editing.flush();
    await editing.retry();
    // Its table held the old page: the pick went again, and that save took it.
    expect(calls).toBe(3);
    expect(sent[0]?.linkChoices?.get('peas')).toBe('page-new');
    expect(editing.done).toBe(true);
  });

  it('says a save went into the queue, its picks with it, then builds on what landed', async () => {
    const sent: Parameters<SaveDraft>[0][] = [];
    let offline = true;
    const { save: landing } = server();
    // As the page writer: offline, into the queue, back on its base as typed.
    const save: SaveDraft = async (input) => {
      sent.push(input);
      if (!offline) return landing(input);
      return {
        revisionId: input.basedOn,
        repaired: false,
        region: REGION,
        payload: input.payload,
        inUse: input.payload,
        renamed: [],
        linksKept: true,
      };
    };
    const { editing } = session(save);
    editing.chooseLink('peas', 'page-peas' as never);
    editing.edit('# Beds\n\n[[Peas]]');
    await editing.flush();
    expect(editing.onDevice).toBe(true);
    // Its pick went with it: nothing more to save for it.
    expect(editing.done).toBe(true);
    // Sent from the queue, it landed as `landed-1`.
    editing.landed('landed-1' as never);
    expect(editing.onDevice).toBe(false);
    offline = false;
    editing.edit('# Beds\n\n[[Peas]] and beans');
    await editing.flush();
    expect(sent[1]?.basedOn).toBe('landed-1');
    // Its region opened afresh by the save.
    expect(sent[1]?.basedOnRegion).toBeUndefined();
  });

  it('never saves over what landed without its text, as a tick made as it opened (#1784)', async () => {
    // The server's head is what landed: a save on the draft before it is refused.
    const { sent, save } = server(() => new ApiError(409, 'stale-head', 'Changed'));
    const { editing } = session(save);
    editing.landed('landed-1' as never, { shown: false });
    editing.edit('# Beds and beans');
    await editing.flush();
    expect(sent[0]?.basedOn).toBe('draft-0');
    expect(editing.status).toBe('conflict');
    expect(editing.mergeVersions().base.revisionId).toBe('draft-0');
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

  describe('the title and the files listed (#1252)', () => {
    const dot = { id: 'file-1', name: 'dot.png', mediaType: 'image/png', size: 3 } as never;

    it('saves a title typed with the text as it is, and nothing once it is saved', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      editing.setTitle('Raised beds');
      expect(editing.title).toBe('Raised beds');
      await editing.flush();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.payload).toMatchObject({ title: 'Raised beds', markdown: '# Beds' });
      // Typed back to what is saved: nothing more goes.
      editing.setTitle('Raised beds');
      await editing.flush();
      expect(sent).toHaveLength(1);
      expect(editing.done).toBe(true);
      // The next edit keeps it.
      editing.edit('# Beds\n\nPeas');
      await editing.flush();
      expect(sent[1]!.payload.title).toBe('Raised beds');
    });

    it('saves nothing for a title typed back to the draft’s before it went', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      editing.setTitle('Bed');
      editing.setTitle('Beds');
      await editing.flush();
      expect(sent).toHaveLength(0);
      expect(editing.done).toBe(true);
    });

    it('takes a removed file out of the next save, its link left in the text', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      editing.attach(dot);
      editing.edit('# Beds\n\n![dot](attachment:file-1)');
      await editing.flush();
      expect(sent[0]!.payload.attachments.map((ref) => ref.id)).toEqual(['file-1']);
      editing.removeAttachment('file-1');
      expect(editing.files).toEqual([]);
      await editing.flush();
      expect(sent[1]!.payload.attachments).toEqual([]);
      expect(sent[1]!.payload.markdown).toBe('# Beds\n\n![dot](attachment:file-1)');
      // Not listed again by a later save.
      editing.edit('# Beds\n\n![dot](attachment:file-1)\n\nPeas');
      await editing.flush();
      expect(sent[2]!.payload.attachments).toEqual([]);
    });

    it('removes a file added and not yet saved, saving nothing for it', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      editing.attach(dot);
      editing.removeAttachment('file-1');
      await editing.flush();
      expect(sent).toHaveLength(0);
      // Its place counts again for another.
      expect(editing.canAttach()).toBe(true);
    });

    it('ignores a file the draft doesn’t list', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      editing.removeAttachment('file-9');
      await editing.flush();
      expect(sent).toHaveLength(0);
      expect(editing.status).toBe('saved');
    });

    it('gives a merge the title typed and the files as listed', async () => {
      const { save } = server(() => new ApiError(409, 'stale-head', 'Saved elsewhere'));
      const { editing } = session(save);
      editing.attach(dot);
      editing.setTitle('Mine');
      await editing.flush();
      expect(editing.status).toBe('conflict');
      expect(editing.mergeVersions().yours).toMatchObject({ title: 'Mine' });
      editing.removeAttachment('file-1');
      expect(editing.mergeVersions().yours.attachments).toEqual([]);
    });

    it('takes the merge’s title and files once a merge is saved', async () => {
      const { sent, save } = server((call) =>
        call === 1 ? new ApiError(409, 'stale-head', 'Saved elsewhere') : null,
      );
      const { editing } = session(save);
      editing.setTitle('Mine');
      await editing.flush();
      const over = base('draft-t', '# Theirs');
      await editing.saveMerged(
        over,
        { ...over.payload, title: 'Both', attachments: [dot] },
        new Set(),
      );
      expect(editing.title).toBe('Both');
      expect(sent[1]!.payload).toMatchObject({ title: 'Both' });
      expect(sent[1]!.payload.attachments.map((ref) => ref.id)).toEqual(['file-1']);
    });

    it('saves a cover chosen here with the text as it is, and nothing once it is saved (#1244)', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      editing.setCover({ emoji: '🌱', banner: { kind: 'preset', name: 'ocean' } });
      expect(editing.cover).toMatchObject({
        emoji: '🌱',
        banner: { kind: 'preset', name: 'ocean' },
      });
      await editing.flush();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.payload.markdown).toBe('# Beds');
      expect(coverOf(sent[0]!.payload)).toMatchObject({ emoji: '🌱', banner: { name: 'ocean' } });
      // Chosen again as it is saved: nothing more goes.
      editing.setCover({ emoji: '🌱' });
      await editing.flush();
      expect(sent).toHaveLength(1);
      // The next edit keeps it.
      editing.edit('# Beds\n\nPeas');
      await editing.flush();
      expect(coverOf(sent[1]!.payload).emoji).toBe('🌱');
    });

    it('lists an image chosen for the cover, and keeps the one it no longer shows', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      const first = { ...(dot as object), id: 'band-1' } as never;
      const second = { ...(dot as object), id: 'band-2' } as never;
      const face = { ...(dot as object), id: 'face-1' } as never;
      editing.setCover(
        { banner: { kind: 'image', attachmentId: 'band-1' as never, focal: 50 } },
        first,
      );
      editing.setCover({ icon: { attachmentId: 'face-1' as never } }, face);
      await editing.flush();
      expect(sent[0]!.payload.attachments.map((ref) => ref.id)).toEqual(['band-1', 'face-1']);
      // A new one in its place, and the icon taken out: both old ones stay
      // listed, as the text may show them in ways only the editor knows.
      editing.setCover(
        { banner: { kind: 'image', attachmentId: 'band-2' as never, focal: 50 } },
        second,
      );
      editing.setCover({ icon: null });
      await editing.flush();
      expect(sent.at(-1)!.payload.attachments.map((ref) => ref.id)).toEqual([
        'band-1',
        'face-1',
        'band-2',
      ]);
      expect(coverOf(sent.at(-1)!.payload)).toMatchObject({
        banner: { attachmentId: 'band-2' },
        icon: null,
      });
    });

    it('refuses a cover that isn’t valid, changing nothing', async () => {
      const { sent, save } = server();
      const { editing } = session(save);
      expect(() => editing.setCover({ emoji: 'not one emoji' })).toThrow();
      await editing.flush();
      expect(sent).toHaveLength(0);
      expect(editing.cover.emoji).toBeNull();
    });
  });

  describe('Merge… after a conflict', () => {
    // Someone else's draft, with a banner the base didn't have.
    const theirs = (): EditBase => {
      const draft = base('draft-t', '# Beds\n\nTheirs');
      return {
        ...draft,
        payload: {
          ...draft.payload,
          extensions: { ...draft.payload.extensions, 'test.banner': { colour: 'green' } },
        },
      };
    };

    it('reads the base and the person’s own text, files added included', async () => {
      const { save } = server(() => new ApiError(409, 'stale-head', 'Saved elsewhere'));
      const { editing } = session(save);
      const file = { id: 'file-1', name: 'peas.png', mediaType: 'image/png', size: 3 };
      editing.attach(file as never);
      editing.edit('# Mine');
      await editing.flush();
      expect(editing.status).toBe('conflict');
      const { base: from, yours } = editing.mergeVersions();
      expect(from.revisionId).toBe('draft-0');
      expect(yours.markdown).toBe('# Mine');
      expect(yours.attachments.map((ref) => ref.id)).toEqual(['file-1']);
    });

    it('saves the merge whole on top of theirs, then builds on it', async () => {
      const { sent, save } = server((call) =>
        call === 1 ? new ApiError(409, 'stale-head', 'Saved elsewhere') : null,
      );
      const { editing } = session(save);
      editing.edit('# Mine');
      await editing.flush();
      expect(editing.status).toBe('conflict');
      const over = theirs();
      const merged = {
        ...over.payload,
        title: 'Beds merged',
        markdown: '# Beds\n\nMine and theirs',
      };
      await editing.saveMerged(over, merged, new Set());
      expect(editing.status).toBe('saved');
      expect(sent).toHaveLength(2);
      expect(sent[1]!.basedOn).toBe('draft-t');
      expect(sent[1]!.payload).toEqual(merged);
      // Typing goes on from the merge as saved: its title and banner kept.
      editing.edit('# Beds\n\nMine and theirs, and more');
      await editing.flush();
      expect(sent).toHaveLength(3);
      expect(sent[2]!.basedOn).toBe(sent[1]!.revisionId);
      expect(sent[2]!.payload.title).toBe('Beds merged');
      expect(sent[2]!.payload.extensions['test.banner']).toEqual({ colour: 'green' });
    });

    it('saves a merge whose text is theirs as it stands', async () => {
      const { sent, save } = server((call) =>
        call === 1 ? new ApiError(409, 'stale-head', 'Saved elsewhere') : null,
      );
      const { editing } = session(save);
      editing.edit('# Mine');
      await editing.flush();
      const over = theirs();
      // The person kept theirs everywhere but the title.
      await editing.saveMerged(over, { ...over.payload, title: 'Beds again' }, new Set());
      expect(sent).toHaveLength(2);
      expect(sent[1]!.payload.title).toBe('Beds again');
      expect(editing.done).toBe(true);
    });

    it('builds on a merged save that landed with its answer lost, never on the merge again', async () => {
      // Theirs first, then the merge answered unreadably though it landed,
      // its pick worked out, then a duplicate when sent again.
      let calls = 0;
      const sent: Parameters<SaveDraft>[0][] = [];
      const save: SaveDraft = async (input) => {
        sent.push(input);
        calls += 1;
        if (calls === 1) throw new ApiError(409, 'stale-head', 'Saved elsewhere');
        if (calls === 2) {
          landed.set(input.revisionId, {
            revisionId: input.revisionId,
            region: REGION,
            payload: { ...input.payload, title: 'As the server keeps it' },
          });
          throw new ApiError(200, 'unreadable-response', 'Garbled');
        }
        if (calls === 3) throw new ApiError(409, 'duplicate', 'Landed before');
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
      const { editing } = session(save);
      editing.edit('# Mine');
      await editing.flush();
      const over = theirs();
      await editing.saveMerged(over, { ...over.payload, markdown: '# Both' }, new Set());
      expect(editing.status).toBe('error');
      await editing.retry();
      expect(editing.status).toBe('saved');
      // Sent again under its ID, and nothing more: it is the draft now.
      expect(sent.map((input) => input.revisionId)).toEqual([
        sent[0]!.revisionId,
        sent[1]!.revisionId,
        sent[1]!.revisionId,
      ]);
      editing.edit('# Both, and more');
      await editing.flush();
      expect(sent).toHaveLength(4);
      expect(sent[3]!.basedOn).toBe(sent[1]!.revisionId);
      expect(sent[3]!.payload.title).toBe('As the server keeps it');
    });

    it('keeps theirs at a link they chose a page for, and a pick of its own elsewhere (#1296)', async () => {
      const page = (id: string) => id as never;
      const linked = (payload: EditBase['payload'], links: Record<string, string>) => ({
        ...payload,
        extensions: {
          ...payload.extensions,
          'wikistow.links': {
            format: 1,
            links: Object.entries(links).map(([key, pageId]) => ({ key, pageId })),
          },
        },
      });
      const { sent, save } = server((call) =>
        call === 1 ? new ApiError(409, 'stale-head', 'Saved elsewhere') : null,
      );
      const from = base('draft-0', '[[Plan]] and [[Peas]]');
      const { editing } = session(save, {
        ...from,
        payload: linked(from.payload, { peas: 'page-old' }),
      });
      editing.chooseLink('plan', page('page-mine'));
      editing.chooseLink('peas', page('page-mine'));
      await editing.flush();
      expect(editing.status).toBe('conflict');
      // They chose a page for Plan, and carried Peas' on as it was.
      const over = base('draft-t', '[[Plan]] and [[Peas]]');
      over.payload = linked(over.payload, { peas: 'page-old', plan: 'page-theirs' });
      const { base: read, yours } = editing.mergeVersions();
      const merged = pageMerge.resolve(
        pageMerge.mergePayloads(read.payload, yours, over.payload),
        {},
      );
      if (!merged.ok) throw new Error('Overlaps');
      await editing.saveMerged(
        over,
        merged.payload,
        library.linksChosen(read.payload, over.payload),
      );
      expect(editing.status).toBe('saved');
      expect(sent[1]!.linkChoices).toEqual(new Map([['peas', 'page-mine']]));
      expect(linkTableOf(sent[1]!.payload).get('plan')).toBe('page-theirs');
    });

    it('keeps a pick that landed from its queue where theirs only carried it on (#1852)', async () => {
      const table = (payload: EditBase['payload'], pageId: string) => ({
        ...payload,
        extensions: {
          ...payload.extensions,
          'wikistow.links': { format: 1, links: [{ key: 'peas', pageId }] },
        },
      });
      let state: 'offline' | 'overtaken' | 'online' = 'offline';
      const sent: Parameters<SaveDraft>[0][] = [];
      const save: SaveDraft = async (input) => {
        sent.push(input);
        if (state === 'overtaken') throw new ApiError(409, 'stale-head', 'Saved elsewhere');
        const at = state === 'offline' ? input.basedOn : input.revisionId;
        return {
          revisionId: at,
          repaired: false,
          region: REGION,
          payload: input.payload,
          inUse: input.payload,
          renamed: [],
          linksKept: false,
        };
      };
      const from = base('draft-0', '[[Peas]]');
      const { editing } = session(save, { ...from, payload: table(from.payload, 'page-old') });
      editing.chooseLink('peas', 'page-mine' as never);
      await editing.flush();
      editing.landed('landed-1' as never);
      state = 'overtaken';
      editing.edit('[[Peas]] and beans');
      await editing.flush();
      expect(editing.status).toBe('conflict');
      // What landed holds the pick, which this session's own table still lacks.
      const landed = table(from.payload, 'page-mine');
      const over = base('draft-t', '[[Peas]]');
      over.payload = { ...landed, title: 'Theirs' };
      const { yours } = editing.mergeVersions();
      const merged = pageMerge.resolve(pageMerge.mergePayloads(landed, yours, over.payload), {});
      if (!merged.ok) throw new Error('Overlaps');
      state = 'online';
      await editing.saveMerged(over, merged.payload, library.linksChosen(landed, over.payload));
      expect(sent.at(-1)!.payload.title).toBe('Theirs');
      expect(sent.at(-1)!.linkChoices).toEqual(new Map([['peas', 'page-mine']]));
    });

    it('merges again from the merge when someone saved meanwhile', async () => {
      const { sent, save } = server(() => new ApiError(409, 'stale-head', 'Saved elsewhere'));
      const { editing } = session(save);
      editing.edit('# Mine');
      await editing.flush();
      const over = theirs();
      await editing.saveMerged(over, { ...over.payload, markdown: '# Both' }, new Set());
      expect(editing.status).toBe('conflict');
      expect(sent.map((input) => input.basedOn)).toEqual(['draft-0', 'draft-t']);
      const again = editing.mergeVersions();
      expect(again.base.revisionId).toBe('draft-t');
      expect(again.yours.markdown).toBe('# Both');
      expect(again.yours.extensions['test.banner']).toEqual({ colour: 'green' });
    });
  });
});
