// Sharing on the phone (#1260, #1261), as the web's Share dialog decides it
// (`packages/ui/src/sharing`): who can be chosen, what a change says, and
// how a refusal reads. The rules themselves are the client's
// (`@wikistow/client/sharing-model`, `describePerson`); this says them in
// the phone's words. Pure, so it runs in Node's tests.
import type {
  agentOperations,
  ClientContext,
  CryptoError,
  DirectoryEntry,
  endingOperations,
  groupOperations,
  Lookup,
  Person,
  PersonNames,
  ownerOperations,
  PublicIdentity,
  rotatedShareOperations,
  sharingOperations,
  SpaceKeys,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { accessOf, type Access } from '@wikistow/client/sharing-model';
import { accountRoutes, type FolderId, type SpaceId } from '@wikistow/contracts';
import { isolated, shown, type Tree } from './pages';
import { filled, type Words } from './words';

type SharingWords = Words['sharing'];

/** The client library's sharing calls, once libsodium is ready (`device.ts`). */
export type SharingLibrary = {
  describePerson: typeof import('@wikistow/client').describePerson;
  fingerprint: (identity: PublicIdentity) => string;
  normalizeEmail: (email: string) => string;
  spaceKeys: typeof import('@wikistow/client').spaceKeys;
  adderToConfirm: (ctx: ClientContext, keys: SpaceKeys) => PublicIdentity | null;
  lookupPeople: typeof import('@wikistow/client').lookupPeople;
  listPeople: typeof sharingOperations.listPeople;
  findPerson: typeof sharingOperations.findPerson;
  findPersonNamed: typeof sharingOperations.findPersonNamed;
  listShares: typeof sharingOperations.listShares;
  previewShare: typeof sharingOperations.previewShare;
  shareFolder: typeof sharingOperations.shareFolder;
  addMember: typeof sharingOperations.addMember;
  setPublishRights: typeof sharingOperations.setPublishRights;
  planShareRotation: typeof sharingOperations.planShareRotation;
  applyShareRotation: typeof sharingOperations.applyShareRotation;
  previewEnding: typeof endingOperations.previewEnding;
  endShare: typeof endingOperations.endShare;
  loadGroups: typeof groupOperations.loadGroups;
  shareAccess: typeof groupOperations.shareAccess;
  highestAccess: typeof groupOperations.highestAccess;
  planShareGroup: typeof groupOperations.planShareGroup;
  planRemoveShareGroup: typeof groupOperations.planRemoveShareGroup;
  planRemoveDirectGrant: typeof groupOperations.planRemoveDirectGrant;
  planRemovalEverywhere: typeof groupOperations.planRemovalEverywhere;
  applyGroupChange: typeof groupOperations.applyGroupChange;
  addCoOwner: typeof ownerOperations.addCoOwner;
  planOwnerRemoval: typeof ownerOperations.planOwnerRemoval;
  applyOwnerRemoval: typeof ownerOperations.applyOwnerRemoval;
  createGroup: typeof groupOperations.createGroup;
  renameGroup: typeof groupOperations.renameGroup;
  planDeleteGroup: typeof groupOperations.planDeleteGroup;
  planAddMember: typeof groupOperations.planAddMember;
  planAddAgent: typeof groupOperations.planAddAgent;
  planRemoveMember: typeof groupOperations.planRemoveMember;
  confirmAgentGroup: typeof agentOperations.confirmAgentGroup;
  withTicks: typeof rotatedShareOperations.withTicks;
  chosenTicks: typeof rotatedShareOperations.chosenTicks;
  /** Accept a person's changed key after the warning (section 8.4), as the web's `confirmKey`. */
  confirmKey: (ctx: ClientContext, person: Lookup) => Promise<void>;
  /** Refuse a person's changed key for good, as the web's `declineKey`. */
  declineKey: (ctx: ClientContext, identity: PublicIdentity) => Promise<void>;
  /** The client's own classes, which a refusal is told apart by. */
  CryptoError: typeof CryptoError;
  UnreadableComment: typeof sharingOperations.UnreadableComment;
  UnreadableInShare: typeof endingOperations.UnreadableInShare;
};

/** The classes a sharing refusal is told apart by (`SharingLibrary`). */
export type Refusals = Pick<
  SharingLibrary,
  'CryptoError' | 'UnreadableComment' | 'UnreadableInShare'
>;

/** Each access by name, as the web's `ACCESS_LABELS`. */
export const accessLabel = (words: SharingWords, access: Access): string =>
  access === 'reader' ? words.reader : access === 'editor' ? words.editor : words.publisher;

/** A name inside a sentence: shown safely, kept apart from the text around it. */
export const named = (name: string) => isolated(shown(name));

/** Where a person has no name, in the phone's words (section 8.2). */
export const personNames = (words: SharingWords): PersonNames => ({
  you: words.you,
  unknown: words.unknown,
  unnamed: (fingerprint) => filled(words.unnamed, { fingerprint }),
});

/** A space's or folder's decrypted name, or null when this app couldn't open it. */
export const nameOf = (
  metadata: { opened: { kind: string; metadata?: { name: string } } } | null | undefined,
): string | null =>
  metadata?.opened.kind === 'current' ? (metadata.opened.metadata?.name ?? null) : null;

/** What a share is called: its root folder's name, or the space's for a space share. */
export function shareName(words: SharingWords, tree: Tree | undefined, rootId: string | null) {
  if (rootId === null) return nameOf(tree?.space?.metadata) ?? words.thisSpace;
  return nameOf(tree?.folders.find((f) => f.id === rootId)?.metadata) ?? words.unreadableFolder;
}

/** What the share with this ID is called, from the shares the tree lists. */
export const shareNameById = (words: SharingWords, tree: Tree | undefined, shareId: string) =>
  shareName(words, tree, tree?.shares.find((s) => s.shareId === shareId)?.rootId ?? null);

/** What a group is called, to its space's owners. */
export const groupName = (words: SharingWords, group: groupOperations.Group): string =>
  nameOf(group.name) ?? words.unreadableGroup;

/**
 * Where someone's access in a share comes from, as the access list says
 * it: "direct", "via Family", or with each access when there are several.
 */
export function sourcesText(
  words: SharingWords,
  state: groupOperations.SpaceGroups,
  sources: readonly groupOperations.AccessSource[],
): string {
  const from = (source: groupOperations.AccessSource) => {
    if (source.kind === 'direct') return words.direct;
    const group = state.groups.find((g) => g.groupId === source.groupId);
    return group ? filled(words.via, { group: named(groupName(words, group)) }) : words.viaAGroup;
  };
  const [only] = sources;
  if (sources.length === 1 && only) return from(only);
  return sources
    .map((s) =>
      filled(words.accessFrom, { access: accessLabel(words, accessOf(s)), from: from(s) }),
    )
    .join(' · ');
}

/** `items` as one list in a sentence, with the language's separator. */
export const listed = (words: SharingWords, items: readonly string[]) =>
  items.join(words.listSeparator);

// The server's refusals of an owner action, which the phone says in its
// own words, as the web's `sharingMessage` does. Every sharing request is
// all or nothing, so a refusal always means nothing changed.
const REFUSED = [
  'request-timeout',
  'rate-limited',
  'stale-head',
  'key-version',
  'permission-version',
  'recipients-mismatch',
  'region-mismatch',
  'share-nesting',
  'last-owner',
  'duplicate',
  'not-found',
  'payload-too-large',
  'storage-full',
  'forbidden',
  'unauthenticated',
  'contacts-invalid',
  'bad-signature',
  'binding-mismatch',
  'invalid-request',
  'missing-blob',
  'blob-label-mismatch',
  'internal',
  'network',
  'unreadable-response',
] as const;

// What this app refused before sending a sharing change.
const STOPPED = [
  'identity-key-changed',
  'binding-mismatch',
  'contacts-unconfirmed',
  'contacts-conflict',
  'contacts-rollback',
  'contacts-fork',
  'bad-key',
  'fingerprint-mismatch',
  'malformed',
] as const;

// What this app stopped of what the server sent, as any owner write meets
// it (the web's `stopMessage`), beyond the sharing ones above.
const CRYPTO = [
  'unaccepted-owner',
  'key-version',
  'region-mismatch',
  'untrusted-sealer',
  'missing-key',
  'unsupported-format',
  'decrypt-failed',
  'bad-signature',
  'hash-mismatch',
  'key-commitment',
  'wrong-recipient',
  'unknown-identity',
] as const;

const camel = (code: string) => code.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

const isIn = <T extends string>(list: readonly T[], code: string): code is T =>
  (list as readonly string[]).includes(code);

/**
 * A short message for a failed sharing action: always the phone's own
 * words, never the server's or an exception's, as the web's.
 */
export function sharingMessage(words: SharingWords, error: unknown, refusals: Refusals): string {
  // A comment stops an owner's operation over its page until it is deleted (ADR 0014, decision 7).
  if (error instanceof refusals.UnreadableComment)
    return error.newerFormat ? words.commentNewer : words.commentBroken;
  if (error instanceof ApiError && isIn(REFUSED, error.code)) {
    return words[`refused${capital(camel(error.code))}` as keyof SharingWords] ?? words.failed;
  }
  if (error instanceof refusals.CryptoError && isIn(STOPPED, error.code)) {
    return words[`stopped${capital(camel(error.code))}` as keyof SharingWords] ?? words.failed;
  }
  if (error instanceof refusals.CryptoError && isIn(CRYPTO, error.code)) {
    return words[`crypto${capital(camel(error.code))}` as keyof SharingWords] ?? words.failed;
  }
  return words.failed;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What a failed Stop sharing says, as the web's `endingMessage`: its own
 * words for the refusals that mean something else there, and which page or
 * folder this app can't open (`unreadable`), which stops it.
 */
export function endingMessage(
  words: SharingWords,
  error: unknown,
  refusals: Refusals,
  unreadable: (nodeId: string) => string | null = () => null,
): string {
  if (error instanceof refusals.UnreadableInShare)
    return unreadable(error.nodeId) ?? words.stopUnreadable;
  if (error instanceof ApiError) {
    if (error.code === 'payload-too-large') return words.stopTooBig;
    if (error.code === 'forbidden') return words.stopForbidden;
    if (error.code === 'stale-head') return words.stopStaleHead;
  }
  return sharingMessage(words, error, refusals);
}

/** Folders with a name this app couldn't open, and pages with no title it could read. */
export const unreadableIn = ({
  folders,
  pages,
}: Pick<sharingOperations.SharePreview, 'folders' | 'pages'>) =>
  folders.filter((f) => nameOf(f.metadata) === null).length +
  pages.filter((p) => p.title === null).length;

/** One line of a share's preview: a folder or page, how deep, and its name or null. */
export type PreviewRow = {
  key: string;
  depth: number;
  kind: 'folder' | 'page';
  name: string | null;
};

/** The previewed folders and pages, nested as the server's tree has them, as the web's `PreviewTree`. */
export function previewRows(
  { rootId, folders, pages }: Pick<sharingOperations.SharePreview, 'rootId' | 'folders' | 'pages'>,
  untitled: string,
): PreviewRow[] {
  const rows: PreviewRow[] = [];
  // Each folder once, however the server links them.
  const seen = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const f of folders) {
      if (f.parentId !== parentId || f.id === rootId || seen.has(f.id)) continue;
      seen.add(f.id);
      rows.push({ key: f.id, depth, kind: 'folder', name: nameOf(f.metadata) });
      walk(f.id, depth + 1);
    }
    for (const p of pages) {
      if (p.parentId !== parentId) continue;
      rows.push({
        key: p.id,
        depth,
        kind: 'page',
        name: p.title === null ? null : p.title.trim() ? p.title : untitled,
      });
    }
  };
  const root = rootId === null ? null : folders.find((f) => f.id === rootId);
  if (root) rows.push({ key: root.id, depth: 0, kind: 'folder', name: nameOf(root.metadata) });
  walk(rootId, root ? 1 : 0);
  return rows;
}

