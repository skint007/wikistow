// The toolbar button's popup (ADR 0017, decisions 6 and 7; ui-design.md,
// Web clipper): the mode, the title, a note for a link or a screenshot, tags and the
// folder, then Save to WikiStow. It asks the background for everything,
// which talks to the app; folder names it hears stay in this page, and the
// last folder only in `storage.session`. What the person typed survives
// the popup closing only in `storage.session`, which goes with the browser.
import { api } from '../api.ts';
import {
  POPUP_PORT,
  type Call,
  type CallName,
  type Calls,
  type ClipView,
  type Draft,
  type FormMode,
  type FromBackground,
  type LocalState,
  type Probe,
  type SessionState,
  type View,
} from '../messages.ts';
import { MAX_NOTE, MAX_QUERY, MAX_TITLE, parseTags, type Folder } from '../protocol.ts';
import { counted, language, translatePage, words } from '../words.ts';

// The page's own text in the browser's language, before anything else draws.
document.documentElement.lang = language();
translatePage();

const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const notice = element('notice');
const noticeText = element('notice-text');
const noticeAction = element<HTMLButtonElement>('notice-action');
const install = element('install');
const result = element('result');
const resultText = element('result-text');
const resultDetail = element('result-detail');
const openDraft = element<HTMLButtonElement>('open-draft');
const form = element<HTMLFormElement>('form');
const titleInput = element<HTMLInputElement>('title');
const noteField = element('note-field');
const noteInput = element<HTMLTextAreaElement>('note');
const tagsInput = element<HTMLInputElement>('tags');
const search = element<HTMLInputElement>('folder-search');
const list = element('folders');
const folderNote = element('folder-note');
const accountNote = element('account');
const save = element<HTMLButtonElement>('save');
const modes = [...form.querySelectorAll<HTMLInputElement>('input[name=mode]')];
const hosts = [...document.querySelectorAll<HTMLInputElement>('input[name=host]')];
// The app's limits, so what's typed is never more than it takes.
titleInput.maxLength = MAX_TITLE;
noteInput.maxLength = MAX_NOTE;
search.maxLength = MAX_QUERY;

let nextId = 1;
/** Calls waiting for their answer, each with what it sent. */
const pending = new Map<number, { resolve: (result: unknown) => void; sent: Call }>();
let port: chrome.runtime.Port | null = null;

/**
 * The port to the background, opened again if it closed: Chrome stops an
 * idle service worker even while a popup's port is open, which closes it.
 * Calls still unanswered go again on the new one, save a `save`, which
 * the background answers as it starts and mustn't send twice.
 */
function background(): chrome.runtime.Port {
  if (port) return port;
  const opened = api.runtime.connect({ name: POPUP_PORT });
  port = opened;
  opened.onMessage.addListener(heard);
  opened.onDisconnect.addListener(() => {
    if (port === opened) port = null;
    for (const [id, { resolve, sent }] of pending) {
      if (sent.call !== 'save') {
        background().postMessage(sent);
        continue;
      }
      pending.delete(id);
      resolve(null);
    }
  });
  return opened;
}

/** Ask the background, and take its answer. */
function call<K extends CallName>(name: K, args: Calls[K]['args']): Promise<Calls[K]['result']> {
  const id = nextId++;
  const sent = { id, call: name, ...args } as Call;
  return new Promise((resolve) => {
    pending.set(id, { resolve: resolve as (result: unknown) => void, sent });
    background().postMessage(sent);
  });
}

let tabId: number | undefined;
let probed: Probe = { url: '', title: '', selection: null, frameId: 0 };
let view: View | null = null;
let clip: ClipView | null = null;
/** The folder the clip goes to, and those offered for the search typed. */
let chosen: Folder | null = null;
let offered: Folder[] = [];
let searchError: string | null = null;
let openFailed: string | null = null;

const inFlight = () => clip?.phase === 'sending' || clip?.phase === 'waiting';
const mode = (): FormMode =>
  (modes.find((input) => input.checked)?.value as FormMode | undefined) ?? 'link';
/** The modes with a note: a link's, or a screenshot's caption. */
const noted = (chosen: FormMode) => chosen === 'link' || chosen === 'visible' || chosen === 'area';
/** What the person changed before the tab's probe came back, which it then leaves as they are. */
const touched = new Set<HTMLElement | 'mode'>();
/** Whether this popup sent a clip, which it closes for, to let the person choose an area. */
let saving = false;
const samePlace = (a: Folder, b: Folder) => a.spaceId === b.spaceId && a.folderId === b.folderId;

function showNotice(text: string, action: string | null = null) {
  notice.hidden = false;
  noticeText.textContent = text;
  noticeAction.hidden = action === null;
  noticeAction.textContent = action ?? '';
}

