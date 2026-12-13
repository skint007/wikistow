// What goes back in once a copy's change is in a session's document, where
// it and the person meanwhile each took a different character out of one
// run of a character (#1001): said by Yjs items.
import * as Y from 'yjs';
import { describe, expect, it } from 'vite-plus/test';
import { decodeUpdate } from '../src/live/decode.ts';
import { byClient, MOST_CHARACTERS, MOST_RUNS, putBack, takenTwice } from '../src/live/put-back.ts';

type Edit = (body: Y.Text) => void;

/**
 * The body after a copy of a document reading `text` makes `theirs`, while
 * the document makes `mine` and another window `others`, and what both
 * took out twice is put back.
 */
function placed(text: string, theirs: Edit, mine: Edit, others?: Edit): string {
  const doc = new Y.Doc();
  doc.clientID = 1;
  doc.getText('body').insert(0, text);
  const base = Y.encodeStateAsUpdate(doc);
  const copy = new Y.Doc();
  copy.clientID = 2;
  Y.applyUpdate(copy, base);
  const updates: Uint8Array[] = [];
  copy.on('update', (update: Uint8Array) => updates.push(update));
  copy.transact(() => theirs(copy.getText('body')));
  const update = Y.mergeUpdates(updates);
  // The person's deletions since the copy was made, as the participant records them.
  const deleted: { client: number; clock: number; length: number }[] = [];
  doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (transaction.origin !== 'mine') return;
    for (const [client, items] of transaction.deleteSet.clients) {
      for (const { clock, len } of items) deleted.push({ client, clock, length: len });
    }
  });
  doc.transact(() => mine(doc.getText('body')), 'mine');
  const byOthers: { client: number; clock: number; length: number }[] = [];
  if (others) {
    const window = new Y.Doc();
    window.clientID = 3;
    Y.applyUpdate(window, base);
    const sent: Uint8Array[] = [];
    window.on('update', (update: Uint8Array) => sent.push(update));
    window.transact(() => others(window.getText('body')));
    // Every deletion its update names, as the participant records others'.
    const update = Y.mergeUpdates(sent);
    for (const [client, ranges] of decodeUpdate(update).deletes) {
      for (const range of ranges) byOthers.push({ client, ...range });
    }
    Y.applyUpdate(doc, update, 'remote');
  }
  Y.applyUpdate(doc, update, 'copy');
  const byThem = byClient(
    [...decodeUpdate(update).deletes].flatMap(([client, ranges]) =>
      ranges.map((range) => ({ client, ...range })),
    ),
  );
  const backs = takenTwice(base, doc, byThem, byClient(deleted), byClient(byOthers));
  doc.transact(() => putBack(doc, backs), 'put-back');
  return doc.getText('body').toJSON();
}

const del =
  (at: number, length = 1) =>
  (body: Y.Text) =>
    body.delete(at, length);

