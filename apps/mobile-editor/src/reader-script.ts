// The phone reader's own script (`apps/mobile/src/reader.ts`), which the
// app gives the reader's WebView as it loads the page. The page itself runs
// none: its policy allows no script, and what it holds is sanitized. Built
// on its own into `reader.js` (`vite.config.ts`), with the web's own Find
// on page for a page as read (`page/find/page-text.ts`), so the phone finds
// what the web finds.
//
// From the app (`injectJavaScript`):
//   wikistowParts({ id: html })   put each part, HTML the app made, in its place
//   wikistowCopied(n, said)       a code block's Copy says it copied, a moment
//   wikistowScroll(id)            go to the heading or anchor `id`, the closed
//                                 sections it is in opened, and stay there
//                                 until the person touches the page
//   wikistowTasks({ allowed, hint, boxes, at })
//                                 each task's box as the page shows it now,
//                                 by where its item starts (`data-task`),
//                                 whether a tap ticks it, and the load of
//                                 the page they are from, which a tap names
//   wikistowFind(text | null)     find `text`, or stop finding
//   wikistowFindStep(1 | -1)      the next match, or the one before
//   wikistowPassages(passages)    find comments' passages, underlining those marked
//   wikistowShowPassage(key)      select a passage found, and bring it into view
// To the app (`ReactNativeWebView`): { type: 'ready' } once loaded,
// { type: 'found', count, current } as Find finds, { type: 'selection',
// quote } as what's selected changes, { type: 'passages', at } where each
// passage is, { type: 'passage', key } for a tap on one underlined,
// { type: 'went', id } for a link to a heading of the page followed, and
// { type: 'left' } once the person touches the page, or goes elsewhere
// in it, after being sent to a heading (`reader-heading.ts` in the app),
// { type: 'tick', offset, checked, at } as a task's box is tapped, and
// { type: 'picture', id | src, alt } for a tap on a picture drawn smaller
// than it is: the attachment it is, or a diagram's own image.
// Each names the read the document was made from (`read`).
//
// Passages are read from the page's own text by the web's rules
// (`comments/own-text.ts`, ADR 0014 decision 5), so a quote made here is
// found on the web, and one made there is found here.
import { findQuote, quoteAt, type QuoteText } from '@wikistow/client/passages';
import { offsetsOf, pointAt, rangeOf, readOwnText, selectedIn } from '@/comments/own-text';
import type { FindSession } from '@/page/find/findable';
import { pageText } from '@/page/find/page-text';
import { drawnSmaller } from './reader-pictures';
import { openSectionsAround } from './reader-sections';

type Reader = {
  ReactNativeWebView?: { postMessage(text: string): void };
  wikistowParts?: (parts: Record<string, string>) => void;
  wikistowCopied?: (at: number, said: string) => void;
  wikistowScroll?: (id: string) => void;
  wikistowTasks?: (tasks: {
    allowed?: unknown;
    hint?: unknown;
    boxes?: Record<string, unknown>;
    at?: unknown;
  }) => void;
  wikistowFind?: (text: string | null) => void;
  wikistowFindStep?: (by: 1 | -1) => void;
  wikistowPassages?: (passages: Passage[]) => void;
  wikistowShowPassage?: (key: string) => void;
};

/** A comment's passage, by its thread: underlined where `underline`, as an open thread's is. */
type Passage = { key: string; quote: QuoteText; underline: boolean };

const reader = window as unknown as Reader;
// The read this document was made from (`<meta name="wikistow-read">`), with
// every message: the app takes none from a document it no longer shows.
const read = document.querySelector('meta[name="wikistow-read"]')?.getAttribute('content') ?? '';
const post = (message: object) =>
  reader.ReactNativeWebView?.postMessage(JSON.stringify({ ...message, read }));

reader.wikistowParts = (parts) => {
  for (const [id, html] of Object.entries(parts)) {
    const at = document.getElementById(id);
    if (at) at.innerHTML = html;
  }
  // The page's text changed: passages may be found, or lost, by it.
  placePassages();
};

