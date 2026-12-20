/**
 * Where a script's form, drawn in `element`, puts what it portals: its
 * menus, popovers and pickers. Into a box of its own in the shadow root
 * `element` is drawn in, as the phone reader draws each plugin view (#1373),
 * so they take that root's styles; the document's body elsewhere (null).
 * `remove` takes the box away with the form.
 */
export function portalRoot(element: HTMLElement): { box: HTMLElement | null; remove: () => void } {
  const root = element.getRootNode();
  if (!(root instanceof ShadowRoot)) return { box: null, remove: () => {} };
  const box = document.createElement('div');
  box.dataset['portal'] = '';
  // No box of its own in the layout: an inline field's line goes on past it.
  box.style.display = 'contents';
  root.append(box);
  return { box, remove: () => box.remove() };
}
