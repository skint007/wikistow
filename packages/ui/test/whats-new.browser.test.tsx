import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vite-plus/test';
import { page, userEvent } from 'vite-plus/test/browser/context';
import changelog from '../../../CHANGELOG.md?raw';
import { Combobox } from '../src/components/ui/combobox.tsx';
import { i18n } from '../src/i18n/index.ts';
import { parseChangelog } from '../src/whats-new/changelog.ts';
import { highlightParts, matchingHighlights, searchWords } from '../src/whats-new/search.ts';
// As the app lays it out, so the list is as tall as it would be.
import '../src/styles/app.css';

// What's new goes to any release from one field (#757), however many
// releases there are: by mouse, by the arrows, or by Enter on what's typed;
// and finds a change by the words in its highlights (#771).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { releases } = parseChangelog(changelog);
// An older release than the newest, as a pill used to be; one no other
// release's highlights name, so typing its version lists it first.
const older = releases.find(
  (release) =>
    !release.prerelease &&
    release !== releases[0] &&
    !releases.some(
      (other) =>
        other !== release && matchingHighlights(other, searchWords(release.version)).length > 0,
    ),
)!;
vi.stubGlobal('__APP_VERSION__', older.version);
const { Route } = await import('../src/routes/_app/whats-new.tsx');
const WhatsNew = Route.options.component as ComponentType;

let unmount = () => {};
beforeEach(async () => {
  const container = document.createElement('div');
  container.style.height = '600px';
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<WhatsNew />));
  unmount = () => {
    act(() => root.unmount());
    container.remove();
  };
});
afterEach(() => unmount());

const field = () => document.querySelector<HTMLInputElement>('#release-finder')!;
const release = (version: string) => document.getElementById(`v${version}`) as HTMLDetailsElement;
const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')];
const option = (version: string) =>
  options().find((item) => item.firstElementChild?.textContent === version)!;

function expectOpenedAt(version: string) {
  expect(release(version).open).toBe(true);
  expect(document.activeElement).toBe(release(version).querySelector('summary'));
  // Done with, it empties and closes.
  expect(field().value).toBe('');
  expect(options()).toHaveLength(0);
}

it('shows one field in place of a pill for each release', () => {
  expect(releases.length).toBeGreaterThan(20);
  const nav = document.querySelector('nav[aria-label=Releases]')!;
  expect(nav.querySelectorAll('button')).toHaveLength(0);
  expect(field().labels?.[0]?.textContent).toBe('Find a release or a change');
  expect(field().getAttribute('role')).toBe('combobox');
  // Only the newest is open to begin with.
  expect(release(older.version).open).toBe(false);
});

it('lists each release with its date and marks, and opens the one clicked', async () => {
  await act(() => userEvent.click(field()));
  // The combobox draws the first 100 until something is typed.
  expect(options()).toHaveLength(Math.min(releases.length, 100));
  expect(option(older.version).textContent).toContain('This version');
  const date = new Date(`${older.date}T00:00:00Z`).toLocaleDateString(undefined, {
    dateStyle: 'long',
    timeZone: 'UTC',
  });
  expect(option(older.version).textContent).toContain(date);
  const beta = releases.find((item) => item.prerelease);
  if (beta) expect(option(beta.version).textContent).toContain('Prerelease');
  await act(() => userEvent.click(option(older.version)));
  expectOpenedAt(older.version);
});

it('narrows the list as a version is typed, and the arrows and Enter open one', async () => {
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(older.version));
  expect(options().length).toBeLessThan(releases.length);
  expect(options()[0]!.firstElementChild?.textContent).toBe(older.version);
  await act(() => userEvent.keyboard('{ArrowDown}{Enter}'));
  expectOpenedAt(older.version);
});

it('counts the releases in whole sentences, in the language shown', async () => {
  const count = () => document.querySelector('[role=status]')?.textContent;
  await act(() => userEvent.click(field()));
  expect(count()).toContain(`${releases.length} releases`);
  await act(() => userEvent.keyboard(older.version));
  const matched = options().length;
  expect(count()).toBe(`${matched} of ${releases.length} releases`);
  await act(() => i18n.changeLanguage('ja'));
  onTestFinished(async () => {
    await act(() => i18n.changeLanguage('en'));
  });
  // Not "1 of 45 件のリリース": the line is Japanese's own sentence.
  expect(count()).toBe(`${releases.length} 件のリリース中 ${matched} 件`);
});

