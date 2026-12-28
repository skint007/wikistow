// The one rule for today's note (#1734), over a space in memory: found or
// made once, and a question wherever that can't be told. What reads a real
// server, queue and kept space is in `daily-notes.integration.test.ts`.
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  dayBeside,
  dayOf,
  dayTitle,
  firstWords,
  goOn,
  FolderId,
  inTurn,
  newPayload,
  notesBeside,
  OWNER_REGION,
  PageId,
  SpaceId,
  todaysNote,
  type DailyNotes,
  type DailyNotesSource,
  type DailyPage,
  type Looked,
  type TemplateRead,
} from '../src/index.ts';

const spaceId = SpaceId.parse('space');
const folderId = FolderId.parse('daily');
const template = { spaceId, pageId: PageId.parse('template') };
const now = new Date(2026, 11, 27, 9, 30);
const today = '2026-12-27';

const page = (id: string, title: string | null, parentId: FolderId | null = folderId) =>
  ({
    id: PageId.parse(id),
    parentId,
    title,
    draftHead: null,
    publishedHead: null,
    draftChanges: true,
  }) satisfies DailyPage;

/** A space with a daily notes folder, and a source over it whose parts a test can replace. */
function space(pages: DailyPage[] = [], over: Partial<DailyNotesSource> = {}) {
  const state = {
    choice: { spaceId, folderId, template: null } as DailyNotes | null,
    pages,
    folders: [{ id: folderId as string, parentId: null as string | null }],
    role: 'owner' as 'owner' | 'reader',
    looked: {} as Partial<Extract<Looked, { kind: 'tree' }>>,
  };
  const source: DailyNotesSource = {
    turn: inTurn(),
    choice: async () => state.choice,
    choose: async (choice) => void (state.choice = choice),
    look: async () =>
      ({
        kind: 'tree',
        tree: {
          space: { role: state.role },
          shares: [],
          folders: state.folders,
          pages: [...state.pages],
        },
        fromServer: true,
        trashedHere: false,
        waitingUnread: false,
        seen: false,
        ...state.looked,
      }) as unknown as Looked,
    moved: async () => null,
    template: async (): Promise<TemplateRead> => ({ kind: 'gone' }),
    make: vi.fn<DailyNotesSource['make']>(async ({ day }) => {
      const made = page(`made-${state.pages.length}`, day);
      state.pages.push(made);
      return { pageId: made.id, filesLeft: false };
    }),
    me: 'Jo',
    ...over,
  };
  return { state, source };
}

const reads = (markdown: string): DailyNotesSource['template'] => {
  const payload = newPayload({ title: '{{date}}', markdown });
  return async () => ({
    kind: 'read',
    payload,
    region: OWNER_REGION,
    files: async () => new Map(),
  });
};

