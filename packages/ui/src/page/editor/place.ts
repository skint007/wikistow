import { ownChanges } from './visual/live-text';

/**
 * Where the person is in the page's text, as one editor says (`place`) and
 * another is shown at (`show`) as they turn to it (#1763). Places are
 * offsets in `text`, the page's body as that editor had it: whoever takes
 * them moves them to its own (`placeIn`), as others may have changed it.
 */
export type EditorPlace = {
  readonly text: string;
  /** The cursor, or what's selected, from `anchor` to `head`; null if the person never put one in. */
  readonly selection: { readonly anchor: number; readonly head: number } | null;
  /**
   * What stays at its height: the line `at` is on, whose top is `top`
   * pixels below the top of what the editor shows. The cursor's if that's
   * in sight, else the first line in sight. Null to show the cursor
   * wherever that takes the least scrolling.
   */
  readonly look: { readonly at: number; readonly top: number } | null;
  /** Whether the cursor was in sight, so typing goes on where it's shown. */
  readonly inSight: boolean;
};

/** `place` in `text`, which its own became: beside the same characters, before what's new there. */
export function placeIn(place: EditorPlace, text: string): EditorPlace {
  if (place.text === text) return place;
  const changes = ownChanges(place.text, text);
  // `after` what's put in just there, as at a selection's start, which leaves it out.
  const moved = (at: number, after = false) => {
    let shift = 0;
    for (const { from, remove, insert } of changes) {
      if (from > at || (from === at && (!after || remove > 0))) break;
      // In what went: where that was.
      if (from + remove > at) return from + shift;
      shift += insert.length - remove;
    }
    return at + shift;
  };
  const { selection, look } = place;
  const ends = selection && {
    anchor: moved(selection.anchor, selection.anchor < selection.head),
    head: moved(selection.head, selection.head < selection.anchor),
  };
  // Nothing left of what was selected: a cursor where it was.
  const gone =
    ends && selection.anchor < selection.head
      ? ends.anchor > ends.head
      : !!ends && ends.anchor < ends.head;
  return {
    ...place,
    text,
    selection: ends && gone ? { anchor: ends.head, head: ends.head } : ends,
    look: look && { ...look, at: moved(look.at) },
  };
}

// Room left under a line, whose height as measured is its text's, not its row's.
const ROOM = 8;

/**
 * How far to scroll what `box` is the frame of, so a line whose top is at
 * `line` in the window is `top` below its own top, or as near as leaves
 * the line, `height` tall, in sight.
 */
export function scrollFor(
  box: { readonly top: number; readonly height: number },
  line: number,
  height: number,
  top: number,
): number {
  return line - box.top - Math.max(0, Math.min(top, box.height - height - ROOM));
}
