import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  agentAccessLabel,
  agentMessage,
  agentWorkAgain,
  agentWorkNote,
  agentWorkStarts,
  ago,
  approvalStepText,
  endedNote,
  enrollCommand,
  groupOrdinal,
  PartlyDone,
  partlyDoneText,
  pickPath,
  placeLabel,
  RecordAhead,
  recordAheadText,
  spaceChoices,
} from '../src/agents.ts';
import type { Refusals } from '../src/sharing.ts';
import { wordsFor } from '../src/words.ts';

const words = wordsFor('en');
const w = words.agents;

// Stand-ins for the client's own classes, which the messages tell apart.
class CryptoError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
const refusals = {
  CryptoError,
  UnreadableComment: class extends Error {},
  UnreadableInShare: class extends Error {},
} as unknown as Refusals;

describe('agentMessage', () => {
  it("says the agents' own refusals and stops, and sharing's for the rest", () => {
    expect(agentMessage(words, new ApiError(404, 'not-found', 'x'), refusals)).toBe(
      w.refusedNotFound,
    );
    expect(agentMessage(words, new ApiError(409, 'duplicate', 'x'), refusals)).toBe(
      w.refusedDuplicate,
    );
    expect(agentMessage(words, new CryptoError('fingerprint-mismatch'), refusals)).toBe(
      w.stoppedFingerprintMismatch,
    );
    // Not an agent refusal: sharing's words, as on the web.
    expect(agentMessage(words, new ApiError(409, 'key-version', 'x'), refusals)).toBe(
      words.sharing.refusedKeyVersion,
    );
  });

  it('says what an approval that went partly through, or a record ahead, already says', () => {
    const partly = new PartlyDone(
      partlyDoneText(words, new ApiError(409, 'forbidden', 'x'), refusals),
      'agent',
      ['folder'],
    );
    expect(agentMessage(words, partly, refusals)).toBe(
      `The agent is approved, but some folders couldn’t be added: ${w.refusedForbidden} Add them again on the Agents screen.`,
    );
    const ahead = new RecordAhead(recordAheadText(w, true), new Error('x'));
    expect(agentMessage(words, ahead, refusals)).toBe(w.recordAheadRepair);
  });
});

describe('agentWorkStarts', () => {
  it('waits for the owner work to settle, with an answer or a failure, and for the connection', async () => {
    const queries = new QueryClient();
    const work = (name: string, queryFn: () => Promise<unknown>) => {
      const observer = new QueryObserver(queries, {
        queryKey: [name],
        queryFn,
        retry: false,
      });
      const stop = observer.subscribe(() => {});
      return {
        starts: (online = true) => agentWorkStarts(online, observer.getCurrentResult()),
        observer,
        stop,
      };
    };
    const going = work('going', () => new Promise(() => {}));
    expect(going.starts()).toBe(false);
    const answered = work('answered', async () => ({}));
    await vi.waitFor(() => expect(answered.starts()).toBe(true));
    const failed = work('failed', () => Promise.reject(new Error('500')));
    await vi.waitFor(() => expect(failed.starts()).toBe(true));
    expect(failed.starts(false)).toBe(false);
    // Worked out again: one after the other still.
    const again = failed.observer.refetch();
    expect(failed.starts()).toBe(false);
    await again;
    expect(failed.starts()).toBe(true);
    for (const { stop } of [going, answered, failed]) stop();
    queries.clear();
  });
});

describe('agentWorkAgain', () => {
  it('runs once more when it failed after the owner work did, and that has succeeded since', () => {
    const failed = new Error('500');
    expect(agentWorkAgain({ failed, early: true }, true)).toBe(true);
    expect(agentWorkAgain({ failed, early: true }, false)).toBe(false);
    expect(agentWorkAgain({ failed, early: false }, true)).toBe(false);
    expect(agentWorkAgain({ offRecord: 0, toConfirm: 0 }, true)).toBe(false);
    expect(agentWorkAgain(undefined, true)).toBe(false);
  });
});

