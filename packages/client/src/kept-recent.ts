// The pages opened lately on a device (#1733): one sealed item beside the
// queue of changes made offline, as the settings waiting are
// (`kept-settings.ts`): apart from the kept pages, whose keeper deletes what
// it doesn't name, and may hold its turn for minutes. The queue never reads
// it, and signing out deletes it with the rest. Nothing of it is ever sent.
// Everything that writes here holds `queueExclusive`.
import { PageId, SpaceId } from '@wikistow/contracts';
import { z } from 'zod';
import { decodeUtf8, utf8 } from './encoding.ts';
import { readQueueItem } from './kept-settings.ts';
import type { KeptSealer, KeptStore } from './kept-store.ts';

/** What the item's name starts with, as no other item's in the queue does. */
const OPENED = 'p';

/** How many are kept. */
export const MAX_RECENT = 20;

/** A page opened on this device, and the space it was in then. */
export const RecentPage = z.object({ spaceId: SpaceId, pageId: PageId });
export type RecentPage = z.infer<typeof RecentPage>;

const Recent = z.object({ pages: z.array(RecentPage) });

type Queue = Pick<KeptStore, 'queue'>;

const recentName = (sealer: Pick<KeptSealer, 'name'>) => OPENED + sealer.name('pages opened');

// What an item opened to: none if it doesn't open, or isn't one, as damaged.
function opened(sealer: KeptSealer, sealed: Uint8Array): RecentPage[] {
  const plaintext = sealer.open(recentName(sealer), sealed);
  if (!plaintext) return [];
  try {
    return Recent.parse(JSON.parse(decodeUtf8(plaintext, 'pages opened'))).pages;
  } catch {
    return [];
  }
}

/** The pages opened, the latest first. Fails where they can't be read for now. */
export async function readRecent(store: Queue, sealer: KeptSealer): Promise<RecentPage[]> {
  const sealed = await readQueueItem(store, recentName(sealer));
  return sealed ? opened(sealer, sealed) : [];
}

export async function writeRecent(
  store: Queue,
  sealer: KeptSealer,
  pages: readonly RecentPage[],
): Promise<void> {
  const name = recentName(sealer);
  if (pages.length === 0) return store.queue.remove([name]);
  await store.queue.write(name, sealer.seal(name, utf8(JSON.stringify({ pages }))));
}

/** `pages` with `page` as the latest, once. The same array if it is already. */
export function withOpened(pages: readonly RecentPage[], page: RecentPage): readonly RecentPage[] {
  const [first] = pages;
  if (first?.pageId === page.pageId && first.spaceId === page.spaceId) return pages;
  return [page, ...pages.filter(({ pageId }) => pageId !== page.pageId)].slice(0, MAX_RECENT);
}

/** `pages` with `to` in the place of `pageId`, a page moved to another space, whose ID is new. */
export function withMoved(
  pages: readonly RecentPage[],
  pageId: PageId,
  to: RecentPage,
): readonly RecentPage[] {
  const at = pages.findIndex((page) => page.pageId === pageId);
  if (at === -1) return pages;
  const listed = pages.some((page) => page.pageId === to.pageId);
  return listed ? pages.toSpliced(at, 1) : pages.with(at, to);
}

/**
 * Seal the pages opened under `from`, one of the person's earlier keys,
 * again under `to`, their current key (section 4.6), after those opened
 * since. `listed` is what the queue holds, so with nothing there it costs
 * nothing.
 */
export async function sealRecentAgain(
  store: Queue,
  { from, to }: { from: KeptSealer; to: KeptSealer },
  listed: ReadonlySet<string>,
): Promise<void> {
  const old = recentName(from);
  if (!listed.has(old)) return;
  const earlier: readonly RecentPage[] = await readRecent(store, from);
  // Damaged, or the keys were wiped: left as it is.
  if (earlier.length === 0) return;
  const since = await readRecent(store, to);
  await writeRecent(store, to, since.reduceRight(withOpened, earlier));
  await store.queue.remove([old]);
}
