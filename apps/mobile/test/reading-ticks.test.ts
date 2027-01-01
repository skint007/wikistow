import { ApiError } from '@wikistow/client/api';
import * as reading from '@wikistow/client/reading-changes';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  boxesOf,
  shownByTicks,
  shownWithTicks,
  forgetReading,
  flushOf,
  readingNotices,
  rightsHint,
  tapped,
  tickAvailable,
  tickedPublishOf,
  ticksQueued,
  ticksWaiting,
  undoOffered,
  undoneAlready,
  type FlushSteps,
} from '../src/reading-ticks.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const TEXT = '# Jobs\n\n- [ ] sow peas\n- [x] rake beds\n- [ ] water\n';
const SOW = TEXT.indexOf('- [ ] sow');
const RAKE = TEXT.indexOf('- [x] rake');
const shown = { mark: 'wl1', read: TEXT, shown: TEXT };
const ALLOWED = { allowed: true } as const;

describe('a box tapped while reading', () => {
  it('ticks the task the text shown has there, made in that text', () => {
    const result = tapped({ read: 'wl1', offset: SOW, checked: true }, shown, ALLOWED, reading);
    expect(result).toEqual({
      kind: 'change',
      change: {
        kind: 'task',
        offset: SOW,
        line: 'sow peas',
        checked: true,
        madeIn: { markdown: TEXT, repeated: false },
      },
    });
  });

  it('does nothing for a page drawn from another read, or a box no task has', () => {
    expect(tapped({ read: 'wl0', offset: SOW, checked: true }, shown, ALLOWED, reading)).toEqual({
      kind: 'none',
    });
    expect(tapped({ read: 'wl1', offset: 3, checked: true }, shown, ALLOWED, reading)).toEqual({
      kind: 'none',
    });
  });

  it('names only a task the text’s items have, not a task-shaped line in code', () => {
    const text = '```\n- [ ] sow peas\n```\n\n- [ ] sow peas\n';
    const inCode = text.indexOf('- [ ] sow');
    const tasks = { mark: 'wl1', read: text, shown: text };
    expect(tapped({ read: 'wl1', offset: inCode, checked: true }, tasks, ALLOWED, reading)).toEqual(
      {
        kind: 'none',
      },
    );
    expect(
      tapped(
        { read: 'wl1', offset: text.lastIndexOf('- [ ]'), checked: true },
        tasks,
        ALLOWED,
        reading,
      ).kind,
    ).toBe('change');
  });

  it('says why where it can’t be ticked', () => {
    const refused = { allowed: false, hint: 'Open the draft' } as const;
    expect(tapped({ read: 'wl1', offset: SOW, checked: true }, shown, refused, reading)).toEqual({
      kind: 'refused',
      hint: 'Open the draft',
    });
  });
});

describe('the boxes the page shows', () => {
  it('are the text shown’s, by where each item starts in the text read', () => {
    const ticked = reading.applyChanges(TEXT, [
      { kind: 'task', offset: SOW, line: 'sow peas', checked: true },
      { kind: 'task', offset: RAKE, line: 'rake beds', checked: false },
    ]).markdown;
    expect(boxesOf(TEXT, ticked, reading)).toEqual({
      [SOW]: true,
      [RAKE]: false,
      [TEXT.indexOf('- [ ] water')]: false,
    });
  });
});

describe('who may tick', () => {
  const page = {
    viewer: { role: 'editor', canPublish: true } as const,
    heads: { draftHead: 'd1', publishedHead: 'p1', draftChanges: false, draftRestored: false },
    view: 'published' as const,
    revision: 'p1',
    publicLink: false,
    hint: rightsHint(words),
  };

  it('waits behind another change waiting on the phone, in the phone’s words', () => {
    const rights = reading.readingRights({ ...page, available: tickAvailable(true, words) });
    expect(rights).toEqual({ allowed: false, hint: words.reading.sendsFirst });
    expect(reading.readingRights({ ...page, available: tickAvailable(false, words) })).toEqual({
      allowed: true,
    });
  });

  it('says why in the phone’s words', () => {
    const rights = reading.readingRights({
      ...page,
      publicLink: true,
      available: tickAvailable(false, words),
    });
    expect(rights.allowed === false && rights.hint).toBe(words.reading.hintPublicLink);
  });
});