/** Someone the finder lists, or the reason they can't be picked. */
export type FinderPerson = Person & { refusal: string | null };

/** Someone the server found by the whole name in `query`. */
export type Named = { query: string; lookup: Lookup };

/** What the finder offers for the text typed, as the web's `PersonFinder` lists it. */
export type Finder = {
  /** Whom the server found by the whole name typed, shown first. */
  revealed: FinderPerson | null;
  people: FinderPerson[];
  withoutVault: { name: string; email: string }[];
  groups: GroupChoice[];
  /** Groups the text matches that have this access already, so aren't offered. */
  had: GroupChoice[];
};

/**
 * A group of the space that can be chosen instead of a person. One that
 * `has` this access already isn't offered; it is given so that its name,
 * which is sealed, isn't sent to the server as a person's.
 */
export type GroupChoice = {
  has?: boolean;
  groupId: groupOperations.Group['groupId'];
  name: string;
  people: number;
};

// As the server compares unique names: case ignored, each run of spaces one.
const plainName = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

const holds = (text: string | null, typed: string) =>
  text !== null && plainName(text).includes(typed);

/**
 * Why `person` can't be picked here, or null if they can: never this
 * person, nor anyone named only by fingerprint, then what `exclude` says.
 */
export function refusalOf(
  words: SharingWords,
  person: Person,
  exclude: (person: Person) => string | null,
): string | null {
  if (person.self) return words.finderSelf;
  if (person.nameless) return person.pinnedKey ? words.finderNamelessPinned : words.finderNameless;
  return exclude(person);
}