/** What the popup says about the app, and what it offers, as the app is. */
function render() {
  install.hidden = true;
  notice.hidden = true;
  if (!view) return showNotice(words('lookingForApp'));
  if (view.app === 'missing') {
    form.hidden = true;
    showNotice(words('appMissing'));
    install.hidden = false;
    return;
  }
  if (view.app === 'version') {
    form.hidden = true;
    return showNotice(words(view.update === 'app' ? 'appTooOld' : 'extensionTooOld'));
  }
  form.hidden = tabId === undefined;
  if (view.app === 'closed') showNotice(openFailed ?? words('appClosed'), words('openApp'));
  else if (view.app === 'starting') showNotice(words('appStarting'));
  else if (view.app === 'signed-out') showNotice(words('signedOut'), words('switchToApp'));
  else if (view.app === 'locked') {
    showNotice(words(chosen ? 'lockedChosen' : 'lockedNoFolder'), words('switchToApp'));
  } else if (view.offline) showNotice(words('offline'));
  renderFolders();
  renderForm();
}

function renderForm() {
  const selection = probed.selection?.trim() ?? '';
  for (const input of modes) {
    // A link, or the browser's own screenshot, needs no script in the page.
    input.disabled =
      (input.value === 'selection' && !selection) ||
      (input.value !== 'link' && input.value !== 'visible' && probed.selection === null);
  }
  if (modes.find((input) => input.checked)?.disabled) {
    modes.find((input) => input.value === 'link')!.checked = true;
  }
  noteField.hidden = !noted(mode());
  const app = view && 'host' in view ? view.app : null;
  save.disabled =
    !chosen || inFlight() || app === null || app === 'signed-out' || tabId === undefined;
}

/** A server's address as short as it can be said. */
function hostOf(server: string): string {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
}

function renderFolders() {
  const ready = view?.app === 'ready';
  search.disabled = !ready;
  const shown = ready ? [...offered] : [];
  if (chosen && !shown.some((one) => samePlace(one, chosen!))) shown.unshift(chosen);
  list.replaceChildren(
    ...shown.map((folder) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'folder';
      input.checked = chosen !== null && samePlace(folder, chosen);
      input.addEventListener('change', () => {
        chosen = folder;
        render();
      });
      const path = document.createElement('span');
      // Text only: a folder's name is the person's, never markup.
      path.textContent = folder.path || words('spaceTop');
      label.append(input, path);
      return label;
    }),
  );
  // Whose it goes to, once the app has several accounts (#1883).
  const account = view && 'host' in view ? view.account : null;
  accountNote.hidden = account === null;
  accountNote.textContent = account ? words('savesTo', account.name, hostOf(account.server)) : '';
  let note: string | null = null;
  if (!ready && !chosen) {
    note =
      view?.app === 'signed-out'
        ? words('folderSignedOut')
        : view?.app === 'locked'
          ? null
          : words('folderClosed');
  } else if (ready && searchError) note = searchError;
  else if (ready && shown.length === 0) {
    note = words(search.value.trim() ? 'noFolderMatches' : 'typeToFind');
  }
  folderNote.hidden = note === null;
  folderNote.textContent = note ?? '';
}

function renderClip() {
  result.hidden = clip === null;
  openDraft.hidden = true;
  resultDetail.hidden = true;
  result.dataset['tone'] = clip?.phase ?? '';
  if (!clip) return;
  switch (clip.phase) {
    case 'choosing':
      resultText.textContent = words('choosing');
      // Out of the way, for the person to drag on the page.
      if (saving) window.close();
      break;
    case 'sending':
      resultText.textContent = words('sending');
      break;
    case 'waiting':
      resultText.textContent = words(clip.waits === 'starting' ? 'waitingStart' : 'waitingUnlock');
      break;
    case 'still-waiting':
      resultText.textContent = words(
        clip.waits === 'starting'
          ? 'stillWaitingStart'
          : clip.waits === 'unlock'
            ? 'stillWaitingUnlock'
            : 'stillWaitingSave',
      );
      break;
    case 'saved': {
      const { saved } = clip;
      resultText.textContent = saved.path ? words('savedTo', saved.path) : words('savedToApp');
      openDraft.hidden = false;
      const details: string[] = [];
      if (!saved.faithful) details.push(words('notFaithful'));
      if (saved.images.skipped > 0) details.push(counted('imagesSkipped', saved.images.skipped));
      resultDetail.hidden = details.length === 0;
      resultDetail.textContent = details.join(' ');
      break;
    }
    case 'failed':
      resultText.textContent = clip.message;
      break;
  }
}

/** Keep what the person typed for this page, for this browser session. */
function keepDraft() {
  if (!probed.url) return;
  const draft: Draft = {
    url: probed.url,
    mode: mode(),
    title: titleInput.value,
    note: noteInput.value,
    tags: tagsInput.value,
  };
  void api.storage.session.set({ draft });
}

