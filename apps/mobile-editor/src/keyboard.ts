const BAR = "[role='toolbar'][aria-controls='page-visual']";
/** The menus and popovers the toolbar opens, which Radix portals outside it. */
const OPENED =
  "[data-radix-popper-content-wrapper], [role='menu'], [role='dialog'], [role='listbox']";
/** Room kept above the toolbar, and below the top, around the line typed on. */
const MARGIN = 12;
/** How far a finger may move on a menu's button and still be a tap. */
const TAP_SLOP = 10;

/**
 * Whether the visual editor is being typed in (`typing` on the page), for
 * its format toolbar to sit on the keyboard (`keyboard.css`). Only the
 * visual editor itself (`#page-visual`) turns it on: its toolbar formats
 * that, not Properties' fields. Focus going to the toolbar, or a menu or
 * popover it opened, keeps it, so the toolbar doesn't move under them.
 * `--keyboard` is how far a keyboard covers the page from the bottom
 * where the page isn't shrunk for it (the Edit screen shrinks it). The
 * line typed on is kept in view above the toolbar (`keepCaretShown`), and
 * a swipe along the toolbar doesn't open the menu it started on
 * (`tapsOpenMenus`).
 */
export function followKeyboard() {
  const root = document.documentElement;
  const within = (target: unknown, selector: string) =>
    target instanceof Element && target.closest(selector) !== null;
  const place = () => {
    const view = window.visualViewport;
    const covered = view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
    root.style.setProperty('--keyboard', `${covered}px`);
  };
  const decide = () => {
    const focused = document.activeElement;
    const text =
      focused instanceof HTMLElement &&
      focused.isContentEditable &&
      within(focused, '#page-visual');
    if (text) root.classList.add('typing');
    // Anything else in the editor (a task's checkbox), the toolbar or a menu
    // it opened leaves it as it is: a tap there never moves the toolbar.
    else if (!within(focused, `#page-visual, ${BAR}, ${OPENED}`)) root.classList.remove('typing');
    place();
    shown();
  };
  let pending = 0;
  // After layout has settled, as the keyboard opening shrinks the page.
  const shown = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      // Only while the text itself has focus: a checkbox tapped in it
      // leaves the selection where it was, which isn't where the person is.
      const focused = document.activeElement;
      const inText =
        focused instanceof HTMLElement &&
        focused.isContentEditable &&
        focused.closest('#page-visual') !== null;
      if (root.classList.contains('typing') && inText) keepCaretShown();
    });
  };
  // After the tap that focused it is over: moved at once, the toolbar would
  // shift what was tapped between finger down and up, as a checkbox.
  document.addEventListener('focusin', () => setTimeout(decide, 0));
  // After focus has landed: a button or menu taking it keeps the toolbar.
  document.addEventListener('focusout', () => setTimeout(decide, 0));
  document.addEventListener('selectionchange', shown);
  document.addEventListener('input', shown);
  window.addEventListener('resize', shown);
  window.visualViewport?.addEventListener('resize', () => {
    place();
    shown();
  });
  window.visualViewport?.addEventListener('scroll', place);
  tapsOpenMenus();
}

/** Where the selection's moving end is on screen (its focus), or null if nowhere. */
function caretRect(): DOMRect | null {
  const selection = window.getSelection();
  const node = selection?.focusNode;
  if (!selection || !node) return null;
  const range = document.createRange();
  try {
    range.setStart(node, selection.focusOffset);
  } catch {
    return null;
  }
  range.collapse(true);
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (rect.height > 0) return rect;
  // No box where it is, as just after a line break: the text beside it.
  const beside = besideRect(node, selection.focusOffset);
  if (beside) return beside;
  // An empty line: its element's box stands in.
  const element = node instanceof Element ? node : node.parentElement;
  return element ? element.getBoundingClientRect() : null;
}

