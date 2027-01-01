import {
  ownerRoutes,
  structureRoutes,
  type FolderId,
  type PageId,
  type Position,
  type ShareId,
  type SpaceId,
} from '@wikistow/contracts';
import {
  FolderId as FolderIdSchema,
  MetadataRevisionId,
  newId,
  SpaceId as SpaceIdSchema,
} from '../ids.ts';
import {
  newFolderMetadata,
  newSpaceMetadata,
  reviseMetadata,
  sealMetadataV2,
  type FolderLook,
  type FolderPicture,
  type MetadataChanges,
  type NodeMetadata,
} from '../metadata.ts';
import { CryptoError } from '../errors.ts';
import { repairText } from '../json.ts';
import { regionInTree, sameRegion, writeRegion, type Region } from '../regions.ts';
import { refuseInto } from './held.ts';
import { spaceKeys } from './keys.ts';
import { pageLabels, type PageLabel } from './pages.ts';
import {
  keyTargetFor,
  newNodeTarget,
  openName,
  treeTarget,
  withFreshKeys,
  type LoadedMetadata,
} from './records.ts';
import type { ClientContext } from './session.ts';

export type { LoadedMetadata };

/**
 * A new space owned by this person. Its name is the space's first name
 * record, the only `basedOn: null` name record an app ever writes, sealed to
 * this person alone: an app accepts itself as an owner by it (section 6.5).
 */
export async function createSpace(
  ctx: ClientContext,
  {
    name,
    emoji,
    kind = 'personal',
  }: { name: string; emoji?: string; kind?: 'personal' | 'shared' },
): Promise<SpaceId> {
  const spaceId = newId(SpaceIdSchema);
  const { metadata, envelopes } = sealMetadataV2({
    author: ctx.identity,
    target: {
      installationId: ctx.installationId,
      spaceId,
      subjectKind: 'space',
      subjectId: spaceId,
      metadataRevisionId: newId(MetadataRevisionId),
      basedOn: null,
    },
    metadata: newSpaceMetadata(name, emoji),
    recipients: [ctx.identity.public],
  });
  await ctx.api.call(structureRoutes.createSpace, { body: { spaceId, kind, metadata, envelopes } });
  return spaceId;
}

/** The result, or null when it fails a cryptographic check. */
async function unlessUnreadable<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof CryptoError) return null;
    throw error;
  }
}

/**
 * The spaces this person can open, with their names decrypted (null if
 * unreadable), in their order: home space first (`loadSpaceOrder`), then as
 * they arranged them (`saveSpaceOrder`), then the rest.
 */
export async function loadSpaces(ctx: ClientContext) {
  const { spaces } = await ctx.api.call(structureRoutes.listSpaces);
  return Promise.all(
    spaces.map(async (space) => ({
      id: space.id,
      kind: space.kind,
      role: space.role,
      canPublish: space.canPublish,
      permissionVersion: space.permissionVersion,
      // One space that fails its checks mustn't hide the others.
      metadata: await unlessUnreadable(() =>
        openName(ctx, { spaceId: space.id, subjectKind: 'space', subjectId: space.id }, space),
      ),
    })),
  );
}

/**
 * Delete a space for everyone, with everything in it. Only an owner can,
 * and not of a space that is an owner's home space (`home-space`).
 * `permissionVersion` is the one the owner saw who has access at; if
 * access changed since, it is refused (`permission-version`).
 */
export async function deleteSpace(
  ctx: ClientContext,
  { spaceId, permissionVersion }: { spaceId: SpaceId; permissionVersion: number },
): Promise<void> {
  await ctx.api.call(ownerRoutes.deleteSpace, {
    params: { spaceId },
    body: { permissionVersion },
  });
}

/** This person's home space, which the space list always puts first, and their saved order. */
export async function loadSpaceOrder(ctx: ClientContext) {
  return ctx.api.call(structureRoutes.spaceOrder);
}

/**
 * Save the order of this person's spaces, the whole list. The server drops
 * spaces they can't open and keeps the home space first whatever its place.
 */
export async function saveSpaceOrder(ctx: ClientContext, spaceIds: SpaceId[]) {
  await ctx.api.call(structureRoutes.setSpaceOrder, { body: { spaceIds } });
}

/** What the tree shows for a page whose version can't be opened: every part of its label missing. */
const UNLABELLED = {
  title: null,
  emoji: null,
  icon: null,
  symbol: null,
  region: null,
} satisfies Record<keyof PageLabel, null>;

