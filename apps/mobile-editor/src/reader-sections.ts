// Closed sections around a heading the reader sends the person to (#1338):
// a link to a heading, **On this page**, or the heading the app holds
// them at after a redraw (`wikistowScroll`). A heading inside a closed
// `<details>` isn't shown, so each one it is in is opened, as the person
// would open it to read there. Only when the person is sent there: the
// reader's resize handling, which keeps the window at the heading held,
// never opens one, so a section the person closes stays closed until they
// are sent into it again. Structural, so Node's tests run it.

/**
 * What of an element `T` this needs, as the DOM's `Element` has it: its
 * parent, its children, and for a `<details>`, whether it's open.
 */
export type SectionNode<T> = {
  readonly tagName: string;
  readonly parentElement: T | null;
  open?: boolean;
  contains(other: T): boolean;
  readonly children: ArrayLike<T>;
};

/** The `<summary>` a `<details>` shows while closed: its first child that is one. */
const summaryOf = <T extends SectionNode<T>>(details: T): T | null => {
  for (let at = 0; at < details.children.length; at += 1) {
    const child = details.children[at]!;
    if (child.tagName === 'SUMMARY') return child;
  }
  return null;
};

/**
 * Open each closed `<details>` that `element` is inside, outermost too,
 * where it isn't in that section's own summary, which shows while closed.
 * Returns how many were opened.
 */
export function openSectionsAround<T extends SectionNode<T>>(element: T): number {
  let opened = 0;
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (at.tagName !== 'DETAILS' || at.open) continue;
    const summary = summaryOf(at);
    if (summary?.contains(element)) continue;
    at.open = true;
    opened += 1;
  }
  return opened;
}
