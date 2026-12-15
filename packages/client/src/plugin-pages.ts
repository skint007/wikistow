// What a plugin is given of pages, as every app gives it (#1270): the
// access its page access settings give it at a node, a page's version as
// it gets one, and a client failure as it is told of it. The web's host
// (`packages/ui/src/plugins/pages.ts`) and the phone's
// (`apps/mobile/src/plugin-host.ts`) both read pages this way.
import { PageId, RevisionId, type PluginScope } from '@wikistow/contracts';
import { PluginError, type PageAccess, type PageRef, type PageVersion } from '@wikistow/plugin-sdk';
import { leastAccess } from '@wikistow/plugin-sdk/manifest';
import { z } from 'zod';
import { ApiError } from './api/client.ts';
import type { ClientContext } from './operations/session.ts';
import { CryptoError } from './errors.ts';
import * as pageOperations from './operations/pages.ts';
import { PageTooLarge, type OpenedPayload } from './payload.ts';
import { idsUp } from './sharing-model.ts';

/**
 * The access a plugin has at a node of a space: the most any of `scopes`
 * there gives it, a folder's taking everything under it, capped by what its
 * manifest asked for (`manifest`). `parents` holds each node's parent in
 * that space; `nodeId` null is the top of the space.
 */
export function pluginAccessIn(
  scopes: readonly PluginScope[],
  manifest: PageAccess,
  parents: ReadonlyMap<string, string | null>,
  nodeId: string | null,
): PageAccess {
  // The node, then each folder above it.
  const above = new Set(idsUp((id) => parents.get(id), nodeId));
  let best: PageAccess = 'none';
  for (const scope of scopes) {
    if (scope.folderId !== null && !above.has(scope.folderId)) continue;
    if (scope.access === 'write' || best === 'none') best = scope.access;
  }
  return leastAccess(best, manifest);
}

/** A client failure as a plugin is told of it: a code and a short message, no detail. */
export function pluginFailure(error: unknown): PluginError {
  if (error instanceof PluginError) return error;
  if (error instanceof z.ZodError) return new PluginError('invalid', 'Invalid arguments or ID');
  if (error instanceof PageTooLarge) return new PluginError('too-large', error.message);
  if (error instanceof ApiError || error instanceof CryptoError) {
    switch (error.code) {
      case 'stale-head':
        return new PluginError('conflict', 'Someone saved this page since that revision');
      case 'not-found':
        return new PluginError('not-found', 'There is no such page or folder');
      case 'forbidden':
      case 'missing-key':
        return new PluginError('forbidden', 'The person can’t do that there');
      case 'unsupported-format':
        return new PluginError('unsupported', error.message);
    }
  }
  return new PluginError('failed', error instanceof Error ? error.message : 'Something went wrong');
}

/** A version as a plugin gets it: plain data, its own namespace (`plugin.<id>`) only. */
export function pluginVersionOf(
  pluginId: string,
  info: { spaceId: string; pageId: string; parentId: string | null },
  revision: string,
  version: PageVersion['version'],
  opened: OpenedPayload,
): PageVersion {
  if (opened.kind !== 'current') {
    throw new PluginError('unsupported', 'A newer WikiStow wrote this page');
  }
  const { payload } = opened;
  return {
    spaceId: info.spaceId,
    pageId: info.pageId,
    folderId: info.parentId,
    title: payload.title,
    markdown: payload.markdown,
    revision,
    version,
    data: payload.extensions[`plugin.${pluginId}`] ?? null,
  };
}

/** The version of a page the person sees, for a plugin: the draft where they edit it, else the publication. */
export async function readPluginPage(pluginId: string, ctx: ClientContext, ref: PageRef) {
  const pageId = PageId.parse(ref.pageId);
  const info = await pageOperations.loadPage(ctx, pageId);
  if (info.spaceId !== ref.spaceId) throw new PluginError('not-found', 'There is no such page');
  const { draftHead, publishedHead } = info.heads;
  const [version, revision] = draftHead
    ? (['draft', draftHead] as const)
    : (['published', publishedHead] as const);
  if (!revision) throw new PluginError('not-found', 'This page has no version to read');
  const opened = await pageOperations.openRevisionOf(
    ctx,
    { spaceId: info.spaceId, pageId },
    version,
    revision,
  );
  return {
    info,
    opened,
    version: pluginVersionOf(pluginId, info, revision, version, opened.opened),
  };
}

/** A version named by the page shown, for a plugin: what a command or panel's page handle reads. */
export async function readShownPage(
  pluginId: string,
  ctx: ClientContext,
  ref: PageRef,
  shown: { version: PageVersion['version']; revision: string },
): Promise<PageVersion> {
  const pageId = PageId.parse(ref.pageId);
  const info = await pageOperations.loadPage(ctx, pageId);
  const page = { spaceId: info.spaceId, pageId };
  const revision = RevisionId.parse(shown.revision);
  const opened = await pageOperations.openRevisionOf(ctx, page, shown.version, revision);
  return pluginVersionOf(pluginId, info, revision, shown.version, opened.opened);
}
