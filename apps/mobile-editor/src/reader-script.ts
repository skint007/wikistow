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
//   wikistowScroll(id)            go to the heading or anchor `id`
//   wikistowPlace(place | null)   put the person back where they were, and
//                                 from then on say where they are
//   wikistowFind(text | null)     find `text`, or stop finding
//   wikistowFindStep(1 | -1)      the next match, or the one before
// To the app (`ReactNativeWebView`): { type: 'ready', doc } once loaded;
// { type: 'found', count, current } as Find finds; and once placed,
// { type: 'place', doc, place } as the person reads (`reader-place.ts`).
// `doc` is this document's own, so what an earlier one said is told apart.
import type { FindSession } from '@/page/find/findable';
import { pageText } from '@/page/find/page-text';
import { goneTo, isPlace, placeAt, placeTop, type Marked, type Place } from './reader-place';

type Reader = {
  ReactNativeWebView?: { postMessage(text: string): void };
  wikistowParts?: (parts: Record<string, string>) => void;
  wikistowCopied?: (at: number, said: string) => void;
  wikistowScroll?: (id: string) => void;
  wikistowPlace?: (place: unknown) => void;
  wikistowFind?: (text: string | null) => void;
  wikistowFindStep?: (by: 1 | -1) => void;
};

const reader = window as unknown as Reader;
const post = (message: object) => reader.ReactNativeWebView?.postMessage(JSON.stringify(message));

// This document's own, among those the WebView loads.
const doc = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
  b.toString(16).padStart(2, '0'),
).join('');

/** The element `id` names, a heading or an anchor: by its ID, else as the reader names a heading (`heading-…`), so `#dates` finds `## Dates`. */
const named = (id: string) =>
  document.getElementById(id) ?? document.getElementById(`heading-${id}`);

// Where the person is (`Place`), from the app once it has put them back,
// then as they read; and where this script last put the window, so a
// scroll of its own isn't taken for theirs. The page keeps the place
// itself as what's above it changes: the browser's own way (scroll
// anchoring) is off, as Safari's has none, and it would take a place the
// page can't reach yet, a heading near the end of a page still filling
// in, for the person's.
let place: Place | null = null;
let placed = false;
let putAt: number | null = null;
let moved: number | null = null;
let telling: ReturnType<typeof setTimeout> | undefined;
document.documentElement.style.setProperty('overflow-anchor', 'none');

/** Each element with an ID, in the page's order, where it is from the top of the page. */
const marked = (): Marked[] =>
  Array.from(document.body.querySelectorAll('[id]'), (each) => ({
    id: each.id,
    top: each.getBoundingClientRect().top + window.scrollY,
    heading: /^H[1-6]$/.test(each.tagName),
  }));

/** The window where `place` says, if the page has it. */
const put = () => {
  if (!place) return;
  const top = placeTop(place, (id) => {
    const found = named(id);
    return found ? found.getBoundingClientRect().top + window.scrollY : null;
  });
  if (top === null) return;
  window.scrollTo({ top, behavior: 'instant' });
  putAt = window.scrollY;
};

/** Where the person is, worked out from the window, and told the app a moment later. */
const measure = () => {
  if (moved !== null) cancelAnimationFrame(moved);
  moved = null;
  place = placeAt(window.scrollY, marked());
  clearTimeout(telling);
  telling = setTimeout(tell, 200);
};
const tell = () => {
  if (placed) post({ type: 'place', doc, place });
};

window.addEventListener(
  'scroll',
  () => {
    if (!placed) return;
    // Where this script put it: the place it was put at stays, though the
    // page can't reach it yet.
    if (putAt !== null && Math.abs(window.scrollY - putAt) < 1) return;
    putAt = null;
    if (moved === null) moved = requestAnimationFrame(measure);
  },
  { passive: true },
);

// Kept as the page changes size: parts put in, an image drawn, a section
// opened. Not while the person's own scroll is still to be worked out,
// which would take them back to where they were a moment before.
new ResizeObserver(() => {
  if (placed && moved === null) put();
}).observe(document.body);

reader.wikistowParts = (parts) => {
  // Where the person is now, if they moved since it was last worked out,
  // so the page keeps it as the parts change what's above it.
  if (moved !== null) measure();
  for (const [id, html] of Object.entries(parts)) {
    const at = document.getElementById(id);
    if (at) at.innerHTML = html;
  }
};

reader.wikistowPlace = (given) => {
  place = isPlace(given) ? given : null;
  placed = true;
  put();
};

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

/** Go to the element `id` names, a heading or an anchor, at the top of the window, and keep it there. */
const scrollTo = (id: string) => {
  const found = named(id);
  if (!found) return;
  if (moved !== null) measure();
  place = goneTo(place, found.id, /^H[1-6]$/.test(found.tagName));
  put();
  clearTimeout(telling);
  tell();
};
reader.wikistowScroll = scrollTo;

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
    if (id) scrollTo(id);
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
  if (text === null) {
    session?.end();
    session = null;
    return;
  }
  session ??= findable.open((found) => post({ type: 'found', ...found }));
  session.search({ text, matchCase: false });
};
reader.wikistowFindStep = (by) => session?.step(by);

post({ type: 'ready', doc });
