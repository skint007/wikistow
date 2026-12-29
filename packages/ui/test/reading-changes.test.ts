import { newPayload, taskItems } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import {
  leftOut,
  applyChanges,
  flushChanges,
  flushesUnderway,
  holding,
  inTurn,
  leftOutcome,
  madeIn,
  pageFlushing,
  publicLinkHint,
  readingNotices,
  ReadingQueue,
  onlyTicked,
  tickedBack,
  readingRights,
  showing,
  type FlushOperations,
  type Flushed,
  type MadeOn,
  type ReadingChange,
  ShownBodies,
} from '../src/page/reading-changes-model.ts';

const LIST = '---\nservings: 4\n---\n- [ ] milk\n- [ ] bread\n- [x] eggs\n';

/** The change ticking (or not) the task `line` where it is in `markdown`. */
function task(markdown: string, line: string, checked: boolean): ReadingChange {
  const item = taskItems(markdown).find((found) => found.line === line);
  if (!item) throw new Error(`No task “${line}”`);
  return { kind: 'task', offset: item.offset, line, checked };
}

// Two sections that each hold a `Call` task, and the page with them swapped,
// Bob's `Call` now starting where Mum's did (#703).
const CALLS = '## Mum\n- [ ] Call\n- [ ] Tidy\n\n## Bob\n- [ ] Call\n';
const swap = (markdown: string) => {
  const [mum = '', bob = ''] = markdown.split('\n\n');
  return `${bob.trimEnd()}\n\n${mum}\n`;
};

/** The tick of the `nth` task `line` in `shown`, the text it was clicked in, as the page queues it. */
function tickIn(shown: string, line: string, nth: number): ReadingChange {
  const item = taskItems(shown).filter((found) => found.line === line)[nth];
  if (!item) throw new Error(`No task “${line}” number ${nth}`);
  return madeIn({ kind: 'task', offset: item.offset, line, checked: true }, shown, shown);
}

const REPEATED =
  'The task “Call” is on the page more than once, and the page changed since it was checked off.';

/** `tick` as a flush says it left it out: without the page's text, which mustn't stay with it. */
function leftOutTick(tick: ReadingChange) {
  if (tick.kind !== 'task') throw new Error('Not a tick');
  const { madeIn: _, ...rest } = tick;
  return { change: rest, reason: REPEATED };
}

const stale = () => new ApiError(409, 'stale-head', 'Someone saved since you loaded the page');

/**
 * A page's draft and publication in memory: each save or publish a new
 * revision, refused as `stale-head` when its base isn't the head, as the
 * server refuses it. `before` runs ahead of each save, as someone else
 * saving or publishing meanwhile.
 */
function server(markdown: string, { draftChanges = false } = {}) {
  let next = 1;
  const revisions = new Map<string, string>([['d0', markdown]]);
  const state = {
    draftHead: 'd0' as string | null,
    publishedHead: 'p0' as string | null,
    draftChanges,
    published: [] as string[],
    saves: 0,
    publicLink: false,
  };
  let before: (() => void) | null = null;
  const operations: FlushOperations = {
    heads: async () => ({ ...state }),
    openDraft: async (id) => revisions.get(id) ?? '',
    saveDraft: async (basedOn, text) => {
      before?.();
      if (basedOn !== state.draftHead) throw stale();
      state.saves++;
      const id = `d${next++}`;
      revisions.set(id, text);
      state.draftHead = id;
      return id;
    },
    publish: async ({ draftHead, publishedHead }) => {
      if (draftHead !== state.draftHead || publishedHead !== state.publishedHead) throw stale();
      state.publishedHead = `p${next++}`;
      state.published.push(revisions.get(draftHead) ?? '');
      state.draftChanges = false;
      return state.publishedHead;
    },
    publicLink: async () => state.publicLink,
  };
  return {
    state,
    operations,
    draft: () => revisions.get(state.draftHead ?? '') ?? '',
    /** Someone else saves `text` as the draft, before the next save here. */
    savesFirst(text: (draft: string) => string, { publishes = false, times = 1 } = {}) {
      let left = times;
      before = () => {
        if (left-- <= 0) return;
        const id = `d${next++}`;
        revisions.set(id, text(revisions.get(state.draftHead ?? '') ?? ''));
        state.draftHead = id;
        if (publishes) state.publishedHead = `p${next++}`;
        else state.draftChanges = true;
      };
    },
  };
}

