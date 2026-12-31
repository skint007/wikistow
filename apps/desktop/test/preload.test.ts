import { afterEach, expect, it, vi } from 'vite-plus/test';
import { SHOWN_LOOK, type ShownLook } from '@wikistow/contracts/desktop-bridge';

/** What the preload did as a page of `host` started, in order, and what the page's storage holds after. */
async function started(host: string, stored: Record<string, string>, look: ShownLook | null) {
  const did: string[] = [];
  const kept = new Map(Object.entries(stored));
  vi.resetModules();
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld: () => {} },
    ipcRenderer: {
      sendSync: (channel: string) => {
        did.push(`asked ${channel}`);
        return look;
      },
    },
  }));
  vi.stubGlobal('location', { host });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => {
      did.push('read');
      return kept.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      did.push('wrote');
      kept.set(key, value);
    },
  });
  await import('../src/preload.ts');
  return { did, kept: Object.fromEntries(kept) };
}

afterEach(() => {
  vi.doUnmock('electron');
  vi.unstubAllGlobals();
});

const LOOK = { theme: 'dark', language: 'fr' };

// Chromium leaves a page of a scheme of ours without its storage for good if
// it asks for it before the browser heard that the page is there (#1915).
it('asks main before it touches the storage of any page', async () => {
  for (const [host, stored] of [
    ['wikistow', { [SHOWN_LOOK.theme]: 'light' }],
    ['a1234', {}],
    [SHOWN_LOOK.signIn, {}],
  ] as const) {
    const { did } = await started(host, stored, LOOK);
    expect(did[0], host).toBe(`asked ${SHOWN_LOOK.channel}`);
  }
});

it('starts a new account’s pages and the sign-in page’s as the last ones looked, and leaves the rest', async () => {
  const shown = { [SHOWN_LOOK.theme]: 'dark', [SHOWN_LOOK.language]: 'fr' };
  const own = { [SHOWN_LOOK.theme]: 'light' };
  expect((await started('a1234', {}, LOOK)).kept).toEqual(shown);
  expect((await started(SHOWN_LOOK.signIn, own, LOOK)).kept).toEqual(shown);
  expect((await started('a1234', own, LOOK)).kept).toEqual(own);
  expect((await started('a1234', {}, null)).kept).toEqual({});
});
