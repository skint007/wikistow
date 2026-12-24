import { z } from 'zod';
import { FolderId, HumanId, NodeId, PageId, RevisionId, SpaceId } from '../records/ids.ts';
import {
  KeyEnvelope,
  KeyEnvelopeV2,
  RevisionRecord,
  RevisionRecordV2,
  SealedRevision,
  SealedRevisionV2,
} from '../records/revision.ts';
import { KeyWrap } from '../records/share.ts';
import type { RouteDef } from '../route.ts';
import { AccessRole, AgentEdit, ServedMetadata } from './structure.ts';

const BlobHash = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The most attachment blobs one version may list. */
export const MAX_ATTACHMENTS = 200;

/**
 * UTF-8 bytes of Markdown one version of a page may hold, frontmatter
 * included. Reading Markdown takes longer than its size suggests (#47):
 * past this, a long but ordinary page takes seconds to read each time it
 * is shown or exported. Versions saved before the limit still open.
 */
export const MAX_MARKDOWN_BYTES = 256 * 1024;

/**
 * UTF-8 bytes of a version's whole payload as encrypted: its Markdown as
 * JSON writes it (a line break takes two bytes), title, attachment list and
 * extensions such as the link table. Twice the Markdown's limit leaves room
 * for that on most pages within it; one linking to thousands of pages, its
 * link table some 60 bytes an entry, can reach this first, and is told so.
 */
export const MAX_PAYLOAD_BYTES = 2 * MAX_MARKDOWN_BYTES;

/**
 * Characters of a version's payload ciphertext, the most the server takes:
 * `MAX_PAYLOAD_BYTES` and the 16-byte AEAD tag, as unpadded base64url. The
 * server can't read the Markdown, but it can count this.
 */
export const MAX_PAYLOAD_CIPHERTEXT = Math.ceil(((MAX_PAYLOAD_BYTES + 16) * 4) / 3);

/**
 * A new version and everything the server checks it against. Its content
 * key goes with it: in a share, one key wrap under the share's current key
 * version; otherwise, envelopes to every owner (protocol section 6.8).
 */
export const Commit = {
  revision: SealedRevisionV2,
  envelopes: z.array(KeyEnvelopeV2).max(100),
  wrap: KeyWrap.nullable(),
  blobRefs: z.array(BlobHash).max(MAX_ATTACHMENTS),
  permissionVersion: z.number().int(),
};

export const CommitResult = z.strictObject({ revisionId: RevisionId, replayed: z.boolean() });

const PageParams = z.object({ pageId: PageId });

export const PageInfo = z.strictObject({
  pageId: PageId,
  spaceId: SpaceId,
  parentId: FolderId.nullable(),
  permissionVersion: z.number().int(),
  role: AccessRole,
  canPublish: z.boolean(),
  heads: z.strictObject({
    /** Null for readers. */
    draftHead: RevisionId.nullable(),
    publishedHead: RevisionId.nullable(),
    publishedCount: z.number().int(),
    /** The draft differs from the latest published version (always false for readers). */
    draftChanges: z.boolean(),
    /**
     * Only with `?restored=1`, for editors: the draft head names the
     * current publication as `restoredFrom`, as **Discard changes** leaves
     * it (#945). The server's word, which it can't check against the
     * encrypted text: an app uses it only to say so, and never decides what
     * to publish on it. Released apps read this answer strictly and never ask.
     */
    draftRestored: z.boolean().optional(),
  }),
  /**
   * The latest draft an agent saved since the latest publication, or null
   * (always null for readers).
   */
  agentEdit: AgentEdit.nullable(),
  /**
   * For editors, the oldest published version readers see now, by its
   * number: they see only what was published since the page was last
   * unpublished. Null for readers, and while the page isn't published.
   */
  readerHistoryFrom: z.number().int().nullable(),
});

export const createPage = {
  method: 'POST',
  path: '/api/spaces/:spaceId/pages',
  params: z.object({ spaceId: SpaceId }),
  body: z.object({ pageId: PageId, parentId: FolderId.nullable(), ...Commit }),
  response: z.strictObject({ pageId: PageId, revisionId: RevisionId }),
  status: 201,
} as const satisfies RouteDef;

export const getPage = {
  method: 'GET',
  path: '/api/pages/:pageId',
  params: PageParams,
  query: z.object({ restored: z.literal('1').optional() }),
  response: PageInfo,
} as const satisfies RouteDef;

