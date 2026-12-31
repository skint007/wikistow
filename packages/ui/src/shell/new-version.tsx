import type { ClientContext } from '@wikistow/client';
import { useCallback, useId, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { chatStore, useChatStore } from '../ai/chat';
import { commentsSent } from '../comments/store';
import { useT } from '../i18n';
import { nothingUnderway, underwayFailed, UndoNotice, useNoticeShown } from '../page/undo-notice';
import { opened } from '../vault/other-tabs';
import { vaultStore } from '../vault/store';

/**
 * The web app's newer build (#1753). After a deploy, an open tab keeps the
 * build it loaded while the service worker takes the new one, so the app
 * says so and offers to reload. Never in the desktop app, which registers
 * no worker and has a notice of its own (`desktopUpdateQuery`).
 */
type State = {
  /** The worker keeps a build other than this tab's. */
  ready: boolean;
  /** The notice was put off: the account menu still has it. */
  putOff: boolean;
  /** Reload is saving, or something couldn't be saved. */
  step: 'idle' | 'saving' | 'unsaved';
};
let state: State = { ready: false, putOff: false, step: 'idle' };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

// What wasn't saved went with the vault: the refusal no longer says anything true.
vaultStore.subscribe(() => {
  if (vaultStore.get().status === 'locked' && state.step === 'unsaved') set({ step: 'idle' });
});

export const newVersionStore = {
  get: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  set,
};

export const useNewVersion = () =>
  useSyncExternalStore(newVersionStore.subscribe, newVersionStore.get);

/** How often an open tab asks for a newer worker: moving between pages in the app isn't a navigation, so the browser may not. */
const CHECK_MS = 10 * 60_000;
/** Looked at again, a tab asks at most this often: sooner, it asks once this is up. */
const CHECK_AGAIN_MS = 60_000;

let askSoon = () => {};
/** The person looks for a newer build, as in the account menu: ask, unless one was asked for just now. */
export const lookForNewVersion = () => askSoon();

/**
 * Watch `registration` for a build newer than this tab's, whose own script
 * is `script`, named by a hash. Whether the worker keeps that script tells
 * them apart: a changed worker alone doesn't, as the first install changes
 * it too, and a visit after a deploy loads the new build from the server
 * while the old worker still answers. Returns what stops it.
 */
export function watchForNewVersion(
  registration: ServiceWorkerRegistration,
  script: string,
): () => void {
  let asked = Date.now();
  let later: ReturnType<typeof setTimeout> | undefined;
  const look = async () => {
    const { active } = registration;
    // One on its way takes over at once, and is looked at then.
    if (registration.installing || registration.waiting || !active) return;
    // It controls this page before it drops the last build's files.
    if (active.state !== 'activated') {
      active.addEventListener('statechange', changed, { once: true });
      return;
    }
    set({ ready: !(await caches.match(script, { ignoreVary: true })) });
  };
  // Offline, or the browser keeps no caches: asked again later.
  const changed = () => void look().catch(() => {});
  const ask = () => {
    clearTimeout(later);
    later = undefined;
    asked = Date.now();
    void registration
      .update()
      .then(look)
      .catch(() => {});
  };
  // Put off, not dropped: the next would be `CHECK_MS` away.
  const soon = () => {
    if (later !== undefined) return;
    const wait = asked + CHECK_AGAIN_MS - Date.now();
    if (wait <= 0) ask();
    else later = setTimeout(ask, wait);
  };
  const shown = () => {
    if (document.visibilityState === 'visible') soon();
  };
  const { serviceWorker } = navigator;
  serviceWorker.addEventListener('controllerchange', changed);
  document.addEventListener('visibilitychange', shown);
  // A tab in view while the server is updated in another window is never hidden (#1802).
  window.addEventListener('focus', soon);
  askSoon = soon;
  const timer = setInterval(ask, CHECK_MS);
  // One may have taken over before this began to listen.
  ask();
  return () => {
    serviceWorker.removeEventListener('controllerchange', changed);
    document.removeEventListener('visibilitychange', shown);
    window.removeEventListener('focus', soon);
    if (askSoon === soon) askSoon = () => {};
    clearTimeout(later);
    clearInterval(timer);
  };
}

/** How long Reload waits for each save before it says it couldn't. */
const SAVE_AT_MOST_MS = 10_000;

/** What `work` answers, or false if it takes longer than `SAVE_AT_MOST_MS`. */
async function inTime(work: Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), SAVE_AT_MOST_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Once the page chat isn't sending a message, nor making changes the person
 * approved: false if a message it was sending didn't go, which the box then
 * has again.
 */
function chatQuiet(): Promise<boolean> {
  const { chat } = chatStore.get();
  if (!chat || 'workshop' in chat) return Promise.resolve(true);
  const { sending, turns } = chat.state();
  return new Promise((resolve) => {
    let stop = () => {};
    const look = () => {
      const now = chat.state();
      if (now.sending || now.applying) return;
      stop();
      resolve(!sending || now.turns.length > turns.length);
    };
    stop = chat.subscribe(look);
    look();
  });
}

/**
 * Once what ends by itself has: a vault being set up, comments and messages
 * being sent, approved changes, and a page or folder dropped somewhere, or
 * its Undo. False if a message didn't go.
 */
const quiet = (): Promise<boolean> =>
  Promise.all([chatQuiet(), opened(), commentsSent(), nothingUnderway()]).then(([sent]) => sent);

/** `quiet`, for as long as leaving these pages waits for it: false where something didn't finish. */
export const leftToFinish = (): Promise<boolean> => inTime(quiet()).catch(() => false);

/**
 * Whether leaving these pages now would lose something a lock's questions
 * don't ask about: an unsent comment, or a conversation with an assistant.
 * A plugin workshop's is kept with its draft first. Not what an editor
 * holds, which it saves, or asks about itself.
 */
export async function lostByLeaving(): Promise<boolean> {
  const { chat } = chatStore.get();
  if (chat && 'workshop' in chat) await inTime(chat.keepNow()).catch(() => false);
  return vaultStore.dropsSilently() || chatLost() !== null;
}

/** Whether `quiet` has nothing to wait for now. */
const quietNow = (): Promise<boolean> =>
  Promise.race([
    quiet().then(() => true),
    new Promise<false>((resolve) => setTimeout(resolve, 0, false)),
  ]);

/** Save what a lock would: whether nothing would be lost by a reload now that wasn't said. */
async function saveAll(): Promise<boolean> {
  const said = chatLost();
  const failed = underwayFailed();
  do {
    if (!(await inTime(quiet()))) return false;
    if (!(await vaultStore.saveAll(SAVE_AT_MOST_MS))) return false;
    // A workshop keeps its conversation with its draft, a moment after each change.
    const { chat } = chatStore.get();
    if (chat && 'workshop' in chat && !(await inTime(chat.keepNow()))) return false;
    // Begun while it saved, as a page dropped in another space: waited for too.
  } while (!(await quietNow()));
  // A move that failed meanwhile has a notice of its own beside this one, to be read first.
  if (underwayFailed() !== failed) return false;
  // Typed meanwhile, or a conversation begun, which the notice now says would end.
  return !vaultStore.unsaved() && (chatLost() !== 'endsChat' || said === 'endsChat');
}

/**
 * Save what a lock would, let what is being sent or set up finish, and load
 * the new build. If anything would be lost, the notice says so instead, and
 * nothing reloads unless the person then chooses **Reload anyway**: what
 * holds it up may be out of reach, such as a reply they cancelled.
 */
export async function reloadForNewVersion(reload = () => location.reload()): Promise<void> {
  if (state.step === 'saving') return;
  // It shows even if it was put off: this answers what the person just pressed.
  set({ step: 'saving', putOff: false });
  const open = vaultStore.epoch();
  const saved = await saveAll().catch(() => false);
  // Locked meanwhile, what wasn't saved went with the vault: there is nothing left to finish.
  if (!saved) return set({ step: vaultStore.epoch() === open ? 'unsaved' : 'idle' });
  set({ step: 'idle' });
  reload();
}

/**
 * What a reload does to the conversation with an assistant, if anything. One
 * with an app-run agent is only in this tab, so it ends. A plugin workshop's
 * is kept with its draft, where the server can, but a reply under way stops.
 */
function chatLost(): 'endsChat' | 'stopsReply' | null {
  const { chat } = chatStore.get();
  if (!chat) return null;
  if (!('workshop' in chat)) return chat.state().turns.length > 0 ? 'endsChat' : null;
  if (chat.turns().length === 0) return null;
  const { status, problem } = chat.keeping();
  if (status !== 'kept' || problem !== null) return 'endsChat';
  return chat.session.state().status === 'running' ? 'stopsReply' : null;
}

function useChatLost() {
  const { chat } = useChatStore();
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!chat) return () => {};
      const stop = chat.subscribe(listener);
      const stopSession = 'workshop' in chat ? chat.session.subscribe(listener) : () => {};
      return () => {
        stop();
        stopSession();
      };
    },
    [chat],
  );
  return useSyncExternalStore(subscribe, chatLost);
}

