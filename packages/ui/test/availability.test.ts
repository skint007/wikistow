import { RevisionId } from '@wikistow/client';
import { describe, expect, it } from 'vite-plus/test';
import {
  availability,
  chatSendsFirst,
  moveAvailability,
  needsConnection,
  sendsFirst,
  waitingOf,
  type ActionKind,
  type Waiting,
} from '../src/shell/availability.ts';

// What each kind of action does offline and while a change made offline
// waits (ADR 0009, decisions 7 and 8): ✓ runs, else the hint its control shows.
const OK = '✓';
const NEEDS = needsConnection();
const HELD = sendsFirst();

//                              online:  none  changed made   offline: none  changed made
// A Publish waiting (`publishing`) holds what a change does, and Unpublish.
const TABLE: Record<ActionKind, [string, string, string, string, string, string]> = {
  open: /*                    */ [OK, OK, OK, OK, OK, OK],
  'new-page': /*              */ [OK, OK, OK, OK, OK, OK],
  'new-folder': /*            */ [OK, OK, OK, OK, OK, OK],
  move: /*                    */ [OK, OK, OK, OK, OK, OK],
  copy: /*                    */ [OK, HELD, HELD, NEEDS, NEEDS, NEEDS],
  'publish-elsewhere': /*     */ [OK, HELD, HELD, NEEDS, NEEDS, NEEDS],
  publish: /*                 */ [OK, OK, HELD, OK, OK, HELD],
  'publish-linked': /*        */ [OK, HELD, HELD, NEEDS, NEEDS, NEEDS],
  restore: /*                 */ [OK, HELD, HELD, NEEDS, NEEDS, NEEDS],
  drag: /*                    */ [OK, OK, OK, OK, OK, OK],
  reorder: /*                 */ [OK, OK, HELD, OK, OK, HELD],
  // An order of the folder waiting here goes first (#1304).
  sort: /*                    */ [OK, HELD, HELD, NEEDS, NEEDS, NEEDS],
  into: /*                    */ [OK, OK, HELD, OK, OK, HELD],
  // Offline, an offline draft and its publish (#695).
  tick: /*                    */ [OK, HELD, HELD, OK, HELD, HELD],
  'chat-edit': /*             */ [OK, chatSendsFirst(), chatSendsFirst(), NEEDS, NEEDS, NEEDS],
  rename: /*                  */ [OK, OK, OK, OK, OK, OK],
  // A page's, offline a draft and its publish, as a tick (#816).
  'rename-page': /*           */ [OK, HELD, HELD, OK, HELD, HELD],
  picture: /*                 */ [OK, HELD, HELD, NEEDS, NEEDS, NEEDS],
  delete: /*                  */ [OK, OK, OK, OK, OK, OK],
  // Only a Publish still to be sent holds it (#1313).
  unpublish: /*               */ [OK, OK, HELD, NEEDS, NEEDS, NEEDS],
  server: /*                  */ [OK, OK, HELD, NEEDS, NEEDS, NEEDS],
};

const STATES: { offline: boolean; waiting: Waiting }[] = [false, true].flatMap((offline) =>
  (['none', 'changed', 'made'] as const).map((waiting) => ({ offline, waiting })),
);

describe('what can run now', () => {
  it.each(Object.entries(TABLE))('%s', (kind, expected) => {
    const got = STATES.map((state) => {
      const now = availability(kind as ActionKind, state);
      return now.allowed ? OK : now.hint;
    });
    expect(got).toEqual(expected);
  });

  it('holds for a Publish waiting what it holds for a change, and Unpublish too (#1313)', () => {
    for (const kind of Object.keys(TABLE) as ActionKind[]) {
      const [changed, publishing] = (['changed', 'publishing'] as const).map((waiting) =>
        availability(kind, { offline: false, waiting }),
      );
      expect(publishing, kind).toEqual(
        kind === 'unpublish' ? { allowed: false, hint: HELD } : changed,
      );
    }
  });

  // A move within one share waits on the device offline, or after what waits
  // for it or its folder; one across a share's edge, or to another space, needs
  // the server, with nothing waiting (#331).
  it.each([
    //            offline  item       place      across  →
    [false, 'none', 'none', false, 'server'],
    [false, 'changed', 'none', false, 'device'],
    [false, 'none', 'made', false, 'device'],
    [true, 'none', 'none', false, 'device'],
    [true, 'made', 'made', false, 'device'],
    [false, 'none', 'none', true, 'server'],
    [false, 'changed', 'none', true, HELD],
    [false, 'none', 'made', true, HELD],
    [true, 'none', 'none', true, NEEDS],
  ] as const)('moves %s %s %s %s: %s', (offline, item, place, across, expected) => {
    const how = moveAvailability({ offline, item, place, across });
    expect(how.route ?? ('hint' in how ? how.hint : null)).toBe(expected);
  });

  it('counts a Publish still to be sent as publishing, and one that stopped as a change (#1313)', () => {
    const publish = { kind: 'publish', failure: null } as const;
    expect(waitingOf([{ kind: 'page', newPage: null }, publish])).toBe('publishing');
    expect(waitingOf([{ kind: 'publish', failure: { kind: 'gone' } }])).toBe('changed');
  });

  it('counts a page made offline, and a folder, as made, and other changes as changed', () => {
    const made = { parentId: null, revisionId: RevisionId.parse('A'.repeat(22)) };
    expect(waitingOf([])).toBe('none');
    expect(waitingOf([{ kind: 'page', newPage: null }])).toBe('changed');
    expect(waitingOf([{ kind: 'page', newPage: made }])).toBe('made');
    expect(waitingOf([{ kind: 'folder' }])).toBe('made');
    expect(waitingOf([{ kind: 'rename' }])).toBe('changed');
    expect(waitingOf([{ kind: 'page', newPage: null }, { kind: 'delete' }])).toBe('changed');
    expect(waitingOf([{ kind: 'move' }, { kind: 'delete' }])).toBe('changed');
  });
});