/** A new draft based on the current one (`revision.record.basedOn`). */
export const saveDraft = {
  method: 'POST',
  path: '/api/pages/:pageId/drafts',
  params: PageParams,
  body: z.object({ ...Commit, restoredFrom: RevisionId.nullable().default(null) }),
  response: CommitResult,
} as const satisfies RouteDef;

/** Publish the exact current draft (`revision.record.basedOn`). */
export const publish = {
  method: 'POST',
  path: '/api/pages/:pageId/publications',
  params: PageParams,
  body: z.object({ ...Commit, expectedPublishedHead: RevisionId.nullable() }),
  response: CommitResult,
} as const satisfies RouteDef;

/**
 * Hide the page from readers (protocol section 11), for someone who can
 * publish there: its published head, if it is still `expectedPublishedHead`
 * (`stale-head` otherwise) and the page's permission version is still
 * `permissionVersion` (`permission-version`), becomes none. Asked again
 * once that is done, as after a lost answer, it is no error. Readers then get `not-found` for
 * the page and all of its history. No keys change, and editors keep the
 * whole history. The next publish starts a new reader history.
 */
export const unpublish = {
  method: 'POST',
  path: '/api/pages/:pageId/unpublish',
  params: PageParams,
  body: z.object({ expectedPublishedHead: RevisionId, permissionVersion: z.number().int() }),
  response: z.strictObject({ ok: z.literal(true) }),
} as const satisfies RouteDef;

/**
 * Published versions, newest first: for readers, only the current reader
 * history, those published since the page was last unpublished, numbered
 * from 1 there (as `fetchRevisions` numbers them for readers too). Each
 * carries its signed record, so the client can check who published it
 * without fetching its content.
 */
export const history = {
  method: 'GET',
  path: '/api/pages/:pageId/history',
  params: PageParams,
  response: z.strictObject({
    versions: z.array(
      z.strictObject({
        revisionId: RevisionId,
        publishedSeq: z.number().int(),
        publishedAt: z.iso.datetime(),
        basedOn: RevisionId.nullable(),
        /**
         * Who published it: a person, or an agent and the person it acts for
         * (`name`), with the name that person gave it (`agentName`).
         */
        publisher: z.strictObject({
          identityId: z.string(),
          name: z.string().nullable(),
          agentName: z.string().nullable(),
          /** For an agent's version: the person it published for, as the server has it. */
          personId: HumanId.nullable(),
        }),
        record: z.union([RevisionRecord, RevisionRecordV2]),
        signature: SealedRevision.shape.signature,
      }),
    ),
  }),
} as const satisfies RouteDef;

/**
 * Revisions by ID, each with its key wrap or the caller's own envelopes for
 * it. Ones the caller can't read are left out. To keep answers small,
 * readable ones that didn't fit are listed in `deferred`; ask for those
 * again.
 */
export const fetchRevisions = {
  method: 'POST',
  path: '/api/revisions/batch',
  body: z.object({ ids: z.array(RevisionId).max(200) }),
  response: z.strictObject({
    deferred: z.array(RevisionId),
    revisions: z.array(
      z.strictObject({
        revision: z.union([SealedRevision, SealedRevisionV2]),
        wrap: KeyWrap.nullable(),
        envelopes: z.array(z.union([KeyEnvelope, KeyEnvelopeV2])),
        meta: z.strictObject({
          createdAt: z.iso.datetime(),
          draftSeq: z.number().int().nullable(),
          publishedSeq: z.number().int().nullable(),
          restoredFrom: RevisionId.nullable(),
        }),
      }),
    ),
  }),
} as const satisfies RouteDef;

/**
 * Delete a folder or page and everything beneath it (space owners): it goes
 * to the space's trash (`listTrash`), and out of every tree, at once.
 */
export const deleteNode = {
  method: 'DELETE',
  path: '/api/spaces/:spaceId/nodes/:nodeId',
  params: z.object({ spaceId: SpaceId, nodeId: NodeId }),
  response: z.strictObject({ ok: z.literal(true) }),
} as const satisfies RouteDef;

/** How long a deleted page or folder stays in the trash before it is deleted for good. */
export const TRASH_DAYS = 30;

export const TrashId = z.uuid();