// Tasks ticked while reading (#1251): the app says how each box is, the
// changes it queued made, and whether this person may tick them; a tap
// asks the app, which saves it, and shows at once where it may.
let ticking: { allowed: boolean; at: number } | null = null;
const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[data-task]'));
reader.wikistowTasks = (given) => {
  ticking = { allowed: given.allowed === true, at: typeof given.at === 'number' ? given.at : 0 };
  const hint = typeof given.hint === 'string' ? given.hint : null;
  for (const box of boxes()) {
    const checked = given.boxes?.[box.getAttribute('data-task') ?? ''];
    // Only a task the page's text has there: not a box the page's own HTML holds.
    if (typeof checked !== 'boolean') {
      box.disabled = true;
      continue;
    }
    box.checked = checked;
    // Tappable either way: one that can't be ticked says why when tapped.
    box.disabled = false;
    box.setAttribute('aria-disabled', String(!ticking.allowed));
    if (hint) box.setAttribute('aria-description', hint);
    else box.removeAttribute('aria-description');
  }
};
document.addEventListener(
  'click',
  (event) => {
    const box = event.target instanceof HTMLInputElement ? event.target : null;
    if (!box?.matches('input[data-task]') || !ticking) return;
    // The box as the tap leaves it is what is asked; the app's word decides what it shows.
    const checked = box.checked;
    event.preventDefault();
    post({
      type: 'tick',
      offset: Number(box.getAttribute('data-task')),
      checked,
      // The load of the page the boxes shown are from (#1385).
      at: ticking.at,
    });
    // Put back after the click undoes itself, where the tap may tick it.
    if (ticking.allowed)
      setTimeout(() => {
        box.checked = checked;
      }, 0);
  },
  true,
);

// A picture drawn smaller than it is opens alone (#1527). One in a link
// follows it, and one in a section's summary opens the section.
const pictureAt = (target: EventTarget | null): HTMLImageElement | null => {
  const picture = target instanceof HTMLImageElement ? target : null;
  if (!picture?.matches('img[data-picture], .diagram img')) return null;
  if (picture.closest('a[href], button, label, summary')) return null;
  const { width, height } = picture.getBoundingClientRect();
  const natural = { width: picture.naturalWidth, height: picture.naturalHeight };
  return drawnSmaller(natural, { width, height }) ? picture : null;
};
document.addEventListener('click', (event) => {
  const picture = pictureAt(event.target);
  if (!picture) return;
  const id = picture.getAttribute('data-picture');
  post({ type: 'picture', ...(id === null ? { src: picture.src } : { id }), alt: picture.alt });
});

const copied = new Map<Element, ReturnType<typeof setTimeout>>();
reader.wikistowCopied = (at, said) => {
  const link = document.querySelector(`a.copy[href="wikistow-copy:${Number(at)}"]`);
  if (!link) return;
  const was = link.getAttribute('data-said') ?? link.textContent ?? '';
  link.setAttribute('data-said', was);
  link.textContent = said;
  clearTimeout(copied.get(link));
  copied.set(
    link,
    setTimeout(() => {
      link.textContent = was;
    }, 1500),
  );
};

// The heading or anchor the window is kept at, where the app or a link
// sent the person (#1322), until they touch the page: a part filled in or
// an image drawn above it doesn't take them away from it. Whether the app
// was told they left it since it last sent them there.
let holding: string | null = null;
let saidLeft = false;

/**
 * The element `id` names, a heading or an anchor: by its ID, else as the
 * reader names a heading (`heading-…`), so `#dates` finds `## Dates`.
 */
const named = (id: string) =>
  document.getElementById(id) ?? document.getElementById(`heading-${id}`);
/** Go to the element `id` names, at the top of the window. */
const scrollTo = (id: string) => named(id)?.scrollIntoView({ block: 'start' });
/**
 * Send the person to `id` and hold them there: each closed section it is
 * in opened first (#1338), each time they are sent, so a second link
 * opens one they closed since. Holding there as the page changes size
 * only scrolls (below), and never opens one.
 */
const goAndHold = (id: string) => {
  holding = id;
  saidLeft = false;
  const element = named(id);
  if (element) openSectionsAround<Element>(element);
  scrollTo(id);
};
reader.wikistowScroll = goAndHold;

/** The person goes elsewhere: the window is theirs, and the app no longer sends them back. */
const leave = () => {
  holding = null;
  if (saidLeft) return;
  saidLeft = true;
  post({ type: 'left' });
};
// Each way the person moves the page themselves starts with one of these;
// the page's own scrolls, and the browser's, never do.
for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown'])
  window.addEventListener(type, leave, { capture: true, passive: true });
// A section opened or closed by its summary, as a screen reader's
// activation does with a click alone: the person's own (#1338), so a
// redraw doesn't open again one they closed. Only clicks, which the
// script never makes; a heading link in a summary still goes there.
document.addEventListener(
  'click',
  (event) => {
    // Or the toggle a browser draws for a section with no summary, whose
    // click names the section itself.
    const target = event.target;
    if (
      target instanceof Element &&
      (target.closest('summary') ||
        (target instanceof HTMLDetailsElement && !target.querySelector(':scope > summary')))
    )
      leave();
  },
  { capture: true, passive: true },
);
// Kept there as the page changes size under it.
new ResizeObserver(() => {
  if (holding !== null) scrollTo(holding);
}).observe(document.body);

