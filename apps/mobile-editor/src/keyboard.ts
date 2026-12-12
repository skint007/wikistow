/**
 * Whether something in the editor is being typed in (`typing` on the
 * page), for the format toolbar to sit on the keyboard (`keyboard.css`),
 * and how far the keyboard covers the page from the bottom (`--keyboard`).
 * Android's WebView shrinks the page for the keyboard, so that is 0
 * there; iOS's covers it, and the visual viewport says by how much.
 */
export function followKeyboard() {
  const root = document.documentElement;
  const editable = (target: EventTarget | null) =>
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea, [contenteditable]'));
  const place = () => {
    const view = window.visualViewport;
    const covered = view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
    root.style.setProperty('--keyboard', `${covered}px`);
  };
  document.addEventListener('focusin', (event) => {
    if (editable(event.target)) root.classList.add('typing');
    place();
  });
  document.addEventListener('focusout', () => {
    // Focus moving within the editor, as to a toolbar button, keeps it.
    setTimeout(() => {
      if (!editable(document.activeElement)) root.classList.remove('typing');
    }, 0);
  });
  window.visualViewport?.addEventListener('resize', place);
  window.visualViewport?.addEventListener('scroll', place);
}
