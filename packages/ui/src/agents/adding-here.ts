import { appAgentOperations } from '@wikistow/client';
import { desktop } from '../desktop';

const KEY = 'wikistow.addingAssistants';
const lockName = (agentId: string) => `wikistow adding ${agentId}`;

const manager = (): LockManager | null =>
  typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;

/**
 * The assistants being added in this browser (#1419): noted in
 * `localStorage`, by their agents' IDs, with a Web Lock each held by the tab
 * that adds it, which the browser lets go of for a tab that closed. Without
 * Web Locks, as on a page served over plain HTTP, other tabs can't be told
 * of, so one left unfinished there is taken back as one from another device
 * is. The desktop app has one window.
 */
export const addingHere = new appAgentOperations.AddingHere({
  note: {
    read: () => localStorage.getItem(KEY),
    write: (text) => {
      if (text === '[]') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, text);
    },
  },
  locks: {
    async hold(agentId) {
      const locks = manager();
      if (!locks) return () => {};
      let letGo = () => {};
      const over = new Promise<void>((resolve) => (letGo = resolve));
      await new Promise<void>((resolve) => {
        locks
          .request(lockName(agentId), () => {
            resolve();
            return over;
          })
          // Not held: other tabs then can't tell this one is adding it.
          .catch(() => resolve());
      });
      return letGo;
    },
    async held(agentId) {
      const locks = manager();
      if (!locks) return desktop === null ? null : false;
      const { held = [], pending = [] } = await locks.query();
      return [...held, ...pending].some((lock) => lock.name === lockName(agentId));
    },
  },
});