// A space's tree as the server lists it, its shares checked to be in the
// space, each folder and page with its place in its folder's own order, or
// null to list it by name (#400), and each page with whether its draft is
// the publication restored (`draftRestored`), for display only (#978).
async function listTree(ctx: ClientContext, spaceId: SpaceId) {
  const { positions = [], ...listed } = await ctx.api.call(structureRoutes.tree, {
    params: { spaceId },
    query: { order: '1', restored: '1' },
  });
  for (const share of listed.shares) {
    if (share.spaceId !== spaceId) {
      throw new CryptoError('binding-mismatch', `Share ${share.shareId} is in another space`);
    }
  }
  const placed = new Map<string, Position>(positions.map((p) => [p.id, p.position]));
  const at = (id: string) => placed.get(id) ?? null;
  return {
    ...listed,
    folders: listed.folders.map((folder) => ({ ...folder, position: at(folder.id) })),
    pages: listed.pages.map((page) => ({ ...page, position: at(page.id) })),
  };
}

// The listed tree with the space's and each folder's name opened.
async function openNames(
  ctx: ClientContext,
  spaceId: SpaceId,
  { space, shares, folders, pages, agentActivity }: Awaited<ReturnType<typeof listTree>>,
) {
  return {
    space: space && {
      id: space.id,
      role: space.role,
      canPublish: space.canPublish,
      permissionVersion: space.permissionVersion,
      // A space name that fails its checks mustn't hide the folders in it.
      metadata: await unlessUnreadable(() =>
        openName(ctx, { spaceId, subjectKind: 'space', subjectId: spaceId }, space),
      ),
    },
    shares,
    // One folder that fails its checks mustn't hide the rest of the tree.
    folders: await Promise.all(
      folders.map(async (folder) => ({
        id: folder.id,
        parentId: folder.parentId,
        permissionVersion: folder.permissionVersion,
        position: folder.position,
        metadata: await unlessUnreadable(() =>
          openName(ctx, { spaceId, subjectKind: 'folder', subjectId: folder.id }, folder),
        ),
      })),
    ),
    pages,
    // Server-told, like every name in it: only about a page the tree lists.
    agentActivity:
      agentActivity && pages.some((page) => page.id === agentActivity.pageId)
        ? agentActivity
        : null,
  };
}

/**
 * A space's folders and pages as the server lists them, with the space's
 * and each folder's name decrypted, but no page opened. A space or folder
 * whose name can't be verified or opened has `metadata: null`. Someone who holds only
 * folder shares in the space gets no space (section 7.7): their folders
 * start at each share root.
 */
export async function loadStructure(ctx: ClientContext, spaceId: SpaceId) {
  return openNames(ctx, spaceId, await listTree(ctx, spaceId));
}

/** Whether the server lists the folder or page in the space now, wherever in it, readable here or not. */
export async function listsNode(ctx: ClientContext, spaceId: SpaceId, nodeId: FolderId | PageId) {
  const { folders, pages } = await listTree(ctx, spaceId);
  return [...folders, ...pages].some((node) => node.id === nodeId);
}

/**
 * A folder's name and look as the server has them now, opened, and whether
 * they are the version it was made with (`made`), as that version's signed
 * record says. Null where the server lists no such folder, or it can't be opened.
 */
export async function loadFolderName(ctx: ClientContext, spaceId: SpaceId, folderId: FolderId) {
  const { folders } = await listTree(ctx, spaceId);
  const served = folders.find((folder) => folder.id === folderId);
  if (!served) return null;
  const current = await unlessUnreadable(() =>
    openName(ctx, { spaceId, subjectKind: 'folder', subjectId: folderId }, served),
  );
  return current && { current, made: served.metadata.record.basedOn === null };
}

/**
 * A space's folders and pages, decrypted (`loadStructure`), each page with
 * the title and emoji of the version this person sees, or null if it can't
 * be opened, and the region that version's key material puts it in, which
 * `writeLinks` goes by rather than the tree.
 */
export async function loadTree(ctx: ClientContext, spaceId: SpaceId) {
  const listing = listTree(ctx, spaceId);
  // The space's keys open what it lists: asked beside the listing rather
  // than after it (#943). A failure here is met again where they're needed.
  void Promise.resolve()
    .then(() => spaceKeys(ctx, spaceId))
    .catch(() => {});
  const listed = await listing;
  // Pages open before names, as they always have: it decides which check fails first.
  const labels = await pageLabels(ctx, spaceId, listed.pages);
  // A version opened before a share or move is remembered in its old region:
  // open again those the tree places elsewhere, and trust what they open in.
  const placed = placing(listed);
  const moved = listed.pages.filter((page) => {
    const [opened, inTree] = [labels.get(page.id)?.region, placed(page.id)];
    return opened && inTree && !sameRegion(opened, inTree);
  });
  if (moved.length > 0) {
    for (const [id, label] of await pageLabels(ctx, spaceId, moved, { fresh: true })) {
      labels.set(id, label);
    }
  }
  const structure = await openNames(ctx, spaceId, listed);
  return {
    ...structure,
    pages: structure.pages.map((page) => ({ ...page, ...(labels.get(page.id) ?? UNLABELLED) })),
  };
}