/** The box of the character at `offset` in `node`, or of the one before; null if none has one. */
function besideRect(node: Node, offset: number): DOMRect | null {
  // At the end of text ending in a line break, as a new last line of a code
  // block: the line starts at the break after it, not at the one before.
  if (
    node.nodeType === Node.TEXT_NODE &&
    offset === (node.textContent?.length ?? 0) &&
    node.textContent?.endsWith('\n')
  ) {
    const next = node.nextSibling;
    if (next instanceof HTMLBRElement) {
      const box = next.getBoundingClientRect();
      if (box.height > 0) return box;
    }
  }
  const text =
    node.nodeType === Node.TEXT_NODE
      ? { node, at: offset }
      : (() => {
          const child = node.childNodes[offset] ?? node.childNodes[offset - 1];
          if (!child) return null;
          if (child.nodeType === Node.TEXT_NODE) {
            return {
              node: child,
              at: child === node.childNodes[offset] ? 0 : child.textContent!.length,
            };
          }
          const first = child instanceof Element ? child.getClientRects()[0] : undefined;
          return first && first.height > 0 ? { rect: first } : null;
        })();
  if (!text) return null;
  if ('rect' in text) return text.rect;
  const length = text.node.textContent?.length ?? 0;
  for (const [start, end] of [
    [text.at, text.at + 1],
    [text.at - 1, text.at],
  ] as const) {
    if (start < 0 || end > length) continue;
    const range = document.createRange();
    range.setStart(text.node, start);
    range.setEnd(text.node, end);
    const box = range.getClientRects()[0];
    if (box && box.height > 0) return box;
  }
  return null;
}

/** The elements that scroll `from` up or down, nearest first, then the page. */
function scrollers(from: Node | null): Element[] {
  const found: Element[] = [];
  for (let at = from instanceof Element ? from : from?.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight) {
      found.push(at);
    }
  }
  const page = document.scrollingElement ?? document.documentElement;
  if (!found.includes(page)) found.push(page);
  return found;
}

/**
 * The line typed on in view: inside every scroller holding it, as much of
 * it as shows, and on the page between the top and the toolbar on the
 * keyboard. Each scroller, nearest first, brings it into its own visible
 * part, which the page then brings above the toolbar; done again, as the
 * page moving moves the scrollers in it.
 */
function keepCaretShown() {
  const bar = document.querySelector(BAR)?.getBoundingClientRect();
  const floor = (bar ? bar.top : window.innerHeight) - MARGIN;
  const page = document.scrollingElement ?? document.documentElement;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const scroller of scrollers(window.getSelection()?.focusNode ?? null)) {
      const caret = caretRect();
      if (!caret) return;
      const box = scroller.getBoundingClientRect();
      const shown = { top: scroller === page ? 0 : Math.max(box.top, 0) };
      const end = scroller === page ? floor + MARGIN : Math.min(box.bottom, floor + MARGIN);
      // Less room around the line where there is little: never more than it leaves.
      const room = Math.max(0, Math.min(MARGIN, (end - shown.top - caret.height) / 2));
      const top = shown.top + room;
      const bottom = end - room;
      if (bottom <= top) continue;
      // A line taller than the room, as a heading in a short pane: its top shows.
      const by =
        caret.height > bottom - top
          ? caret.top - top
          : caret.bottom > bottom
            ? caret.bottom - bottom
            : caret.top < top
              ? caret.top - top
              : 0;
      if (by === 0) continue;
      const before = scroller.scrollTop;
      scroller.scrollTop += by;
      moved ||= scroller.scrollTop !== before;
    }
    if (!moved) return;
  }
}

/**
 * The toolbar's menus (Radix opens them as a finger touches down) open on
 * a tap only: a finger that moves, as to scroll the toolbar sideways,
 * opens nothing. Its touch on a menu's button is held back, and given as
 * a press once the finger lifted where it was and the tap is over.
 */
function tapsOpenMenus() {
  let held: { trigger: Element; x: number; y: number } | null = null;
  let tapped: Element | null = null;
  let replaying = false;
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (replaying) return;
      // Any new touch starts afresh: a tap held from before is gone.
      held = null;
      tapped = null;
      if (event.pointerType !== 'touch') return;
      const trigger =
        event.target instanceof Element
          ? event.target.closest(`${BAR} [aria-haspopup='menu']`)
          : null;
      if (!trigger) return;
      // Before React hears it, at the page's root.
      event.stopPropagation();
      held = { trigger, x: event.clientX, y: event.clientY };
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    (event) => {
      if (!held || event.pointerType !== 'touch') return;
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) > TAP_SLOP) held = null;
    },
    true,
  );
  // Scrolling takes the touch: no tap.
  document.addEventListener('pointercancel', () => (held = null), true);
  // Lifted where it touched: a tap, given as a press once the tap is
  // over (its click, the last of it), so nothing after closes the menu.
  document.addEventListener(
    'pointerup',
    (event) => {
      if (!held || event.pointerType !== 'touch') return;
      tapped = held.trigger;
      held = null;
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      const trigger = tapped;
      tapped = null;
      // The click of that tap, on that button: anything else is its own.
      if (!trigger || !(event.target instanceof Node && trigger.contains(event.target))) return;
      event.stopPropagation();
      event.preventDefault();
      replaying = true;
      trigger.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          buttons: 1,
        }),
      );
      replaying = false;
    },
    true,
  );
}
