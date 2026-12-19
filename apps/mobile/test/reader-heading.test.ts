import { describe, expect, it } from 'vite-plus/test';
import { HeadingAim } from '../src/screens/reader-heading.ts';

describe('HeadingAim', () => {
  it('sends each document drawn to the heading a link named, until the person touches the page', () => {
    const aim = new HeadingAim('plan', 'dates');
    // The first draw, then the tree's redraw and a move found just after.
    expect(aim.drawn()).toBe('dates');
    expect(aim.drawn()).toBe('dates');
    expect(aim.drawn()).toBe('dates');
    aim.left();
    // A later redraw no longer takes the person anywhere.
    expect(aim.drawn()).toBeNull();
  });

  it('opens a page without a heading at the top, as before', () => {
    const aim = new HeadingAim('plan', null);
    expect(aim.drawn()).toBeNull();
  });

  it('holds a heading chosen in On this page, not the one the link named', () => {
    const aim = new HeadingAim('plan', 'dates');
    expect(aim.drawn()).toBe('dates');
    expect(aim.go('costs')).toBe('costs');
    expect(aim.drawn()).toBe('costs');
  });

  it("holds a heading the page's own link went to, after the touch that followed it", () => {
    const aim = new HeadingAim('plan', 'dates');
    // The tap on the link touches the page first, then the link goes.
    aim.left();
    aim.went('costs');
    expect(aim.drawn()).toBe('costs');
  });

  it('holds a heading chosen after the person had left one', () => {
    const aim = new HeadingAim('plan', 'dates');
    aim.left();
    aim.go('costs');
    expect(aim.drawn()).toBe('costs');
  });

  it('lets Find take the person elsewhere', () => {
    const aim = new HeadingAim('plan', 'dates');
    aim.left();
    expect(aim.drawn()).toBeNull();
  });

  it('starts another page shown on the screen at its own heading, once drawn', () => {
    const aim = new HeadingAim('plan', 'dates');
    // The old page's document is still there: nothing goes to it.
    expect(aim.opened('notes', 'setup')).toBeNull();
    expect(aim.drawn()).toBe('setup');
    expect(aim.opened('other', null)).toBeNull();
    expect(aim.drawn()).toBeNull();
  });

  it('goes to a new heading of the same page at once, and keeps its place opened again without one', () => {
    const aim = new HeadingAim('plan', 'dates');
    expect(aim.opened('plan', 'costs')).toBe('costs');
    expect(aim.drawn()).toBe('costs');
    expect(aim.opened('plan', null)).toBeNull();
    expect(aim.drawn()).toBe('costs');
    // Unchanged, as on every render.
    expect(aim.opened('plan', null)).toBeNull();
  });
});

describe('HeadingAim held', () => {
  it('is the heading chosen last, which a move takes to the page where it is', () => {
    const aim = new HeadingAim('plan', 'dates');
    expect(aim.held).toBe('dates');
    aim.go('costs');
    expect(aim.held).toBe('costs');
    aim.left();
    expect(aim.held).toBeNull();
  });
});