/** What the notice and the account menu say, as the desktop's update does. */
export function NewVersionText() {
  const { t } = useT('shell');
  const lost = useChatLost();
  return (
    <>
      <span className="flex items-center gap-1.5 text-sm font-bold text-foreground">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-update-dot" />
        {t('newVersion.ready')}
      </span>
      <span className="block">{t('newVersion.how')}</span>
      {lost && <span className="block">{t(`newVersion.${lost}`)}</span>}
    </>
  );
}

/**
 * The bottom left corner, one notice above the next, so none covers another:
 * that a newer build is ready, what the last move or delete came to
 * (`UndoNotice`), and `children`, such as why Sign out failed. Menus open
 * over it. It sits below the notices of other corners, which meet it on a
 * phone, but while Reload saves or says why it didn't, or one of the others
 * shows: that answers what was just pressed.
 */
export function CornerNotices({
  ctx,
  children,
}: {
  ctx: ClientContext | null;
  children?: ReactNode;
}) {
  const { step } = useNewVersion();
  const undo = useNoticeShown();
  return (
    <div
      className={cn(
        'pointer-events-none fixed bottom-4 left-4 grid max-w-[calc(100vw-2rem)] gap-2 *:pointer-events-auto min-[900px]:left-20',
        step !== 'idle' || undo || children ? 'z-50' : 'z-30',
      )}
    >
      <NewVersionNotice />
      {ctx && <UndoNotice ctx={ctx} />}
      {children}
    </div>
  );
}

/** The quiet notice that a newer build is ready, until the person reloads or puts it off. */
export function NewVersionNotice() {
  const { t } = useT('shell');
  const { ready, putOff, step } = useNewVersion();
  const about = useId();
  const saving = step === 'saving';
  return (
    // Always there, so what appears in it is announced.
    <div aria-live="polite" className="w-fit">
      {ready && !putOff && (
        <section
          aria-label={t('newVersion.ready')}
          className="grid w-[min(24rem,calc(100vw-2rem))] gap-3 rounded-card bg-card p-4 text-sm shadow-card"
        >
          <div id={about} className="grid gap-1 text-xs text-muted-foreground">
            <NewVersionText />
          </div>
          {step === 'unsaved' && (
            <p role="alert" className="text-destructive">
              {t('newVersion.unsaved')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              aria-describedby={about}
              disabled={saving}
              onClick={() => void reloadForNewVersion()}
            >
              {saving ? t('newVersion.saving') : t('newVersion.reload')}
            </Button>
            {step === 'unsaved' && (
              <Button size="sm" variant="outline" onClick={() => location.reload()}>
                {t('newVersion.reloadAnyway')}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => set({ putOff: true, step: 'idle' })}
            >
              {t('newVersion.notNow')}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