describe('who may change a page while reading it', () => {
  const heads = { draftHead: 'd1', publishedHead: 'p1', publishedCount: 1, draftChanges: false };
  const editor = { role: 'editor', canPublish: true } as const;
  const rights = (over: Partial<Parameters<typeof readingRights>[0]>) =>
    readingRights({
      viewer: editor,
      heads,
      view: 'published',
      revision: 'p1',
      publicLink: false,
      ...over,
    });

  it('is an editor who can publish, on the latest publication, its draft without changes', () => {
    expect(rights({})).toEqual({ allowed: true });
    expect(rights({ viewer: { role: 'owner', canPublish: true } })).toEqual({ allowed: true });
  });

  it('waits on this device offline, behind nothing else, links not known checked as it goes (#695)', () => {
    expect(rights({ offline: true })).toEqual({ allowed: true });
    expect(rights({ offline: true, publicLink: null })).toEqual({ allowed: true });
    expect(rights({ offline: true, publicLink: true })).toEqual({
      allowed: false,
      hint: publicLinkHint(),
    });
    expect(rights({ offline: true, waiting: 'changed' })).toMatchObject({ allowed: false });
  });

  it('says a reason of its own for a change left out in the language shown when read', async () => {
    const dropped = leftOut({ kind: 'task', offset: 0, line: '- [ ] jam', checked: true }, () =>
      i18n.t('reading.leftOut.elsewhere', { ns: 'page' }),
    );
    await i18n.changeLanguage('de');
    try {
      expect(dropped.reason).toBe('Die Seite wurde inzwischen anderswo geändert.');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says its hint in the language shown when it is read, not when it was worked out', async () => {
    const pinned = rights({ pinned: true });
    await i18n.changeLanguage('de');
    try {
      expect(pinned.allowed ? null : pinned.hint).toMatch(/^Öffne die neueste Version/);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('is nobody else, with a hint saying why where there is one to give', () => {
    expect(rights({ viewer: { role: 'reader', canPublish: false } })).toEqual({
      allowed: false,
      hint: null,
    });
    expect(rights({ view: 'draft', revision: 'd1' })).toEqual({ allowed: false, hint: null });
    expect(rights({ viewer: { role: 'editor', canPublish: false } })).toEqual({
      allowed: false,
      hint: 'Open the draft to check this off: you can’t publish this page',
    });
    expect(rights({ heads: { ...heads, draftChanges: true } })).toEqual({
      allowed: false,
      hint: 'Open the draft to check this off: it has unpublished changes',
    });
    // A discard left the draft as the publication, on the server's word only
    // (#978): still refused, as a tick would publish the whole draft, but
    // without saying it has changes the page no longer shows.
    expect(rights({ heads: { ...heads, draftChanges: true, draftRestored: true } })).toEqual({
      allowed: false,
      hint: 'Open the draft to check this off: it was restored, and this app can’t confirm it matches what readers see',
    });
    expect(rights({ heads: { ...heads, draftRestored: true } })).toEqual({ allowed: true });
    expect(rights({ revision: 'p0' })).toMatchObject({ allowed: false, hint: /older version/ });
    // Named by the address, it stays that version once a tick publishes.
    expect(rights({ pinned: true })).toEqual({
      allowed: false,
      hint: 'Open the latest version to check this off',
    });
    // A public link a publish would end without asking, or links not yet known.
    expect(rights({ publicLink: true })).toEqual({ allowed: false, hint: publicLinkHint() });
    expect(rights({ publicLink: null })).toEqual({ allowed: false, hint: null });
    expect(rights({ publicLink: true, viewer: { role: 'reader', canPublish: false } })).toEqual({
      allowed: false,
      hint: null,
    });
    expect(rights({ heads: { ...heads, draftHead: null } })).toMatchObject({
      allowed: false,
      hint: /copy of another page/,
    });
  });
});

describe('changes made in a page’s Markdown', () => {
  it('are made in order, each once however often it is asked', () => {
    const changes = [
      task(LIST, 'milk', true),
      task(LIST, 'eggs', false),
      task(LIST, 'milk', true),
      { kind: 'property', key: 'servings', value: 6 } as const,
    ];
    expect(applyChanges(LIST, changes)).toEqual({
      markdown: '---\nservings: 6\n---\n- [x] milk\n- [ ] bread\n- [ ] eggs\n',
      dropped: [],
    });
  });

  it('find a property by its name as a reference does, or add it', () => {
    const page = '---\nCook Time: 20\n---\nBody\n';
    expect(
      applyChanges(page, [
        { kind: 'property', key: 'cook_time', value: 25 },
        { kind: 'property', key: 'servings', value: 2 },
      ]).markdown,
    ).toBe('---\nCook Time: 25\nservings: 2\n---\nBody\n');
  });

  it('leave out what no longer applies, saying why', () => {
    const changes = [
      task(LIST, 'bread', true),
      { kind: 'property', key: 'notes', value: 'x' } as const,
    ];
    const { markdown, dropped } = applyChanges('---\nnotes: |\n  a\n---\n- [ ] milk\n', changes);
    expect(markdown).toBe('---\nnotes: |\n  a\n---\n- [ ] milk\n');
    expect(dropped.map(({ reason }) => reason)).toEqual([
      'The task “bread” isn’t on the page anymore.',
      expect.stringMatching(/^notes couldn’t be changed: /),
    ]);
  });

  it('says its own words for a change left out in the language shown when told', async () => {
    const { dropped } = applyChanges('---\nnotes: |\n  a\n---\n', [
      { kind: 'property', key: 'notes', value: 'x' },
    ]);
    await i18n.changeLanguage('de');
    try {
      expect(dropped[0]?.reason).toMatch(/^notes konnte nicht geändert werden: /);
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('a flush', () => {
  it('saves every change as one draft and publishes it as one version', async () => {
    const page = server(LIST);
    const flushed = await flushChanges(page.operations, [
      task(LIST, 'milk', true),
      task(LIST, 'bread', true),
    ]);
    expect(flushed).toEqual({ outcome: 'published', dropped: [] });
    expect(page.state.saves).toBe(1);
    expect(page.state.published).toEqual([
      '---\nservings: 4\n---\n- [x] milk\n- [x] bread\n- [x] eggs\n',
    ]);
  });

  it('saves and publishes nothing when the page is already as asked', async () => {
    const page = server(LIST);
    const flushed = await flushChanges(page.operations, [
      task(LIST, 'eggs', true),
      task(LIST, 'milk', true),
      task(LIST, 'milk', false),
    ]);
    expect(flushed).toEqual({ outcome: 'unchanged', dropped: [] });
    expect(page.state.saves).toBe(0);
  });

  it('saves nothing for a box written `[X]` unticked and ticked again, back as `[x]` (#700)', async () => {
    const written = '- [X] milk\n- [ ] eggs\n';
    const page = server(written);
    const flushed = await flushChanges(page.operations, [
      task(written, 'milk', false),
      task(written, 'milk', true),
    ]);
    expect(flushed).toEqual({ outcome: 'unchanged', dropped: [] });
    expect(page.state.saves).toBe(0);
    // A property set from `X` to `x` is a change all the same.
    const sized = '---\nsize: X\n---\n- [ ] milk\n';
    const other = server(sized);
    await flushChanges(other.operations, [{ kind: 'property', key: 'size', value: 'x' }]);
    expect(other.state.saves).toBe(1);
  });

  it('only saves to the draft, never publishing it, when the draft has changes of its own', async () => {
    const draft = `${LIST}\nMy own edit.\n`;
    const page = server(draft, { draftChanges: true });
    expect(await flushChanges(page.operations, [task(LIST, 'milk', true)])).toEqual({
      outcome: 'in-draft',
      dropped: [],
    });
    expect(page.draft()).toBe(`${LIST.replace('[ ] milk', '[x] milk')}\nMy own edit.\n`);
    expect(page.state.published).toEqual([]);
  });

  it('only saves to the draft after a discard, as on main: the server can’t vouch for a restore (#978)', async () => {
    const page = server(LIST, { draftChanges: true });
    const operations: FlushOperations = {
      ...page.operations,
      heads: async () => ({ ...(await page.operations.heads()), draftRestored: true }),
    };
    expect(await flushChanges(operations, [task(LIST, 'milk', true)])).toEqual({
      outcome: 'in-draft',
      dropped: [],
    });
    expect(page.state.published).toEqual([]);
  });

  it('starts again on the newer draft when someone saved meanwhile, then leaves it in the draft', async () => {
    const page = server(LIST);
    page.savesFirst((text) => `- [ ] butter\n${text.replace('---\nservings: 4\n---\n', '')}`);
    expect(await flushChanges(page.operations, [task(LIST, 'bread', true)])).toEqual({
      outcome: 'in-draft',
      dropped: [],
    });
    // Their line kept, and the tick made on the task by its text.
    expect(page.draft()).toBe('- [ ] butter\n- [ ] milk\n- [x] bread\n- [x] eggs\n');
    expect(page.state.published).toEqual([]);
  });

  it('publishes on the newer publication when someone published meanwhile', async () => {
    const page = server(LIST);
    page.savesFirst((text) => text.replace('- [x] eggs', '- [x] eggs\n- [ ] jam'), {
      publishes: true,
    });
    expect((await flushChanges(page.operations, [task(LIST, 'milk', true)])).outcome).toBe(
      'published',
    );
    expect(page.state.published).toEqual([
      '---\nservings: 4\n---\n- [x] milk\n- [ ] bread\n- [x] eggs\n- [ ] jam\n',
    ]);
  });

  it('gives up after a few tries when someone keeps saving first', async () => {
    const page = server(LIST);
    page.savesFirst((text) => text, { publishes: true, times: 10 });
    await expect(flushChanges(page.operations, [task(LIST, 'milk', true)])).rejects.toMatchObject({
      code: 'stale-head',
    });
  });

  it('keeps the changes in the draft when the publication moved after the save', async () => {
    const page = server(LIST);
    const publish = page.operations.publish;
    page.operations.publish = async (_expected, change) => {
      page.state.publishedHead = 'p-other';
      return publish({ draftHead: page.state.draftHead ?? '', publishedHead: 'p0' }, change);
    };
    expect((await flushChanges(page.operations, [task(LIST, 'milk', true)])).outcome).toBe(
      'in-draft',
    );
    expect(page.draft()).toContain('- [x] milk');
  });

  it('says a change is in the draft when a publish failed after its save, and the draft has it', async () => {
    const page = server(LIST);
    const publish = page.operations.publish;
    page.operations.publish = async () => {
      throw new Error('offline');
    };
    await expect(flushChanges(page.operations, [task(LIST, 'milk', true)])).rejects.toThrow(
      'offline',
    );
    // The save stood: the draft now has the tick, and changes of its own.
    page.state.draftChanges = true;
    page.operations.publish = publish;
    expect(await flushChanges(page.operations, [task(LIST, 'milk', true)])).toEqual({
      outcome: 'in-draft',
      dropped: [],
    });
    expect(page.state.published).toEqual([]);
    // Left out altogether, it is unchanged.
    expect(
      (
        await flushChanges(page.operations, [
          { kind: 'task', offset: 0, line: 'jam', checked: true },
        ])
      ).outcome,
    ).toBe('unchanged');
  });

  it('leaves the changes in the draft, unpublished, when the page has a public link by then', async () => {
    const page = server(LIST);
    page.state.publicLink = true;
    const flushed = await flushChanges(page.operations, [task(LIST, 'milk', true)]);
    expect(flushed).toEqual({ outcome: 'in-draft', dropped: [], publicLink: true });
    expect(page.draft()).toContain('- [x] milk');
    expect(page.state.published).toEqual([]);
    expect(
      readingNotices({ changes: [], saving: false, error: null, last: flushed, before: null }),
    ).toEqual([
      'This page has a public link, so your change went into the draft: publish it from there.',
    ]);
  });

  it('reports what it left out', async () => {
    const page = server(LIST);
    const flushed = await flushChanges(page.operations, [
      { kind: 'task', offset: 0, line: 'jam', checked: true },
      task(LIST, 'milk', true),
    ]);
    expect(flushed.outcome).toBe('published');
    expect(flushed.dropped).toEqual([
      {
        change: { kind: 'task', offset: 0, line: 'jam', checked: true },
        reason: 'The task “jam” isn’t on the page anymore.',
      },
    ]);
  });
});

describe('a flush of a tick on a line two tasks have (#703)', () => {
  it('leaves it out where someone swapped their sections between the click and the flush', async () => {
    const swapped = swap(CALLS);
    expect(swapped.indexOf('- [ ] Call')).toBe(CALLS.indexOf('- [ ] Call'));
    for (const publishes of [false, true]) {
      const page = server(CALLS);
      // Saved by someone after the click: the flush starts again on their text.
      page.savesFirst(swap, { publishes });
      const mums = tickIn(CALLS, 'Call', 0);
      const flushed = await flushChanges(page.operations, [mums]);
      expect(flushed).toEqual({ outcome: 'unchanged', dropped: [leftOutTick(mums)] });
      expect(flushed.dropped[0]?.change).not.toHaveProperty('madeIn');
      // Bob's `Call` stays as it was, and so does Mum's.
      expect(page.draft()).toBe(swapped);
      expect(page.state.published).toEqual([]);
    }
  });

  it('leaves it out where someone only ticked another task, but ticks one no other task shares', async () => {
    // Two sections may differ only in what is ticked, so a tick is a change like any other.
    const page = server(CALLS);
    page.savesFirst((draft) => draft.replace('- [ ] Tidy', '- [X] Tidy'), { publishes: true });
    const bobs = tickIn(CALLS, 'Call', 1);
    const tidy = { ...tickIn(CALLS, 'Tidy', 0), checked: false };
    expect(await flushChanges(page.operations, [bobs, tidy])).toEqual({
      outcome: 'published',
      dropped: [leftOutTick(bobs)],
    });
    expect(page.state.published).toEqual([
      '## Mum\n- [ ] Call\n- [ ] Tidy\n\n## Bob\n- [ ] Call\n',
    ]);
  });

  it('ticks the one clicked where nothing changed since', async () => {
    const page = server(CALLS);
    expect(await flushChanges(page.operations, [tickIn(CALLS, 'Call', 1)])).toEqual({
      outcome: 'published',
      dropped: [],
    });
    expect(page.state.published).toEqual([
      '## Mum\n- [ ] Call\n- [ ] Tidy\n\n## Bob\n- [x] Call\n',
    ]);
  });

  it('ticks the one clicked after a batch left a box written `[X]` as it was (#700)', async () => {
    const written = CALLS.replace('- [ ] Tidy', '- [X] Tidy');
    const page = server(written);
    const tidy = (checked: boolean) => ({ ...tickIn(written, 'Tidy', 0), checked });
    // Unticked and ticked again: nothing saved, though the page showed `[x]` meanwhile.
    const first = [tidy(false), tidy(true)];
    expect(await flushChanges(page.operations, first)).toEqual({
      outcome: 'unchanged',
      dropped: [],
    });
    const shown = applyChanges(written, first).markdown;
    expect(shown).toBe(CALLS.replace('- [ ] Tidy', '- [x] Tidy'));
    expect(await flushChanges(page.operations, [tickIn(shown, 'Call', 0)])).toEqual({
      outcome: 'published',
      dropped: [],
    });
    expect(page.state.published).toEqual([written.replace('- [ ] Call', '- [x] Call')]);
  });

  it('ticks each clicked in a batch, a value set before them included', async () => {
    const page = server(CALLS);
    const size = { kind: 'property', key: 'size', value: 'big' } as const;
    // Shown with the value set, then with Bob's `Call` ticked.
    const sized = applyChanges(CALLS, [size]).markdown;
    const bobs = tickIn(sized, 'Call', 1);
    const mums = tickIn(applyChanges(sized, [bobs]).markdown, 'Call', 0);
    expect(await flushChanges(page.operations, [size, bobs, mums])).toEqual({
      outcome: 'published',
      dropped: [],
    });
    expect(page.state.published).toEqual([
      '---\nsize: big\n---\n## Mum\n- [x] Call\n- [ ] Tidy\n\n## Bob\n- [x] Call\n',
    ]);
  });
});

// Each runs on fake timers, the queue at its own pace: three seconds after
// the last change, fifteen at most after the first.
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Let `ms` pass, running the timers and promises due meanwhile. */
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A queue whose flush records what it gets, and finishes once `finish()` is called. */
function queue() {
  const flushes: ReadingChange[][] = [];
  const made: (MadeOn | null)[][] = [];
  let finish: (result?: Error | Flushed) => void = () => {};
  const reading = new ReadingQueue(async (changes, on) => {
    flushes.push([...changes]);
    made.push([...on]);
    const result = await new Promise<Error | Flushed | undefined>((resolve) => (finish = resolve));
    if (result instanceof Error) throw result;
    return result ?? ({ outcome: 'published', dropped: [] } satisfies Flushed);
  });
  return { reading, flushes, made, finish: (result?: Error | Flushed) => finish(result) };
}

const tick = (line: string): ReadingChange => ({ kind: 'task', offset: 0, line, checked: true });

describe('a page’s queue', () => {
  it('flushes once changes pause, all of them together, keeping them shown until it is done', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    await pass(2000);
    q.reading.add(tick('b'));
    await pass(2999);
    expect(q.flushes).toEqual([]);
    expect(q.reading.busy()).toBe(true);
    expect(readingNotices(q.reading.get())).toEqual(['Publishing your changes…']);
    await pass(1);
    expect(q.flushes).toEqual([[tick('a'), tick('b')]]);
    expect(q.reading.get()).toMatchObject({ saving: true, changes: [{}, {}] });
    q.finish();
    await pass(0);
    expect(q.reading.get()).toMatchObject({ saving: false, changes: [] });
    expect(q.reading.busy()).toBe(false);
    expect(readingNotices(q.reading.get())).toEqual(['Your changes are published.']);
  });

  it('flushes at most fifteen seconds after the first change, however often they come', async () => {
    const q = queue();
    for (let i = 0; i < 7; i++) {
      q.reading.add(tick(String(i)));
      await pass(2000);
    }
    expect(q.flushes).toEqual([]);
    q.reading.add(tick('7'));
    await pass(1000);
    expect(q.flushes).toHaveLength(1);
    expect(q.flushes[0]).toHaveLength(8);
  });

  it('keeps changes made during a flush for the next, on their own timer', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    await pass(3000);
    q.reading.add(tick('b'));
    await pass(2999);
    q.finish();
    await pass(0);
    // Its timer hasn't run out: it waits for it.
    expect(q.flushes).toEqual([[tick('a')]]);
    expect(readingNotices(q.reading.get())).toEqual(['Publishing your changes…']);
    await pass(1);
    expect(q.flushes).toEqual([[tick('a')], [tick('b')]]);
    q.finish();
    await pass(0);
    expect(q.reading.get().changes).toEqual([]);
  });

  it('flushes at once after a flush the next one’s timer ran out during', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    await pass(3000);
    q.reading.add(tick('b'));
    await pass(5000);
    expect(q.flushes).toEqual([[tick('a')]]);
    // Made while the timer's flush waits: it goes with it.
    q.reading.add(tick('c'));
    q.finish();
    await pass(0);
    expect(q.flushes).toEqual([[tick('a')], [tick('b'), tick('c')]]);
    q.finish();
    await pass(0);
    expect(q.reading.get().changes).toEqual([]);
    await pass(15_000);
    expect(q.flushes).toHaveLength(2);
  });

  // On the device, a change made on a draft another tab changed since is left out (#700).
  it('gives each change with what it was made on, kept from the click', async () => {
    const q = queue();
    const on = { version: 7, publishedOn: 'p1' };
    q.reading.add(tick('a'), on);
    q.reading.add(tick('b'));
    await pass(3000);
    expect(q.made).toEqual([[on, null]]);
    q.finish();
    await pass(0);
  });

  it('flushes at once as the person leaves, then what came meanwhile', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    const leaving = q.reading.flush();
    await pass(0);
    q.reading.add(tick('b'));
    q.finish();
    await pass(0);
    expect(q.flushes).toEqual([[tick('a')], [tick('b')]]);
    q.finish();
    await leaving;
    expect(q.reading.get().changes).toEqual([]);
  });

  it('keeps the changes when a flush fails, saying why, and tries them again with the next', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    const flushing = q.reading.flush();
    await pass(0);
    q.finish(new Error('offline'));
    await flushing;
    expect(q.reading.get()).toMatchObject({ saving: false, changes: [{ change: tick('a') }] });
    expect(q.reading.busy()).toBe(true);
    expect(readingNotices(q.reading.get())).toEqual(['Couldn’t save your change: offline']);
    q.reading.add(tick('b'));
    await pass(3000);
    expect(q.flushes.at(-1)).toEqual([tick('a'), tick('b')]);
  });

  it('drops what failed as the person turns to the draft, and forgets how the last flush went', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    const flushing = q.reading.flush();
    await pass(0);
    q.finish(new Error('offline'));
    await flushing;
    q.reading.discard();
    expect(q.reading.get().changes).toEqual([]);
    await pass(10_000);
    expect(q.flushes).toHaveLength(1);
    expect(readingNotices(q.reading.get())).toEqual(['Couldn’t save your change: offline']);
    q.reading.forget();
    expect(readingNotices(q.reading.get())).toEqual([]);
  });
});

// The open vault's, as each session has its own.
const session = {};

describe('a page’s flushes', () => {
  it('run one after another, even from two queues, while other pages’ don’t wait', async () => {
    const order: string[] = [];
    let first: () => void = () => {};
    const a1 = inTurn(session, 'page-a', async () => {
      order.push('a1 starts');
      await new Promise<void>((resolve) => (first = resolve));
      order.push('a1 ends');
    });
    const a2 = inTurn(session, 'page-a', async () => void order.push('a2 starts'));
    const b = inTurn(session, 'page-b', async () => void order.push('b starts'));
    const running = pageFlushing(session, 'page-a');
    expect(running).toBeDefined();
    await pass(0);
    expect(order).toEqual(['a1 starts', 'b starts']);
    first();
    await Promise.all([a1, a2, b]);
    expect(order).toEqual(['a1 starts', 'b starts', 'a1 ends', 'a2 starts']);
    // Settled once every flush of the page has, and then none runs.
    await running;
    await pass(0);
    expect(pageFlushing(session, 'page-a')).toBeUndefined();
    // One that failed holds up nothing after it.
    await expect(
      inTurn(session, 'page-a', async () => Promise.reject(new Error('offline'))),
    ).rejects.toThrow();
    expect(await inTurn(session, 'page-a', async () => 'next')).toBe('next');
  });
});

describe('a save the server never answers', () => {
  it('holds up nothing of the session after it, a lock or the same page (#1654)', async () => {
    let answer: () => void = () => {};
    const never = new Promise<void>((resolve) => (answer = resolve));
    const before = {};
    const after = {};
    const old = holding(
      before,
      inTurn(before, 'page-n', () => never),
    );
    expect(flushesUnderway(before)).not.toBeNull();
    expect(flushesUnderway(after)).toBeNull();
    expect(pageFlushing(after, 'page-n')).toBeUndefined();
    expect(await inTurn(after, 'page-n', async () => 'saved')).toBe('saved');
    // Closing the app asks about any session's.
    expect(flushesUnderway()).not.toBeNull();
    answer();
    await old;
    await flushesUnderway();
    expect(flushesUnderway()).toBeNull();
  });
});

describe('flushes of pages the person left', () => {
  it('are waited for, every page’s, until none runs', async () => {
    expect(flushesUnderway()).toBeNull();
    let done: () => void = () => {};
    const left = inTurn(
      session,
      'page-left',
      () => new Promise<void>((resolve) => (done = resolve)),
    );
    const other = inTurn(session, 'page-other', async () => {});
    const underway = flushesUnderway();
    expect(underway).not.toBeNull();
    let settled = false;
    void underway?.then(() => (settled = true));
    await pass(0);
    expect(settled).toBe(false);
    done();
    await Promise.all([left, other, underway]);
    await pass(0);
    expect(settled).toBe(true);
    expect(flushesUnderway()).toBeNull();
  });

  it('are still told after the person turns straight to the draft, until a flush of this visit', async () => {
    leftOutcome('page-z', {
      last: { outcome: 'in-draft', dropped: [] },
      error: null,
    });
    const back = queue();
    const end = showing('page-z', back.reading);
    // As the draft opens: what this visit said goes, what was told before stays.
    back.reading.forget();
    expect(readingNotices(back.reading.get())).toEqual([
      'Your change went into the draft: publish it to show it.',
    ]);
    back.reading.add(tick('a'));
    const flushing = back.reading.flush();
    await pass(0);
    back.finish();
    await flushing;
    back.reading.forget();
    expect(readingNotices(back.reading.get())).toEqual([]);
    end();
  });

  it('wait for a batch a flush chains behind itself, which starts only once that one settles', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    await pass(3000);
    q.reading.add(tick('b'));
    // Leaving while the first runs: the second waits for it, then runs.
    const left = holding(session, q.reading.flush());
    const underway = flushesUnderway();
    let settled = false;
    void underway?.then(() => (settled = true));
    q.finish();
    await pass(0);
    expect(q.flushes).toEqual([[tick('a')], [tick('b')]]);
    expect(settled).toBe(false);
    q.finish();
    await left;
    await pass(0);
    expect(settled).toBe(true);
    expect(flushesUnderway()).toBeNull();
  });

  it('are told while the queue showing the page saves, and still once its flush is done', async () => {
    const q = queue();
    q.reading.add(tick('a'));
    const flushing = q.reading.flush();
    await pass(0);
    q.reading.told({ last: null, error: new Error('offline') });
    expect(readingNotices(q.reading.get())).toEqual([
      'Publishing your changes…',
      'Couldn’t save your change: offline',
    ]);
    q.finish();
    await flushing;
    expect(readingNotices(q.reading.get())).toEqual([
      'Your changes are published.',
      'Couldn’t save your change: offline',
    ]);
    // Until a flush of this visit starts after it.
    q.reading.add(tick('b'));
    const next = q.reading.flush();
    await pass(0);
    q.finish();
    await next;
    expect(readingNotices(q.reading.get())).toEqual(['Your changes are published.']);
  });

  it('tell how they went to the page as it shows again, or at once if it shows now', () => {
    const failed = { last: null, error: new Error('offline') };
    leftOutcome('page-x', failed);
    const back = queue();
    const ended = showing('page-x', back.reading);
    expect(readingNotices(back.reading.get())).toEqual(['Couldn’t save your change: offline']);
    // Told once: showing the page again later says nothing of it.
    ended();
    const later = queue();
    showing('page-x', later.reading)();
    expect(readingNotices(later.reading.get())).toEqual([]);

    const shown = queue();
    const end = showing('page-y', shown.reading);
    leftOutcome('page-y', {
      last: { outcome: 'in-draft', dropped: [], publicLink: true },
      error: null,
    });
    expect(readingNotices(shown.reading.get())).toEqual([
      'This page has a public link, so your change went into the draft: publish it from there.',
    ]);
    end();
  });
});

describe('what the queue says', () => {
  const state = { changes: [], saving: false, error: null, before: null };
  it('tells of changes that went into the draft, and of those left out', () => {
    expect(
      readingNotices({
        ...state,
        last: {
          outcome: 'in-draft',
          dropped: [{ change: tick('a'), reason: 'The task “a” isn’t on the page anymore.' }],
        },
      }),
    ).toEqual([
      'Your change went into the draft: publish it to show it.',
      'A change was left out. The task “a” isn’t on the page anymore.',
    ]);
    expect(readingNotices({ ...state, last: null })).toEqual([]);
  });
});

describe('an offline draft made only of ticks (#695)', () => {
  const payload = newPayload({ title: 'Shopping', markdown: '- [ ] milk\n- [ ] eggs\n' });
  it('is the publication with tasks ticked or not, and nothing else', () => {
    expect(onlyTicked(payload, { ...payload, markdown: '- [x] milk\n- [ ] eggs\n' })).toBe(true);
    expect(onlyTicked(payload, { ...payload, markdown: '- [x] milk\n- [ ] eggs\nbread\n' })).toBe(
      false,
    );
    expect(onlyTicked(payload, { ...payload, title: 'Shops' })).toBe(false);
  });

  it('is back as it was once each box is as it was, `[X]` ticked again as `[x]` (#700)', () => {
    const big = { ...payload, markdown: '- [X] milk\n- [ ] eggs\n' };
    const again = applyChanges(big.markdown, [
      { kind: 'task', offset: 0, line: 'milk', checked: false },
      { kind: 'task', offset: 0, line: 'milk', checked: true },
    ]).markdown;
    expect(again).toBe('- [x] milk\n- [ ] eggs\n');
    expect(tickedBack(big, { ...big, markdown: again })).toBe(true);
    expect(tickedBack(big, { ...big, markdown: '- [ ] milk\n- [ ] eggs\n' })).toBe(false);
    expect(tickedBack(big, { ...big, title: 'Shops' })).toBe(false);
  });

  // As the device's draft is ticked: in the text this device keeps for the page.
  it('leaves out a tick on a line two tasks have, where the draft swapped them since the click (#703)', () => {
    const mums = tickIn(CALLS, 'Call', 0);
    expect(applyChanges(swap(CALLS), [mums])).toEqual({
      markdown: swap(CALLS),
      dropped: [leftOutTick(mums)],
    });
    // In the text it was clicked in, its own ticks since included, it holds.
    const bobs = tickIn(CALLS, 'Call', 1);
    expect(
      applyChanges(CALLS, [bobs, tickIn(applyChanges(CALLS, [bobs]).markdown, 'Call', 0)]),
    ).toEqual({
      markdown: '## Mum\n- [x] Call\n- [ ] Tidy\n\n## Bob\n- [x] Call\n',
      dropped: [],
    });
  });

  // A box in code that now starts where a task was is left out (#700).
  it('ticks only a task item, never a box in code that starts where one was', () => {
    const bread = { kind: 'task', offset: 11, line: 'bread', checked: true } as const;
    expect(applyChanges('- [ ] milk\n- [ ] bread\n', [bread]).markdown).toBe(
      '- [ ] milk\n- [x] bread\n',
    );
    const fenced = '```\nxxxxxx\n- [ ] bread\n```\n';
    expect(applyChanges(fenced, [bread])).toEqual({
      markdown: fenced,
      dropped: [{ change: bread, reason: 'The task “bread” isn’t on the page anymore.' }],
    });
  });
});

describe('the bodies a page showed as this person’s changes were made (#728)', () => {
  const read = '---\ntitle: Calls\n---\n- [ ] Call\n- [ ] Call\n';
  const first: ReadingChange = {
    kind: 'task',
    offset: read.indexOf('- [ ] Call'),
    line: 'Call',
    checked: true,
  };
  const then: ReadingChange = {
    kind: 'task',
    offset: read.lastIndexOf('- [ ] Call'),
    line: 'Call',
    checked: true,
  };
  const set: ReadingChange = { kind: 'property', key: 'title', value: 'Phone calls' };

  it('are the body read and each with the queued changes made, in order', () => {
    const shown = new ShownBodies();
    shown.see(read, [first, then, set]);
    expect(shown.has('- [ ] Call\n- [ ] Call\n')).toBe(true);
    expect(shown.has('- [x] Call\n- [ ] Call\n')).toBe(true);
    expect(shown.has('- [x] Call\n- [x] Call\n')).toBe(true);
    expect(shown.has('- [ ] Call\n- [x] Call\n')).toBe(false);
  });

  it('stay as a flush of them publishes, and go as a text not of this person’s making comes', () => {
    const shown = new ShownBodies();
    shown.see(read, [first]);
    shown.see(read, [first, then]);
    // The flush published the first tick, and the second waits.
    const published = applyChanges(read, [first]).markdown;
    shown.see(published, [then]);
    expect(shown.has('- [ ] Call\n- [ ] Call\n')).toBe(true);
    // Another tab ticked the second only: it differs only in what is ticked, but isn't one shown.
    shown.see('- [ ] Call\n- [x] Call\n', []);
    expect(shown.has('- [ ] Call\n- [ ] Call\n')).toBe(false);
    expect(shown.has('- [ ] Call\n- [x] Call\n')).toBe(true);
  });

  it('keep the first however many are ticked one after another', () => {
    const page = Array.from({ length: 40 }, () => '- [ ] Call\n').join('');
    const shown = new ShownBodies();
    const ticks: ReadingChange[] = [];
    for (let at = 0; at < 40; at++) {
      ticks.push({ kind: 'task', offset: at * 11, line: 'Call', checked: true });
      shown.see(page, [...ticks]);
    }
    expect(shown.has(page)).toBe(true);
    expect(shown.has(page.replaceAll('[ ]', '[x]'))).toBe(true);
    expect(shown.has(page.replace('[ ]', '[X]'))).toBe(false);
  });
});
