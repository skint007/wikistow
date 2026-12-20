import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  DiagramFailed,
  Diagrams,
  DRAW_MS,
  failureReason,
  IDLE_MS,
  LOAD_MS,
  PNG_SCALE,
  READY_MS,
} from '../src/diagrams.ts';

/** The frame's page, as the app hears it, and what the app said to it. */
function framed(diagrams: Diagrams) {
  const said: { type: string; id: number; source: string }[] = [];
  diagrams.attach({ post: (message) => said.push(message as never) });
  return {
    said,
    ready: () => diagrams.heard(JSON.stringify({ type: 'ready' })),
    rendered: (id: number, svg: string) =>
      diagrams.heard(JSON.stringify({ type: 'rendered', id, svg })),
    failed: (id: number, error: string) =>
      diagrams.heard(JSON.stringify({ type: 'failed', id, error })),
    png: (id: number, png: string, width: number) =>
      diagrams.heard(JSON.stringify({ type: 'png', id, png, width })),
  };
}

/** A PNG's signature and a byte, as base64, as the frame's canvas gives it. */
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7));

/** Lets the frame's answers settle. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const WORDS = { notLoaded: 'no Mermaid', tooLong: 'too long', failed: 'failed', locked: 'locked' };

describe('the diagram frame', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows a frame for the first diagram, sends what waited once it’s ready, and keeps what it drew', async () => {
    const diagrams = new Diagrams();
    expect(diagrams.shown()).toBe(0);
    const drawn = diagrams.draw('graph TD; A-->B', null);
    expect(diagrams.shown()).not.toBe(0);
    const frame = framed(diagrams);
    expect(frame.said).toEqual([]);
    frame.ready();
    expect(frame.said).toEqual([{ type: 'render', id: 0, source: 'graph TD; A-->B', look: null }]);
    frame.rendered(0, '<svg/>');
    await expect(drawn).resolves.toBe('<svg/>');
    // The same again is kept, not drawn again.
    await expect(diagrams.draw('graph TD; A-->B', null)).resolves.toBe('<svg/>');
    expect(frame.said).toHaveLength(1);
    // In other colours, it's another.
    void diagrams.draw('graph TD; A-->B', { dark: true });
    expect(frame.said).toHaveLength(2);
  });

  // A public copy's diagrams (#1344), as the web's `diagramPng` draws them.
  it('draws a diagram in Mermaid’s light theme, then has the frame make a PNG of it', async () => {
    const diagrams = new Diagrams();
    const frame = framed(diagrams);
    const drawn = diagrams.png('graph TD; A-->B');
    frame.ready();
    expect(frame.said).toEqual([{ type: 'render', id: 0, source: 'graph TD; A-->B', look: null }]);
    frame.rendered(0, '<svg width="80"/>');
    await settle();
    expect(frame.said[1]).toEqual({
      type: 'png',
      id: 1,
      svg: '<svg width="80"/>',
      scale: PNG_SCALE,
    });
    frame.png(1, PNG, 80);
    const png = await drawn;
    expect(png?.width).toBe(80);
    expect(Array.from(png?.png ?? [])).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
  });

  it('gives no PNG for a diagram that doesn’t draw, or an answer that isn’t one', async () => {
    const diagrams = new Diagrams();
    const frame = framed(diagrams);
    frame.ready();
    const broken = diagrams.png('nonsense');
    frame.failed(0, 'Parse error');
    await expect(broken).resolves.toBeNull();

    const garbled = diagrams.png('graph TD; A-->B');
    frame.rendered(1, '<svg/>');
    await settle();
    frame.png(2, btoa('not a png'), 10);
    await expect(garbled).resolves.toBeNull();

    const refused = diagrams.png('graph TD; C-->D');
    frame.rendered(3, '<svg/>');
    await settle();
    frame.failed(4, 'tainted canvas');
    await expect(refused).resolves.toBeNull();

    diagrams.end();
    await expect(diagrams.png('graph TD; A-->B')).resolves.toBeNull();
  });

  it('fails a diagram with Mermaid’s reason, and tries it again when next asked', async () => {
    const diagrams = new Diagrams();
    const first = diagrams.draw('nonsense', null);
    const frame = framed(diagrams);
    frame.ready();
    frame.failed(0, "Parse error on line 1:\n...\nExpecting 'NODE'");
    const error = await first.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DiagramFailed);
    expect(failureReason(error, WORDS)).toBe("Parse error on line 1: Expecting 'NODE'");
    void diagrams.draw('nonsense', null);
    expect(frame.said).toHaveLength(2);
  });

  it('gives up on a frame whose page loads without Mermaid, or never loads', async () => {
    const diagrams = new Diagrams();
    const drawn = diagrams.draw('A', null).catch((caught: unknown) => caught);
    framed(diagrams);
    diagrams.loaded();
    vi.advanceTimersByTime(READY_MS);
    expect(failureReason(await drawn, WORDS)).toBe('no Mermaid');
    expect(diagrams.shown()).toBe(0);

    const again = diagrams.draw('B', null).catch((caught: unknown) => caught);
    vi.advanceTimersByTime(LOAD_MS);
    expect(failureReason(await again, WORDS)).toBe('no Mermaid');
  });

  it('replaces a frame that takes too long over a diagram, and lets an idle one go', async () => {
    const diagrams = new Diagrams();
    const drawn = diagrams.draw('A', null).catch((caught: unknown) => caught);
    const frame = framed(diagrams);
    frame.ready();
    vi.advanceTimersByTime(DRAW_MS);
    expect(failureReason(await drawn, WORDS)).toBe('too long');
    expect(diagrams.shown()).toBe(0);

    const next = diagrams.draw('B', null);
    const shown = diagrams.shown();
    expect(shown).not.toBe(0);
    frame.ready();
    frame.rendered(1, '<svg/>');
    await next;
    vi.advanceTimersByTime(IDLE_MS);
    expect(diagrams.shown()).toBe(0);
  });

  it('ends with the session: what it hadn’t drawn fails, and nothing is drawn after', async () => {
    const diagrams = new Diagrams();
    const drawn = diagrams.draw('A', null).catch((caught: unknown) => caught);
    diagrams.end();
    expect(failureReason(await drawn, WORDS)).toBe('locked');
    await expect(diagrams.draw('A', null)).rejects.toBeInstanceOf(DiagramFailed);
    expect(diagrams.shown()).toBe(0);
  });

  it('keeps what waits when the frame is ready before its view is there', async () => {
    const diagrams = new Diagrams();
    const drawn = diagrams.draw('A', null);
    diagrams.heard(JSON.stringify({ type: 'ready' }));
    const frame = framed(diagrams);
    expect(frame.said).toEqual([{ type: 'render', id: 0, source: 'A', look: null }]);
    frame.rendered(0, '<svg/>');
    await expect(drawn).resolves.toBe('<svg/>');
  });

  it('takes only the frame’s own messages', () => {
    const diagrams = new Diagrams();
    void diagrams.draw('A', null);
    const frame = framed(diagrams);
    diagrams.heard('not json');
    diagrams.heard(JSON.stringify({ type: 'render', id: 0, source: 'x' }));
    expect(frame.said).toEqual([]);
  });
});
