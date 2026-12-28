// What the phone says and opens for today's note (#1734). The rule it goes
// by is tested where it lives, in `packages/client/test/daily-notes.test.ts`.
import { describe, expect, it } from 'vite-plus/test';
import { folderText, noteRoutes, questionText, type Question } from '../src/daily-notes.ts';
import en from '../src/locales/en.json';

const note = { spaceId: 's', pageId: 'p', day: '2026-12-27' } as never;
const said = (question: object, offline = false) => questionText(en, question as Question, offline);

describe('questionText', () => {
  it('fills in the day and the count, and says why', () => {
    expect(said({ kind: 'choose', day: '2026-12-27', pages: [] }).title).toBe(
      'More than one note for 2026-12-27',
    );
    const unsure = { kind: 'unsure', day: '2026-12-27', why: 'not-kept', count: 3 };
    expect(said(unsure).text).toMatch(/^Pages in the folder that aren’t kept on this device: 3\./);
    expect(said({ kind: 'set-up', why: 'folder-gone' }).text).toBe(en.daily.folderGone);
  });

  it('blames the connection only offline', () => {
    const template = { kind: 'no-template', day: '2026-12-27', why: 'unread' };
    expect(said(template, true).text).toBe(en.daily.templateOffline);
    expect(said(template).text).toBe(en.daily.templateUnread);
    expect(said({ kind: 'unread' }, true).text).toBe(en.daily.unreadOffline);
    expect(said({ kind: 'unread' }).text).toBe(en.daily.unreadOnline);
  });
});

describe('noteRoutes', () => {
  const page = {
    name: 'Page',
    params: { spaceId: 's', pageId: 'p', title: '2026-12-27', emoji: null },
  };

  it('opens the note over what the Pages tab shows, once', () => {
    const space = { name: 'Space', params: { spaceId: 's', folderId: null } };
    expect(noteRoutes([space], note)).toEqual([space, page]);
    expect(noteRoutes(undefined, note)).toEqual([{ name: 'Places' }, page]);
    // In front already, as pressed twice: not opened over itself.
    expect(noteRoutes([space, page], note)).toEqual([space, page]);
  });
});

describe('folderText', () => {
  const named = (name: string) => ({ opened: { kind: 'current', metadata: { name } } });
  const tree = {
    space: { metadata: named('Home') },
    folders: [
      { id: 'a', parentId: null, metadata: named('Journal') },
      { id: 'b', parentId: 'a', metadata: null },
    ],
  } as never;

  it('names the folder from the space’s top, and says when it is gone', () => {
    expect(folderText(tree, null, '?')).toBe('Home');
    expect(folderText(tree, 'b' as never, '?')).toBe('Home / Journal / ?');
    expect(folderText(tree, 'gone' as never, '?')).toBeNull();
  });
});