describe('the day of a note', () => {
  it('is the day where the person is, to the last moment of it', () => {
    expect(dayTitle(new Date(2026, 11, 27, 0, 0, 0))).toBe('2026-12-27');
    expect(dayTitle(new Date(2026, 11, 27, 23, 59, 59))).toBe('2026-12-27');
    expect(dayTitle(new Date(2026, 11, 28, 0, 0, 0))).toBe('2026-12-28');
  });

  it('is read from an exact title of a day there is', () => {
    expect(dayOf(' 2026-12-27 ')).toBe('2026-12-27');
    expect(dayOf('2028-02-29')).toBe('2028-02-29');
    for (const title of [null, '', '2026-02-29', '2026-13-01', '2026-1-1', '2026-12-27 trip']) {
      expect(dayOf(title)).toBeNull();
    }
  });

  it('has the days beside it, over a month, a year and a change to summer time', () => {
    expect(dayBeside('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayBeside('2027-03-01', -1)).toBe('2027-02-28');
    expect(dayBeside('2026-03-29', -1)).toBe('2026-03-28');
    expect(dayBeside('2026-03-29', 1)).toBe('2026-03-30');
  });

  it('finds the notes beside one, in the chosen folder alone', () => {
    const choice = { spaceId, folderId };
    const pages = [
      page('a', '2026-12-26'),
      page('b', '2026-12-27'),
      page('twin', '2026-12-27'),
      page('c', '2026-12-28', null),
      page('d', '2026-12-29'),
    ];
    const beside = notesBeside(pages, choice, { spaceId, pageId: 'b' });
    expect(beside?.before.map(({ id }) => id)).toEqual(['a']);
    expect(beside?.after).toEqual([]);
    expect(beside?.same.map(({ id }) => id)).toEqual(['twin']);
    // Moved out of the folder, it is no daily note; nor is any with nothing chosen.
    expect(notesBeside(pages, choice, { spaceId, pageId: 'c' })).toBeNull();
    expect(notesBeside(pages, null, { spaceId, pageId: 'b' })).toBeNull();
    expect(notesBeside(pages, choice, { spaceId: 'other', pageId: 'b' })).toBeNull();
  });
});

describe('the first words of a note', () => {
  it('are one short line, without the marks around them', () => {
    expect(firstWords('# Plan\n\n- **Bread** and [flour](https://example.test)\n')).toBe(
      'Plan - Bread and flour',
    );
    expect(firstWords('---\ntags: daily\n---\nRain')).toBe('Rain');
    expect(firstWords(' \n')).toBe('');
    expect(firstWords('word '.repeat(100))).toHaveLength(160);
  });
});

describe('today’s note', () => {
  it('is made once, however often it is pressed, and opened from then on', async () => {
    const { source } = space();
    const [first, second] = await Promise.all([
      todaysNote(source, { now }),
      todaysNote(source, { now }),
    ]);
    expect(first).toMatchObject({ kind: 'open', day: today, made: true });
    expect(second).toMatchObject({ kind: 'open', made: false });
    expect(second).toMatchObject({ pageId: (first as { pageId: string }).pageId });
    expect(source.make).toHaveBeenCalledTimes(1);
  });

  it('is another day’s after midnight', async () => {
    const { source } = space([page('a', today)]);
    const night = await todaysNote(source, { now: new Date(2026, 11, 27, 23, 59, 59) });
    expect(night).toMatchObject({ kind: 'open', pageId: 'a' });
    const next = await todaysNote(source, { now: new Date(2026, 11, 28, 0, 0, 1) });
    expect(next).toMatchObject({ kind: 'open', day: '2026-12-28', made: true });
  });

  it('counts only an exact title right in the folder', async () => {
    const { source } = space([page('moved', today, null), page('other', `${today} trip`)]);
    expect(await todaysNote(source, { now })).toMatchObject({ kind: 'open', made: true });
  });

  it('offers both of two, making and dropping none', async () => {
    const { source } = space([page('a', today), page('b', today)]);
    const found = await todaysNote(source, { now });
    expect(found).toMatchObject({ kind: 'choose', day: today, pages: [{ id: 'a' }, { id: 'b' }] });
    expect(source.make).not.toHaveBeenCalled();
  });

  it('asks where they go before the first, and says so when that isn’t known yet', async () => {
    const { source, state } = space();
    state.choice = null;
    expect(await todaysNote(source, { now })).toEqual({ kind: 'set-up', why: 'first' });
    const unread = space([], { choice: async () => 'unread' }).source;
    expect(await todaysNote(unread, { now })).toEqual({ kind: 'unread' });
  });
});

describe('where it can’t be told whether today’s note is there', () => {
  it.each([
    ['a page there doesn’t open', {}, 'unreadable', 1],
    ['a page there isn’t kept, offline', { fromServer: false }, 'not-kept', 1],
    ['what waits here can’t be read', { waitingUnread: true }, 'waiting', 0],
    ['this session had one that isn’t listed', { fromServer: false, seen: true }, 'seen', 0],
  ] as const)('says so when %s, and makes one only once told to', async (_, looked, why, count) => {
    const { source, state } = space([page('sealed', null), page('elsewhere', null, null)]);
    state.looked = looked;
    expect(await todaysNote(source, { now })).toEqual({ kind: 'unsure', day: today, why, count });
    expect(source.make).not.toHaveBeenCalled();
    const made = await todaysNote(source, { now, anyway: { unsure: true } });
    expect(made).toMatchObject({ kind: 'open', made: true });
    // From then on there is one with its title, and nothing to ask.
    expect(await todaysNote(source, { now })).toMatchObject({ kind: 'open', made: false });
  });

  it('opens one that is found all the same', async () => {
    const { source } = space([page('sealed', null), page('a', today)]);
    expect(await todaysNote(source, { now })).toMatchObject({ kind: 'open', pageId: 'a' });
  });

  it('makes nothing of a folder it couldn’t look at', async () => {
    const unread = space([], { look: async () => ({ kind: 'unread' }) });
    expect(await todaysNote(unread.source, { now })).toEqual({ kind: 'unread' });
    // Nor does a folder missing from what this device kept mean it is gone.
    const older = space();
    older.state.folders = [];
    older.state.looked = { fromServer: false };
    expect(await todaysNote(older.source, { now })).toEqual({ kind: 'unread' });
    const unanswered = space([], { moved: async () => 'unread' });
    unanswered.state.folders = [];
    expect(await todaysNote(unanswered.source, { now })).toEqual({ kind: 'unread' });
    for (const { source } of [unread, older, unanswered]) {
      expect(source.make).not.toHaveBeenCalled();
    }
  });
});

describe('an answer', () => {
  const asked = { now, anyway: { unsure: true } };

  it('goes on with what was asked, and on another day by then asks for that day’s afresh', () => {
    const later = new Date(2026, 11, 27, 23, 59);
    expect(goOn(asked, later, { empty: true })).toEqual({
      ...asked,
      anyway: { unsure: true, empty: true },
    });
    const next = new Date(2026, 11, 28, 0, 1);
    expect(goOn(asked, next, { empty: true })).toEqual({ now: next });
    // Values typed into a form that named its day aren't lost, nor given to another day.
    const typed = { ...asked, asked: { mood: 'good' } };
    expect(goOn(typed, next)).toEqual(typed);
  });
});

describe('a turn another tab took meanwhile', () => {
  it('makes nothing', async () => {
    const { source } = space([], { turn: (work) => work(async () => false) });
    expect(await todaysNote(source, { now })).toEqual({ kind: 'unread' });
    expect(source.make).not.toHaveBeenCalled();
  });
});

describe('a folder or template that is no longer there', () => {
  it('is asked for again once it is gone, or can’t be added to', async () => {
    const gone = space();
    gone.state.folders = [];
    expect(await todaysNote(gone.source, { now })).toEqual({ kind: 'set-up', why: 'folder-gone' });
    const noSpace = space([], { look: async () => ({ kind: 'gone' }) });
    expect(await todaysNote(noSpace.source, { now })).toMatchObject({ why: 'folder-gone' });
    const trashed = space();
    trashed.state.folders = [];
    trashed.state.looked = { fromServer: false, trashedHere: true };
    expect(await todaysNote(trashed.source, { now })).toMatchObject({ why: 'folder-gone' });
    const reader = space();
    reader.state.role = 'reader';
    expect(await todaysNote(reader.source, { now })).toEqual({ kind: 'set-up', why: 'read-only' });
    // A reader still opens one that is there.
    reader.state.pages.push(page('a', today));
    expect(await todaysNote(reader.source, { now })).toMatchObject({ kind: 'open', pageId: 'a' });
  });

  it('is followed to the space it moved to, and the choice with it', async () => {
    const there = { spaceId: SpaceId.parse('there'), nodeId: FolderId.parse('moved') };
    const { source, state } = space([], {
      moved: async ({ nodeId }) =>
        nodeId === folderId
          ? { kind: 'folder', ...there }
          : { kind: 'page', spaceId: there.spaceId, nodeId: PageId.parse('moved-template') },
      template: async ({ pageId }) =>
        pageId === template.pageId ? { kind: 'gone' } : reads('Hi')(template),
    });
    state.choice = { spaceId, folderId, template };
    state.folders = [{ id: 'moved', parentId: null }];
    const made = await todaysNote(source, { now });
    expect(made).toMatchObject({ kind: 'open', spaceId: 'there', made: true });
    expect(state.choice).toEqual({
      spaceId: 'there',
      folderId: 'moved',
      template: { spaceId: 'there', pageId: 'moved-template' },
    });
  });

  it('is asked for again when the template is gone, not when it only can’t be read', async () => {
    const { source, state } = space();
    state.choice = { spaceId, folderId, template };
    expect(await todaysNote(source, { now })).toEqual({ kind: 'set-up', why: 'template-gone' });
    const offline = space([], {
      template: async () => ({ kind: 'no-template', why: 'unread' }),
    });
    offline.state.choice = { spaceId, folderId, template };
    const asked = await todaysNote(offline.source, { now });
    expect(asked).toEqual({ kind: 'no-template', day: today, why: 'unread' });
    expect(offline.source.make).not.toHaveBeenCalled();
    await todaysNote(offline.source, { now, anyway: { empty: true } });
    expect(offline.source.make).toHaveBeenCalledWith(
      expect.objectContaining({ markdown: '', from: null }),
    );
  });
});

describe('a template', () => {
  it('is filled in with the day, the person and the time it was pressed', async () => {
    const { source, state } = space([], {
      template: reads('# {{title}} by {{me}}, {{date:D MMMM}} {{time}}'),
    });
    state.choice = { spaceId, folderId, template };
    await todaysNote(source, { now });
    expect(source.make).toHaveBeenCalledWith(
      expect.objectContaining({ day: today, markdown: `# ${today} by Jo, 27 December 09:30` }),
    );
  });

  it('that asks for values is asked about first, and looked for again after', async () => {
    const { source, state } = space([], { template: reads('Mood: {{Mood|good}}') });
    state.choice = { spaceId, folderId, template };
    const fill = await todaysNote(source, { now });
    expect(fill).toMatchObject({ kind: 'fill', fields: [{ key: 'mood', initial: 'good' }] });
    expect(source.make).not.toHaveBeenCalled();
    // Filled in after midnight, it is still the note of the day it was pressed.
    await todaysNote(source, { now, asked: { mood: 'great' } });
    expect(source.make).toHaveBeenCalledWith(
      expect.objectContaining({ day: today, markdown: 'Mood: great' }),
    );
    // One made in another tab meanwhile is opened, never made again.
    expect(await todaysNote(source, { now, asked: { mood: 'ok' } })).toMatchObject({ made: false });
    expect(source.make).toHaveBeenCalledTimes(1);
  });

  it('whose files can’t be read makes nothing until told to go without it', async () => {
    const payload = newPayload({ title: 'T', markdown: 'Hi' });
    const { source, state } = space([], {
      template: async () => ({
        kind: 'read',
        payload,
        region: OWNER_REGION,
        files: async () => null,
      }),
    });
    state.choice = { spaceId, folderId, template };
    expect(await todaysNote(source, { now })).toMatchObject({ kind: 'no-template', why: 'unread' });
    expect(source.make).not.toHaveBeenCalled();
  });
});