describe('what the queue says', () => {
  const quiet = { changes: [], saving: false, last: null, error: null, before: null };

  it('says it publishes, then that it did, and what it left out', () => {
    expect(readingNotices({ ...quiet, saving: true }, false, words, String)).toEqual([
      words.reading.publishing,
    ]);
    expect(readingNotices({ ...quiet, saving: true }, true, words, String)).toEqual([
      words.reading.savingHere,
    ]);
    const last = {
      outcome: 'published' as const,
      dropped: [
        { change: { kind: 'task' as const, offset: 0, line: 'a', checked: true }, reason: 'Gone.' },
      ],
    };
    expect(readingNotices({ ...quiet, last }, false, words, String)).toEqual([
      words.reading.published,
      'A change was left out. Gone.',
    ]);
  });
});

/** A page on a fake server: its heads, drafts and publications. */
function server(text: string) {
  const drafts = new Map([['d1', text]]);
  const heads = { draftHead: 'd1', publishedHead: 'p1' as string | null, draftChanges: false };
  const calls: string[] = [];
  let next = 1;
  let made = 0;
  const library = {
    loadPage: async () => ({ heads: { ...heads } }),
    openRevisionOf: async (_ctx: unknown, _page: unknown, _audience: unknown, id: string) => ({
      opened: { kind: 'current', payload: { markdown: drafts.get(id) } },
      region: { kind: 'owner' },
    }),
    saveDraft: async (_ctx: unknown, input: { basedOn: string; payload: { markdown: string } }) => {
      if (input.basedOn !== heads.draftHead) throw new ApiError(409, 'stale-head', 'moved');
      const id = `d${++next}`;
      drafts.set(id, input.payload.markdown);
      heads.draftHead = id;
      calls.push(`save ${id}`);
      return { revisionId: id };
    },
    publishPage: async () => {
      const id = `p${next}`;
      heads.publishedHead = id;
      calls.push(`publish ${id}`);
      return { revisionId: id };
    },
    publicLinks: async () => [],
    editing: {
      revisePayload: (opened: { payload: { markdown: string } }) => ({ ...opened.payload }),
      newRevisionId: () => `new${++made}`,
    },
  } as unknown as FlushSteps['library'];
  return { library, drafts, heads, calls };
}

