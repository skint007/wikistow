const BAR = "[role='toolbar'][aria-controls='page-visual']";
/** The menus and popovers the toolbar opens, which Radix portals outside it. */
const OPENED =
  "[data-radix-popper-content-wrapper], [role='menu'], [role='dialog'], [role='listbox']";

/**
 * Whether the visual editor is being typed in (`typing` on the page), for
 * its format toolbar to sit on the keyboard (`keyboard.css`). Only the
 * visual editor itself (`#page-visual`) turns it on: its toolbar formats
 * that, not Properties' fields. Focus going to the toolbar, or a menu or
 * popover it opened, keeps it, so the toolbar doesn't move under them.
 * `--keyboard` is how far a keyboard covers the page from the bottom
 * where the page isn't shrunk for it (the Edit screen shrinks it).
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
  };
  document.addEventListener('focusin', decide);
  // After focus has landed: a button or menu taking it keeps the toolbar.
  document.addEventListener('focusout', () => setTimeout(decide, 0));
  window.visualViewport?.addEventListener('resize', place);
  window.visualViewport?.addEventListener('scroll', place);
}
