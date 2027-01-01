// What the phone itself gives the app: its secure store, its face or finger
// check, its browser, its random bytes, its language, and the client
// library once libsodium is ready. Everything else in `src` takes these as
// arguments, so it runs in Node's tests without a phone.
import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import * as Linking from 'expo-linking';
import * as LocalAuthentication from 'expo-local-authentication';
import type { SeenRestore } from './restore-notice';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { AppState, Platform } from 'react-native';
import { accessOf, keepAnswered, listedNow } from './access';
import { directoryNames } from './directory-names';
import { phoneKept, type PlainFolder, type PhoneFolders } from './kept';
import { PluginsOffHere } from './plugins-off-here';
import {
  ACCOUNT_KEYS,
  accountKey,
  afterFresh,
  clearEarlierInstall,
  FIRST,
  freshInstall,
  KEYS,
  restoreKey,
  restoreRecords,
  vaultKeyOf,
  type AccountKey,
  type GuardedPlace,
  type InstallMark,
  type Key,
  type Slot,
} from './fresh-install';
import {
  SERVER_WAIT_MS,
  sessionTag,
  storeTurns,
  type PlainNote,
  type SecretText,
  type Session,
} from './session';
import {
  AccountList,
  aboutNote,
  meaningWanted,
  PhoneAccounts,
  type AccountStores,
} from './accounts';
import { endUnused, type SignInTools } from './sign-in';
import { signOutSession } from '@wikistow/client/app-sign-in';
import { OwedDeclines } from './declined';
import { accountLook, Look } from './look';
import { forgetMeaningModel, meaningIndexFile } from './meaning';
import { PluginThemeChoice } from './plugin-theme';
import { forgetShares } from './shares-in';
import { ShowProperties } from './show-properties';
import { forget } from './unlock';
import type { appAgentOperations } from '@wikistow/client';
import { js, ready, sodium } from './sodium';
import type { PagesLibrary } from './pages';
import type { PersonName } from './publish-elsewhere';
import type { PickedImage } from './account-settings';
import { ImageRefused, type Encoding, type ImageTools } from './image-prep';
import { readInChunks, ReadTooLarge } from './transfer';
import type { ReaderLibrary } from './reader';
import type { GuardedText, VaultLibrary } from './unlock';

// The Keychain on iOS, and a key in the Android Keystore that encrypts the
// value on Android. Not copied to another phone with a backup: a session is
// this phone's own.
const KEPT_ON_THIS_PHONE = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
} as const;

/**
 * Fails if what the secure store holds hasn't reached the phone's storage.
 *
 * Android's store keeps its values in one file and writes the whole file on
 * each change. `expo-secure-store` 58 doesn't look at whether a value's write
 * got there, so a full phone would keep a value only until the app closed.
 * It does look when it removes one. So a marker is set and removed: removing
 * it writes the file again, with the value just written in it, and says how
 * that went. The Keychain on iOS says so itself.
 */
async function written(key: string): Promise<void> {
  if (Platform.OS !== 'android') return;
  const marker = `${key}.written`;
  await SecureStore.setItemAsync(marker, '1', KEPT_ON_THIS_PHONE);
  await SecureStore.deleteItemAsync(marker, KEPT_ON_THIS_PHONE);
}

/** The store's own calls for `key`, used once `noEarlierInstall` has answered. */
function storedText(key: Key): SecretText {
  return {
    read: () => SecureStore.getItemAsync(key, KEPT_ON_THIS_PHONE),
    write: async (text) => {
      await SecureStore.setItemAsync(key, text, KEPT_ON_THIS_PHONE);
      await written(key);
    },
    clear: () => SecureStore.deleteItemAsync(key, KEPT_ON_THIS_PHONE),
  };
}

/**
 * That this install has started before (#1486): a file in the app's own
 * documents, which go when the app is deleted and stay when it is updated.
 */
const installMark: InstallMark = {
  has: () => new File(Paths.document, 'installed').exists,
  set: () => {
    const file = new File(Paths.document, 'installed');
    if (!file.exists) file.create();
  },
};

/**
 * Waits for an earlier install's Keychain items to be gone, before each
 * use of the secure store (`fresh-install.ts`). Android deletes its store
 * with the app, so there is nothing to wait for.
 */
const noEarlierInstall =
  Platform.OS === 'ios'
    ? freshInstall(installMark, () =>
        clearEarlierInstall({
          text: storedText,
          clearGuarded: ({ service, key }) =>
            SecureStore.deleteItemAsync(key, { keychainService: service }),
          // Once libsodium is ready, which `send` needs.
          endSession: (session) =>
            endUnused(
              ready.then(() => session),
              send,
            ),
        }),
      )
    : () => Promise.resolve();

function secretText(key: Key): SecretText {
  return afterFresh(noEarlierInstall, storedText(key));
}

/**
 * The last restore of each server this phone told of (`restore-notice.ts`),
 * by its installation: about the phone, not the account, as the web keeps
 * it in the browser.
 */
export const seenRestores: SeenRestore =
  // Listed only where a fresh install has them to forget.
  Platform.OS === 'ios'
    ? restoreRecords(secretText)
    : {
        read: (installationId) => secretText(restoreKey(installationId)).read(),
        write: (installationId, restoredAt) =>
          secretText(restoreKey(installationId)).write(restoredAt),
      };

/**
 * The language and palette last shown (`look.ts`), for the screens with no
 * account open and the first draw at the next start. Not a secret; kept with
 * the other choices. From before the app kept several accounts, the first
 * one's own say it.
 */
export const shownLook: SecretText = {
  read: async () =>
    (await secretText(KEYS.shown).read()) ?? (await secretText(accountKey(FIRST, 'look')).read()),
  write: (text) => secretText(KEYS.shown).write(text),
  clear: () => secretText(KEYS.shown).clear(),
};

/**
 * An image from the phone's photos for the account's avatar (#1263), cut
 * square in the picker, or null if the person chose none. A photo in a
 * format the server doesn't take, such as HEIC, comes as a JPEG.
 */