describe('a flush of what was ticked', () => {
  const page = { spaceId: 'space-1', pageId: 'page-1' } as FlushSteps['page'];
  const sow = { kind: 'task' as const, offset: SOW, line: 'sow peas', checked: true };

  it('saves the draft and publishes it online, then shows the page again', async () => {
    const at = server(TEXT);
    let refreshed = 0;
    const flush = flushOf({
      ctx: {} as FlushSteps['ctx'],
      page,
      title: () => 'Jobs',
      library: at.library,
      reading,
      online: () => true,
      heads: () => undefined,
      words,
      refreshed: async () => {
        refreshed += 1;
      },
    });
    const flushed = await flush([sow], [null]);
    expect(flushed).toEqual({ outcome: 'published', dropped: [] });
    expect(at.calls).toEqual(['save d2', 'publish p2']);
    expect(at.drafts.get('d2')).toContain('- [x] sow peas');
    expect(refreshed).toBe(1);
  });

  it('shows the page again when the flush fails too', async () => {
    const at = server(TEXT);
    let refreshed = 0;
    const flush = flushOf({
      ctx: {} as FlushSteps['ctx'],
      page,
      title: () => 'Jobs',
      library: {
        ...at.library,
        saveDraft: async () => {
          throw new ApiError(403, 'forbidden', 'no');
        },
      } as FlushSteps['library'],
      reading,
      online: () => true,
      heads: () => undefined,
      words,
      refreshed: async () => {
        refreshed += 1;
      },
    });
    await expect(flush([sow], [null])).rejects.toThrow('no');
    expect(refreshed).toBe(1);
  });

  // As a lock on leaving the app gives them up: what was sent may have landed.
  describe('whose answer is lost (#1910)', () => {
    const lost = async () => {
      throw new ApiError(0, 'network', 'No answer');
    };
    const flushing = (over: object, { draftChanges = false, full = false } = {}) => {
      const at = server(TEXT);
      at.heads.draftChanges = draftChanges;
      const kept: unknown[] = [];
      const queue = {
        waiting: async () => [],
        // It published none of the person's ticks.
        ticksSent: {
          headsSince: (heads: unknown) => heads,
          saves: (_pageId: string, own: unknown) => own,
          publications: (own: unknown) => own,
        },
        saveTicked: async (save: unknown, publish: unknown) => {
          kept.push(['saveTicked', save, publish]);
          return 1;
        },
        publish: async (order: unknown) => {
          if (full) throw new Error('No room');
          kept.push(['publish', order]);
        },
      };
      const flush = flushOf({
        ctx: { keptContent: { queue } } as unknown as FlushSteps['ctx'],
        page: { ...page, pageId: 'page-lost' } as FlushSteps['page'],
        title: () => 'Jobs',
        library: { ...at.library, ...over } as FlushSteps['library'],
        reading,
        online: () => true,
        // As the screen loaded them, before this flush's own save.
        heads: () => ({ draftHead: 'd1', publishedHead: 'p1', draftChanges }) as never,
        words,
        refreshed: async () => {},
      });
      return { flush: () => flush([sow], [null]), kept };
    };
    const order = {
      page: { ...page, pageId: 'page-lost' },
      title: 'Jobs',
      publishedOn: 'p1',
      change: { ticked: 1, unticked: 0, properties: [] },
    };
    const save = {
      page: order.page,
      basedOn: 'd1',
      region: { kind: 'owner' },
      payload: { markdown: expect.stringContaining('- [x] sow peas') },
      seen: null,
      revisionId: 'new1',
    };

    it('keeps the save under the ID it was sent with, and its publish', async () => {
      const sent: unknown[] = [];
      const { flush, kept } = flushing({
        saveDraft: (_ctx: unknown, input: { revisionId?: string }) => {
          sent.push(input.revisionId);
          return lost();
        },
      });
      reading.ownSaves('page-lost').clear();
      expect(await flush()).toEqual({ outcome: 'on-device', dropped: [] });
      expect(kept).toEqual([['saveTicked', save, { ...order, draftHead: 'd1' }]]);
      expect(sent).toEqual([save.revisionId]);
      // Ticks made meanwhile, on the page with nothing waiting, go on top of it.
      expect(reading.ownSaves('page-lost').get(null)).toBe(1);
    });

    // Someone changed the draft since the page was shown: tried again, as before.
    it('keeps nothing where the draft has changes of its own', async () => {
      const { flush, kept } = flushing({ saveDraft: lost }, { draftChanges: true });
      await expect(flush()).rejects.toThrow('No answer');
      expect(kept).toEqual([]);
    });

    it('keeps the save too where it was answered and the publish wasn’t sent', async () => {
      const { flush, kept } = flushing({ publicLinks: lost });
      expect(await flush()).toEqual({ outcome: 'on-device', dropped: [] });
      expect(kept).toEqual([['saveTicked', save, { ...order, draftHead: 'd1' }]]);
    });

    it('keeps the save too where the publish fell silent before its request went', async () => {
      const { flush, kept } = flushing({ publishPage: lost });
      expect(await flush()).toEqual({ outcome: 'on-device', dropped: [] });
      expect(kept).toEqual([['saveTicked', save, { ...order, draftHead: 'd1' }]]);
    });

    // It may have landed: its own ID says so once it is sent again (#1913).
    it('keeps the publish under the ID it was sent with, once it was sent', async () => {
      const ids: unknown[] = [];
      const { flush, kept } = flushing({
        publishPage: async (
          _ctx: unknown,
          _page: unknown,
          how: { sending(): Promise<void>; revisionId: string },
        ) => {
          ids.push(how.revisionId);
          await how.sending();
          // Tried again, as after the keys moved on.
          await how.sending();
          return lost();
        },
      });
      reading.ownPublications('page-lost').clear();
      expect(await flush()).toEqual({ outcome: 'on-device', dropped: [] });
      expect(kept).toEqual([['publish', { ...order, draftHead: 'd2', revisionId: ids[0] }]]);
      // Ticks made on the publication before go on top of what it made.
      expect(reading.ownPublications('page-lost').get('p1')).toBe(ids[0]);
    });

    it('fails, as before, where the phone can’t keep the publish', async () => {
      const { flush } = flushing(
        {
          publishPage: async (_c: unknown, _p: unknown, how: { sending(): Promise<void> }) => {
            await how.sending();
            return lost();
          },
        },
        { full: true },
      );
      await expect(flush()).rejects.toThrow('No answer');
    });

    it('keeps ticks offline where a save refused as out of date is followed by silence', async () => {
      let reads = 0;
      const { flush, kept } = flushing({
        saveDraft: async () => {
          throw new ApiError(409, 'stale-head', 'moved');
        },
        openRevisionOf: async () => ({
          opened: {
            kind: 'current',
            payload: {
              format: { major: 1, minor: 1 },
              title: 'Jobs',
              markdown: TEXT,
              attachments: [],
              extensions: {},
            },
          },
          region: { kind: 'owner' },
        }),
        loadPage: async () => {
          reads += 1;
          if (reads > 1) return lost();
          return { heads: { draftHead: 'd1', publishedHead: 'p1', draftChanges: false } };
        },
      });
      expect((await flush())?.outcome).toBe('on-device');
      const [[, saved]] = kept as [[string, { revisionId?: string }]];
      expect(saved.revisionId).toBeUndefined();
    });
  });
});

