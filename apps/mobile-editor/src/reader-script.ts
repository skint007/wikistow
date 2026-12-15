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
//   wikistowFind(text | null)     find `text`, or stop finding
//   wikistowFindStep(1 | -1)      the next match, or the one before
// To the app (`ReactNativeWebView`): { type: 'ready' } once loaded, and
// { type: 'found', count, current } as Find finds.
import type { FindSession } from '@/page/find/findable';
import { pageText } from '@/page/find/page-text';

type Reader = {
  ReactNativeWebView?: { postMessage(text: string): void };
  wikistowParts?: (parts: Record<string, string>) => void;
  wikistowCopied?: (at: number, said: string) => void;
  wikistowScroll?: (id: string) => void;
  wikistowFind?: (text: string | null) => void;
  wikistowFindStep?: (by: 1 | -1) => void;
};

const reader = window as unknown as Reader;
const post = (message: object) => reader.ReactNativeWebView?.postMessage(JSON.stringify(message));

reader.wikistowParts = (parts) => {
  for (const [id, html] of Object.entries(parts)) {
    const at = document.getElementById(id);
    if (at) at.innerHTML = html;
  }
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

/**
 * Go to the element `id` names, a heading or an anchor, at the top of the
 * window: by its ID, else as the reader names a heading (`heading-…`), so
 * `#dates` finds `## Dates`.
 */
const scrollTo = (id: string) =>
  (document.getElementById(id) ?? document.getElementById(`heading-${id}`))?.scrollIntoView({
    block: 'start',
  });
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

// The person's first touch, from which a heading the page opened at is theirs to leave.
document.addEventListener('touchstart', () => post({ type: 'touched' }), {
  once: true,
  passive: true,
});

post({ type: 'ready' });
