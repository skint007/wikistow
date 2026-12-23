// Whether a picture of the phone reader's page is drawn smaller than it is,
// so a tap on it opens it alone (#1527, `reader-script.ts`).

type Size = { width: number; height: number };

/**
 * Whether a picture `natural` in size, drawn at `shown`, has more to show.
 * One still loading, or that didn't load, has no size and nothing to show;
 * a hair's difference is rounding, not scaling.
 */
export const drawnSmaller = (natural: Size, shown: Size): boolean =>
  shown.width > 0 &&
  shown.height > 0 &&
  (natural.width > shown.width * 1.02 || natural.height > shown.height * 1.02);
