import { PageTooLarge } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import { Autosave, type SaveStatus } from '../src/page/autosave.ts';
import { manualClock } from './manual-clock.ts';

// Each runs on a clock moved by hand: `pass` runs the timers due, and the
// promise callbacks each leaves.
const { clock, pass } = manualClock();
const atOnce = { quietMs: 0, atMostMs: 0, clock };

/** An autosave that saves at once, refusing `'long'` as too large once `refuse()` is called. */
function autosave() {
  const tried: string[] = [];
  const statuses: SaveStatus[] = [];
  let refuse = () => {};
  const saving = new Autosave<string>(
    async (text) => {
      tried.push(text);
      if (text !== 'long') return;
      await new Promise<void>((resolve) => (refuse = resolve));
      throw new PageTooLarge('markdown', 2, 1);
    },
    (status) => statuses.push(status),
    atOnce,
  );
  return { saving, tried, statuses, refuse: () => refuse() };
}

const turn = () => pass(0);

describe('an edit too large to save', () => {
  it('is kept unsaved, without trying again until the next edit, which saves', async () => {
    const a = autosave();
    a.saving.schedule('long');
    await turn();
    // Typed while it is refused: saved next, as an edit during any save.
    a.saving.schedule('short');
    await turn();
    a.refuse();
    await a.saving.flush();
    expect(a.tried).toEqual(['long', 'short']);
    expect(a.statuses).toContain('too-large');
    expect(a.saving.status).toBe('saved');
    expect(a.saving.unsaved()).toBeNull();
  });
});

describe('a save stopped before it sends', () => {
  it('keeps its edit unsaved and the status the stop set, until resumed', async () => {
    let go = () => {};
    const waiting = new Promise<void>((resolve) => (go = resolve));
    const sent: string[] = [];
    const told: [SaveStatus, string | null][] = [];
    const saving: Autosave<string> = new Autosave<string>(
      async (text) => {
        await waiting;
        if (saving.isStopped()) return false;
        sent.push(text);
      },
      (status) => told.push([status, saving.unsaved()]),
      atOnce,
    );
    saving.schedule('typed');
    await turn();
    saving.conflict();
    go();
    await saving.flush();
    expect(sent).toEqual([]);
    // Told once the edit is unsaved again, as for Merge….
    expect(told.at(-1)).toEqual(['conflict', 'typed']);
    expect(saving.status).toBe('conflict');
    expect(saving.unsaved()).toBe('typed');
    saving.resume();
    await saving.flush();
    expect(sent).toEqual(['typed']);
    expect(saving.status).toBe('saved');
  });
});

describe('a save that reads its edit as it sends', () => {
  it('takes the edits made while it waited, so none is saved again after it', async () => {
    let go = () => {};
    const waiting = new Promise<void>((resolve) => (go = resolve));
    let latest = 'one';
    const sent: string[] = [];
    const saving: Autosave<() => string> = new Autosave<() => string>(
      async (read) => {
        await waiting;
        saving.takeWaiting();
        sent.push(read());
      },
      () => {},
      atOnce,
    );
    saving.schedule(() => latest);
    await turn();
    latest = 'one two';
    saving.schedule(() => latest);
    expect(saving.status).toBe('pending');
    go();
    await saving.flush();
    expect(sent).toEqual(['one two']);
    expect(saving.status).toBe('saved');
  });

  it('shows as saving when resumed while it runs with nothing else waiting', async () => {
    let go = () => {};
    const waiting = new Promise<void>((resolve) => (go = resolve));
    const saving = new Autosave<string>(
      async () => {
        await waiting;
      },
      () => {},
      atOnce,
    );
    saving.schedule('typed');
    await turn();
    saving.conflict();
    saving.resume();
    expect(saving.status).toBe('saving');
    go();
    await saving.flush();
    expect(saving.status).toBe('saved');
  });
});

describe('saving as typing goes on', () => {
  /** Saves at the default pace, each finishing once `finish()` is called. */
  function paced() {
    const sent: string[] = [];
    let finish = () => {};
    const saving = new Autosave<string>(
      async (text) => {
        sent.push(text);
        await new Promise<void>((resolve) => (finish = resolve));
      },
      () => {},
      { quietMs: 1000, atMostMs: 10_000, clock },
    );
    return { saving, sent, finish: () => finish() };
  }

  it('saves a second after typing stops, and at least every ten seconds while it goes on', async () => {
    const a = paced();
    a.saving.schedule('a');
    await pass(999);
    a.saving.schedule('ab');
    await pass(999);
    expect(a.sent).toEqual([]);
    await pass(1);
    expect(a.sent).toEqual(['ab']);
    a.finish();
    await pass(0);
    expect(a.saving.status).toBe('saved');
    // An edit every 0.9 s: saved ten seconds after the first, with the twelfth.
    for (let i = 0; i < 11; i++) {
      a.saving.schedule(`typing ${i}`);
      await pass(900);
    }
    expect(a.sent).toEqual(['ab']);
    a.saving.schedule('typing 11');
    await pass(100);
    expect(a.sent).toEqual(['ab', 'typing 11']);
    expect(a.saving.status).toBe('saving');
    a.finish();
    await pass(0);
  });

  it('saves at once after a save that the next edit’s second ran out during', async () => {
    const a = paced();
    a.saving.schedule('one');
    await pass(1000);
    a.saving.schedule('one two');
    await pass(5000);
    expect(a.sent).toEqual(['one']);
    a.finish();
    await pass(0);
    expect(a.sent).toEqual(['one', 'one two']);
    a.finish();
    await pass(0);
    expect(a.saving.status).toBe('saved');
  });
});

describe('a flush with nothing to save', () => {
  it('is no save under way, as a live join checks', async () => {
    const a = autosave();
    const flushing = a.saving.flush();
    expect(a.saving.isSaving()).toBe(false);
    await flushing;
    expect(a.tried).toEqual([]);
  });
});