describe('a page whose text differs only in its boxes', () => {
  it('is told apart from one that differs in anything else', () => {
    const ticked = TEXT.replace('- [ ] sow', '- [x] sow');
    expect(reading.onlyBoxesDiffer(TEXT, ticked)).toBe(true);
    expect(reading.onlyBoxesDiffer(TEXT, TEXT.replace('Jobs', 'Jabs'))).toBe(false);
    // An `x` where no box is: not a tick.
    expect(reading.onlyBoxesDiffer('a b', 'a x')).toBe(false);
  });
});

describe('the texts this phone’s ticks showed', () => {
  it('are kept per page, the last few, and go with the session', () => {
    shownByTicks('page-s', 'one');
    expect(shownWithTicks('page-s', 'one')).toBe(true);
    expect(shownWithTicks('page-other', 'one')).toBe(false);
    for (let at = 0; at < 8; at++) shownByTicks('page-s', `text ${at}`);
    expect(shownWithTicks('page-s', 'one')).toBe(false);
    forgetReading(reading);
    expect(shownWithTicks('page-s', 'text 7')).toBe(false);
  });
});

describe('a tick saved on the phone', () => {
  it('is left out over a draft waiting with no Publish its ticks queued, as after a Cancel', async () => {
    const sow = { kind: 'task' as const, offset: SOW, line: 'sow peas', checked: true };
    const draft = { kind: 'page', basedOn: 'd1', version: 2, payload: { markdown: TEXT } };
    let saved = 0;
    const flushed = await reading.ticksOnDevice(
      {
        page: { spaceId: 'space-1', pageId: 'page-d' } as FlushSteps['page'],
        title: () => 'Jobs',
        queue: {
          waiting: async () => [draft],
          saveTicked: async () => {
            saved += 1;
            return 3;
          },
        } as unknown as Parameters<typeof reading.ticksOnDevice>[0]['queue'],
        online: () => false,
        heads: () => ({ draftHead: 'd1', publishedHead: 'p1', draftChanges: false }) as never,
        openDraft: async () => {
          throw new Error('not opened');
        },
        queueChanged: async () => {},
        words: {
          ...reading.ENGLISH,
          elsewhere: () => 'elsewhere',
          waiting: () => 'waiting',
          noPublication: () => 'none',
        },
      },
      [sow],
      [null],
    );
    expect(flushed).toEqual({
      outcome: 'unchanged',
      dropped: [{ change: sow, reason: 'waiting' }],
    });
    expect(saved).toBe(0);
  });
});

describe('a Publish waiting on the phone that ticks queued', () => {
  const change = { kind: 'page', version: 4, newPage: false, sending: null } as never;
  const publish = (more: object) =>
    ({
      kind: 'publish',
      publishedOn: 'p1',
      draft: { version: 4 },
      sending: null,
      ...more,
    }) as never;
  const summary = { added: 0, removed: 0 };

  it('is told from the queue: over its publication, of the draft as it is, saying what changed', () => {
    expect(tickedPublishOf({ waiting: publish({ change: summary }), change })).toBe(true);
  });

  it('is not an offline rename’s, nor one of the person’s own, nor of an older draft', () => {
    // A rename's Publish says nothing of what changed: it keeps Cancel.
    expect(tickedPublishOf({ waiting: publish({}), change })).toBe(false);
    expect(
      tickedPublishOf({ waiting: publish({ change: summary, publishedOn: undefined }), change }),
    ).toBe(false);
    expect(
      tickedPublishOf({ waiting: publish({ change: summary, draft: { version: 3 } }), change }),
    ).toBe(false);
    expect(tickedPublishOf({ waiting: publish({ change: summary }), change: null })).toBe(false);
  });
});

