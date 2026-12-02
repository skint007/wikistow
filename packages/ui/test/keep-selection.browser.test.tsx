import { afterEach, describe, expect, it } from 'vite-plus/test';
import { keepPlace, keepSelection } from '../src/page/keep-selection.ts';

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

describe('the place being read', () => {
  const frame = () =>
    new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 20)));
  const paragraphs = (from: number, count: number) =>
    Array.from({ length: count }, (_, at) => `Paragraph ${from + at}.`);

  /** A card 200px tall scrolling a body of `texts`, kept, scrolled to `paragraph`. */
  async function card(texts: string[], paragraph: string) {
    const scroller = document.createElement('div');
    scroller.style.cssText = 'height: 200px; overflow-y: auto; overflow-anchor: auto';
    const root = document.createElement('div');
    root.innerHTML = `<div class="page-body">${texts.map((text) => `<p style="margin: 0; height: 40px">${text}</p>`).join('')}</div>`;
    scroller.append(root);
    document.body.append(scroller);
    const body = root.firstElementChild!;
    const at = [...body.children].find((p) => p.textContent === paragraph) as HTMLElement;
    scroller.scrollTop = at.offsetTop - scroller.offsetTop + 10;
    await frame();
    stops.push(keepPlace(root, scroller));
    await frame();
    return { scroller, body, top: () => at.getBoundingClientRect().top };
  }

  /** The text at the card's top: the paragraph whose box holds it. */
  const atTop = (scroller: Element, body: Element) => {
    const top = scroller.getBoundingClientRect().top;
    return [...body.children].find((p) => p.getBoundingClientRect().bottom > top)?.textContent;
  };

  it('stays on what was read when blocks are added above it, their nodes reused by place', async () => {
    const { scroller, body } = await card(paragraphs(1, 60), 'Paragraph 41.');
    expect(atTop(scroller, body)).toBe('Paragraph 41.');
    const newer = [...paragraphs(1, 5).map((text) => `New ${text}`), ...paragraphs(1, 60)];
    newer.forEach((text, at) => {
      const paragraph = body.children[at];
      if (!paragraph)
        body.insertAdjacentHTML('beforeend', `<p style="margin: 0; height: 40px">${text}</p>`);
      else if (paragraph.textContent !== text) paragraph.firstChild!.nodeValue = text;
    });
    await frame();
    expect(atTop(scroller, body)).toBe('Paragraph 41.');
  });

  it('shows what is added at the very top', async () => {
    const { scroller, body } = await card(paragraphs(1, 20), 'Paragraph 1.');
    scroller.scrollTop = 0;
    await frame();
    body.firstElementChild!.insertAdjacentHTML(
      'beforebegin',
      '<p style="margin: 0; height: 40px">New.</p>',
    );
    await frame();
    expect(scroller.scrollTop).toBe(0);
    expect(atTop(scroller, body)).toBe('New.');
  });
});