export async function pickAvatar(): Promise<PickedImage | null> {
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 0.8,
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  const image = picked.canceled ? null : picked.assets[0];
  if (!image) return null;
  return {
    uri: image.uri,
    mimeType: image.mimeType ?? null,
    fileName: image.fileName ?? null,
    // The file as it will be sent: Android's picker may say the size from
    // before its last compression.
    fileSize: fileSizeOf(image.uri) ?? image.fileSize ?? null,
  };
}

function fileSizeOf(uri: string): number | null {
  try {
    const { size } = new File(uri);
    return typeof size === 'number' && size > 0 ? size : null;
  } catch {
    return null;
  }
}

/** An image picked for a banner or an icon (#1363), and the phone's own copy of it let go of. */
export type PickedPicture = ImageTools & { release: () => void };

const SAVE_FORMAT: Record<Encoding, SaveFormat> = {
  webp: SaveFormat.WEBP,
  jpeg: SaveFormat.JPEG,
  png: SaveFormat.PNG,
};

/**
 * An image from the phone's photos for a page's banner or icon, or a
 * folder's or space's picture (#1363), or null if the person chose none.
 * The picker hands over the file as it is, a HEIC photo as HEIC. It is
 * read and re-encoded here (`image-prep.ts`), never sent as picked.
 */
export async function pickPicture(): Promise<PickedPicture | null> {
  // The picker failing, as for a photo kept only in the cloud and not
  // fetched, says the file can't be opened, in the app's words.
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
    exif: false,
    // The file as it is, never decoded and written again by the picker
    // first: the limits are checked before anything decodes it. A HEIC
    // photo comes as HEIC, which the manipulator decodes (`isHeif`).
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  }).catch(() => {
    throw new ImageRefused('unreadable');
  });
  const image = picked.canceled ? null : picked.assets[0];
  if (!image) return null;
  const { uri } = image;
  return {
    size: image.width > 0 && image.height > 0 ? { width: image.width, height: image.height } : null,
    read: async (max) => {
      const file = new File(uri);
      // A piece at a time, where the file opens so: Android's whole read
      // holds it twice in its heap.
      let handle: FileHandle | null = null;
      try {
        handle = file.open(FileMode.ReadOnly);
        const open = handle;
        const read = await readInChunks((length) => open.readBytes(length), file.size, max);
        if (read) return read;
      } catch (error) {
        if (error instanceof ReadTooLarge) throw new ImageRefused('tooBig');
        // Not one that opens so: read whole, as below.
      } finally {
        try {
          handle?.close();
        } catch {
          // Closed already.
        }
      }
      if (file.size > max) throw new ImageRefused('tooBig');
      return file.bytes();
    },
    encode: async (max, format, quality) => {
      // Decoded no larger than it is kept, turned as its EXIF says, so a
      // large photo never fills the phone's memory.
      const context = ImageManipulator.manipulate(uri, { maxWidth: max, maxHeight: max });
      try {
        const rendered = await context.renderAsync();
        try {
          const saved = await rendered.saveAsync({
            format: SAVE_FORMAT[format],
            compress: quality,
          });
          const out = new File(saved.uri);
          try {
            return await out.bytes();
          } finally {
            try {
              out.delete();
            } catch {
              // Gone already, or left for the system to clear from the cache.
            }
          }
        } finally {
          rendered.release();
        }
      } finally {
        context.release();
      }
    },
    // The picker's copy, in the app's cache: only the encoded image is kept.
    // Where the picker hands over the person's own file instead, as a
    // provider's document, it is left alone.
    release: () => {
      try {
        if (!uri.startsWith(Paths.cache.uri)) return;
        const file = new File(uri);
        if (file.exists) file.delete();
      } catch {
        // Left for the system to clear from the cache.
      }
    },
  };
}

/** A picked image's bytes, to upload. */
export const imageBytes = (uri: string): Promise<Uint8Array> => new File(uri).bytes();

/**
 * The phone's check that guards a remembered vault key (`unlock.ts`), as
 * the words name it: Face ID or Touch ID on iOS, a fingerprint or a face on
 * Android. Null when it has none set up that the secure store takes: on
 * Android that is a strong one (Class 3), which a camera's face unlock
 * isn't.
 */
export type Check = 'faceId' | 'touchId' | 'face' | 'fingerprint';

export async function phoneCheck(): Promise<Check | null> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level !== LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG) return null;
    const kinds = await LocalAuthentication.supportedAuthenticationTypesAsync();
    const finger = kinds.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    const face = kinds.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    if (Platform.OS === 'ios') return face ? 'faceId' : finger ? 'touchId' : null;
    // An Android phone with both may have only one of them strong: the
    // fingerprint, nearly always.
    return finger ? 'fingerprint' : face ? 'face' : null;
  } catch {
    return null;
  }
}

/**
 * The vault key's own place in the store, behind the phone's check
 * (`requireAuthentication`): the iOS Keychain with the current faces or
 * fingers only, and an Android Keystore key the system drops when one is
 * added. It has a service of its own, as the store needs for a key made
 * with that check, and each account's is its own. `prompt` gives what the system's sheet says, read as
 * each sheet opens, in the language shown then.
 */
function guardedText({ service, key }: GuardedPlace, prompt: () => string): GuardedText {
  const options = () =>
    ({
      keychainService: service,
      requireAuthentication: true,
      authenticationPrompt: prompt(),
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    }) as const;
  return afterFresh(noEarlierInstall, {
    read: () => SecureStore.getItemAsync(key, options()),
    write: async (text) => {
      await SecureStore.setItemAsync(key, text, options());
      await written(key);
    },
    clear: () => SecureStore.deleteItemAsync(key, options()),
  });
}

/** What the system's sheet says as it asks for a face or finger, in the language shown then. */
let promptNow = () => '';
export const promptWith = (prompt: () => string): void => {
  promptNow = prompt;
};

