import { describe, expect, it } from 'vite-plus/test';
import { openSectionsAround, type SectionNode } from '../../mobile-editor/src/reader-sections.ts';

/** A small element tree, as the reader's DOM has one, with `<details>` open or closed. */
class Node implements SectionNode<Node> {
  parentElement: Node | null = null;
  readonly children: Node[] = [];
  open?: boolean;
  readonly tagName: string;
  constructor(tagName: string, kids: Node[] = [], open?: boolean) {
    this.tagName = tagName;
    if (tagName === 'DETAILS') this.open = open ?? false;
    for (const kid of kids) {
      kid.parentElement = this;
      this.children.push(kid);
    }
  }
  contains(other: Node): boolean {
    for (let at: Node | null = other; at; at = at.parentElement) if (at === this) return true;
    return false;
  }
}
const el = (tag: string, kids: Node[] = []) => new Node(tag, kids);
const details = (kids: Node[], open = false) => new Node('DETAILS', kids, open);

describe('closed sections around a heading the person is sent to (#1338)', () => {
  it('opens each closed section the heading is in, outermost too', () => {
    const heading = el('H2');
    const inner = details([el('SUMMARY'), heading]);
    const outer = details([el('SUMMARY'), el('P'), inner]);
    el('ARTICLE', [outer]);
    expect(openSectionsAround(heading)).toBe(2);
    expect(inner.open).toBe(true);
    expect(outer.open).toBe(true);
  });

  it('leaves open sections, and sections the heading is not in, as they are', () => {
    const heading = el('H2');
    const open = details([el('SUMMARY'), heading], true);
    const other = details([el('SUMMARY'), el('H2')]);
    el('ARTICLE', [open, other]);
    expect(openSectionsAround(heading)).toBe(0);
    expect(other.open).toBe(false);
  });

  it('a heading in a section’s own summary, shown while closed, leaves that section closed', () => {
    const heading = el('H3');
    const section = details([el('SUMMARY', [heading]), el('P')]);
    const outer = details([el('SUMMARY'), section]);
    el('ARTICLE', [outer]);
    expect(openSectionsAround(heading)).toBe(1);
    expect(section.open).toBe(false);
    expect(outer.open).toBe(true);
  });

  it('opens a section again each time, after the person closed it', () => {
    const heading = el('H2');
    const section = details([el('SUMMARY'), heading]);
    el('ARTICLE', [section]);
    openSectionsAround(heading);
    section.open = false;
    expect(openSectionsAround(heading)).toBe(1);
    expect(section.open).toBe(true);
  });
});
