import { describe, expect, it } from 'vite-plus/test';
import { startWrites } from '../src/plugin-host/start-writes.ts';

// A plugin's start, made once a session for each version (#1469): the
// phone starts it again in every document and frame that shows it.

/** A write that counts how often it is made, answered with its count. */
const counter = () => {
  let made = 0;
  return {
    made: () => made,
    make: () => Promise.resolve((made += 1)),
  };
};

describe('start writes', () => {
  it('are made by the first start only, and every later start is answered as it was', async () => {
    const starts = startWrites();
    const create = counter();
    const save = counter();
    expect(await starts.answer('v1', 'a', 'pages.create', create.make)).toBe(1);
    expect(await starts.answer('v1', 'a', 'pages.saveDraft', save.make)).toBe(1);
    expect(await starts.answer('v1', 'a', 'pages.create', create.make)).toBe(2);
    starts.ended('v1', 'a');
    // Each later start, by kind and in order, as the first made them.
    for (const later of ['b', 'c']) {
      expect(await starts.answer('v1', later, 'pages.create', create.make)).toBe(1);
      expect(await starts.answer('v1', later, 'pages.create', create.make)).toBe(2);
      expect(await starts.answer('v1', later, 'pages.saveDraft', save.make)).toBe(1);
    }
    expect([create.made(), save.made()]).toEqual([2, 1]);
  });

  it('makes a write the first start never made', async () => {
    const starts = startWrites();
    const create = counter();
    await starts.answer('v1', 'a', 'pages.create', create.make);
    starts.ended('v1', 'a');
    expect(await starts.answer('v1', 'b', 'pages.trash', () => Promise.resolve('asked'))).toBe(
      'asked',
    );
    await starts.answer('v1', 'b', 'pages.create', create.make);
    expect(await starts.answer('v1', 'b', 'pages.create', create.make)).toBe(2);
    expect(create.made()).toBe(2);
  });

  it('has a later start wait for the first’s write, made while both start', async () => {
    const starts = startWrites();
    const create = counter();
    await starts.answer('v1', 'a', 'pages.create', create.make);
    // The later start is ahead of the first: its second write waits for the first's second.
    const ahead = starts.answer('v1', 'b', 'pages.create', create.make);
    const waiting = starts.answer('v1', 'b', 'pages.create', create.make);
    expect(await ahead).toBe(1);
    expect(await starts.answer('v1', 'a', 'pages.create', create.make)).toBe(2);
    expect(await waiting).toBe(2);
    expect(create.made()).toBe(2);
  });

  it('stops waiting once the first start ends without it, or the wait is up', async () => {
    const starts = startWrites({ waitMs: 0 });
    const create = counter();
    await starts.answer('v1', 'a', 'pages.create', create.make);
    await starts.answer('v1', 'b', 'pages.create', create.make);
    // The first never makes a second, and never says it ended: made once the wait is up.
    expect(await starts.answer('v1', 'b', 'pages.create', create.make)).toBe(2);

    const ending = startWrites();
    const save = counter();
    await ending.answer('v1', 'a', 'pages.saveDraft', save.make);
    await ending.answer('v1', 'b', 'pages.saveDraft', save.make);
    const waiting = ending.answer('v1', 'b', 'pages.saveDraft', save.make);
    ending.ended('v1', 'a');
    expect(await waiting).toBe(2);
  });

  it('answers a later start with the first’s failure too', async () => {
    const starts = startWrites();
    const refused = () => Promise.reject(new Error('not-granted'));
    await expect(starts.answer('v1', 'a', 'pages.create', refused)).rejects.toThrow('not-granted');
    let made = false;
    await expect(
      starts.answer('v1', 'b', 'pages.create', () => {
        made = true;
        return Promise.resolve(null);
      }),
    ).rejects.toThrow('not-granted');
    expect(made).toBe(false);
  });

  it('keeps each version to itself, and starts afresh once forgotten', async () => {
    const starts = startWrites();
    const create = counter();
    await starts.answer('v1', 'a', 'pages.create', create.make);
    expect(await starts.answer('v2', 'b', 'pages.create', create.make)).toBe(2);
    starts.forget('v1');
    expect(await starts.answer('v1', 'c', 'pages.create', create.make)).toBe(3);
    expect(await starts.answer('v1', 'd', 'pages.create', create.make)).toBe(3);
  });
});
