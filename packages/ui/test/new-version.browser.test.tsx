// A tab left open over a deploy says a new version is ready, and Reload
// saves first (#1753). That a real worker's change is noticed, and what was
// typed is kept, is apps/web/e2e/new-version.spec.ts.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { page, userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { chatStore, type AgentChat } from '../src/ai/chat.ts';
import { ChatComposer } from '../src/ai/chat-composer.tsx';
import { commentsStore } from '../src/comments/store.ts';
import { showNotice, whileUnderway } from '../src/page/undo-notice.tsx';
import {
  CornerNotices,
  NewVersionNotice,
  newVersionStore,
  reloadForNewVersion,
  lookForNewVersion,
  watchForNewVersion,
} from '../src/shell/new-version.tsx';
import { whileOpening } from '../src/vault/other-tabs.ts';
import { vaultStore } from '../src/vault/store.ts';
import type { WorkshopChat } from '../src/workshop/workshop-chat.ts';

// A stand-in session holds nothing to close.
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  closeSession: () => {},
}));

// The corner's stack is laid out by the app's own styles.
import '../src/styles/app.css';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => unknown)[] = [];
beforeEach(() => {
  newVersionStore.set({ ready: true, putOff: false, step: 'idle' });
  vaultStore.unlock(
    {} as ClientContext,
    {
      accountId: 'sam',
      vaultKey: new Uint8Array(32),
      identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
      retired: [],
    } as unknown as UnlockedVault,
  );
});
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await act(async () => vaultStore.lock());
  vi.restoreAllMocks();
});

async function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<NewVersionNotice />));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

const guard = (...args: Parameters<typeof vaultStore.guardLock>) => {
  cleanups.push(vaultStore.guardLock(...args));
};

/** A stand-in page chat, with what the notice and Reload read of one. */
function pageChat(given: { turns: unknown[]; applying?: boolean; sending?: boolean }) {
  let state = { applying: false, sending: false, ...given };
  const listeners = new Set<() => void>();
  const chat = {
    state: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => {},
  } as unknown as AgentChat;
  chatStore.start(chat);
  cleanups.push(() => act(async () => chatStore.end()));
  return (next: Partial<typeof state>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
}

it('waits for a save under way, then reloads with the vault still open', async () => {
  const saved = Promise.withResolvers<void>();
  guard(async () => {
    await saved.promise;
    return true;
  });
  const reload = vi.fn();
  const done = reloadForNewVersion(reload);
  await Promise.resolve();
  expect(newVersionStore.get().step).toBe('saving');
  expect(reload).not.toHaveBeenCalled();
  saved.resolve();
  await done;
  expect(reload).toHaveBeenCalledOnce();
  expect(vaultStore.get().status).toBe('unlocked');
});

it('says so and reloads nothing when a change can’t be saved, asking nobody', async () => {
  const ask = vi.spyOn(window, 'confirm');
  guard(async (asks) => asks('Lose it?'));
  const container = await mount();
  await userEvent.click([...container.querySelectorAll('button')][0]!);
  await expect
    .poll(() => container.querySelector('[role="alert"]')?.textContent)
    .toContain('WikiStow didn’t reload');
  expect(ask).not.toHaveBeenCalled();
  expect(vaultStore.get().status).toBe('unlocked');
});

it('says so after a put off notice too, as Reload in the account menu asked', async () => {
  const container = await mount();
  await userEvent.click([...container.querySelectorAll('button')][1]!);
  expect(container.textContent).toBe('');
  // Its live region stays, so the next thing in it is announced.
  expect(container.querySelector('[aria-live]')).not.toBeNull();
  expect(newVersionStore.get().ready).toBe(true);
  guard(async () => false);
  const reload = vi.fn();
  await act(() => reloadForNewVersion(reload));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

it('gives up on a save that never ends', async () => {
  vi.useFakeTimers();
  guard(() => new Promise(() => {}));
  const reload = vi.fn();
  const done = reloadForNewVersion(reload);
  await vi.advanceTimersByTimeAsync(10_000);
  await done;
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).not.toHaveBeenCalled();
});

// A lock lets it go and asks nobody; a reload the app offered doesn't.
it('keeps a comment not sent, and waits for one being sent', async () => {
  const reload = vi.fn();
  commentsStore.setUnsent('page draft new', 'Is this right?');
  await reloadForNewVersion(reload);
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).not.toHaveBeenCalled();

  const landed = Promise.withResolvers<void>();
  void commentsStore.send(
    'page draft new',
    () => landed.promise,
    () => 'failed',
  );
  const done = reloadForNewVersion(reload);
  await Promise.resolve();
  expect(newVersionStore.get().step).toBe('saving');
  landed.resolve();
  await done;
  expect(reload).toHaveBeenCalledOnce();
});

it('waits for a vault being set up, and keeps keys whose recovery key is on screen', async () => {
  const reload = vi.fn();
  const made = Promise.withResolvers<void>();
  void whileOpening(() => made.promise);
  const done = reloadForNewVersion(reload);
  await new Promise((resolve) => setTimeout(resolve));
  expect(reload).not.toHaveBeenCalled();
  made.resolve();
  await done;
  expect(reload).toHaveBeenCalledOnce();

  vaultStore.stage({
    vaultKey: new Uint8Array(32),
    identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
    retired: [],
  } as unknown as UnlockedVault);
  cleanups.push(() => vaultStore.dropStaged());
  await reloadForNewVersion(reload);
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).toHaveBeenCalledOnce();
});