/** Where the server's tree puts each node (`regionInTree`), or null where it can't say. */
function placing(tree: {
  shares: readonly { spaceId: SpaceId; shareId: ShareId; rootId: string | null }[];
  folders: readonly { id: string; parentId: string | null }[];
  pages: readonly { id: string; parentId: string | null }[];
}): (nodeId: string) => Region | null {
  const parents = new Map<string, string | null>(
    [...tree.folders, ...tree.pages].map((node) => [node.id, node.parentId]),
  );
  return (nodeId) => {
    try {
      return regionInTree({
        subject: { kind: 'node', nodeId },
        parentOf: (id) => parents.get(id),
        shares: tree.shares,
      });
    } catch {
      return null;
    }
  };
}

/**
 * A new folder at the root or inside `parentId`, with `look`, or ⭐ on blue
 * until someone changes it, an image or icon if `picture` names one, and
 * `extensions` in its metadata, such as where an import made it from.
 */
export async function createFolder(
  ctx: ClientContext,
  {
    spaceId,
    parentId,
    name,
    look,
    picture,
    extensions = {},
    folderId = newId(FolderIdSchema),
  }: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    name: string;
    look?: FolderLook;
    picture?: FolderPicture;
    extensions?: NodeMetadata['extensions'];
    /** Its ID, new unless given, as for a folder sent again under the same one. */
    folderId?: FolderId;
  },
): Promise<FolderId> {
  const made = newFolderMetadata(name, look, picture);
  const metadata = { ...made, extensions: { ...made.extensions, ...extensions } };
  await createFolderAs(ctx, { spaceId, parentId, folderId, metadata });
  return folderId;
}

/**
 * A new folder `folderId` holding `metadata` (`newFolderMetadata`), as for
 * one made offline (ADR 0009, decision 7): sent again, it is refused as
 * `duplicate` once it was made.
 */
export async function createFolderAs(
  ctx: ClientContext,
  {
    spaceId,
    parentId,
    folderId,
    metadata: content,
  }: {
    spaceId: SpaceId;
    parentId: FolderId | null;
    folderId: FolderId;
    metadata: NodeMetadata;
  },
): Promise<void> {
  await refuseInto(ctx, spaceId, parentId);
  await withFreshKeys(ctx, spaceId, async (keys) => {
    const { permissionVersion, share, region } = await newNodeTarget(ctx, spaceId, parentId);
    const { metadata, envelopes, wrap } = sealMetadataV2({
      author: ctx.identity,
      target: {
        installationId: ctx.installationId,
        spaceId,
        subjectKind: 'folder',
        subjectId: folderId,
        metadataRevisionId: newId(MetadataRevisionId),
        basedOn: null,
      },
      metadata: content,
      ...keyTargetFor(ctx, keys, region, share),
    });
    await ctx.api.call(structureRoutes.createFolder, {
      params: { spaceId },
      body: { folderId, parentId, permissionVersion, metadata, envelopes, wrap },
    });
  });
}

/**
 * Rename a space or folder, or change its emoji or tint, in the region of
 * the version the person was looking at (`current`). If someone changed it
 * since, the server answers `stale-head` and nothing is overwritten. A
 * broken character from a Milestone 1 client is written as U+FFFD, and
 * `repaired` says so.
 */
export async function updateMetadata(
  ctx: ClientContext,
  {
    spaceId,
    subject,
    current,
    changes,
    metadataRevisionId: given,
  }: {
    spaceId: SpaceId;
    subject: { kind: 'space' } | { kind: 'folder'; folderId: FolderId };
    current: LoadedMetadata;
    changes: MetadataChanges;
    /** The new version's ID, as a change made offline records it before sending. */
    metadataRevisionId?: MetadataRevisionId;
  },
): Promise<LoadedMetadata & { repaired: boolean }> {
  const folderId = subject.kind === 'folder' ? subject.folderId : null;
  const { value: next, repaired } = repairText(reviseMetadata(current.opened, changes));
  const region = writeRegion({ kind: 'based-on', basedOn: current.region });
  const metadataRevisionId = await withFreshKeys(ctx, spaceId, async (keys) => {
    const { permissionVersion, share } = await treeTarget(ctx, spaceId, folderId);
    const id = given ?? newId(MetadataRevisionId);
    const { metadata, envelopes, wrap } = sealMetadataV2({
      author: ctx.identity,
      target: {
        installationId: ctx.installationId,
        spaceId,
        subjectKind: subject.kind,
        subjectId: folderId ?? spaceId,
        metadataRevisionId: id,
        basedOn: current.head,
      },
      metadata: next,
      ...keyTargetFor(ctx, keys, region, share),
    });
    await ctx.api.call(structureRoutes.updateMetadata, {
      params: { spaceId },
      body: { permissionVersion, metadata, envelopes, wrap },
    });
    return id;
  });
  return {
    head: metadataRevisionId,
    opened: { kind: 'current', metadata: next },
    region,
    repaired,
  };
}