// A link to a heading of this page (`#dates`) goes there, which the
// WebView, its page loaded from text, doesn't do by itself.
document.addEventListener(
  'click',
  (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    if (!link) return;
    event.preventDefault();
    let id = link.getAttribute('href')?.slice(1) ?? '';
    try {
      id = decodeURIComponent(id);
    } catch {
      // As written.
    }
    if (!id) return;
    goAndHold(id);
    post({ type: 'went', id });
  },
  true,
);

// Find on page: its title and body, as the web's reader finds in them; its
// properties are left out (`data-find="skip"`), as on the web.
const findable = pageText(() =>
  [document.querySelector('h1.title'), document.querySelector('article')].filter(
    (root): root is Element => root !== null,
  ),
);
let session: FindSession | null = null;
reader.wikistowFind = (text) => {
  // Find takes the window to what it finds: the app, which asked, knows.
  if (text !== null) holding = null;
  if (text === null) {
    session?.end();
    session = null;
    return;
  }
  session ??= findable.open((found) => post({ type: 'found', ...found }));
  session.search({ text, matchCase: false });
};
reader.wikistowFindStep = (by) => {
  leave();
  session?.step(by);
};

// The page's body, whose text a passage is in (`data-quote-root`).
const body = () => document.querySelector('[data-quote-root]');

/**
 * What's selected in the body quotes, as the web's reader reads it: a
 * quote, `too-long`, or null with nothing to quote. Read again a moment
 * after the selection changes, not on every change: reading the page's
 * text walks the whole page, and a handle dragged moves it often.
 */
let reading: ReturnType<typeof setTimeout> | null = null;
let told = '';
const tellSelection = () => {
  reading = null;
  const root = body();
  const range = root && selectedIn(root);
  let quote: QuoteText | 'too-long' | null = null;
  if (root && range) {
    const own = readOwnText(root);
    const at = offsetsOf(own, range);
    const found = at && quoteAt(own.text, at.from, at.to);
    quote = found?.kind === 'quote' ? found.quote : found?.kind === 'too-long' ? 'too-long' : null;
  }
  const message = JSON.stringify({ type: 'selection', quote });
  if (message === told) return;
  told = message;
  post({ type: 'selection', quote });
};
document.addEventListener('selectionchange', () => {
  reading ??= setTimeout(tellSelection, 120);
});

const highlights = () =>
  typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;
/** Where open threads' passages are underlined (`::highlight(comment-passage)`), as on the web. */
const UNDERLINE = 'comment-passage';

let passages: Passage[] = [];
let underlined: { key: string; range: Range }[] = [];
/** Find each passage in the body as its text is now, underline those marked, and say where each is. */
function placePassages() {
  const root = body();
  if (!root) return;
  const own = readOwnText(root);
  const at: Record<string, number | null> = {};
  underlined = [];
  for (const { key, quote, underline } of passages) {
    const match = findQuote(own.text, quote);
    at[key] = match?.from ?? null;
    const range = match && underline ? rangeOf(own, match.from, match.to) : null;
    if (range) underlined.push({ key, range });
  }
  if (underlined.length > 0)
    highlights()?.set(UNDERLINE, new Highlight(...underlined.map((each) => each.range)));
  else highlights()?.delete(UNDERLINE);
  post({ type: 'passages', at });
}
reader.wikistowPassages = (given) => {
  passages = given;
  placePassages();
};
reader.wikistowShowPassage = (key) => {
  const root = body();
  const passage = passages.find((each) => each.key === key);
  if (!root || !passage) return;
  const own = readOwnText(root);
  const match = findQuote(own.text, passage.quote);
  const range = match && rangeOf(own, match.from, match.to);
  if (!range) return;
  leave();
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
};

// A tap on an underlined passage, nothing selected and not on a link,
// opens its thread, as a click does on the web. A picture in one that opens
// alone does only that: the words around it open the thread.
document.addEventListener('click', (event) => {
  if (underlined.length === 0 || !getSelection()?.isCollapsed) return;
  if (event.target instanceof Element && event.target.closest('a, button, input, label, summary'))
    return;
  if (pictureAt(event.target)) return;
  const at = pointAt(event.clientX, event.clientY);
  const hit = at && underlined.find(({ range }) => range.isPointInRange(at.node, at.offset));
  if (hit) post({ type: 'passage', key: hit.key });
});

post({ type: 'ready' });
