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
    if (within(focused, '#page-visual')) root.classList.add('typing');
    else if (!(root.classList.contains('typing') && within(focused, `${BAR}, ${OPENED}`))) {
      root.classList.remove('typing');
    }
    place();
    shown();
  };
  let pending = 0;
  // After layout has settled, as the keyboard opening shrinks the page.
  const shown = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      if (root.classList.contains('typing')) keepCaretShown();
    });
  };
  document.addEventListener('focusin', decide);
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

/** Where the caret is, or the selection's end, on screen; null if nowhere. */
function caretRect(): DOMRect | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0).cloneRange();
  range.collapse(false);
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (rect.height > 0) return rect;
  // An empty line has no box: its element's stands in.
  const node = selection.focusNode;
  const element = node instanceof Element ? node : node?.parentElement;
  return element ? element.getBoundingClientRect() : null;
}

/** The element that scrolls `from` up or down, nearest first, then the page. */
function scrollers(from: Node | null): Element[] {
  const found: Element[] = [];
  for (let at = from instanceof Element ? from : from?.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight) {
      found.push(at);
    }
  }
  found.push(document.scrollingElement ?? document.documentElement);
  return found;
}

/**
 * The line typed on in view: above the toolbar on the keyboard, and below
 * the top. The editor's own scroller moves first, then the page, as far
 * as each can.
 */
function keepCaretShown() {
  const bar = document.querySelector(BAR)?.getBoundingClientRect();
  const bottom = (bar ? bar.top : window.innerHeight) - MARGIN;
  for (const scroller of scrollers(window.getSelection()?.focusNode ?? null)) {
    const caret = caretRect();
    if (!caret) return;
    const by =
      caret.bottom > bottom ? caret.bottom - bottom : caret.top < MARGIN ? caret.top - MARGIN : 0;
    if (by === 0) return;
    scroller.scrollTop += by;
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
  let replaying = false;
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'touch' || replaying) return;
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
  let tapped: Element | null = null;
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
      if (!trigger) return;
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
