// The narrow bridge the app's pages get (`DesktopBridge`). Sandboxed, so it
// is bundled on its own as CommonJS and may only use `electron`.
import {
  DESKTOP_CHANNELS,
  SHOWN_LOOK,
  type ClipRequest,
  type DesktopBridge,
  type DesktopResult,
  type ShownLook,
  type WindowState,
} from '@wikistow/contracts/desktop-bridge';
import { contextBridge, ipcRenderer } from 'electron';

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as DesktopResult<T>;
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

const bridge: DesktopBridge = {
  server: () => call(DESKTOP_CHANNELS.server),
  signIn: (origin) => call(DESKTOP_CHANNELS.signIn, origin),
  cancelSignIn: () => call(DESKTOP_CHANNELS.cancelSignIn),
  accounts: () => call(DESKTOP_CHANNELS.accounts),
  openAccount: (slot, anyway) => call(DESKTOP_CHANNELS.openAccount, slot, anyway),
  addAccount: (origin) => call(DESKTOP_CHANNELS.addAccount, origin),
  removeAccount: (slot) => call(DESKTOP_CHANNELS.removeAccount, slot),
  signedOut: () => call(DESKTOP_CHANNELS.signedOut),
  signOutHere: () => call(DESKTOP_CHANNELS.signOutHere),
  secureStorage: () => call(DESKTOP_CHANNELS.secureStorage),
  rememberVault: (accountId, vaultKey) => call(DESKTOP_CHANNELS.rememberVault, accountId, vaultKey),
  rememberedVault: (accountId) => call(DESKTOP_CHANNELS.rememberedVault, accountId),
  forgetVault: () => call(DESKTOP_CHANNELS.forgetVault),
  searchIndex: () => call(DESKTOP_CHANNELS.searchIndex),
  keepSearchIndex: (sealed) => call(DESKTOP_CHANNELS.keepSearchIndex, sealed),
  dropSearchIndex: () => call(DESKTOP_CHANNELS.dropSearchIndex),
  meaningIndex: () => call(DESKTOP_CHANNELS.meaningIndex),
  keepMeaningIndex: (sealed) => call(DESKTOP_CHANNELS.keepMeaningIndex, sealed),
  dropMeaningIndex: () => call(DESKTOP_CHANNELS.dropMeaningIndex),
  trustMarks: () => call(DESKTOP_CHANNELS.trustMarks),
  keepTrustMarks: (sealed) => call(DESKTOP_CHANNELS.keepTrustMarks, sealed),
  keptItems: (folder) => call(DESKTOP_CHANNELS.keptItems, folder),
  keptItem: (folder, name) => call(DESKTOP_CHANNELS.keptItem, folder, name),
  keepItem: (folder, name, sealed) => call(DESKTOP_CHANNELS.keepItem, folder, name, sealed),
  dropKeptItems: (folder, names) => call(DESKTOP_CHANNELS.dropKeptItems, folder, names),
  keptAccount: () => call(DESKTOP_CHANNELS.keptAccount),
  keepKeptAccount: (account) => call(DESKTOP_CHANNELS.keepKeptAccount, account),
  plugins: () => call(DESKTOP_CHANNELS.plugins),
  pickPlugin: (kind) => call(DESKTOP_CHANNELS.pickPlugin, kind),
  approvePlugin: (token) => call(DESKTOP_CHANNELS.approvePlugin, token),
  setPluginEnabled: (id, enabled) => call(DESKTOP_CHANNELS.setPluginEnabled, id, enabled),
  setPluginOwnParts: (id, regions) => call(DESKTOP_CHANNELS.setPluginOwnParts, id, regions),
  reloadPlugin: (id) => call(DESKTOP_CHANNELS.reloadPlugin, id),
  removePlugin: (id) => call(DESKTOP_CHANNELS.removePlugin, id),
  pluginAccess: (accountId) => call(DESKTOP_CHANNELS.pluginAccess, accountId),
  setPluginAccess: (accountId, pluginId, scopes) =>
    call(DESKTOP_CHANNELS.setPluginAccess, accountId, pluginId, scopes),
  pluginSettings: (accountId) => call(DESKTOP_CHANNELS.pluginSettings, accountId),
  setPluginSettings: (accountId, pluginId, settings) =>
    call(DESKTOP_CHANNELS.setPluginSettings, accountId, pluginId, settings),
  pluginsOffHere: (accountId) => call(DESKTOP_CHANNELS.pluginsOffHere, accountId),
  setPluginsOffHere: (accountId, pluginIds) =>
    call(DESKTOP_CHANNELS.setPluginsOffHere, accountId, pluginIds),
  libraryPlugins: (approved) => call(DESKTOP_CHANNELS.libraryPlugins, approved),
  pluginUpload: (id) => call(DESKTOP_CHANNELS.pluginUpload, id),
  setSafeMode: (on) => call(DESKTOP_CHANNELS.setSafeMode, on),
  workshopPreview: (files) => call(DESKTOP_CHANNELS.workshopPreview, files),
  workshopExport: (files, hash) => call(DESKTOP_CHANNELS.workshopExport, files, hash),
  update: () => call(DESKTOP_CHANNELS.update),
  windowAction: (action) => call(DESKTOP_CHANNELS.windowAction, action),
  setLanguage: (language) => call(DESKTOP_CHANNELS.setLanguage, language),
  windowState: () => call(DESKTOP_CHANNELS.windowState),
  onWindowState: (listener) => {
    const heard = (_event: unknown, state: WindowState) => listener(state);
    ipcRenderer.on(DESKTOP_CHANNELS.onWindowState, heard);
    return () => void ipcRenderer.off(DESKTOP_CHANNELS.onWindowState, heard);
  },
  onFind: (listener) => {
    const heard = () => listener();
    ipcRenderer.on(DESKTOP_CHANNELS.onFind, heard);
    return () => void ipcRenderer.off(DESKTOP_CHANNELS.onFind, heard);
  },
  clipping: () => call(DESKTOP_CHANNELS.clipping),
  setClipping: (on) => call(DESKTOP_CHANNELS.setClipping, on),
  setClipState: (state) => call(DESKTOP_CHANNELS.setClipState, state),
  onClipRequest: (listener) => {
    const heard = (_event: unknown, request: ClipRequest) => listener(request);
    ipcRenderer.on(DESKTOP_CHANNELS.onClipRequest, heard);
    return () => void ipcRenderer.off(DESKTOP_CHANNELS.onClipRequest, heard);
  },
  waitingClips: () => call(DESKTOP_CHANNELS.waitingClips),
  clipMade: (clipId, page) => call(DESKTOP_CHANNELS.clipMade, clipId, page),
  clipDone: (clipId, outcome) => call(DESKTOP_CHANNELS.clipDone, clipId, outcome),
  clipFolders: (requestId, folders) => call(DESKTOP_CHANNELS.clipFolders, requestId, folders),
  clipImage: (clipId, url) => call(DESKTOP_CHANNELS.clipImage, clipId, url),
};

contextBridge.exposeInMainWorld('wikistowDesktop', bridge);

// Asked first on every page, before anything here or in the page touches its
// storage, and waited for. A page of a scheme of ours asks the browser for its
// `localStorage` itself, and one that asks before the browser has heard of the
// page gets none: it reads as empty, and what it sets is lost, for as long as
// its process lives, reloads included (#1915). Chromium sends storage along
// with http(s) pages only. This goes the way that news goes, behind it, so
// once main answers the browser has heard.
try {
  const look = ipcRenderer.sendSync(SHOWN_LOOK.channel) as ShownLook | null;
  // Before the page's first script reads them: pages of an account new here, or
  // the sign-in page's, start as the last ones looked (`ShownLook`).
  if (location.host === SHOWN_LOOK.signIn || localStorage.getItem(SHOWN_LOOK.theme) === null) {
    for (const key of ['theme', 'language'] as const) {
      const value = look?.[key];
      if (value) localStorage.setItem(SHOWN_LOOK[key], value);
    }
  }
} catch {
  // They start in the computer's palette and language.
}
