import type { PageId, SpaceId } from '@wikistow/contracts';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vite-plus/test';
import {
  decryptedIcon,
  drawsIcon,
  PAGE_ICON_MOST,
  pageIconKey,
  pageIconOptions,
  type PageIcon,
} from '../src/page-icons.ts';

const icon = (mediaType = 'image/webp', size = 100, audience = 'draft'): PageIcon =>
  ({ ref: { id: 'a1', blobHash: 'h1', mediaType, size }, audience }) as unknown as PageIcon;
const space = 's' as SpaceId;
const page = 'p' as PageId;

describe('page icons in the tree', () => {
  it('draws only an icon’s types, up to its size', () => {
    expect(drawsIcon(icon())).toBe(true);
    expect(drawsIcon(icon('image/svg+xml'))).toBe(false);
    expect(drawsIcon(icon('image/png', PAGE_ICON_MOST + 1))).toBe(false);
    expect(drawsIcon(null)).toBe(false);
  });

  it('keys each by its page, and the version’s file and audience', () => {
    expect(pageIconKey(space, page, icon())).not.toEqual(
      pageIconKey(space, page, icon('image/webp', 100, 'published')),
    );
    expect(pageIconKey(space, page, icon())).toEqual(pageIconKey(space, page, icon()));
  });

  it('reads one for the version’s audience, kept until the vault locks', async () => {
    const reads: unknown[] = [];
    const options = pageIconOptions(
      async (where, audience, ref) => {
        reads.push([where, audience, ref.id]);
        return new Uint8Array([7]);
      },
      space,
      page,
      icon(),
    );
    expect(await options.queryFn()).toEqual({
      mediaType: 'image/webp',
      bytes: new Uint8Array([7]),
    });
    expect(reads).toEqual([[{ spaceId: space, pageId: page }, 'draft', 'a1']]);
  });

  it('reads one once, though the tabs refresh every read as the app comes back; one that failed again', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let reads = 0;
    let fail = true;
    const options = pageIconOptions(
      async () => {
        reads += 1;
        if (fail) throw new Error('offline');
        return new Uint8Array([7]);
      },
      space,
      page,
      icon(),
    );
    const observer = new QueryObserver(queries, options);
    const stop = observer.subscribe(() => {});
    await expect.poll(() => observer.getCurrentResult().status).toBe('error');
    fail = false;
    await queries.invalidateQueries();
    await expect.poll(() => observer.getCurrentResult().status).toBe('success');
    expect(reads).toBe(2);
    await queries.invalidateQueries();
    await queries.refetchQueries();
    expect(reads).toBe(2);
    stop();
  });

  it('refuses a file larger than the tree draws, whatever its record said', async () => {
    const options = pageIconOptions(
      async () => new Uint8Array(PAGE_ICON_MOST + 1),
      space,
      page,
      icon(),
    );
    await expect(options.queryFn()).rejects.toThrow();
  });

  it('offers only what the tree already opened, under the same key', () => {
    const cache = new Map<string, unknown>();
    const queries = { getQueryData: (key: readonly unknown[]) => cache.get(JSON.stringify(key)) };
    const opened = { mediaType: 'image/webp', bytes: new Uint8Array([7]) };
    const large = { mediaType: 'image/webp', bytes: new Uint8Array(16 * 1024 + 1) };
    expect(decryptedIcon(queries as never, space, page, icon())).toBeNull();
    cache.set(JSON.stringify(pageIconKey(space, page, icon())), opened);
    expect(decryptedIcon(queries as never, space, page, icon())).toEqual(opened);
    // Another audience's version: not what the tree drew for this one.
    expect(
      decryptedIcon(queries as never, space, page, icon('image/webp', 100, 'published')),
    ).toBeNull();
    // One larger than a folder's or space's image may keep is drawn, not offered.
    cache.set(JSON.stringify(pageIconKey(space, 'big' as PageId, icon())), large);
    expect(decryptedIcon(queries as never, space, 'big' as PageId, icon())).toBeNull();
    // One the tree doesn't draw is never offered.
    cache.set(JSON.stringify(pageIconKey(space, page, icon('image/svg+xml'))), opened);
    expect(decryptedIcon(queries as never, space, page, icon('image/svg+xml'))).toBeNull();
  });
});
