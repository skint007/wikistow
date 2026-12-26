import { describe, expect, it } from 'vite-plus/test';
import { ModalTurn } from '../src/modal-turn.ts';

function turn() {
  const shows: string[] = [];
  const modal = new ModalTurn();
  return {
    modal,
    shows,
    ask: (name: string, follows = true) => modal.open(() => shows.push(name), follows),
  };
}

describe('a question asked after another', () => {
  it('waits until the last one has closed, where the phone tells (iOS)', () => {
    const { modal, shows, ask } = turn();
    ask('trash');
    modal.shown();
    modal.closes();
    ask('for good');
    expect(shows).toEqual(['trash']);
    modal.dismissed();
    expect(shows).toEqual(['trash', 'for good']);
    // And that one closes and is followed the same way.
    modal.shown();
    modal.closes();
    modal.dismissed();
    ask('next');
    expect(shows).toEqual(['trash', 'for good', 'next']);
  });

  it('takes the place of one still shown at once', () => {
    const { modal, shows, ask } = turn();
    ask('one');
    modal.shown();
    ask('two');
    expect(shows).toEqual(['one', 'two']);
  });

  it('never waits where nothing says it opened (Android, or closed before it did)', () => {
    const { modal, shows, ask } = turn();
    ask('one');
    modal.closes();
    ask('two');
    expect(shows).toEqual(['one', 'two']);
  });

  it('shows the last asked only, and none given up meanwhile', () => {
    const { modal, shows, ask } = turn();
    ask('one');
    modal.shown();
    modal.closes();
    ask('two');
    ask('three');
    modal.dismissed();
    expect(shows).toEqual(['one', 'three']);
    modal.shown();
    modal.closes();
    ask('four');
    modal.closes();
    modal.dismissed();
    expect(shows).toEqual(['one', 'three']);
  });

  it('shows one that doesn’t follow at once, in place of one waiting', () => {
    const { modal, shows, ask } = turn();
    ask('one');
    modal.shown();
    modal.closes();
    ask('two');
    ask('three', false);
    modal.dismissed();
    expect(shows).toEqual(['one', 'three']);
  });
});
