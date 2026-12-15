import { parsePageQuery, runPageQuery, searchOperations } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { queryShown } from '../src/page-query.ts';

const lib = { parsePageQuery, runPageQuery, nameOf: searchOperations.nameOf };
const SPACE = 'space-1' as never;

/** An index of three pages: two in the folder Trips, one at the top, and one in another space. */
function index() {
  const built = new searchOperations.PageIndex();
  const page = (
    pageId: string,
    title: string,
    folderIds: string[],
    status: string,
    spaceId = SPACE,
  ) =>
    built.addText(
      {
        spaceId,
        pageId: pageId as never,
        revisionId: `rev-${pageId}` as never,
        parentId: (folderIds.at(-1) ?? null) as never,
        folderIds: folderIds as never,
        path: [],
        draft: false,
        unpublished: false,
      },
      {
        title,
        text: '',
        properties: [{ key: 'status', type: 'text', value: status }],
        links: [],
        updated: null,
      },
    );
  page('page-a', 'Alps', ['folder-trips'], 'booked');
  page('page-b', 'Baltic', ['folder-trips'], 'idea');
  page('page-c', 'Chores', [], 'booked');
  page('page-d', 'Elsewhere', ['folder-trips'], 'booked', 'space-2' as never);
  return built;
}

const FOLDERS = [
  {
    id: 'folder-trips',
    parentId: null,
    metadata: { opened: { kind: 'current', metadata: { name: 'Trips' } } } as never,
  },
];

describe('a query table on the phone', () => {
  it('lists the space’s pages the query finds, in its folder, with each column’s value', () => {
    const shown = queryShown(
      'from: Trips\nshow: status',
      { index: index(), failed: false, allowed: () => true, spaceId: SPACE, folders: FOLDERS },
      lib,
    );
    expect(shown).toMatchObject({ kind: 'table', columns: ['status'], total: 2 });
    if (shown.kind !== 'table') throw new Error(shown.kind);
    expect(shown.rows.map((row) => [row.title, row.values[0]?.value])).toEqual([
      ['Alps', 'booked'],
      ['Baltic', 'idea'],
    ]);
  });

  it('leaves out what this person may not see now, before it counts', () => {
    const shown = queryShown(
      'from: Trips\nshow: status',
      {
        index: index(),
        failed: false,
        allowed: (doc) => doc.pageId !== 'page-a',
        spaceId: SPACE,
        folders: FOLDERS,
      },
      lib,
    );
    expect(shown).toMatchObject({ kind: 'table', total: 1 });
    if (shown.kind !== 'table') throw new Error(shown.kind);
    expect(shown.rows.map((row) => row.pageId)).toEqual(['page-b']);
  });

  it('says why there is no table: a query that doesn’t read or run, or what it waits for', () => {
    const ready = { failed: false, allowed: () => true, spaceId: SPACE };
    expect(
      queryShown('nonsense here', { ...ready, index: index(), folders: FOLDERS }, lib),
    ).toMatchObject({ kind: 'failed' });
    expect(
      queryShown('from: Nowhere', { ...ready, index: index(), folders: FOLDERS }, lib),
    ).toMatchObject({ kind: 'failed' });
    expect(queryShown('show: status', { ...ready, index: null, folders: FOLDERS }, lib)).toEqual({
      kind: 'building',
    });
    expect(
      queryShown('show: status', { ...ready, failed: true, index: null, folders: FOLDERS }, lib),
    ).toEqual({ kind: 'noIndex' });
    expect(queryShown('show: status', { ...ready, index: index(), folders: null }, lib)).toEqual({
      kind: 'building',
    });
    expect(
      queryShown('show: status', { ...ready, index: index(), folders: undefined }, lib),
    ).toEqual({ kind: 'noFolders' });
  });
});