/** The client library's vault calls, once libsodium is ready. */
export async function vaultLibrary(): Promise<VaultLibrary> {
  await ready;
  const client = await import('@wikistow/client');
  return {
    crypto: client.inlineVaultCrypto,
    openSession: (api, vault) => client.openSession(api, vault),
    closeSession: client.closeSession,
    unlocks: client.unlocks,
    offline: {
      openSession: (api, vault, { content, marks }, beforeSealing) =>
        client.openSession(api, vault, {
          kept: marks,
          content,
          ...(beforeSealing && { beforeSealing }),
        }),
      openKeptSession: (api, vault, { content, marks }, vaultVersion) =>
        client.openKeptSession(api, vault, { kept: marks, content, vaultVersion }),
      keptUnlock: client.keptUnlock,
      keepWrapper: client.keepWrapper,
      judgeUnlock: client.replaceKeysOperations.judgeUnlock,
      checkKeys: client.replaceKeysOperations.checkKeys,
      sameKeys: client.sameKeys,
      confirmSession: client.confirmSession,
      CryptoError: client.CryptoError,
    },
    keys: {
      changeVaultPassphrase: client.changeVaultPassphrase,
      confirmNewPassphrase: client.confirmNewPassphrase,
      minPassphrase: client.MIN_PASSPHRASE,
      prepareRotation: client.replaceKeysOperations.prepareRotation,
      sendRotation: client.replaceKeysOperations.sendRotation,
      rotationLanded: client.replaceKeysOperations.rotationLanded,
      rotationHash: client.replaceKeysOperations.rotationHash,
      keepableAgents: client.replaceKeysOperations.keepableAgents,
      listAgents: client.agentOperations.listAgents,
      readContacts: client.contactsOperations.readContacts,
      ownedSpaces: client.rotatedShareOperations.ownedSpaces,
      planFinishing: client.rotatedShareOperations.planFinishing,
      listShares: client.sharingOperations.listShares,
      loadSpaces: client.spaceOperations.loadSpaces,
      sharedWithMe: (ctx) => client.sharingOperations.sharedWithMe(ctx),
      keptSpaceList: client.keptOperations.keptSpaceList,
      followsOf: client.followOperations.followsOf,
      seeFollow: client.followOperations.seeFollow,
      declineFollow: client.followOperations.declineFollow,
      declinedOwnerSpaces: client.followOperations.declinedOwnerSpaces,
      fingerprint: client.fingerprint,
      pinLabel: client.pinLabel,
    },
    setup: {
      prepareVault: client.prepareVault,
      registerVault: client.registerVault,
    },
  };
}

