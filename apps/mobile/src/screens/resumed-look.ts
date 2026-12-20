// A folder's or space's image picked before the vault locked (#1466). Its
// screen opens again for it (`useResumePicks`), and the photo is made ready
// before the screen offers anything: no tint, emoji, name or Save is there
// to race it. It becomes the screen's choice only if the version of the
// metadata it was picked on still stands once it is ready, so it starts as
// a pick made on that version would.
import type { IconMediaType } from '@wikistow/client/pictures';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import type { PickedPicture } from '../device';
import { iconImage, refusalText, type ReadyImage } from '../image-prep';
import { resumeLook, type LookPlace } from '../look-resume';
import type { Words } from '../words';
import { hearsSignOut } from '../hears-sign-out';
import { live, type PagesTools } from './PagesTab';
import { useResumedPick } from './resumed-picks';

/**
 * Null while the server says the folder's or space's metadata is still at
 * the version `place` was picked on; else what to say. Asked of the server
 * itself, never of a tree kept for offline, which may be older than the
 * lock: offline, or with no answer, the photo isn't offered.
 */
async function servedStands(
  tools: PagesTools,
  spaceId: SpaceId,
  folderId: FolderId | null,
  place: LookPlace,
): Promise<string | null> {
  const { words } = tools;
  const stale = folderId ? words.looks.folderStale : words.spaces.lookStale;
  if (!live(tools)) return words.manage.needsConnection;
  try {
    // The server's word that the session ended signs the account out, as the tree's own read does.
    const tree = await hearsSignOut(tools.signedOut, () =>
      tools.library.loadTree(tools.ctx, spaceId),
    )();
    const metadata = folderId
      ? tree.folders.find((each) => each.id === folderId)?.metadata
      : tree.space?.metadata;
    return metadata?.head === place.head ? null : stale;
  } catch {
    return words.manage.needsConnection;
  }
}

/**
 * Going on with the photo `resumed` names, for a screen of `kind`, once
 * `ready`: its metadata read since the vault opened. `problem` says why it
 * can't be used as things stand, as the version it was picked on gone, or
 * null; it is asked before the photo is made ready and again once it is.
 * Then `use` gets the image and the place, whose head the choice is made
 * on; otherwise `say` gets what to show. Returns
 * whether the photo is still being made ready: the screen offers nothing
 * meanwhile. The photo is let go of whatever comes of it, and nothing is
 * used once the screen is gone, as after a lock.
 */
export function useResumedLook({
  words,
  resumed,
  kind,
  ready,
  problem,
  tools,
  spaceId,
  folderId,
  use,
  say,
}: {
  words: Words;
  resumed: string | undefined;
  kind: LookPlace['kind'];
  ready: boolean;
  problem: (place: LookPlace) => string | null;
  /** For the server's word on the version, and the stale words to say if it moved on. */
  tools: PagesTools;
  spaceId: SpaceId;
  /** The folder's, or null for the space's own metadata. */
  folderId: FolderId | null;
  /** Make the choice on `place.head`, the version the photo was picked on, never the one shown. */
  use: (icon: ReadyImage<IconMediaType>, place: LookPlace) => void;
  say: (text: string) => void;
}): boolean {
  const [preparing, setPreparing] = useState(resumed !== undefined);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  // The screen as it is now, asked again once the photo is ready.
  const now = useRef({ problem, use, say });
  now.current = { problem, use, say };
  useResumedPick<PickedPicture>(
    resumed,
    kind,
    ready,
    ({ place, value }) =>
      void resumeLook({
        place: place as LookPlace,
        picture: value,
        prepare: () => iconImage(value),
        problem: (look) => now.current.problem(look),
        confirm: (look) => servedStands(tools, spaceId, folderId, look),
        use: (icon, look) => now.current.use(icon, look),
        say: (text) => now.current.say(text),
        refusal: (error) => refusalText(words, error) ?? words.edit.fileNotAdded,
        shown: () => mounted.current,
      }).finally(() => {
        if (mounted.current) setPreparing(false);
      }),
    () => setPreparing(false),
  );
  return preparing;
}
