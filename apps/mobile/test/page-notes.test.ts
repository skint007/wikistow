import { agentLabelName } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { pageNotes } from '../src/page-notes.ts';
import { restoreText, restoreToTell, type SeenRestore } from '../src/restore-notice.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const ctx = { contacts: { book: { payloads: { shared: { agents: [] } } } } } as never;
const editor = { role: 'editor', canPublish: true } as const;
const reader = { role: 'reader', canPublish: false } as const;
const heads = { draftHead: 'd2', publishedHead: 'p1', publishedCount: 3, draftChanges: true };
const notes = (input: Partial<Parameters<typeof pageNotes>[0]>) =>
  pageNotes({
    ctx,
    agentLabelName,
    words,
    viewer: editor,
    heads,
    view: 'published',
    lastPublished: null,
    agentEdit: null,
    waiting: false,
    moved: null,
    name: (text) => `[${text}]`,
    ...input,
  });
const pills = (input: Partial<Parameters<typeof pageNotes>[0]>) =>
  notes(input).pills.map((pill) => [pill.kind, pill.label, 'current' in pill && pill.current]);

describe('the Published / Draft switch', () => {
  it('offers an editor the draft from the publication, and back, as the web’s pills do', () => {
    expect(pills({ view: 'published' })).toEqual([
      ['published', 'Published v3', true],
      ['draft', 'Draft has changes', false],
    ]);
    expect(pills({ view: 'draft' })).toEqual([
      ['draft', 'Draft', true],
      ['published', 'Published v3', false],
    ]);
  });

  it('shows a reader the publication only', () => {
    expect(
      pills({ viewer: reader, heads: { ...heads, draftHead: null, draftChanges: false } }),
    ).toEqual([['published', 'Published v3', true]]);
  });

  it('says a page not published yet, or unpublished, beside its draft', () => {
    const draftOnly = { ...heads, publishedHead: null, publishedCount: 0 };
    expect(pills({ heads: draftOnly })).toEqual([
      ['draft', 'Draft', true],
      ['not-published', 'Not published yet', false],
    ]);
    expect(pills({ heads: { ...draftOnly, publishedCount: 2 } })[1]?.[1]).toBe('Unpublished');
  });

  it('hides "Draft has changes" after a discard left the draft as the publication', () => {
    expect(pills({ heads: { ...heads, draftRestored: true } })).toEqual([
      ['published', 'Published v3', true],
    ]);
  });

  it('says Published without its number offline, where the count isn’t known', () => {
    expect(pills({ heads: { ...heads, publishedCount: 0 } })[0]?.[1]).toBe('Published');
  });
});

describe('the page’s notes', () => {
  const agentEdit = { agentId: 'agent-1', at: '2026-12-14T10:00:00Z' };

  it('says an agent edited the draft, never by the server’s name for it', () => {
    expect(notes({ agentEdit }).agent).toEqual({
      text: 'Draft edited by an agent',
      at: agentEdit.at,
    });
    // Readers aren't told of drafts.
    expect(notes({ agentEdit, viewer: reader }).agent).toBeNull();
  });

  it('names one of the person’s own agents by their own name for it', () => {
    const own = {
      contacts: {
        book: {
          payloads: {
            shared: {
              agents: [{ enrollment: { agent: { id: 'agent-1' } }, label: { name: 'Helper' } }],
            },
          },
        },
      },
    } as never;
    expect(notes({ ctx: own, agentEdit }).agent?.text).toBe('Draft edited by [Helper]');
  });

  it('says the page moved, naming the space it is in now when it has a name', () => {
    expect(notes({ moved: { space: 'Work' } }).moved).toBe('This page moved to [Work].');
    expect(notes({ moved: { space: null } }).moved).toBe('This page moved to another space.');
    expect(notes({}).moved).toBeNull();
  });

  it('says a change waits here while the publication shows, not over the draft that holds it', () => {
    expect(notes({ waiting: true }).changedHere).toBe('Changed on this device, not saved yet.');
    expect(notes({ waiting: true, view: 'draft' }).changedHere).toBeNull();
    expect(notes({ waiting: false }).changedHere).toBeNull();
  });

  it('says a stopped change needs a choice, and why, over either version (#1728)', () => {
    const why = words.edit.changedWhileAway;
    for (const view of ['published', 'draft'] as const) {
      expect(notes({ view, waiting: true, stopped: why })).toMatchObject({
        needsChoice: { said: words.edit.needsChoice, why },
        changedHere: null,
      });
    }
    expect(notes({ waiting: true }).needsChoice).toBeNull();
    // Someone who can't edit the page any more is told under You, where the choice is.
    expect(notes({ viewer: reader, stopped: why }).needsChoice).toBeNull();
  });
});

describe('the restore notice', () => {
  const store = (kept: Record<string, string>) => {
    const seen: SeenRestore = {
      read: async (id) => kept[id] ?? null,
      write: async (id, at) => {
        kept[id] = at;
      },
    };
    return seen;
  };
  const restore = { restoredAt: '2026-12-10T08:00:00Z', backupTakenAt: '2026-12-09T23:00:00Z' };

  it('tells a phone that used the server before of a restore it hasn’t seen, once', async () => {
    const kept = { i1: '' };
    const told = await restoreToTell({ installationId: 'i1', restore }, store(kept));
    expect(told).toEqual(restore);
  });

  it('tells a phone meeting the server for the first time nothing, and keeps its last restore', async () => {
    const kept: Record<string, string> = {};
    expect(await restoreToTell({ installationId: 'i1', restore }, store(kept))).toBeNull();
    expect(kept['i1']).toBe(restore.restoredAt);
    expect(await restoreToTell({ installationId: 'i1', restore }, store(kept))).toBeNull();
    // A server never restored is kept as such.
    const fresh: Record<string, string> = {};
    expect(await restoreToTell({ installationId: 'i2', restore: null }, store(fresh))).toBeNull();
    expect(fresh['i2']).toBe('');
  });

  it('says when the backup was taken, or when an older one was restored', () => {
    const day = (iso: string) => iso.slice(0, 10);
    const said = { taken: words.pageView.restoreTaken, older: words.pageView.restoreOlder };
    expect(restoreText(restore, said, day)).toBe(
      'This server was restored from a backup taken on 2026-12-09. Changes made after that are gone.',
    );
    expect(restoreText({ ...restore, backupTakenAt: null }, said, day)).toContain(
      'from an older backup on 2026-12-10',
    );
  });
});

describe('a Publish waiting on the phone', () => {
  it('says what was ticked waits, where ticks queued it, as the web’s does (#1251)', () => {
    expect(notes({ publishWaiting: true }).publishWaits).toBe('Publish waits to be sent');
    expect(notes({ publishWaiting: true, tickedWaiting: true }).publishWaits).toBe(
      'What you checked off waits to be sent',
    );
    expect(notes({ tickedWaiting: true }).publishWaits).toBeNull();
  });
});