it('opens the first release listed on Enter, with none reached by the arrows', async () => {
  const last = releases.at(-1)!;
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(`${last.version}{Enter}`));
  expectOpenedAt(last.version);
  // Something matching none leaves the field as typed.
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard('no such release{Enter}'));
  expect(field().value).toBe('no such release');
});

it('starts again from every release after the field is left, with none chosen', async () => {
  // A release with its beta listed after it.
  const stable = releases.find(
    (item) =>
      !item.prerelease && releases.some((other) => other.version.startsWith(`${item.version}-`)),
  )!;
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(`${stable.version}{ArrowDown}{ArrowDown}{Escape}`));
  // Opened again, Enter goes by what's typed, not the beta the arrows reached.
  await act(() => userEvent.keyboard('{ArrowDown}'));
  expect(options().length).toBeGreaterThan(1);
  expect(field().getAttribute('aria-activedescendant')).toBeNull();
  await act(() => userEvent.keyboard('{Enter}'));
  expectOpenedAt(stable.version);

  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(older.version));
  // Tab goes past the list, which closes, to the next thing on the page.
  await act(() => userEvent.keyboard('{Tab}'));
  expect(document.activeElement).toBe(document.querySelector('summary'));
  expect(field().value).toBe('');
  await act(() => userEvent.click(field()));
  expect(options()).toHaveLength(Math.min(releases.length, 100));
});

it('keeps the list open for a press in it off the options, as on its scrollbar', async () => {
  await act(() => userEvent.click(field()));
  const status = document.querySelector<HTMLElement>('[role=status]')!;
  await act(() => userEvent.click(status));
  expect(document.activeElement).toBe(field());
  expect(options().length).toBeGreaterThan(0);
});

it('leaves Enter that ends composing text to the text', async () => {
  await act(() => userEvent.click(field()));
  const typed = releases[0]!.date.slice(0, 4);
  await act(() => userEvent.keyboard(typed));
  // As an input method sends it, taking the word composed: Safari's with
  // key code 229 and `isComposing` false. With an option the arrows reached too.
  for (const composed of [{ isComposing: true }, { keyCode: 229 }]) {
    await act(() => userEvent.keyboard('{ArrowDown}'));
    act(() => {
      field().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...composed }),
      );
    });
    expect(field().value).toBe(typed);
    expect(document.activeElement).toBe(field());
  }
});

/** The list and where it is, and whether it is in the window, clear of the field. */
function boxes() {
  const list = document.querySelector<HTMLElement>('[role=listbox]')!;
  const at = list.getBoundingClientRect();
  const box = field().getBoundingClientRect();
  const clear = at.bottom < box.top || at.top > box.bottom;
  return { list, at, field: box, fits: clear && at.top >= 0 && at.bottom <= window.innerHeight };
}

it('fits the list in a short window, so the option the arrows reach shows', async () => {
  // A phone held sideways (#759).
  await page.viewport(390, 320);
  onTestFinished(() => page.viewport(414, 896));
  const scroller = document.scrollingElement!;
  const before = { scroll: scroller.scrollTop, field: field().getBoundingClientRect().top };
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard('{ArrowDown}'.repeat(10)));
  const reached = document.getElementById(field().getAttribute('aria-activedescendant')!)!;
  expect(reached).toBe(options()[9]);
  const shown = reached.getBoundingClientRect();
  expect(shown.top).toBeGreaterThanOrEqual(0);
  expect(shown.bottom).toBeLessThanOrEqual(window.innerHeight);
  // The list is in the window, and only it scrolled.
  const { list, at, fits } = boxes();
  expect(fits).toBe(true);
  expect(at.height).toBeGreaterThan(shown.height * 2);
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(scroller.scrollTop).toBe(before.scroll);
  expect(field().getBoundingClientRect().top).toBe(before.field);
});

it('opens the list over the field near the bottom of the window, scrolling only it', async () => {
  // The field near the bottom of the window, with more room over it.
  const top = field().getBoundingClientRect().top;
  document.body.style.paddingTop = `${Math.max(0, window.innerHeight - 60 - top)}px`;
  onTestFinished(() => void (document.body.style.paddingTop = ''));
  await act(() => userEvent.click(field()));
  const { list, at, field: box } = boxes();
  expect(at.bottom).toBeLessThan(box.top);
  expect(at.top).toBeGreaterThanOrEqual(0);
  // No taller than 16rem, room or not.
  expect(at.height).toBeLessThanOrEqual(256);
  const scroller = document.scrollingElement!;
  const before = scroller.scrollTop;
  await act(() => userEvent.keyboard('{ArrowDown}'.repeat(10)));
  expect(list.scrollTop).toBeGreaterThan(0);
  const shown = options()[9]!.getBoundingClientRect();
  expect(shown.top).toBeGreaterThanOrEqual(at.top - 1);
  expect(shown.bottom).toBeLessThanOrEqual(at.bottom + 1);
  expect(scroller.scrollTop).toBe(before);
  // And back up to the first.
  await act(() => userEvent.keyboard('{ArrowUp}'.repeat(9)));
  expect(list.scrollTop).toBe(0);
});

