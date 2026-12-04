import { afterEach, describe, expect, it } from 'vite-plus/test';
import { keepPlace, keepSelection } from '../src/page/keep-selection.ts';
import { settle } from './settle.ts';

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
  // A wait, not a signal: the selection's events come a task or so later,
  // and a selection that is to stay put has nothing to wait for.
  await settle(50);
  return root;
}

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
  // As in `body`: what is kept in place gives no signal that it was.
  await settle(50);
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
  // A frame drawn, then a short wait for the scroll kept after it, which
  // gives no signal of its own.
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

  it('stays on the item read in a long list when items are added above it in that list', async () => {
    const scroller = document.createElement('div');
    scroller.style.cssText = 'height: 200px; overflow-y: auto';
    const root = document.createElement('div');
    const items = paragraphs(1, 60);
    root.innerHTML = `<div class="page-body"><ul>${items.map((text) => `<li style="height: 40px">${text}</li>`).join('')}</ul></div>`;
    scroller.append(root);
    document.body.append(scroller);
    const list = root.querySelector('ul')!;
    scroller.scrollTop = (list.children[40] as HTMLElement).offsetTop - scroller.offsetTop + 10;
    await frame();
    stops.push(keepPlace(root, scroller));
    await frame();
    const top = () => {
      const at = scroller.getBoundingClientRect().top;
      return [...list.children].find((li) => li.getBoundingClientRect().bottom > at)?.textContent;
    };
    expect(top()).toBe('Paragraph 41.');
    const newer = [...paragraphs(1, 5).map((text) => `New ${text}`), ...items];
    newer.forEach((text, at) => {
      const item = list.children[at];
      if (!item) list.insertAdjacentHTML('beforeend', `<li style="height: 40px">${text}</li>`);
      else if (item.textContent !== text) item.firstChild!.nodeValue = text;
    });
    await frame();
    expect(top()).toBe('Paragraph 41.');
  });

  it('stays where it is when a block’s text changes, though the same text is further down', async () => {
    const texts = [
      ...paragraphs(1, 30),
      'Notes',
      ...paragraphs(31, 30),
      'Notes',
      ...paragraphs(61, 10),
    ];
    const { scroller, body } = await card(texts, 'Notes');
    const before = scroller.scrollTop;
    body.children[30]!.firstChild!.nodeValue = 'Renamed';
    await frame();
    expect(scroller.scrollTop).toBe(before);
  });

  it('stays on what was read when blocks are added above it and taken away below', async () => {
    const { scroller, body } = await card(paragraphs(1, 60), 'Paragraph 41.');
    const newer = [...paragraphs(1, 5).map((text) => `New ${text}`), ...paragraphs(1, 55)];
    newer.forEach((text, at) => {
      if (body.children[at]!.textContent !== text) body.children[at]!.firstChild!.nodeValue = text;
    });
    await frame();
    expect(atTop(scroller, body)).toBe('Paragraph 41.');
  });

  it('stays where it is when its heading is renamed and blocks are added at the end', async () => {
    const texts = [...paragraphs(1, 30), 'Notes', 'One.', 'Two.', 'Notes', ...paragraphs(31, 30)];
    const { scroller, body } = await card(texts, 'Notes');
    const before = scroller.scrollTop;
    body.children[30]!.firstChild!.nodeValue = 'Renamed';
    body.insertAdjacentHTML(
      'beforeend',
      '<p style="margin: 0; height: 40px">End.</p><p style="margin: 0; height: 40px">More.</p>',
    );
    await frame();
    expect(scroller.scrollTop).toBe(before);
  });

  it('stays on the item read when a list above it grows, though it shares the item’s text', async () => {
    const scroller = document.createElement('div');
    scroller.style.cssText = 'height: 200px; overflow-y: auto';
    const root = document.createElement('div');
    const li = (text: string) => `<li style="height: 40px">${text}</li>`;
    const filler = paragraphs(1, 20).map(
      (text) => `<p style="margin: 0; height: 40px">${text}</p>`,
    );
    root.innerHTML = `<div class="page-body"><h2>Market</h2><ul>${li('Apples')}${li('Milk')}</ul>${filler.join('')}<h2>Shop</h2><ul>${li('Bread')}${li('Milk')}${li('Eggs')}</ul>${filler.join('')}</div>`;
    scroller.append(root);
    document.body.append(scroller);
    const shopMilk = root.querySelectorAll('ul')[1]!.children[1] as HTMLElement;
    scroller.scrollTop = shopMilk.offsetTop - scroller.offsetTop + 10;
    await frame();
    stops.push(keepPlace(root, scroller));
    await frame();
    const market = root.querySelector('ul')!;
    ['Pears', 'Plums', 'Apples', 'Milk'].forEach((text, at) => {
      const item = market.children[at];
      if (!item) market.insertAdjacentHTML('beforeend', li(text));
      else if (item.textContent !== text) item.firstChild!.nodeValue = text;
    });
    await frame();
    const at = scroller.getBoundingClientRect().top;
    expect(shopMilk.getBoundingClientRect().bottom).toBeGreaterThan(at);
    expect(shopMilk.getBoundingClientRect().top).toBeLessThan(at + 40);
  });

  for (const [change, newer] of [
    ['added', [...paragraphs(1, 40), 'New.', ...paragraphs(41, 20)]],
    ['taken away', [...paragraphs(1, 39), ...paragraphs(41, 20)]],
  ] as const)
    it(`stays on what was read when a block just above it is ${change}`, async () => {
      const { scroller, body } = await card(paragraphs(1, 60), 'Paragraph 41.');
      newer.forEach((text, at) => {
        const paragraph = body.children[at];
        if (!paragraph)
          body.insertAdjacentHTML('beforeend', `<p style="margin: 0; height: 40px">${text}</p>`);
        else if (paragraph.textContent !== text) paragraph.firstChild!.nodeValue = text;
      });
      for (const extra of [...body.children].slice(newer.length)) extra.remove();
      await frame();
      expect(atTop(scroller, body)).toBe('Paragraph 41.');
    });

  it('puts back a block that kept its node but moved in the page, where the browser doesn’t', async () => {
    const { scroller, body } = await card(paragraphs(1, 60), 'Paragraph 41.');
    scroller.style.overflowAnchor = 'none';
    body.children[2]!.insertAdjacentHTML(
      'afterend',
      '<h3 style="margin: 0; height: 80px">New</h3>',
    );
    await frame();
    expect(atTop(scroller, body)).toBe('Paragraph 41.');
  });

  it('leaves a jump to a heading where it went, though links in the body are drawn afresh', async () => {
    const { scroller, body } = await card(paragraphs(1, 60), 'Paragraph 11.');
    (body.children[44] as HTMLElement).scrollIntoView();
    body.children[2]!.replaceChildren(document.createTextNode('Paragraph 3.'));
    await frame();
    expect(atTop(scroller, body)).toBe('Paragraph 45.');
  });

  it('keeps it in the window where the card doesn’t scroll, as on a phone', async () => {
    const root = document.createElement('div');
    const texts = paragraphs(1, 80);
    root.innerHTML = `<div class="page-body">${texts.map((text) => `<p style="margin: 0; height: 40px">${text}</p>`).join('')}</div>`;
    const cardElement = document.createElement('article');
    cardElement.append(root);
    document.body.append(cardElement);
    const body = root.firstElementChild!;
    (body.children[40] as HTMLElement).scrollIntoView();
    await frame();
    stops.push(keepPlace(root, cardElement));
    await frame();
    const top = () =>
      [...body.children].find((p) => p.getBoundingClientRect().bottom > 0)?.textContent;
    expect(top()).toBe('Paragraph 41.');
    const newer = [...paragraphs(1, 3).map((text) => `New ${text}`), ...texts];
    newer.forEach((text, at) => {
      const paragraph = body.children[at];
      if (!paragraph)
        body.insertAdjacentHTML('beforeend', `<p style="margin: 0; height: 40px">${text}</p>`);
      else if (paragraph.textContent !== text) paragraph.firstChild!.nodeValue = text;
    });
    await frame();
    expect(top()).toBe('Paragraph 41.');
    window.scrollTo(0, 0);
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
