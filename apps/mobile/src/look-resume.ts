// Going on with a folder's or space's image picked before the vault locked
// (#1466), apart from the screen: the steps `useResumedLook` takes, so a
// test can follow them.
import type { PickPlace } from './held-picks';

export type LookPlace = Extract<PickPlace, { kind: 'folder-look' | 'space-look' }>;

/**
 * Make `picture` ready for `place` and hand it to `use`, with `place`,
 * whose `head` the choice is made on, never the version shown when it
 * lands, which may have moved on meanwhile; unless `problem`
 * says why not, asked before and again once it is ready, as the version it
 * was picked on may move on meanwhile, or `confirm`, the server's word on
 * that version, asked last, once it is ready, so a change while it was
 * made ready counts; then `say` gets what to show, as it does for a
 * refusal of `prepare`. Nothing is used or said once `shown` is
 * false, as when the screen went with a lock. `picture` is let go of
 * whatever comes of it.
 */
export async function resumeLook<T>({
  place,
  picture,
  prepare,
  problem,
  confirm,
  use,
  say,
  refusal,
  shown,
}: {
  place: LookPlace;
  picture: { release(): void };
  prepare: () => Promise<T>;
  problem: (place: LookPlace) => string | null;
  /** The server's word: null while the version it was picked on stands, else what to say. */
  confirm: (place: LookPlace) => Promise<string | null>;
  /** The choice is made on `place.head`, the version the photo was picked on. */
  use: (image: T, place: LookPlace) => void;
  say: (text: string) => void;
  /** What to say for `prepare`'s refusal. */
  refusal: (error: unknown) => string;
  shown: () => boolean;
}): Promise<void> {
  try {
    const before = problem(place);
    if (before !== null) return say(before);
    const image = await prepare();
    if (!shown()) return;
    const after = problem(place);
    if (after !== null) return say(after);
    // Last, as it is offered: a change while it was made ready counts too.
    const served = await confirm(place);
    if (!shown()) return;
    if (served !== null) return say(served);
    // oxlint-disable-next-line react/rules-of-hooks -- no hook: what the caller does with the image
    use(image, place);
  } catch (error) {
    if (shown()) say(refusal(error));
  } finally {
    picture.release();
  }
}