it('fits the list again when the window shrinks with it open', async () => {
  onTestFinished(() => page.viewport(414, 896));
  await act(() => userEvent.click(field()));
  expect(boxes().at.height).toBe(256);
  // As a phone's keyboard opening, or the window made shorter.
  await page.viewport(414, 300);
  await expect.poll(() => boxes().fits).toBe(true);
  expect(boxes().at.height).toBeGreaterThan(50);
});

it('keeps the list inside a box that scrolls, as a page is, and clear of a bar over it', async () => {
  // As a page's card: a scrolling box, with its toolbar over the top.
  const card = document.querySelector<HTMLElement>('[data-region=whats-new]')!.parentElement!;
  Object.assign(card.style, { height: '360px', overflowY: 'auto', marginTop: '100px' });
  const bar = document.createElement('div');
  bar.dataset['region'] = 'page.toolbar';
  Object.assign(bar.style, { position: 'fixed', top: '100px', height: '150px', width: '100%' });
  document.body.append(bar);
  onTestFinished(() => bar.remove());
  // The field near the card's bottom, so the list goes over it.
  card.style.paddingTop = `${card.getBoundingClientRect().bottom - field().getBoundingClientRect().bottom - 40}px`;
  await act(() => userEvent.click(field()));
  const { at, field: box } = boxes();
  expect(at.bottom).toBeLessThan(box.top);
  // All of it, the count too, under the bar.
  expect(document.querySelector('[role=status]')!.getBoundingClientRect().top).toBeGreaterThan(250);
  expect(at.height).toBeGreaterThan(50);
});

it('places the list by every release, not what was typed when it opened', async () => {
  await page.viewport(390, 320);
  onTestFinished(() => page.viewport(414, 896));
  await act(() => userEvent.click(field()));
  const fresh = boxes().at;
  // Opened again on text matching nothing, then emptied: where it opens fresh.
  await act(() => userEvent.keyboard('no such release{Escape}'));
  await act(() => userEvent.click(field()));
  await act(() => userEvent.clear(field()));
  expect(boxes().at.toJSON()).toEqual(fresh.toJSON());
  expect(boxes().fits).toBe(true);
});

it('opens a short list under the field when it fits there, though there is more room over it', async () => {
  const box = document.createElement('div');
  // Room for the three under the field, and more over it.
  Object.assign(box.style, { position: 'fixed', left: '0', right: '0', bottom: '180px' });
  document.body.append(box);
  const root = createRoot(box);
  const few = ['red', 'green', 'blue'].map((value) => ({ value, label: null }));
  await act(async () =>
    root.render(<Combobox id="few" value="" onChange={() => {}} options={few} />),
  );
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
  });
  const input = document.querySelector<HTMLInputElement>('#few')!;
  await act(() => userEvent.click(input));
  const list = box.querySelector('[role=listbox]')!.getBoundingClientRect();
  expect(list.top).toBeGreaterThan(input.getBoundingClientRect().bottom);
  expect(list.bottom).toBeLessThanOrEqual(window.innerHeight);
});

it("gives the list the count's room when typing makes the rows taller", async () => {
  await page.viewport(390, 294);
  onTestFinished(() => page.viewport(414, 896));
  // The phone's top bar, leaving a little more room over the field than under it.
  const bar = document.createElement('header');
  bar.dataset['region'] = 'topbar';
  Object.assign(bar.style, { position: 'fixed', top: '0', height: '60px', width: '100%' });
  document.body.append(bar);
  onTestFinished(() => bar.remove());
  const { word } = wordIn();
  await act(() => userEvent.click(field()));
  // Releases found by a word in their highlights show the change too.
  await act(() => userEvent.keyboard(word));
  await act(() => userEvent.keyboard('{ArrowDown}'));
  const shown = options()[0]!.getBoundingClientRect();
  const { at, fits } = boxes();
  expect(fits).toBe(true);
  expect(shown.top).toBeGreaterThanOrEqual(at.top - 1);
  expect(shown.bottom).toBeLessThanOrEqual(at.bottom + 1);
});

