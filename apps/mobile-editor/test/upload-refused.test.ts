import { afterEach, expect, it, vi } from 'vite-plus/test';

afterEach(() => void vi.unstubAllGlobals());

it('says which file is too large, and which just couldn’t be read, so the app says whether to try again (#1953)', async () => {
  const said: unknown[] = [];
  vi.stubGlobal('window', {
    addEventListener: () => {},
    ReactNativeWebView: { postMessage: (text: string) => void said.push(JSON.parse(text)) },
  });
  const { FILE_LIMIT, upload } = await import('../src/bridge.ts');
  const file = (name: string, size: number) =>
    ({ name, size, arrayBuffer: () => Promise.reject(new Error('Not read')) }) as unknown as File;
  expect(await upload(file('film.mp4', FILE_LIMIT + 1))).toBeNull();
  expect(await upload(file('notes.txt', FILE_LIMIT))).toBeNull();
  expect(said).toEqual([
    { type: 'fileRefused', name: 'film.mp4', tooLarge: true },
    { type: 'fileRefused', name: 'notes.txt', tooLarge: false },
  ]);
});
