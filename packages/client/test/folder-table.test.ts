import { describe, expect, it } from 'vite-plus/test';
import { PageId, RevisionId } from '@wikistow/contracts';
import { CellSaves, type CellEdit, type CellSaving } from '../src/folder-table.ts';
import type { PropertySet, Written } from '../src/operations/pages.ts';

// A folder table's cell saves (ADR 0006, decision 8), which the web's
// folder view and the phone's table both run: each page's edits in turn,
// a cell's new value shown at once, and a failure kept on its cell.

const rev = (n: number) => RevisionId.parse(`01J${String(n).padStart(23, '0')}`);
const PAGE = PageId.parse('01J00000000000000000000P01');

/** A save the test answers by hand, in the order asked. */
function app() {
  const asked: {
    basedOn: RevisionId;
    key: string;
    value: unknown;
    answer: (set: PropertySet | Error) => void;
  }[] = [];
  const saved: RevisionId[] = [];
  const failed: PageId[] = [];
  const saving: CellSaving = {
    save: (input) =>
      new Promise((resolve, reject) => {
        asked.push({
          ...input,
          answer: (set) => (set instanceof Error ? reject(set) : resolve(set)),
        });
      }),
    saved: ({ written }) => saved.push(written.revisionId),
    failed: (pageId) => failed.push(pageId),
    problemOf: (error) =>
      (error as Error).message === 'stale-head'
        ? { kind: 'conflict' }
        : { kind: 'failed', message: (error as Error).message },
    earlierFailed: () => 'An earlier change failed.',
  };
  return { asked, saved, failed, saving };
}

const written = (revisionId: RevisionId, markdown: string) =>
  ({ ok: true, written: { revisionId, payload: { markdown } } as unknown as Written }) as const;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const edit = (change: Partial<CellEdit>): CellEdit => ({
  pageId: PAGE,
  indexed: rev(1),
  basedOn: rev(1),
  markdown: '---\nstatus: draft\n---\nBody.\n',
  column: 'status',
  key: 'status',
  value: 'done',
  ...change,
});

describe('a folder table’s cell saves', () => {
  it('shows the new value while it saves, then its own write until the index takes it', async () => {
    const { asked, saved, saving } = app();
    const saves = new CellSaves(saving);
    saves.edit(edit({}));
    expect(saves.state.saving.get(PAGE)).toBe('---\nstatus: done\n---\nBody.\n');
    await settle();
    expect(asked.map(({ basedOn, key, value }) => ({ basedOn, key, value }))).toEqual([
      { basedOn: rev(1), key: 'status', value: 'done' },
    ]);
    asked[0]!.answer(written(rev(2), 'saved'));
    await settle();
    expect(saves.state.saving.size).toBe(0);
    expect(saves.state.own.get(PAGE)).toEqual({
      over: [rev(1)],
      revisionId: rev(2),
      markdown: 'saved',
    });
    expect(saved).toEqual([rev(2)]);
  });

  it('saves a page’s edits in turn, each on the one before', async () => {
    const { asked, saving } = app();
    const saves = new CellSaves(saving);
    saves.edit(edit({}));
    saves.edit(edit({ column: 'servings', key: 'servings', value: 4 }));
    await settle();
    // The second waits for the first.
    expect(asked).toHaveLength(1);
    asked[0]!.answer(written(rev(2), 'one'));
    await settle();
    expect(asked[1]?.basedOn).toBe(rev(2));
    asked[1]!.answer(written(rev(3), 'two'));
    await settle();
    expect(saves.state.own.get(PAGE)).toEqual({
      over: [rev(1), rev(2)],
      revisionId: rev(3),
      markdown: 'two',
    });
  });

  it('keeps a conflict on its cell, and saves nothing that waited on it', async () => {
    const { asked, failed, saving } = app();
    const saves = new CellSaves(saving);
    saves.edit(edit({}));
    saves.edit(edit({ column: 'servings', key: 'servings', value: 4 }));
    await settle();
    asked[0]!.answer(new Error('stale-head'));
    await settle();
    expect(asked).toHaveLength(1);
    expect(saves.problem(PAGE, 'status')).toEqual({ kind: 'conflict' });
    expect(saves.problem(PAGE, 'Servings')).toEqual({
      kind: 'failed',
      message: 'An earlier change failed.',
    });
    expect(failed).toEqual([PAGE, PAGE]);
    expect(saves.state.saving.size).toBe(0);
    saves.dismiss(PAGE, 'status');
    expect(saves.problem(PAGE, 'status')).toBeUndefined();
  });

  it('says why a value can’t be set, and sends nothing', async () => {
    const { asked, saving } = app();
    const saves = new CellSaves(saving);
    saves.edit(edit({ markdown: '---\n- not a map\n---\n' }));
    await settle();
    expect(asked).toEqual([]);
    expect(saves.problem(PAGE, 'status')?.kind).toBe('failed');
  });

  it('sends nothing for the value the page has', async () => {
    const { asked, saving } = app();
    const saves = new CellSaves(saving);
    let heard = 0;
    saves.subscribe(() => (heard += 1));
    saves.edit(edit({ value: 'draft' }));
    await settle();
    expect(asked).toEqual([]);
    expect(heard).toBe(0);
  });
});