it("leaves out the boxes around a dialog, which don't clip the list in it", async () => {
  // A dialog whose place in the page is a short scrolling box.
  const outer = document.createElement('div');
  Object.assign(outer.style, { height: '60px', overflowY: 'auto' });
  // Tall enough for the list: as the browser draws it, a dialog scrolls its own.
  const dialog = document.createElement('dialog');
  Object.assign(dialog.style, { height: '400px', width: '300px', marginTop: '200px' });
  outer.append(dialog);
  // At the top of the page, over the field's place in the dialog.
  document.body.prepend(outer);
  const root = createRoot(dialog);
  const many = Array.from({ length: 30 }, (_, i) => ({ value: `option ${i}`, label: null }));
  await act(async () =>
    root.render(<Combobox id="in-dialog" value="" onChange={() => {}} options={many} />),
  );
  onTestFinished(() => {
    act(() => root.unmount());
    outer.remove();
  });
  dialog.showModal();
  const input = document.querySelector<HTMLInputElement>('#in-dialog')!;
  await act(() => userEvent.click(input));
  expect(dialog.querySelector('[role=listbox]')!.getBoundingClientRect().height).toBe(256);
});

it('keeps the count hidden once hiding it lets the rows grow shorter', async () => {
  // As a scrollbar the count brings wraps a row: rows taller while it shows.
  const style = document.createElement('style');
  style.textContent = '[role=status]:not(.sr-only) + [role=listbox] li { height: 60px }';
  document.head.append(style);
  // Room for the count and a row and a half of the short rows, not of the tall.
  const box = document.createElement('div');
  Object.assign(box.style, { position: 'fixed', top: '0', width: '300px', height: '138px' });
  box.style.overflowY = 'auto';
  document.body.append(box);
  const root = createRoot(box);
  const two = ['red', 'green'].map((value) => ({ value, label: null }));
  await act(async () =>
    root.render(<Combobox id="two" value="" onChange={() => {}} options={two} />),
  );
  onTestFinished(() => {
    act(() => root.unmount());
    box.remove();
    style.remove();
  });
  await act(() => userEvent.click(document.querySelector<HTMLInputElement>('#two')!));
  expect(box.querySelector('[role=status]')!.classList.contains('sr-only')).toBe(true);
  expect(box.querySelectorAll('[role=option]')).toHaveLength(2);
});

it('draws no part of the list out of the window when the window leaves the field out', async () => {
  await page.viewport(390, 320);
  onTestFinished(() => page.viewport(414, 896));
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard('{ArrowDown}'.repeat(10)));
  // Shorter than the field's top: nowhere next to it is in the window.
  await page.viewport(390, Math.floor(field().getBoundingClientRect().top) - 10);
  await expect.poll(() => window.innerHeight).toBeLessThan(field().getBoundingClientRect().top);
  await act(() => userEvent.keyboard('{ArrowDown}'));
  await expect
    .poll(() => {
      const { at } = boxes();
      return at.height === 0 || (at.top >= 0 && at.bottom <= window.innerHeight);
    })
    .toBe(true);
});

it('opens the list under the field when a bar covers the top of it', async () => {
  await page.viewport(390, 320);
  onTestFinished(() => page.viewport(414, 896));
  // More room over the field, but the phone's top bar reaches into it.
  const bar = document.createElement('header');
  bar.dataset['region'] = 'topbar';
  const height = field().getBoundingClientRect().top + 4;
  Object.assign(bar.style, { position: 'fixed', top: '0', height: `${height}px`, width: '100%' });
  document.body.append(bar);
  onTestFinished(() => bar.remove());
  await act(() => userEvent.click(field()));
  const { at, field: box, fits } = boxes();
  expect(at.top).toBeGreaterThan(box.bottom);
  expect(fits).toBe(true);
});

it("gives the list the count's room when there is little, so the option reached shows", async () => {
  // A phone sideways with its keyboard open: the field near the top of a very short window.
  await page.viewport(390, 150);
  onTestFinished(() => page.viewport(414, 896));
  window.scrollBy(0, field().getBoundingClientRect().top - 40);
  onTestFinished(() => window.scrollTo(0, 0));
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard('{ArrowDown}'.repeat(3)));
  const shown = options()[2]!.getBoundingClientRect();
  const { at, fits } = boxes();
  expect(fits).toBe(true);
  expect(shown.top).toBeGreaterThanOrEqual(at.top - 1);
  expect(shown.bottom).toBeLessThanOrEqual(at.bottom + 1);
  // The count is still there for a screen reader.
  expect(document.querySelector('[role=status]')?.textContent).toContain('releases');
});

