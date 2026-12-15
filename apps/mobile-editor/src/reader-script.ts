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
//   wikistowTasks({ allowed, hint, boxes })
//                                 each task's box as the page shows it now,
//                                 by where its item starts (`data-task`),
//                                 and whether a tap ticks it
//   wikistowFind(text | null)     find `text`, or stop finding
//   wikistowFindStep(1 | -1)      the next match, or the one before
// To the app (`ReactNativeWebView`): { type: 'ready' } once loaded,
// { type: 'found', count, current } as Find finds, and
// { type: 'tick', read, offset, checked } as a task's box is tapped, `read`
// the read the page was drawn from (the body's `data-read`).
import type { FindSession } from '@/page/find/findable';
import { pageText } from '@/page/find/page-text';

type Reader = {
  ReactNativeWebView?: { postMessage(text: string): void };
  wikistowParts?: (parts: Record<string, string>) => void;
  wikistowCopied?: (at: number, said: string) => void;
  wikistowScroll?: (id: string) => void;
  wikistowTasks?: (tasks: {
    allowed?: unknown;
    hint?: unknown;
    boxes?: Record<string, unknown>;
  }) => void;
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

// Tasks ticked while reading (#1251): the app says how each box is, the
// changes it queued made, and whether this person may tick them; a tap
// asks the app, which saves it, and shows at once where it may.
let ticking: { allowed: boolean } | null = null;
const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[data-task]'));
reader.wikistowTasks = (given) => {
  ticking = { allowed: given.allowed === true };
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
      read: document.body.dataset['read'] ?? '',
      offset: Number(box.getAttribute('data-task')),
      checked,
    });
    // Put back after the click undoes itself, where the tap may tick it.
    if (ticking.allowed)
      setTimeout(() => {
        box.checked = checked;
      }, 0);
  },
  true,
);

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

post({ type: 'ready' });