describe('takenTwice', () => {
  it('puts back one of a run where each took out a different character', () => {
    // Either alone leaves one x.
    expect(placed('xx', del(1), del(0))).toBe('x');
    expect(placed('a xx b', del(3), del(2))).toBe('a x b');
  });

  it('puts back nothing where both took out the same character', () => {
    expect(placed('xx', del(1), del(1))).toBe('x');
  });

  it('leaves the run as short as the one that took out more made it', () => {
    expect(placed('xxxx', del(0, 2), del(3))).toBe('xx');
    expect(placed('xxxx', del(2, 2), del(0, 3))).toBe('x');
    // One shared, one more each: three of four would be gone, two are.
    expect(placed('xxxx', del(1, 2), del(2, 2))).toBe('xx');
  });

  it('puts back nothing where either put text in among or beside the run', () => {
    // Each replaced a different x: both replacements stay.
    const replace = (at: number, by: string) => (body: Y.Text) => (
      body.delete(at, 1),
      body.insert(at, by)
    );
    expect(placed('xx', replace(1, 'z'), replace(0, 'y'))).toBe('yz');
    expect(placed('a xx b', replace(3, 'z'), del(2))).toBe('a z b');
    // A replacement that took the character after the run too: Yjs puts it after that one.
    expect(placed('axxb', (body) => (body.delete(2, 2), body.insert(2, 'z')), del(1))).toBe('az');
    // Text put in elsewhere doesn't count.
    expect(placed('a xx b', (body) => (del(3)(body), body.insert(0, 'q')), del(2))).toBe('qa x b');
  });

  it('counts each run on its own', () => {
    expect(placed('xx yy', del(1), del(3))).toBe('x y');
    expect(placed('xx-xx', (body) => (del(4)(body), del(1)(body)), del(0))).toBe('x-x');
  });

  it('never touches insertions, which Yjs keeps from both', () => {
    expect(
      placed(
        'xx',
        (body) => body.insert(2, 'x'),
        (body) => body.insert(0, 'x'),
      ),
    ).toBe('xxxx');
  });

  it('counts code points, so an emoji repeated is a run', () => {
    expect(placed('😀😀!', del(2, 2), del(0, 2))).toBe('😀!');
  });

  it('counts only characters the copy was made on', () => {
    // The person typed an x and took it out again: the copy never held it.
    expect(placed('xx', del(1), (body) => (body.insert(0, 'x'), body.delete(0, 1)))).toBe('x');
  });

  it('puts back nothing where only one took text out', () => {
    expect(placed('xx', del(1), () => {})).toBe('x');
    expect(placed('xx', () => {}, del(0))).toBe('x');
  });

  it('puts back nothing in a run another window took a character from meanwhile', () => {
    // It deleted the line: the x put back would join the next one.
    expect(placed('Top\nxx\nBottom\n', del(5), del(4), del(4, 3))).toBe('Top\nBottom\n');
    // It replaced the x this one took out: deleted here already, it still counts.
    expect(placed('xx', del(1), del(0), del(0))).toBe('');
    // A run it didn't touch is still put back.
    expect(placed('xx yy', del(1), del(0), del(3))).toBe('x y');
  });

  it('puts runs side by side back in their order', () => {
    // Each alone leaves xy.
    expect(placed('xxyy', del(1, 2), (body) => (del(3)(body), del(0)(body)))).toBe('xy');
  });

  it('puts back nothing past a number of runs', () => {
    // The copy takes the second x of each run, the person the first.
    const each = (runs: number, offset: number) => (body: Y.Text) => {
      for (let run = runs - 1; run >= 0; run--) body.delete(run * 3 + offset, 1);
    };
    const runs = (count: number) => placed('xx-'.repeat(count), each(count, 1), each(count, 0));
    expect(runs(MOST_RUNS)).toBe('x-'.repeat(MOST_RUNS));
    expect(runs(MOST_RUNS + 1)).toBe('-'.repeat(MOST_RUNS + 1));
  });

  it('counts toward the limit only runs it would put back into', () => {
    // Every run but the last was replaced in: only the last is put back.
    const text = `${'xx-'.repeat(MOST_RUNS)}xx`;
    const theirs = (body: Y.Text) => {
      body.delete(MOST_RUNS * 3 + 1, 1);
      for (let run = MOST_RUNS - 1; run >= 0; run--) {
        body.delete(run * 3 + 1, 1);
        body.insert(run * 3 + 1, 'y');
      }
    };
    const mine = (body: Y.Text) => {
      for (let run = MOST_RUNS; run >= 0; run--) body.delete(run * 3, 1);
    };
    expect(placed(text, theirs, mine)).toBe(`${'y-'.repeat(MOST_RUNS)}x`);
  });

  it('puts back nothing past a number of characters', () => {
    const half = (MOST_CHARACTERS + 1) * 2;
    const run = (length: number) =>
      placed('x'.repeat(length), del(length / 2, length / 2), del(0, length / 2));
    expect(run(MOST_CHARACTERS * 2)).toBe('x'.repeat(MOST_CHARACTERS));
    expect(run(half)).toBe('');
  });

  it('puts back nothing past four times the number of runs', () => {
    // Every run but the last replaced in, so only the last would go back:
    // within the number of runs, but with too many to look at, none is.
    const runs = (count: number) => {
      const text = `${'xx-'.repeat(count - 1)}xx`;
      const theirs = (body: Y.Text) => {
        body.delete((count - 1) * 3 + 1, 1);
        for (let run = count - 2; run >= 0; run--) {
          body.delete(run * 3 + 1, 1);
          body.insert(run * 3 + 1, 'y');
        }
      };
      const mine = (body: Y.Text) => {
        for (let run = count - 1; run >= 0; run--) body.delete(run * 3, 1);
      };
      return placed(text, theirs, mine);
    };
    expect(runs(MOST_RUNS * 4)).toBe(`${'y-'.repeat(MOST_RUNS * 4 - 1)}x`);
    expect(runs(MOST_RUNS * 4 + 1)).toBe(`${'y-'.repeat(MOST_RUNS * 4)}`);
  });

  it('stops reading once past four times the number of runs', () => {
    // 131,072 runs of two, each side taking a different character of each.
    const doc = new Y.Doc();
    doc.clientID = 1;
    doc.getText('body').insert(0, 'xxyy'.repeat(65_536));
    const base = Y.encodeStateAsUpdate(doc);
    const each = (from: number) =>
      byClient(
        Array.from({ length: 131_072 }, (_, run) => ({
          client: 1,
          clock: run * 2 + from,
          length: 1,
        })),
      );
    expect(takenTwice(base, doc, each(0), each(1))).toEqual([]);
  });
});