/** The client library's calls the Pages tab makes, once libsodium is ready. */
export async function pagesLibrary(): Promise<PagesLibrary> {
  await ready;
  const client = await import('@wikistow/client');
  const adding = (addingHere ??= new client.appAgentOperations.AddingHere({ note: addingNote }));
  const assistant = await import('@wikistow/client/assistant');
  const { PageId, RevisionId, pageRoutes, systemRoutes } = await import('@wikistow/contracts');
  const { trashOperations, sharingOperations, endingOperations, groupOperations } = client;
  const { keptOperations } = client;
  // The trees the keeper lists, marked with when, so an answer of the
  // server's since holds against one listed before it (`access.ts`).
  const listedSource = (ctx: Parameters<typeof keptOperations.serverSource>[0]) => {
    if (ctx.keptContent) accessOf(ctx.keptContent);
    const source = keptOperations.serverSource(ctx);
    return {
      ...source,
      tree: (spaceId: Parameters<typeof source.tree>[0]) => listedNow(() => source.tree(spaceId)),
    };
  };
  return {
    loadSpaces: client.spaceOperations.loadSpaces,
    sharedWithMe: (ctx) => client.sharingOperations.sharedWithMe(ctx),
    loadTree: client.spaceOperations.loadTree,
    loadStructure: client.spaceOperations.loadStructure,
    loadSpaceOrder: client.spaceOperations.loadSpaceOrder,
    indexSpaces: client.searchOperations.indexSpaces,
    updateIndex: client.searchOperations.updateIndex,
    asQueued: client.searchOperations.asQueued,
    keptPages: client.searchOperations.keptPages,
    /** The links a page's text holds, which the index keeps for query tables and Linked from. */
    readWikilinksHere: client.readWikilinksHere,
    indexHeadings: async (source) =>
      (await import('@wikistow/client/reader')).headingNamesOf(source),
    childrenInOrder: client.childrenInOrder,
    showsDraftChanges: client.showsDraftChanges,
    keptSpaceList: keptOperations.keptSpaceList,
    keptTree: keptOperations.keptTree,
    NotKept: keptOperations.NotKept,
    keep: async (ctx, spaces, scope, opened, onProgress) => {
      const run = (which: typeof spaces) =>
        keepAnswered(ctx, which, (each) =>
          keptOperations.keep(ctx, {
            scope,
            spaces: each,
            opened,
            source: listedSource(ctx),
            ...(onProgress && { onProgress }),
          }),
        );
      await run(spaces);
      const kept = ctx.keptContent;
      if (spaces === 'all' || !kept || kept.closed) return;
      // A space shared, unshared or renamed names only itself in the tree's
      // changes: the list is kept again too, and a space come or gone is
      // kept or let go of with every other.
      const listed = await keptOperations.serverSource(ctx).spaces();
      const before = new Set(kept.spaceIds());
      const same = listed.ids.length === before.size && listed.ids.every((id) => before.has(id));
      if (!same) return run('all');
      await kept.store.exclusive(async () => {
        if (!kept.closed) await kept.keepList(listed.list);
      });
    },
    watchTreeChanges: client.watchTreeChanges,
    watchContactsChanges: client.watchContactsChanges,
    readNewerContacts: client.readNewerContacts,
    watchContacts: client.watchContacts,
    accountSettings: client.accountSettings,
    recentPages: client.recentPages,
    daily: {
      todaysNote: client.todaysNote,
      source: client.dailyNotesSource,
      turn: client.inTurn(),
    },
    CryptoError: client.CryptoError,
    comments: {
      rules: client.commentRules,
      pageComments: client.commentOperations.pageComments,
      addComment: client.commentOperations.addComment,
      editComment: client.commentOperations.editComment,
      deleteComment: client.commentOperations.deleteComment,
      resolveThread: client.commentOperations.resolveThread,
      markSeen: client.commentOperations.markSeen,
      newComments: client.commentOperations.newComments,
      agentAuthors: client.commentOperations.agentAuthors,
      watchCommentChanges: client.watchCommentChanges,
      lookupPeople: client.lookupPeople,
      naming: {
        pinLabel: client.pinLabel,
        isUsableLabel: client.isUsableLabel,
        normalizeEmail: client.normalizeEmail,
        fingerprint: client.fingerprint,
        agentLabelName: client.agentLabelName,
      },
      scalarCount: client.scalarCount,
      MAX_COMMENT_TEXT: client.MAX_COMMENT_TEXT,
    },
    reader: await readerLibrary(),
    searchHints: {
      parseSearch: client.parseSearch,
      searchTerms: client.searchTerms,
      tagProperties: client.tagProperties,
      searchFilter: client.searchFilter,
      foldTerm: client.foldTerm,
      toggleSearchFilter: client.toggleSearchFilter,
      isTagFilter: client.isTagFilter,
    },
    folderTable: {
      inFolderOrder: client.inFolderOrder,
      folderColumns: client.folderColumns,
      withColumn: client.withColumn,
      cellKey: client.cellKey,
      shownVersion: client.shownVersion,
      findProperty: client.findProperty,
      readProperties: client.readProperties,
      setProperty: client.setProperty,
      splitFrontmatter: client.splitFrontmatter,
      propertyText: client.propertyText,
      showsDraft: client.searchOperations.showsDraft,
      fieldText: client.fieldText,
      typedValue: client.typedValue,
      typedItem: client.typedItem,
      sameValue: client.sameValue,
      deviceTag: client.deviceTag,
      CellSaves: client.CellSaves,
      setDraftProperty: client.pageOperations.setDraftProperty,
    },
    reading: await import('@wikistow/client/reading-changes'),
    loadPage: client.pageOperations.loadPage,
    agentLabelName: client.agentLabelName,
    publishPage: client.pageOperations.publishPage,
    unpublishPage: client.pageOperations.unpublishPage,
    detachPublication: client.publicationOperations.detachPublication,
    publicLinks: client.publicLinkOperations.list,
    links: {
      list: client.publicLinkOperations.list,
      turnOn: client.publicLinkOperations.turnOn,
      turnOff: client.publicLinkOperations.turnOff,
      shareCopy: client.publicLinkOperations.shareCopy,
      openPublished: client.publicLinkOperations.openPublished,
      fromOtherPages: client.publicLinkOperations.fromOtherPages,
      origin: async (ctx) => (await ctx.api.call(systemRoutes.installation)).origin ?? null,
      CryptoError: client.CryptoError,
    },
    publication: {
      previewPublication: client.publicationOperations.previewPublication,
      publishToSpace: client.publicationOperations.publishToSpace,
      endPublication: client.publicationOperations.endPublication,
      publishedCopies: client.publicationOperations.publishedCopies,
      PublishedElsewhere: client.publicationOperations.PublishedElsewhere,
      PageTooLarge: client.PageTooLarge,
      CryptoError: client.CryptoError,
      people: async (ctx, ids) => {
        const unique = [...new Set(ids)];
        // Names are a help, not the list: a lookup that fails leaves pins and "Someone".
        const found = await client.lookupPeople(ctx, unique).catch(() => []);
        // A directory name only as the web shows it: a usable label (`describePerson`).
        const usable = found.filter((entry) =>
          client.isUsableLabel({ name: entry.name, email: client.normalizeEmail(entry.email) }),
        );
        const listed = new Map(usable.map((entry) => [entry.identity.id as string, entry.name]));
        const { shared, private: own } = ctx.contacts.book.payloads;
        return new Map<string, PersonName>(
          unique.map((id): [string, PersonName] => {
            if (id === ctx.identity.public.id) return [id, { self: true }];
            const pin = shared.contacts.find((contact) => contact.identity.id === id);
            const label = pin ? client.pinLabel(pin, own.labels)?.name : null;
            return [id, { self: false, name: label || (pin ? null : listed.get(id)) || null }];
          }),
        );
      },
    },
    transfer: {
      zipExport: client.zipExport,
      ExportAbandoned: client.exportOperations.ExportAbandoned,
      safeName: client.safeName,
      archiveFiles: client.archiveFiles,
      importFromOf: client.importFromOf,
      readImport: client.readImport,
      importNotes: client.importOperations.importNotes,
      ImportStopped: client.importOperations.ImportStopped,
      UnreadableArchive: client.UnreadableArchive,
      maxPage: client.byteSize(pageRoutes.MAX_MARKDOWN_BYTES),
    },
    keptPageInfo: keptOperations.keptPageInfo,
    keptPageNow: keptOperations.keptPageNow,
    openRevisionOf: client.pageOperations.openRevisionOf,
    readAttachment: client.pageOperations.readAttachment,
    folderIconOf: client.folderIconOf,
    loadHistory: client.pageOperations.loadHistory,
    versionChanges: client.pageOperations.versionChanges,
    restoring: {
      loadPage: client.pageOperations.loadPage,
      restorePublished: client.pageOperations.restorePublished,
      settledRestore: client.settledRestore,
      RestoreUnknown: client.RestoreUnknown,
      RestoreStopped: client.RestoreStopped,
      newRevisionId: () => client.newId(RevisionId),
      describeDiscard: (ctx, page) => client.describeDiscard(ctx, page, client.pageOperations),
      othersInSession: client.othersInLiveSession,
      contactName: (ctx, id) => {
        const { shared, private: own } = ctx.contacts.book.payloads;
        const pin = shared.contacts.find((contact) => contact.identity.id === id);
        return (pin && client.pinLabel(pin, own.labels)?.name) || null;
      },
    },
    movedTo: client.movedOperations.movedTo,
    saveDraft: client.pageOperations.saveDraft,
    uploadAttachment: client.pageOperations.uploadAttachment,
    editing: {
      Autosave: client.Autosave,
      revisePayload: client.revisePayload,
      newRevisionId: () => client.newId(RevisionId),
      checkPayloadSize: client.checkPayloadSize,
      withoutLinkTable: client.withoutLinkTable,
      maxAttachments: pageRoutes.MAX_ATTACHMENTS,
      linkTableOf: client.linkTableOf,
      linksChosen: client.pageMerge.linksChosen,
      parsePayload: client.parsePayload,
      coverOf: client.coverOf,
      reviseCover: client.reviseCover,
    },
    createPage: client.pageOperations.createPage,
    newPayload: client.newPayload,
    pageWriter: (ctx, isOnline) =>
      client.createPageWriter({
        queue: ctx.keptContent?.queue ?? null,
        server: client.serverWrites(ctx),
        isOnline,
      }),
    uploadHeld: (ctx, page, blob) => client.serverWrites(ctx).uploadBlob(page, blob),
    changeText: client.queueOperations.changeText,
    newPageId: () => client.newId(PageId),
    draftLinkTargets: client.draftLinkTargets,
    resolveWikilinks: client.resolveWikilinks,
    writableInLink: client.writableInLink,
    sharing: {
      describePerson: client.describePerson,
      fingerprint: client.fingerprint,
      normalizeEmail: client.normalizeEmail,
      spaceKeys: client.spaceKeys,
      adderToConfirm: client.ownerOperations.adderToConfirm,
      lookupPeople: client.lookupPeople,
      listPeople: sharingOperations.listPeople,
      findPerson: sharingOperations.findPerson,
      findPersonNamed: sharingOperations.findPersonNamed,
      listShares: sharingOperations.listShares,
      previewShare: sharingOperations.previewShare,
      shareFolder: sharingOperations.shareFolder,
      addMember: sharingOperations.addMember,
      setPublishRights: sharingOperations.setPublishRights,
      planShareRotation: sharingOperations.planShareRotation,
      applyShareRotation: sharingOperations.applyShareRotation,
      previewEnding: endingOperations.previewEnding,
      endShare: endingOperations.endShare,
      loadGroups: groupOperations.loadGroups,
      shareAccess: groupOperations.shareAccess,
      highestAccess: groupOperations.highestAccess,
      planShareGroup: groupOperations.planShareGroup,
      planRemoveShareGroup: groupOperations.planRemoveShareGroup,
      planRemoveDirectGrant: groupOperations.planRemoveDirectGrant,
      planRemovalEverywhere: groupOperations.planRemovalEverywhere,
      applyGroupChange: groupOperations.applyGroupChange,
      addCoOwner: client.ownerOperations.addCoOwner,
      planOwnerRemoval: client.ownerOperations.planOwnerRemoval,
      applyOwnerRemoval: client.ownerOperations.applyOwnerRemoval,
      createGroup: groupOperations.createGroup,
      renameGroup: groupOperations.renameGroup,
      planDeleteGroup: groupOperations.planDeleteGroup,
      planAddMember: groupOperations.planAddMember,
      planAddAgent: groupOperations.planAddAgent,
      planRemoveMember: groupOperations.planRemoveMember,
      confirmAgentGroup: client.agentOperations.confirmAgentGroup,
      withTicks: client.rotatedShareOperations.withTicks,
      chosenTicks: client.rotatedShareOperations.chosenTicks,
      // As the web's `confirmKey` and `declineKey` commands (section 8.4).
      confirmKey: async (ctx, person) => {
        ctx.trust.confirmKey(person);
        await client.saveContacts(ctx, [], { confirm: true });
      },
      declineKey: async (ctx, identity) => {
        ctx.trust.declineKey(identity);
        await client.saveContacts(ctx);
      },
      CryptoError: client.CryptoError,
      UnreadableComment: sharingOperations.UnreadableComment,
      UnreadableInShare: endingOperations.UnreadableInShare,
    },
    // Owner work (#1262), as the web's sharing commands send it.
    owner: {
      pendingOwnerWork: client.ownerWorkOperations.pendingOwnerWork,
      loadWaiting: groupOperations.loadWaiting,
      planGiveAccess: groupOperations.planGiveAccess,
      replacedKeys: client.rotatedShareOperations.replacedKeys,
      planRekey: client.rotatedShareOperations.planRekey,
      applyRekey: client.rotatedShareOperations.applyRekey,
      planFinishing: client.rotatedShareOperations.planFinishing,
      applyWithTicks: client.rotatedShareOperations.applyWithTicks,
      removalPending: client.ownerOperations.removalPending,
      transferPending: client.ownerOperations.transferPending,
      planTransferRenewal: client.ownerOperations.planTransferRenewal,
      finishTransfer: client.ownerOperations.finishTransfer,
      confirmOwner: client.ownerOperations.confirmOwner,
      followsOf: client.followOperations.followsOf,
    },
    agents: {
      listAgents: client.agentOperations.listAgents,
      listAgentGroups: client.agentOperations.listAgentGroups,
      claimEnrollment: client.agentOperations.claimEnrollment,
      enrollmentState: client.agentOperations.enrollmentState,
      rejectEnrollment: client.agentOperations.rejectEnrollment,
      approveWithPicks: client.agentOperations.approveWithPicks,
      pickForAgent: client.agentOperations.pickForAgent,
      removeAgentPick: client.agentOperations.removeAgentPick,
      confirmAgentGroup: client.agentOperations.confirmAgentGroup,
      leaveAgentGroup: client.agentOperations.leaveAgentGroup,
      revokeAgent: client.agentOperations.revokeAgent,
      agentWork: client.agentOperations.agentWork,
      removeUnfinishedAgents: (ctx) =>
        client.appAgentOperations.removeUnfinishedAgents(ctx, undefined, adding),
      CryptoError: client.CryptoError,
    },
    assistant: {
      AssistantChat: assistant.AssistantChat,
      ChatUnreadable: assistant.ChatUnreadable,
      ChatMentionsChanged: assistant.ChatMentionsChanged,
      ChatMentionsUnchecked: assistant.ChatMentionsUnchecked,
      matchMentions: assistant.matchMentions,
      trimMessage: assistant.trimMessage,
      draftOf: assistant.draftOf,
      messageOfDraft: assistant.messageOfDraft,
      editDraft: assistant.editDraft,
      written: assistant.written,
      typedInDraft: assistant.typedInDraft,
      chooseInDraft: assistant.chooseInDraft,
      createAiSession: client.createAiSession,
      listAppAgents: client.listAppAgents,
      proposalLabel: assistant.proposalLabel,
      refusalOf: assistant.refusalOf,
      lineDiff: assistant.lineDiff,
      foldDiff: assistant.foldDiff,
      toolResults: assistant.toolResults,
      toolActivityOf: assistant.toolActivityOf,
      failureDetail: assistant.failureDetail,
      sessionFailureDetail: assistant.sessionFailureDetail,
      streamingMarkdown: (await import('@wikistow/client/reader')).streamingMarkdown,
      readComment: (await import('@wikistow/client/reader')).readComment,
      headingId: (await import('@wikistow/client/reader')).headingId,
      linkablePages: client.linkablePages,
      resolveLinked: client.resolveLinked,
      MAX_PENDING: assistant.MAX_PENDING,
      beginLocalEnrollment: (ctx) =>
        client.appAgentOperations.beginLocalEnrollment(ctx, undefined, adding),
      finishLocalEnrollment: client.appAgentOperations.finishLocalEnrollment,
      abandonLocalEnrollment: client.appAgentOperations.abandonLocalEnrollment,
    },
    trash: {
      load: trashOperations.loadTrash,
      restore: trashOperations.restoreTrash,
      purge: trashOperations.purgeTrash,
      empty: trashOperations.emptyTrash,
      days: pageRoutes.TRASH_DAYS,
    },
    manage: {
      previewMove: client.moveOperations.previewMove,
      moveNode: client.moveOperations.moveNode,
      previewCopy: client.copyOperations.previewCopy,
      makeCopy: client.copyOperations.makeCopy,
      CopyStopped: client.copyOperations.CopyStopped,
      copyFailure: client.copyFailure,
      PagesRefused: client.PagesRefused,
      FinishUnknown: client.FinishUnknown,
      moveSaid: client.moveSaid,
      copySaid: client.copySaid,
      arrange: client.orderOperations.arrange,
      refusePlacing: client.orderOperations.refusePlacing,
      sortByName: client.orderOperations.sortByName,
      undoesSort: client.undoesSort,
      stepping: client.orderOperations.stepping,
      filling: client.orderOperations.filling,
      undoing: client.orderOperations.undoing,
      restoreDeleted: trashOperations.restoreDeleted,
      droppedOnDelete: client.queueOperations.droppedOnDelete,
      dropOffered: client.queueOperations.dropOffered,
      DropsForGood: client.queueOperations.DropsForGood,
      adderToConfirm: async (ctx, spaceId) =>
        client.ownerOperations.adderToConfirm(
          ctx,
          await client.spaceKeys(ctx, spaceId, { refresh: true }),
        ) !== null,
    },
    spaces: {
      createSpace: client.spaceOperations.createSpace,
      saveSpaceOrder: client.spaceOperations.saveSpaceOrder,
      updateMetadata: client.spaceOperations.updateMetadata,
      deleteSpace: client.spaceOperations.deleteSpace,
    },
    withQueued: client.queueOperations.withQueued,
    queuedPageInfo: client.queueOperations.queuedPageInfo,
    offlineChanges: {
      changeName: client.changeName,
      goneKey: client.goneKey,
      lostWords: client.lostWords,
      nothingLeft: client.nothingLeft,
      publishTriedAgain: client.publishTriedAgain,
      REFUSED_KEY: client.REFUSED_KEY,
      renameYours: client.renameYours,
      stoppedAbove: client.stoppedAbove,
      stoppedWhy: client.stoppedWhy,
    },
    templates: {
      templatesIn: client.templatesIn,
      templateFields: client.templateFields,
      fillTemplate: client.fillTemplate,
      createFromTemplate: client.pageOperations.createFromTemplate,
    },
    rename: {
      renamePage: client.renamePage,
      operations: client.renameOperations,
      onDevice: client.renameOnDevice,
      draftOnly: client.draftOnly,
      renamedReason: client.renamedReason,
      titleOf: client.titleOf,
      NoDraftToRename: client.NoDraftToRename,
      RenameSendsFirst: client.RenameSendsFirst,
      RenameNeedsQueue: client.RenameNeedsQueue,
    },
  };
}