/**
 * The people and groups the finder shows for `query`: by name or email,
 * sorted by name, each with why they can't be picked, if so, and the
 * accounts without a vault, which never can be. `named` is whom the server
 * found by the whole name typed, shown while that is still what is typed.
 */
export function finder(
  words: SharingWords,
  listing: Awaited<ReturnType<typeof sharingOperations.listPeople>> | undefined,
  query: string,
  describe: (lookup: Lookup) => Person,
  exclude: (person: Person) => string | null,
  groups: readonly GroupChoice[],
  named: Named | null = null,
): Finder {
  const typed = plainName(query);
  const judged = (person: Person) => ({ ...person, refusal: refusalOf(words, person, exclude) });
  const revealed = named && plainName(named.query) === typed ? describe(named.lookup) : null;
  const people = (listing?.people ?? [])
    .map(describe)
    .filter((person) => holds(person.name, typed) || holds(person.email, typed))
    .filter((person) => person.id !== revealed?.id)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(judged);
  const withoutVault = (listing?.withoutVault ?? []).filter(
    (account) => holds(account.name, typed) || holds(account.email, typed),
  );
  const matching = groups.filter((group) => holds(group.name, typed));
  return {
    revealed: revealed && judged(revealed),
    people,
    withoutVault,
    groups: matching.filter((group) => !group.has),
    had: matching.filter((group) => group.has),
  };
}