// The longest word of a highlight in an older release, and that release.
function wordIn() {
  for (const release of releases.slice(1)) {
    for (const { items } of release.highlights) {
      for (const item of items) {
        const word = item
          .replaceAll('`', '')
          .split(/[^\p{L}]+/u)
          .filter((w) => w.length >= 7)
          .sort((a, b) => b.length - a.length)[0];
        if (word) return { release, item, word: word.toLowerCase() };
      }
    }
  }
  throw new Error('no highlight with a long word');
}

it('finds releases by a word in their highlights, showing the change that matched', async () => {
  const { release: target, word } = wordIn();
  const holding = releases.filter((r) => matchingHighlights(r, [word]).length > 0);
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(word.toUpperCase()));
  expect(options().map((item) => item.firstElementChild?.textContent)).toEqual(
    holding.slice(0, 100).map((r) => r.version),
  );
  // The change itself, its matching word marked, so it can be told apart.
  const shown = option(target.version);
  const first = matchingHighlights(target, [word])[0]!;
  expect(shown.textContent).toContain(first.replaceAll('`', ''));
  expect(shown.querySelector('mark')?.textContent?.toLowerCase()).toBe(word);
  await act(() => userEvent.click(shown));
  expect(release(target.version).open).toBe(true);
  expect(field().value).toBe('');
  // The focus goes to the first highlight holding the word, in view.
  const focused = document.activeElement as HTMLElement;
  expect(focused.tagName).toBe('LI');
  expect(release(target.version).contains(focused)).toBe(true);
  expect(focused.querySelector('mark')).not.toBeNull();
  // Opened, the matches are marked there, and nowhere else.
  const marks = [...document.querySelectorAll('mark')];
  expect(marks.length).toBeGreaterThan(0);
  for (const mark of marks) {
    expect(release(target.version).contains(mark)).toBe(true);
    expect(mark.textContent?.toLowerCase()).toBe(word);
  }
  // Picked by its version, nothing is marked.
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(`${older.version}{Enter}`));
  expect(document.querySelectorAll('mark')).toHaveLength(0);
});

it('matches every word typed, in any order, and Enter opens the first', async () => {
  const { release: target, item, word } = wordIn();
  const other = item
    .replaceAll('`', '')
    .split(/[^\p{L}]+/u)
    .find((w) => w.length >= 4 && w.toLowerCase() !== word)!;
  const first = releases.find((r) => matchingHighlights(r, [other.toLowerCase(), word]).length);
  expect(first).toBeDefined();
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(`${word} ${other}`));
  expect(options().some((o) => o.firstElementChild?.textContent === target.version)).toBe(true);
  await act(() => userEvent.keyboard('{Enter}'));
  expect(release(first!.version).open).toBe(true);
  expect(release(first!.version).contains(document.activeElement)).toBe(true);
  expect(release(first!.version).querySelectorAll('mark').length).toBeGreaterThanOrEqual(2);
});

it('marks a word that runs into code on both sides, as it matches', () => {
  // As `IDENTITY_ROTATION=off`. reads, pasted from the page without its backticks.
  const parts = highlightParts('Set `IDENTITY_ROTATION=off`. Then', ['identity_rotation=off.']);
  expect(parts).toEqual([
    { code: false, pieces: [{ text: 'Set ', marked: false }] },
    { code: true, pieces: [{ text: 'IDENTITY_ROTATION=off', marked: true }] },
    {
      code: false,
      pieces: [
        { text: '.', marked: true },
        { text: ' Then', marked: false },
      ],
    },
  ]);
});

it('finds a term typed with the backticks its Markdown has', async () => {
  const withCode = releases.find((r) =>
    r.highlights.some(({ items }) => items.some((item) => /`[A-Za-z_]{6,}`/.test(item))),
  )!;
  const term = withCode.highlights
    .flatMap(({ items }) => items)
    .map((item) => /`([A-Za-z_]{6,})`/.exec(item)?.[1])
    .find(Boolean)!;
  await act(() => userEvent.click(field()));
  await act(() => userEvent.keyboard(`\`${term}\``));
  expect(options().some((o) => o.firstElementChild?.textContent === withCode.version)).toBe(true);
});

it('takes straight quotes as typed for the curly ones of the changelog, and marks them', () => {
  const parts = highlightParts('What’s new opens a release', searchWords("what's"));
  expect(parts[0]!.pieces[0]).toEqual({ text: 'What’s', marked: true });
});