describe('what Undo takes back, as the queue holds it (#1385)', () => {
  const change = (more: object = {}) =>
    ({
      kind: 'page',
      id: 'p',
      version: 4,
      basedOn: 'd1',
      newPage: false,
      failure: null,
      ...more,
    }) as never;
  const publish = (more: object = {}) =>
    ({
      kind: 'publish',
      id: 'p',
      publishedOn: 'p1',
      draft: { version: 4 },
      failure: null,
      ...more,
    }) as never;

  it('is the ticks’ draft and the Publish they queued, alone', () => {
    const entries = [change(), publish()];
    expect(ticksQueued(entries)).toEqual({ change: entries[0], publish: entries[1] });
  });

  it('is none with the draft stopped, as a refusal stops it, nor of another draft', () => {
    expect(ticksQueued([change({ failure: { kind: 'refused' } }), publish()])).toBeNull();
    expect(ticksQueued([change(), publish({ draft: { version: 3 } })])).toBeNull();
    expect(ticksQueued([change({ newPage: true }), publish()])).toBeNull();
  });

  it('is none with anything else of the page’s waiting, as a move', () => {
    expect(ticksQueued([change(), publish(), { kind: 'move', id: 'p' } as never])).toBeNull();
  });
});

describe('ticks whose publish waits alone, its answer lost (#1913)', () => {
  const page = { spaceId: 's', pageId: 'p' } as FlushSteps['page'];
  const entry = {
    kind: 'publish',
    id: 'p',
    draftHead: 'd2',
    draft: null,
    sending: { revisionId: 'p2' },
    publishedOn: 'p1',
    change: { ticked: 1, unticked: 0, properties: [] },
    failure: null,
  };
  const waitingFor = (entries: object[], revision: string) =>
    ticksWaiting(
      { keptContent: { queue: { waiting: async () => entries } } } as never,
      page,
      server(TEXT.replace('- [ ] sow', '- [x] sow')).library as never,
      { ...reading, onlyTicked: () => true },
      revision,
    );
  // The server's stand-in has the draft as `d1`.
  const alone = { ...entry, draftHead: 'd1' };

  it('show the draft it publishes, over the publication before it or its own', async () => {
    for (const on of ['p1', 'p2']) {
      const shown = await waitingFor([alone], on);
      expect(shown).toMatchObject({ version: null, own: 'd1' });
      expect(shown?.markdown).toContain('- [x] sow peas');
    }
  });

  it('show nothing over anyone else’s publication, nor for a person’s own Publish', async () => {
    expect(await waitingFor([alone], 'p9')).toBeNull();
    const { change: _, ...own } = alone;
    expect(await waitingFor([own], 'p1')).toBeNull();
    expect(await waitingFor([alone, { kind: 'move', id: 'p' }], 'p1')).toBeNull();
  });

  it('are said as what was ticked waiting to be sent', () => {
    expect(tickedPublishOf({ waiting: entry as never, change: null })).toBe(true);
  });
});

describe('when Undo is offered (#1385)', () => {
  const change = { kind: 'page', version: 4 } as never;

  it('only where the page’s load found the ticks waiting, at the version the queue holds', () => {
    expect(undoOffered({ undoable: true, change }, { version: 4 })).toBe(true);
    // The load found the draft holds more than ticks, or none waiting.
    expect(undoOffered({ undoable: true, change }, null)).toBe(false);
    // A newer draft saved since the load: offered once the page shows it.
    expect(undoOffered({ undoable: true, change }, { version: 3 })).toBe(false);
    expect(undoOffered({ undoable: false, change }, { version: 4 })).toBe(false);
    // On its way, it may have landed: `undoTicked` refuses it (#1910).
    const sent = { ...(change as object), sending: { revisionId: 'r1' } } as typeof change;
    expect(undoOffered({ undoable: true, change: sent }, { version: 4 })).toBe(false);
  });
});

describe('an Undo whose draft a flush took back already (#1385)', () => {
  it('is done where this app’s own flush took the draft shown back, and nothing waits', () => {
    reading.ownSaves('page-u1').set(4, 5);
    reading.ownSaves('page-u1').set(5, null);
    expect(undoneAlready(reading, 'page-u1', 4, [])).toBe(true);
  });

  it('is not where something of the page waits, or another took it', () => {
    reading.ownSaves('page-u2').set(4, null);
    expect(undoneAlready(reading, 'page-u2', 4, [{ kind: 'move' }])).toBe(false);
    // Sent, or taken by another window: no own flush took it back.
    expect(undoneAlready(reading, 'page-u3', 4, [])).toBe(false);
    expect(undoneAlready(reading, 'page-u2', null, [])).toBe(false);
  });
});