describe('agentWorkNote', () => {
  it('says a failure first, then picks off the record, then groups to confirm, as the web', () => {
    const aw = words.agentWork;
    expect(agentWorkNote(words, undefined, refusals)).toBeNull();
    expect(agentWorkNote(words, { offRecord: 0, toConfirm: 0 }, refusals)).toBeNull();
    expect(agentWorkNote(words, { offRecord: 0, toConfirm: 2 }, refusals)).toBe(aw.toConfirm);
    expect(agentWorkNote(words, { offRecord: 1, toConfirm: 2 }, refusals)).toBe(aw.offRecord);
    expect(agentWorkNote(words, { failed: new ApiError(404, 'not-found', 'x') }, refusals)).toBe(
      `Your agents didn’t get the newest keys. ${w.refusedNotFound}`,
    );
  });
});

describe('ago', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const day = (iso: string) => `day ${iso.slice(0, 10)}`;
  it('says minutes, hours and days as the web does, then the date', () => {
    expect(ago(w, '2026-12-15T11:59:30Z', now, day)).toBe('just now');
    expect(ago(w, '2026-12-15T11:55:00Z', now, day)).toBe('5 min');
    expect(ago(w, '2026-12-15T09:00:00Z', now, day)).toBe('3 h');
    expect(ago(w, '2026-12-13T12:00:00Z', now, day)).toBe('2 d');
    expect(ago(w, '2026-12-01T12:00:00Z', now, day)).toBe('day 2026-12-01');
  });
});

describe('naming places', () => {
  it('names a pick by its path, or everything for a whole space', () => {
    expect(pickPath(w, { path: ['Home', 'Recipes'] })).toBe('Home › Recipes');
    expect(pickPath(w, { path: [] })).toBe(w.addEverything);
  });

  it('marks the whole space and a place not shared yet', () => {
    expect(placeLabel(w, { folderId: null, path: ['Home'], newShare: true })).toBe(
      'Home (whole space) — not shared yet',
    );
    expect(placeLabel(w, { folderId: 'f', path: ['Home', 'Soups'], newShare: false })).toBe(
      'Home › Soups',
    );
  });

  it('names spaces held whole by name, and others by who shared which folders', () => {
    expect(
      spaceChoices(
        w,
        ', ',
        [
          { id: 's2', name: 'Work' },
          { id: 's1', name: null },
        ],
        [
          { spaceId: 's2', shareId: 'a', root: 'Ignored', by: 'Ann' },
          { spaceId: 's3', shareId: 'c', root: 'Travel', by: 'Bo' },
          { spaceId: 's3', shareId: 'b', root: null, by: 'Cy' },
        ],
      ),
    ).toEqual([
      { spaceId: 's1', name: w.pickUnreadableSpace },
      { spaceId: 's2', name: 'Work' },
      // Named by the first share's sharer, in share order, folders by name.
      { spaceId: 's3', name: `Shared with you by Cy: a folder this app can’t read, Travel` },
    ]);
  });
});

describe('enrolling', () => {
  it('says what an approval does, and which group to type', () => {
    expect(approvalStepText(w, null, [])).toBeNull();
    expect(approvalStepText(w, { kind: 'approving' }, [])).toBe(
      `${w.addApproving} Keep this open until it’s done.`,
    );
    expect(
      approvalStepText(w, { kind: 'sharing', spaceId: 's' as never, folderId: 'f' as never }, [
        { spaceId: 's', folderId: 'f', path: ['Home', 'Soups'] },
      ]),
    ).toBe('Making “Home › Soups” a share… Keep this open until it’s done.');
    expect(groupOrdinal(w, 2)).toBe('third');
    expect(groupOrdinal(w, 99)).toBe('first');
  });

  it('says how an enrollment ended, and nothing while it goes on', () => {
    expect(endedNote(w, 'expired')).toBe(w.compareEndedExpired);
    expect(endedNote(w, 'rejected')).toBe(w.compareEndedRejected);
    expect(endedNote(w, 'claimed')).toBeNull();
    expect(endedNote(w, undefined)).toBeNull();
  });

  it('gives the CLI the server it needs', () => {
    expect(enrollCommand('https://wiki.example.com')).toBe(
      'wikistow agent enroll --server https://wiki.example.com',
    );
  });

  it('names each access as the agents screens do', () => {
    expect(agentAccessLabel(w, 'publisher')).toBe('Editor + publish');
  });
});