/** The reader's rules (`reader.ts`), from the client library, once libsodium is ready. */
async function readerLibrary(): Promise<ReaderLibrary> {
  const [client, reader, math, markdown, html] = await Promise.all([
    import('@wikistow/client'),
    import('@wikistow/client/reader'),
    import('@wikistow/client/reader/math'),
    import('@wikistow/client/markdown'),
    import('hast-util-to-html'),
  ]);
  return {
    splitFrontmatter: client.splitFrontmatter,
    propertyData: client.propertyData,
    readBody: reader.readBody,
    highlightCode: reader.highlightCode,
    renderMath: math.renderMath,
    bodyHtml: reader.bodyHtml,
    embedHtml: reader.embedHtml,
    attachmentOf: reader.attachmentOf,
    attachmentsShown: reader.attachmentsShown,
    headingId: reader.headingId,
    coverOf: client.coverOf,
    taskMarks: reader.taskMarks,
    taskLabels: reader.taskLabels,
    bodyStart: client.bodyStart,
    resolveLinked: client.resolveLinked,
    linkablePages: client.linkablePages,
    linkTableOf: client.linkTableOf,
    linkKey: client.linkKey,
    withHeading: markdown.withHeading,
    toHtml: html.toHtml,
    parsePropertyReference: client.parsePropertyReference,
    findProperty: client.findProperty,
    parseWikilink: client.parseWikilink,
    propertyText: client.propertyText,
    formatPropertyDate: client.formatPropertyDate,
    queryDateText: client.queryDateText,
    propertyLabel: client.propertyLabel,
    QUERY_LANGUAGE: client.QUERY_LANGUAGE,
    DIAGRAM_LANGUAGE: client.DIAGRAM_LANGUAGE,
    SYNTAX: reader.SYNTAX,
    readProperties: client.readProperties,
    tagProperties: client.tagProperties,
    searchFilter: client.searchFilter,
    parsePageQuery: client.parsePageQuery,
    runPageQuery: client.runPageQuery,
    nameOf: client.searchOperations.nameOf,
    otherPages: client.otherPages,
    mayReferOtherPages: client.mayReferOtherPages,
    ownSource: client.ownSource,
    claimedBlock: reader.claimedBlock,
    claimedInline: reader.claimedInline,
    linksAway: client.linksAway,
    rowLinksAway: client.rowLinksAway,
    commentTree: reader.commentTree,
  };
}