it('waits for changes the assistant is making, and says the conversation ends', async () => {
  const set = pageChat({ turns: [] });
  const container = await mount();
  expect(container.textContent).not.toContain('conversation');
  await act(async () => set({ turns: [{}], applying: true }));
  expect(container.textContent).toContain('Reloading ends your conversation with the assistant');
  const reload = vi.fn();
  let done!: Promise<void>;
  await act(async () => {
    done = reloadForNewVersion(reload);
  });
  expect(reload).not.toHaveBeenCalled();
  await act(async () => {
    set({ applying: false });
    await done;
  });
  expect(reload).toHaveBeenCalledOnce();
});

it('has a workshop keep its conversation first, and stays if it can’t', async () => {
  const keepNow = vi.fn(async () => false);
  chatStore.start({
    workshop: {},
    keepNow,
    keeping: () => ({ status: 'kept', problem: null }),
    turns: () => [{}],
    session: { state: () => ({ status: 'running' }), subscribe: () => () => {} },
    subscribe: () => () => {},
    close: () => {},
  } as unknown as WorkshopChat);
  cleanups.push(() => act(async () => chatStore.end()));
  const container = await mount();
  expect(container.textContent).toContain('Reloading stops its reply');
  expect(container.textContent).not.toContain('ends your conversation');
  const reload = vi.fn();
  await act(() => reloadForNewVersion(reload));
  expect(reload).not.toHaveBeenCalled();
  keepNow.mockResolvedValue(true);
  await act(() => reloadForNewVersion(reload));
  expect(reload).toHaveBeenCalledOnce();
});

it('waits for a page dropped in another space, and looks again at what was typed meanwhile', async () => {
  const copied = Promise.withResolvers<void>();
  whileUnderway(copied.promise);
  const reload = vi.fn();
  const done = reloadForNewVersion(reload);
  await settled();
  expect(newVersionStore.get().step).toBe('saving');
  // Another begun while it saves is waited for too.
  const undone = Promise.withResolvers<void>();
  guard(async () => (whileUnderway(undone.promise), true));
  copied.resolve();
  await settled();
  expect(reload).not.toHaveBeenCalled();
  cleanups.pop()!();
  undone.resolve();
  await done;
  expect(reload).toHaveBeenCalledOnce();

  // While a workshop's conversation is kept, the last thing it does.
  chatStore.start({
    workshop: {},
    keepNow: async () => {
      commentsStore.setUnsent('page draft new', 'Typed late');
      return true;
    },
    close: () => {},
  } as unknown as WorkshopChat);
  await reloadForNewVersion(reload);
  chatStore.end();
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).toHaveBeenCalledOnce();
});

