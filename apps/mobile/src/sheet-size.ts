// How tall what an iOS sheet holds may be (#1518, `bottom-sheet.ios.tsx`).

/**
 * The most a sheet's content may take: `most`, which the sheet asks the
 * system for at the most, or the `room` that can be seen where that is less
 * than the content `wanted`, as over the keyboard, or where the system gives
 * the sheet less. Its list scrolls then, and its buttons stay in reach.
 * While the room follows from what is wanted, it is no limit, or the content
 * could never grow. A `tall` sheet's fills the room it has.
 */
export function limitOf({
  wanted,
  room,
  most,
  tall,
}: {
  wanted: number;
  room: number;
  most: number;
  tall: boolean;
}): number {
  if (room <= 0) return most;
  if (tall) return Math.min(room, most);
  return room < wanted - 1 ? room : most;
}