/** What a submitted finder does: pick the group, look someone up, take one shown, or say why not. */
export type Submitted =
  | { kind: 'none' }
  | { kind: 'group'; group: GroupChoice }
  | { kind: 'lookup'; email: string }
  /** Ask the server who has exactly this name, to show them; `nobody` says why not. */
  | { kind: 'named'; name: string; nobody: string }
  | { kind: 'pick'; lookup: Lookup }
  | { kind: 'say'; message: string };

/**
 * What the finder's Next does with the text typed, as the web's submit: a
 * whole email picks the listed person with it, or is looked up, for
 * someone the list missed. Other text picks only a person or group shown
 * with exactly that name, never one it is part of: "Ann Lee" may be someone
 * who isn't listed, and not the Ann Leeson shown. The server is asked who
 * has that name, and they are shown, to be picked in turn. What matches a
 * group isn't sent: group names are sealed.
 */
export function submitted(
  words: SharingWords,
  query: string,
  found: Finder,
  listing: Awaited<ReturnType<typeof sharingOperations.listPeople>> | undefined,
  normalizeEmail: (email: string) => string,
): Submitted {
  const text = query.trim();
  if (!text) return { kind: 'none' };
  // Shown, and picked only in the list: a second press may come before they were seen.
  if (found.revealed) return { kind: 'none' };
  if (accountRoutes.Email.safeParse(text).success) {
    const email = normalizeEmail(text);
    const listedOne = listing?.people.find((p) => normalizeEmail(p.email) === email);
    return listedOne ? { kind: 'pick', lookup: listedOne } : { kind: 'lookup', email: text };
  }
  const typed = plainName(text);
  const isNamed = ({ name }: { name: string }) => plainName(name) === typed;
  const [group, ...otherGroups] = found.groups.filter(isNamed);
  const [person, ...others] = found.people.filter(isNamed);
  if (group && !person && otherGroups.length === 0) return { kind: 'group', group };
  if (person?.entry && !group && others.length === 0) return { kind: 'pick', lookup: person.entry };
  const had = found.had.find(isNamed);
  if (had && !person && !group)
    return { kind: 'say', message: filled(words.hasAlready, { name: named(had.name) }) };
  if (!person && !group && found.withoutVault.some(isNamed))
    return { kind: 'say', message: words.finderNoVault };
  const nobody =
    found.people.length > 0 || found.groups.length > 0
      ? words.finderPickOne
      : found.withoutVault.length > 0
        ? words.finderNoVault
        : listing
          ? words.finderNoMatch
          : words.finderTypeEmail;
  if (person || found.groups.length > 0 || found.had.length > 0)
    return { kind: 'say', message: nobody };
  return { kind: 'named', name: text, nobody };
}