it('stays when a move failed as it saved, and shows why beside its own notice', async () => {
  const now = vaultStore.get();
  const ctx = now.status === 'unlocked' ? now.ctx : null;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<CornerNotices ctx={ctx} />));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  // Dropped, and refused, while a comment's answer is waited for.
  const landed = Promise.withResolvers<void>();
  void commentsStore.send(
    'page draft new',
    () => landed.promise,
    () => 'failed',
  );
  const reload = vi.fn();
  await act(async () => {
    const done = reloadForNewVersion(reload);
    whileUnderway(Promise.reject(new Error('Refused')));
    showNotice({ ctx: ctx!, message: 'It couldn’t move there.', failed: true });
    await settled();
    landed.resolve();
    await done;
  });
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).not.toHaveBeenCalled();
  const [mine, theirs] = [...container.querySelectorAll('[role="alert"]')].map((alert) =>
    (alert.closest('section') ?? alert).getBoundingClientRect(),
  );
  expect(container.textContent).toContain('It couldn’t move there.');
  expect(mine!.bottom).toBeLessThanOrEqual(theirs!.top);
});

it('keeps a notice’s buttons on a narrow window, whatever the title', async () => {
  await page.viewport(360, 700);
  cleanups.push(() => page.viewport(414, 896));
  const now = vaultStore.get();
  const ctx = now.status === 'unlocked' ? now.ctx : null;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<CornerNotices ctx={ctx} />));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => {
    showNotice({
      ctx: ctx!,
      message: <b className="break-words">{'https'.repeat(25)}</b>,
      undo: async () => {},
    });
  });
  const undo = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
  expect(undo.getBoundingClientRect().right).toBeLessThanOrEqual(360);
});

it('takes back why it didn’t reload once the vault locks', async () => {
  guard(async () => false);
  await reloadForNewVersion(vi.fn());
  expect(newVersionStore.get().step).toBe('unsaved');
  vaultStore.lock();
  expect(newVersionStore.get()).toMatchObject({ ready: true, step: 'idle' });
  // Nor does one that was still saving as it locked say so after.
  const saved = Promise.withResolvers<boolean>();
  guard(() => saved.promise);
  const reload = vi.fn();
  const done = reloadForNewVersion(reload);
  await settled();
  vaultStore.lock();
  saved.resolve(false);
  await done;
  expect(newVersionStore.get().step).toBe('idle');
  expect(reload).not.toHaveBeenCalled();
});

it('stays when a message it waited for didn’t go', async () => {
  const set = pageChat({ turns: [{}], sending: true });
  const reload = vi.fn();
  const done = reloadForNewVersion(reload);
  await settled();
  // Its page couldn't be read, so the box has it again.
  set({ sending: false });
  await done;
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).not.toHaveBeenCalled();
});

it('stays when a conversation began as it saved, which nothing had said would end', async () => {
  const set = pageChat({ turns: [], sending: true });
  newVersionStore.set({ putOff: true });
  const container = await mount();
  const reload = vi.fn();
  let done!: Promise<void>;
  await act(async () => {
    done = reloadForNewVersion(reload);
  });
  // Shown again while it saves, though it was put off.
  expect(container.textContent).toContain('Saving…');
  await act(async () => {
    set({ turns: [{}], sending: false });
    await done;
  });
  expect(reload).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Reloading ends your conversation');
  await act(() => reloadForNewVersion(reload));
  expect(reload).toHaveBeenCalledOnce();
});

it('keeps a message to the assistant not sent', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const nothing = () => {};
  const draw = (text: string) =>
    act(async () =>
      root.render(
        <ChatComposer
          text={text}
          onText={nothing}
          placeholder=""
          error={null}
          working={false}
          running={false}
          canSend
          onSend={nothing}
          onStop={nothing}
        />,
      ),
    );
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await draw('');
  expect(vaultStore.unsaved()).toBe(false);
  await draw('Find every recipe with beans');
  const reload = vi.fn();
  await reloadForNewVersion(reload);
  expect(newVersionStore.get().step).toBe('unsaved');
  expect(reload).not.toHaveBeenCalled();
});