/**
 * A folder of the app's own documents (`PlainFolder`). Each file is written
 * beside itself, as `<name>.part`, made `<name>.next` once whole, and only
 * then is the one it replaces removed and it takes that one's place. The phone has no move that
 * replaces a file in one step, so an app closed in between leaves the new
 * copy, whole, as `.next`, which a read takes when the file itself is gone.
 */
function phoneFolder(directory: Directory): PlainFolder {
  const file = (name: string) => new File(directory, name);
  // Writes and removals of one name take turns, across every session, as
  // they share the same `.part` and `.next`.
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T>(name: string, work: () => Promise<T>): Promise<T> => {
    const done = (turns.get(name) ?? Promise.resolve()).then(work);
    const settled = done.catch(() => {});
    turns.set(name, settled);
    void settled.then(() => {
      if (turns.get(name) === settled) turns.delete(name);
    });
    return done;
  };
  return {
    // In turn too: a write's move between the check and the read would
    // take the file away from under it.
    read: (name) =>
      inTurn(name, async () => {
        for (const kept of [file(name), file(`${name}.next`)]) {
          if (kept.exists) return kept.bytes();
        }
        return null;
      }),
    write: (name, bytes) =>
      inTurn(name, async () => {
        directory.create({ intermediates: true, idempotent: true });
        const kept = file(name);
        // Cut short between removing the file and moving its copy in: the
        // copy is the last whole one, and takes its place before anything else.
        if (!kept.exists && file(`${name}.next`).exists) await file(`${name}.next`).move(kept);
        // Written as `.part`, which nothing reads, and only whole made `.next`.
        const part = file(`${name}.part`);
        if (part.exists) part.delete();
        part.create();
        await part.write(bytes);
        const stale = file(`${name}.next`);
        if (stale.exists) stale.delete();
        await part.move(file(`${name}.next`));
        if (file(name).exists) file(name).delete();
        await file(`${name}.next`).move(file(name));
      }),
    remove: (name) =>
      inTurn(name, async () => {
        for (const kept of [file(name), file(`${name}.next`), file(`${name}.part`)]) {
          if (kept.exists) kept.delete();
        }
      }),
    // A copy whose file is gone is listed as the file it stands for.
    list: async () => {
      if (!directory.exists) return [];
      const found = new Map<string, number>();
      const copies = new Map<string, number>();
      for (const entry of directory.list()) {
        if (!(entry instanceof File)) continue;
        if (entry.name.endsWith('.next')) copies.set(entry.name.slice(0, -5), entry.size);
        else if (!entry.name.endsWith('.part')) found.set(entry.name, entry.size);
      }
      for (const [name, size] of copies) if (!found.has(name)) found.set(name, size);
      return [...found].map(([name, size]) => ({ name, size }));
    },
    // As `list` names them.
    names: async () => {
      const found = new Set<string>();
      for (const name of await directoryNames(directory)) {
        if (!name.endsWith('.part')) found.add(name.endsWith('.next') ? name.slice(0, -5) : name);
      }
      return [...found];
    },
  };
}