/**
 * What the Stop sharing step says it does, as the web's: who loses access,
 * with their agents, what they keep, and which public links end.
 */
export function endingSummary(
  words: SharingWords,
  preview: endingOperations.EndingPreview,
  name: (identityId: string) => string,
  groupNamed: (groupId: string) => string | null,
  title: (pageId: string) => string,
): string[] {
  const losing = [
    ...preview.people.map((id) => named(name(id))),
    ...preview.groups.map((groupId, i) =>
      filled(i === 0 && preview.people.length === 0 ? words.stopGroupFirst : words.stopGroup, {
        name: named(groupNamed(groupId) ?? words.unnamedGroup),
      }),
    ),
  ];
  const agents = preview.agents.length;
  const who = listed(words, losing);
  const one = losing.length === 1;
  const lose =
    losing.length > 0
      ? filled(
          agents === 0
            ? one
              ? words.stopLoseOne
              : words.stopLoseMany
            : agents === 1
              ? one
                ? words.stopLoseWithAgentOne
                : words.stopLoseWithAgentMany
              : one
                ? words.stopLoseOneWithAgents
                : words.stopLoseManyWithAgents,
          { who, count: String(agents) },
        )
      : agents > 0
        ? agents === 1
          ? words.stopAgentLoses
          : filled(words.stopAgentsLose, { count: String(agents) })
        : words.stopNobodyLoses;
  const ending = preview.links.filter((l) => l.ends);
  const staying = preview.links.some((l) => !l.ends);
  const lines = [
    losing.length > 0 || agents > 0
      ? `${lose} ${staying ? words.stopKeepLinks : words.stopKeep}`
      : lose,
  ];
  if (ending.length > 0) {
    lines.push(
      filled(ending.length === 1 ? words.stopLinksEndOne : words.stopLinksEndMany, {
        pages: listed(
          words,
          ending.map((l) => named(title(l.pageId))),
        ),
      }),
    );
  }
  return lines;
}

/**
 * What a change leaves one person with in one share, as the web's
 * `ChangeReview` says it: their access and where it comes from, whether
 * keys are sealed to them now or they wait, or that they have none left.
 */
export function changeLine(
  words: SharingWords,
  change: groupOperations.GroupChange,
  shareId: string,
  identityId: string,
  now: groupOperations.PersonAccess | undefined,
): { text: string; warn: boolean } {
  if (!now) return { text: words.reviewNoAccess, warn: true };
  const sealed = change.seals.some(
    (s) => s.person.identity.id === identityId && s.shares.some((h) => h.shareId === shareId),
  );
  const waits = change.waits.some(
    (w) =>
      w.person.identity.id === identityId && (w.shareIds as readonly string[]).includes(shareId),
  );
  const values = {
    access: accessLabel(words, accessOf(now.access)),
    sources: sourcesText(words, change.after, now.sources),
  };
  const key = waits
    ? sealed
      ? 'reviewSealedWaits'
      : 'reviewWaits'
    : sealed
      ? 'reviewSealed'
      : now.waiting
        ? 'reviewStillWaits'
        : 'reviewAccess';
  return { text: filled(words[key], values), warn: waits };
}

/** A tree's folder, for sharing it: the space's top too, as null. */
export type ShareRoot = FolderId | null;

/** Where a Share screen opens, as the web's Share dialog takes it. */
export type ShareParams = { spaceId: SpaceId; rootId: ShareRoot; title: string };

/** The person found for an entry the directory gave, by the email it was found by. */
export const lookupOf = (entry: DirectoryEntry, foundBy: string | null = null): Lookup => ({
  ...entry,
  foundBy,
});