let searched = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
async function findFolders(query: string) {
  const asked = ++searched;
  const found = await call('folders', { query });
  if (asked !== searched) return;
  if ('error' in found) {
    offered = [];
    searchError = words(
      found.error === 'locked'
        ? 'lockedNoFolder'
        : found.error === 'busy'
          ? 'searchBusy'
          : 'searchFailed',
    );
  } else {
    searchError = null;
    offered = query.trim() ? found.matches : found.recent;
    chosen ??= found.recent[0] ?? null;
  }
  render();
}

let polling: ReturnType<typeof setTimeout> | undefined;
/** Show how the app is; while it's on its way to ready, look again every few seconds. */
function showView(next: View) {
  const wasReady = view?.app === 'ready';
  view = next;
  if (next.app === 'ready' && !wasReady) void findFolders(search.value);
  clearTimeout(polling);
  if (next.app === 'locked' || next.app === 'signed-out' || next.app === 'starting') {
    polling = setTimeout(() => void call('status', {}).then(showView), 2_000);
  }
  render();
}

function heard(message: FromBackground) {
  if ('id' in message) {
    pending.get(message.id)?.resolve(message.result);
    pending.delete(message.id);
  } else if (message.push === 'view') {
    showView(message.view);
  } else {
    clip = message.clip;
    renderClip();
    renderForm();
  }
}

noticeAction.addEventListener('click', async () => {
  noticeAction.disabled = true;
  openFailed = null;
  const opened = await call('open', {});
  noticeAction.disabled = false;
  openFailed = opened.failed;
  showView(opened.view);
});

openDraft.addEventListener('click', async () => {
  if (clip?.phase !== 'saved') return;
  const { shown } = await call('show', { spaceId: clip.saved.spaceId, pageId: clip.saved.pageId });
  if (shown) return window.close();
  resultDetail.hidden = false;
  resultDetail.textContent = words('cantOpenPage');
});

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void findFolders(search.value), 200);
});

for (const input of [titleInput, noteInput, tagsInput]) {
  input.addEventListener('input', () => {
    touched.add(input);
    keepDraft();
  });
}
for (const input of modes) {
  input.addEventListener('change', () => {
    touched.add('mode');
    keepDraft();
    renderForm();
  });
}

for (const input of hosts) {
  input.addEventListener('change', async () => {
    const host = input.value as NonNullable<LocalState['host']>;
    await api.storage.local.set({ host } satisfies LocalState);
    view = null;
    render();
    showView(await call('status', {}));
  });
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!chosen || tabId === undefined || save.disabled) return;
  saving = true;
  void call('save', {
    tabId,
    frameId: probed.frameId,
    form: {
      mode: mode(),
      title: titleInput.value,
      note: noted(mode()) ? noteInput.value : '',
      tags: parseTags(tagsInput.value),
      folder: chosen,
    },
  });
});

async function start() {
  // A tab named in the address, as the tests open this page in a tab of
  // its own; otherwise the tab the toolbar button was clicked in.
  const named = Number(new URLSearchParams(location.search).get('tab'));
  if (Number.isInteger(named) && named > 0) tabId = named;
  else tabId = (await api.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  const [kept, local] = await Promise.all([
    api.storage.session.get(['draft', 'lastFolder']) as Promise<SessionState>,
    api.storage.local.get('host') as Promise<LocalState>,
  ]);
  for (const input of hosts) input.checked = input.value === (local.host ?? 'auto');
  chosen = kept.lastFolder ?? null;
  // Link until the tab's probe comes back, which a page still loading may
  // hold up: the app's state comes meanwhile, and a link can be sent.
  for (const input of modes) input.checked = input.value === 'link';
  render();
  void call('status', {}).then(showView);
  if (tabId !== undefined) probeCame(await call('probe', { tabId }), kept.draft);
}

/** Fill in the form for the tab, and what was typed for it, save what the person changed meanwhile. */
function probeCame(next: Probe, kept: Draft | undefined) {
  probed = next;
  // A clip already sent from the form leaves it as it was sent.
  if (saving) return render();
  const draft = kept?.url === next.url ? kept : null;
  const fill = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    if (!touched.has(input)) input.value = value;
  };
  fill(titleInput, draft?.title ?? next.title);
  fill(noteInput, draft?.note ?? '');
  fill(tagsInput, draft?.tags ?? '');
  if (!touched.has('mode')) {
    const first: FormMode =
      draft?.mode ??
      (next.selection?.trim() ? 'selection' : next.selection === null ? 'link' : 'article');
    for (const input of modes) input.checked = input.value === first;
  }
  // What the person typed before it came, kept now that the page is known.
  if (touched.size > 0) keepDraft();
  render();
}

void start();