/**
 * Where an account's files are: for the first, the app's own documents, as
 * before the app kept several (#1866); for any other, a folder of its own in
 * `accounts`. Only this app reads them.
 */
const accountFiles = (slot: Slot) =>
  slot === FIRST ? new Directory(Paths.document) : new Directory(Paths.document, 'accounts', slot);

/**
 * Where an account keeps pages for offline use (`kept.ts`): `kept` among its
 * files. Its items are sealed to this installation and the person's keys, so
 * a copy restored to another phone opens nothing there.
 */
function phoneFolders(files: Directory): PhoneFolders {
  const root = new Directory(files, 'kept');
  // Says a delete was begun, beside the folder rather than in it, until it is done.
  const deleting = new File(files, 'kept-deleting');
  const finish = async () => {
    if (root.exists) root.delete();
    if (deleting.exists) deleting.delete();
  };
  return {
    items: phoneFolder(new Directory(root, 'items')),
    queue: phoneFolder(new Directory(root, 'queue')),
    unlock: phoneFolder(new Directory(root, 'unlock')),
    meta: phoneFolder(new Directory(root, 'meta')),
    clear: async () => {
      if (!files.exists) files.create({ intermediates: true, idempotent: true });
      if (!deleting.exists) deleting.create();
      await finish();
    },
    finishClearing: async () => {
      if (deleting.exists) await finish();
    },
  };
}

/** Each folder's layout and hidden columns, kept on this phone (`FolderChoices`, #1246). */
export function folderChoicesNote(): PlainNote {
  const file = new File(Paths.document, 'folder-views.json');
  return {
    read: () => (file.exists ? file.textSync() : null),
    write: (text) => {
      if (!file.exists) file.create();
      file.writeSync(text);
    },
    clear: () => {
      if (file.exists) file.delete();
    },
  };
}

/** Each person's last place in the Pages tab, kept on this phone (`LastPlaces`, #1501). */
export function lastPlacesNote(): PlainNote {
  const file = new File(Paths.document, 'last-places.json');
  return {
    read: () => (file.exists ? file.textSync() : null),
    write: (text) => {
      if (!file.exists) file.create();
      file.writeSync(text);
    },
    clear: () => {
      if (file.exists) file.delete();
    },
  };
}

/** The library plugins turned off on this phone only, by person (`PluginsOffHere`, #1383). */
export const pluginsOffHere = new PluginsOffHere({
  read: () => {
    const file = new File(Paths.document, 'plugins-off-here.json');
    return file.exists ? file.textSync() : null;
  },
  write: (text) => {
    const file = new File(Paths.document, 'plugins-off-here.json');
    if (!file.exists) file.create();
    file.writeSync(text);
  },
  clear: () => {
    const file = new File(Paths.document, 'plugins-off-here.json');
    if (file.exists) file.delete();
  },
});

/** Which assistants were being added on this phone (`AddingHere`, #1419). */
const addingNote: appAgentOperations.AddingNote = {
  read: () => {
    const file = new File(Paths.document, 'adding-assistants.json');
    return file.exists ? file.textSync() : null;
  },
  write: (text) => {
    const file = new File(Paths.document, 'adding-assistants.json');
    if (!file.exists) file.create();
    file.writeSync(text);
  },
};

// One for the app's whole run, as it also knows which are being added now.
let addingHere: appAgentOperations.AddingHere | null = null;

/**
 * The note that a sign-out of an account was begun (`noteSigningOut`): a
 * file among its own, which the secure store's line never holds up.
 */
