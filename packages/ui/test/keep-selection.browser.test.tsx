import { afterEach, describe, expect, it } from 'vite-plus/test';
import { keepSelection } from '../src/page/keep-selection.ts';

// What's selected in the reader stays selected as a newer version is drawn
// in place (#820), where React Markdown reuses a block's nodes for others.

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  document.body.replaceChildren();
});

/** A body of paragraphs, kept, with the paragraph `selected` selected. */
async function body(paragraphs: string[], selected: number) {
  const root = document.createElement('div');
  root.innerHTML = paragraphs.map((text) => `<p>${text}</p>`).join('');
  document.body.append(root);
  stops.push(keepSelection(root));
  const range = document.createRange();
  range.selectNodeContents(root.children[selected]!);
  getSelection()?.removeAllRanges();
  getSelection()?.addRange(range);
  await settled();
  return root;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
const selection = () => getSelection()?.toString() ?? '';

/** Each paragraph's text set again, in place, as React reuses them by place, and one more added. */
async function drawn(root: Element, paragraphs: string[]) {
  paragraphs.forEach((text, at) => {
    const paragraph = root.children[at];
    // As React does, only where the text differs.
    if (paragraph) {
      if (paragraph.textContent !== text) paragraph.firstChild!.nodeValue = text;
    } else root.insertAdjacentHTML('beforeend', `<p>${text}</p>`);
  });
  await settled();
}

describe('the reader’s selection', () => {
  it('stays on its text when a paragraph is added above it', async () => {
    const root = await body(['First.', 'Second.', 'Third.'], 1);
    expect(selection()).toBe('Second.');
    await drawn(root, ['New.', 'First.', 'Second.', 'Third.']);
    expect(selection()).toBe('Second.');
    expect(root.children[2]!.contains(getSelection()!.getRangeAt(0).startContainer)).toBe(true);
  });

  it('stays on its own one of two alike, found by the text around it', async () => {
    const root = await body(['Site A', 'Ready', 'End.'], 1);
    await drawn(root, ['Site B', 'Ready', 'Site A', 'Ready', 'End.']);
    expect(selection()).toBe('Ready');
    expect(root.children[3]!.contains(getSelection()!.getRangeAt(0).startContainer)).toBe(true);
  });

  it('stays on the second of two copies alike all around when something else changes', async () => {
    const long = 'a'.repeat(80);
    const page = ['Intro', long, 'Ready', long, long, 'Ready', long, 'Footnote 1'];
    const root = await body(page, 5);
    await drawn(root, [...page.slice(0, -1), 'Footnote 2']);
    expect(selection()).toBe('Ready');
    expect(root.children[5]!.contains(getSelection()!.getRangeAt(0).startContainer)).toBe(true);
  });

  it('stays where it is when the text beside it changes', async () => {
    const long = 'a'.repeat(80);
    const page = ['Site', long, 'Ready', long, 'Site', long, 'Ready', long];
    const root = await body(page, 6);
    await drawn(root, [...page.slice(0, -1), 'Changed beside it.']);
    expect(selection()).toBe('Ready');
    expect(root.children[6]!.contains(getSelection()!.getRangeAt(0).startContainer)).toBe(true);
  });

  it('goes where its text went', async () => {
    const root = await body(['First.', 'Second.'], 1);
    await drawn(root, ['First.', 'Changed.']);
    expect(selection()).not.toBe('Second.');
  });

  it('isn’t brought back after the person pressed', async () => {
    const root = await body(['First.', 'Second.', 'Third.'], 1);
    document.dispatchEvent(new PointerEvent('pointerdown'));
    getSelection()?.removeAllRanges();
    await drawn(root, ['New.', 'First.', 'Second.', 'Third.']);
    expect(selection()).toBe('');
  });
});