/**
 * Something deleted, in a space the caller owns: the page or folder, with
 * everything that was under it. A folder's name comes with it; a page's
 * title is in its head version, fetched with `trashRevisions`.
 */
export const TrashItem = z.strictObject({
  trashId: TrashId,
  spaceId: SpaceId,
  nodeId: NodeId,
  kind: z.enum(['folder', 'page']),
  deletedAt: z.iso.datetime(),
  /** The name of who deleted it, as the server has it; null once their account is gone. */
  deletedBy: z.string().nullable(),
  /** A folder's name; null for a page. */
  name: ServedMetadata.nullable(),
  draftHead: RevisionId.nullable(),
  publishedHead: RevisionId.nullable(),
});

/** What is in the trash of every space the caller owns, newest first. */
export const listTrash = {
  method: 'GET',
  path: '/api/trash',
  response: z.strictObject({ items: z.array(TrashItem) }),
} as const satisfies RouteDef;

/**
 * `fetchRevisions` for versions of pages in the trash of spaces the caller
 * owns, so the trash can show their titles. Nothing else is served.
 */
export const trashRevisions = {
  method: 'POST',
  path: '/api/trash/revisions',
  body: fetchRevisions.body,
  response: fetchRevisions.response,
} as const satisfies RouteDef;

const TrashParams = z.object({ trashId: TrashId });

/**
 * Put it back where it was (space owners), with everything that went with
 * it. If the folder it was in is in the trash too, it goes to the top of
 * the space, or of the shared folder it was in. Refused as
 * `region-mismatch` when its keys don't fit there any more: who can see
 * that place changed after it was deleted, or the shared folder it was in
 * is in the trash itself, when `nodeIds` names the item of the trash to
 * restore first.
 */
export const restoreTrash = {
  method: 'POST',
  path: '/api/trash/:trashId/restore',
  params: TrashParams,
  response: z.strictObject({ spaceId: SpaceId, nodeId: NodeId, parentId: FolderId.nullable() }),
} as const satisfies RouteDef;

/** Delete it for good (space owners), as it was deleted before the trash. */
export const purgeTrash = {
  method: 'DELETE',
  path: '/api/trash/:trashId',
  params: TrashParams,
  response: z.strictObject({ ok: z.literal(true) }),
} as const satisfies RouteDef;

/**
 * How many items one Empty trash names at most: what a request's 1 MB holds.
 * With more, the app names the first of its list, and the rest stay listed.
 */
export const MAX_EMPTIED = 25_000;

/**
 * Empty trash (space owners): delete for good the items `trashIds` names,
 * those the person saw when they were asked, each with everything under it.
 * What is no longer in the trash, isn't the caller's to delete, or holds
 * something deleted from it earlier that isn't named too, is passed over. An app from before
 * `trashIds` sends `spaceId` instead: everything in that space's trash as
 * the request comes, or, with null, in all of the caller's. Never both, and
 * an app that has `trashIds` sends no `spaceId`: a server from before them
 * needs one, so it refuses the request rather than emptying everything (#1288).
 */
export const emptyTrash = {
  method: 'POST',
  path: '/api/trash/empty',
  body: z.union([
    z.strictObject({ trashIds: z.array(TrashId).max(MAX_EMPTIED) }),
    z.object({ spaceId: SpaceId.nullable(), trashIds: z.never().optional() }),
  ]),
  response: z.strictObject({ removed: z.number().int() }),
} as const satisfies RouteDef;

/**
 * Blob bytes aren't JSON, so these two are described here but registered
 * as binary routes: PUT `/api/pages/:pageId/blobs?audience=draft|published[&hash=]`
 * with the encrypted bytes, and GET `/api/blobs/:hash` for them back.
 */
export const BLOB_UPLOAD_PATH = '/api/pages/:pageId/blobs';
export const BLOB_DOWNLOAD_PATH = '/api/blobs/:hash';
/**
 * `hash`, if given, is the upload's own blob hash: bytes the server stores
 * already for that page and audience go again whatever the limits are now,
 * up to their stored size, and reserve no storage, as a replay after a lost
 * answer or from the offline queue (#1048, #1049). Bytes that hash otherwise
 * are refused.
 */
export const BlobUploadQuery = z.object({
  audience: z.enum(['draft', 'published']),
  hash: BlobHash.optional(),
});
export const BlobUploadResult = z.strictObject({ hash: BlobHash, size: z.number().int() });