/** A registration whose worker keeps the build `kept`, which `deploy` replaces. */
function worker(kept: string) {
  let cached = kept;
  let next: string | null = null;
  // Which controls the page as it begins to activate, before it drops the last build's files.
  const active = Object.assign(new EventTarget(), { state: 'activated' });
  const registration = {
    active: active as typeof active | null,
    installing: null as object | null,
    waiting: null,
    update: vi.fn(async () => {
      if (next) registration.installing = {};
    }),
  };
  vi.spyOn(caches, 'match').mockImplementation(async (script) =>
    script === cached ? new Response('') : undefined,
  );
  const begin = (script: string) =>
    cleanups.push(watchForNewVersion(registration as unknown as ServiceWorkerRegistration, script));
  return {
    registration,
    begin,
    deploy: (build: string) => (next = build),
    takeOver: async () => {
      registration.installing = null;
      registration.active = active;
      active.state = 'activating';
      navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
      await settled();
      if (next) cached = next;
      next = null;
      active.state = 'activated';
      active.dispatchEvent(new Event('statechange'));
      await settled();
    },
  };
}
const settled = () => new Promise((resolve) => setTimeout(resolve));
const ready = () => newVersionStore.get().ready;

it('says nothing on a first visit, whose worker takes the page over', async () => {
  newVersionStore.set({ ready: false });
  const { registration, begin, deploy, takeOver } = worker('');
  registration.active = null;
  registration.installing = {};
  deploy('/assets/one.js');
  begin('/assets/one.js');
  await settled();
  expect(ready()).toBe(false);
  await takeOver();
  expect(ready()).toBe(false);
});

it('says nothing once its own build takes over from an older one', async () => {
  newVersionStore.set({ ready: false });
  const { begin, deploy, takeOver } = worker('/assets/one.js');
  // Loaded from the server after a deploy, with the last visit's worker still answering.
  deploy('/assets/two.js');
  begin('/assets/two.js');
  await settled();
  expect(ready()).toBe(false);
  await takeOver();
  expect(ready()).toBe(false);
});

it('says so once another build takes over, found as the tab is looked at again', async () => {
  newVersionStore.set({ ready: false });
  vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
  const { registration, begin, deploy, takeOver } = worker('/assets/one.js');
  begin('/assets/one.js');
  await settled();
  expect(ready()).toBe(false);
  const asked = registration.update.mock.calls.length;
  deploy('/assets/two.js');
  vi.advanceTimersByTime(60_000);
  expect(registration.update).toHaveBeenCalledTimes(asked);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(registration.update).toHaveBeenCalledTimes(asked + 1);
  await settled();
  // Not before it has taken over: it may yet fail to install.
  expect(ready()).toBe(false);
  await takeOver();
  expect(ready()).toBe(true);
});

it('asks every so often in a tab nobody touches', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
  const { registration, begin } = worker('/assets/one.js');
  begin('/assets/one.js');
  const asked = registration.update.mock.calls.length;
  vi.advanceTimersByTime(10 * 60_000);
  expect(registration.update).toHaveBeenCalledTimes(asked + 1);
});

it('asks as the window is gone back to and as the account menu opens, once a minute at most, but never drops one', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'setTimeout', 'clearTimeout'] });
  const { registration, begin } = worker('/assets/one.js');
  begin('/assets/one.js');
  const asked = registration.update.mock.calls.length;
  for (const look of [() => window.dispatchEvent(new Event('focus')), lookForNewVersion]) {
    const before = registration.update.mock.calls.length;
    vi.advanceTimersByTime(20_000);
    // Too soon after the last: put off until the minute is up, and only once.
    look();
    look();
    expect(registration.update).toHaveBeenCalledTimes(before);
    vi.advanceTimersByTime(39_999);
    expect(registration.update).toHaveBeenCalledTimes(before);
    vi.advanceTimersByTime(1);
    expect(registration.update).toHaveBeenCalledTimes(before + 1);
    // Long after it: at once.
    vi.advanceTimersByTime(90_000);
    expect(registration.update).toHaveBeenCalledTimes(before + 1);
    look();
    expect(registration.update).toHaveBeenCalledTimes(before + 2);
  }
  expect(registration.update).toHaveBeenCalledTimes(asked + 4);
});