function signingOutNote(files: Directory): PlainNote {
  const file = new File(files, 'signing-out');
  return {
    read: () => (file.exists ? file.textSync() : null),
    write: (text) => {
      if (!files.exists) files.create({ intermediates: true, idempotent: true });
      if (!file.exists) file.create();
      file.writeSync(text);
    },
    clear: () => {
      if (file.exists) file.delete();
    },
  };
}

const tellServer = (session: Session): void =>
  void signOutSession(
    session.server,
    session.cookie,
    AbortSignal.timeout(SERVER_WAIT_MS),
    send,
  ).catch(() => {});

/** `make`'s answer, made when first wanted. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

/**
 * The stores of the account in `slot`, one object for as long as the app
 * runs: its turns, and what was counted of its sign-outs, hold across every
 * screen that opens it.
 */
const opened = new Map<Slot, AccountStores>();
function storesOf(slot: Slot): AccountStores {
  const known = opened.get(slot);
  if (known) return known;
  const files = accountFiles(slot);
  const text = Object.fromEntries(
    (Object.keys(ACCOUNT_KEYS) as AccountKey[]).map((name) => [
      name,
      secretText(accountKey(slot, name)),
    ]),
  ) as Record<AccountKey, SecretText>;
  // Of its own even for the first, whose other files lie among the phone's.
  const own = new Directory(Paths.document, 'accounts', slot);
  const about = aboutNote(phoneFolder(own));
  const look = once(() => new Look(accountLook(text.look, shownLook)));
  const showProperties = once(() => new ShowProperties(text.showProperties));
  const pluginTheme = once(() => new PluginThemeChoice(text.pluginTheme));
  const stores: AccountStores = {
    slot,
    text,
    keys: { marker: text.remembered, key: guardedText(vaultKeyOf(slot), () => promptNow()) },
    kept: phoneKept(
      phoneFolders(files),
      (session) => sessionTag(session, sha256),
      () => about.read(),
    ),
    note: signingOutNote(files),
    about,
    turns: storeTurns(text.session, tellServer),
    // Read from the phone the first time each is wanted.
    get look() {
      return look();
    },
    get showProperties() {
      return showProperties();
    },
    get pluginTheme() {
      return pluginTheme();
    },
    declined: new OwedDeclines(text.declined),
    meaningIndex: meaningIndexFile(new Directory(files, 'kept')),
    modelNotNeeded: () => void letModelGo(),
    removeFolder: async () => {
      if (own.exists) own.delete();
    },
  };
  opened.set(slot, stores);
  return stores;
}

/**
 * Delete search by meaning's model, unless an account here has it on, but
 * for the one in `without`, signed out of. One copy serves them all, as it
 * says nothing of any. Where a choice can't be read, it stays.
 */
async function letModelGo(without: Slot | null = null): Promise<void> {
  try {
    if (await meaningWanted((await accountList.slots()).map(storesOf), without)) return;
  } catch {
    return;
  }
  forgetMeaningModel();
}

const accountList = new AccountList({
  list: secretText(KEYS.accounts),
  used: secretText(KEYS.used),
  folders: () => directoryNames(new Directory(Paths.document, 'accounts')),
});

/** The accounts on this phone (#1866). */
export const accounts = new PhoneAccounts({
  list: accountList,
  stores: storesOf,
  newSlot: () => hexOf(sodium.randombytes_buf(8)),
  send: (input, init) => send(input, init),
  sha256: (bytes) => sha256(bytes),
  tellServer,
  forgetKey: forget,
  forgetOutside: async (slot, { byServer, last }) => {
    // What other apps shared and the phone hasn't saved goes too (#1046).
    forgetShares(slot, { all: last });
    // And search by meaning's model, as a browser's sign-out forgets it
    // (ADR 0016, decision 3); its vectors are among what's kept (#1269).
    if (!byServer) await letModelGo(slot);
  },
});

const hexOf = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Opens `url` in the person's own browser. */
export const openInBrowser = (url: string): Promise<void> => Linking.openURL(url).then(() => {});

/** `fetch` that sends none of the phone's cookies. Call after `sodium.ts`'s `ready`. */
export const send: typeof fetch = (input, init) => fetch(input, { ...init, credentials: 'omit' });

/** SHA-256, from libsodium's JavaScript: quick enough for the few short inputs it gets. */
export const sha256 = (bytes: Uint8Array): Uint8Array => js.crypto_hash_sha256(bytes);

export const signInTools: SignInTools = {
  send,
  randomBytes: (length) => sodium.randombytes_buf(length),
  // Once a sign-in, over 43 bytes: libsodium's JavaScript is quick enough.
  sha256,
  // The system's own sign-in browser: a sheet over the app on iOS, a tab of
  // the person's browser on Android. It shares that browser's cookies and
  // passkeys, and ends when a page opens the app's link.
  async browse(url, returnLink) {
    const result = await WebBrowser.openAuthSessionAsync(url, returnLink);
    return result.type === 'success' ? result.url : null;
  },
};

/**
 * Closes the sign-in browser, if the phone lets an app do that: iOS does,
 * Android doesn't. `signIn` stops waiting for it either way.
 */
export const closeBrowser = (): void => {
  try {
    WebBrowser.dismissAuthSession();
  } catch {
    // Android: the tab stays until the person closes it.
  }
};

/** The link the app was opened by, if it was opened by one. */
export const openedBy = (): Promise<string | null> => Linking.getInitialURL();

/** Calls `listener` with each link that reaches the app while it runs. Answers how to stop. */
export function onLink(listener: (link: string) => void): () => void {
  const listening = Linking.addEventListener('url', ({ url }) => listener(url));
  return () => listening.remove();
}

/** Calls `listener` each time the person comes back to the app. Answers how to stop. */
export function onReturn(listener: () => void): () => void {
  const listening = AppState.addEventListener('change', (state) => {
    if (state === 'active') listener();
  });
  return () => listening.remove();
}

/**
 * The phone's language, as BCP 47, such as `de-AT`. On iOS this is the
 * person's first language among those the app says it has
 * (`CFBundleLocalizations` in `app.config.js`), so a language missing from
 * that list shows English however complete its catalog is.
 */
export const phoneLanguage = (): string => Intl.DateTimeFormat().resolvedOptions().locale;
