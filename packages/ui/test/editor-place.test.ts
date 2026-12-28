import { describe, expect, it } from 'vite-plus/test';
import { placeIn, scrollFor, type EditorPlace } from '../src/page/editor/place.ts';

// The person's place as they turn from one editor to another (#1763),
// moved with what others change in the text meanwhile.

const at = (text: string, anchor: number, head = anchor): EditorPlace => ({
  text,
  selection: { anchor, head },
  look: { at: head, top: 10 },
  inSight: true,
});
/** `text` with `|` where the cursor is, or `[` and `]` around what's selected. */
const shown = ({ text, selection }: EditorPlace) => {
  if (!selection) return text;
  const { anchor, head } = selection;
  const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)];
  return from === to
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`;
};

describe('a place in text others changed', () => {
  it.each([
    ['One\n\nTwo\n', 6, 'Zero\n\nOne\n\nTwo\n', 'Zero\n\nOne\n\nT|wo\n'],
    ['One\n\nTwo\n', 6, 'One\n\nTwo\n\nThree\n', 'One\n\nT|wo\n\nThree\n'],
    // At a line's end, before what's put in there.
    ['One\n\nTwo', 8, 'One\n\nTwo\n\nThree', 'One\n\nTwo|\n\nThree'],
    // In what went: where it was.
    ['One\n\nBig\n\nThree\n', 6, 'One\n\nThree\n', 'One\n\n|Three\n'],
  ])('keeps a cursor by its text: %j at %i', (text, cursor, now, expected) => {
    const place = placeIn(at(text, cursor), now);
    expect(shown(place)).toBe(expected);
    expect(place.look?.at).toBe(place.selection?.head);
  });

  it('keeps what was selected, either way round, without what’s put in beside it', () => {
    const now = 'One very big two';
    expect(shown(placeIn(at('One big two', 4, 7), now))).toBe('One very [big] two');
    const back = placeIn(at('One big two', 7, 4), now);
    expect(back.selection).toEqual({ anchor: 12, head: 9 });
  });

  it('is a cursor once what was selected has gone', () => {
    const { selection } = placeIn(at('One big two', 4, 8), 'One two');
    expect(selection?.anchor).toBe(selection?.head);
    expect(selection?.head).toBe(4);
  });

  it('keeps what the person looked at, with no cursor to keep', () => {
    const place = { ...at('One\n\nTwo\n', 5), selection: null };
    expect(placeIn(place, 'Zero\n\nOne\n\nTwo\n')).toMatchObject({
      selection: null,
      look: { at: 11, top: 10 },
    });
  });
});

describe('how far to scroll to a line', () => {
  const box = { top: 100, height: 300 };
  it('puts it as far below the top as it was', () => {
    expect(scrollFor(box, 900, 20, 50)).toBe(750);
    expect(scrollFor(box, 120, 20, 50)).toBe(-30);
  });
  it('keeps it in sight in a lower box', () => {
    // Was 500 below the top: at the bottom of the 300 there are, its row whole.
    expect(scrollFor(box, 900, 20, 500)).toBe(528);
    // Taller than the box: from its top.
    expect(scrollFor(box, 900, 400, 50)).toBe(800);
  });
});
