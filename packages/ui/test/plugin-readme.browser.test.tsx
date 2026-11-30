import type { pluginRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { Readme, readmeOf } from '../src/plugins/readme.tsx';

// A library plugin's README, which the plugin dialog shows (#780, #794):
// read as a comment is, so nothing in it loads or runs.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
});

const version = (files: string[]): pluginRoutes.LibraryVersion => ({
  hash: 'a'.repeat(64),
  manifest: {
    id: 'word-count',
    name: 'Word count',
    version: '1.2.0',
    api: 1,
    description: 'Counts words.',
    styles: [],
    themes: [],
    access: 'read',
    blocks: [],
  },
  files,
  size: 1200,
  uploadedAt: '2026-11-29T00:00:00.000Z',
});

async function draw(files: string[]) {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Readme pluginId="word-count" version={version(files)} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    root.unmount();
    box.remove();
  });
  return box;
}

it('finds a version’s README at its top or in its source, and asks for none where it has none', async () => {
  const fetched = vi.spyOn(globalThis, 'fetch');
  expect(readmeOf(version(['wikistow-plugin.json', 'ui.js']))).toBeNull();
  expect(readmeOf(version(['README.md']))).toBe('README.md');
  expect(readmeOf(version(['source/README.md']))).toBe('source/README.md');
  const box = await draw(['wikistow-plugin.json', 'ui.js']);
  expect(box.textContent).toBe('');
  expect(fetched).not.toHaveBeenCalled();
});

it('reads a README with nothing in it loading', async () => {
  const fetched: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    fetched.push(input instanceof Request ? input.url : input.toString());
    return Response.json({
      readme:
        '# Word count\n\nCounts **words**. ![a cat](https://example.com/cat.png) [the guide](./guide.md) [site](https://example.com/)\n\n<script>alert(1)</script>',
      cut: false,
    });
  });
  const box = await draw(['wikistow-plugin.json', 'source/README.md']);
  await expect.poll(() => box.querySelector('h1')?.textContent).toBe('Word count');
  expect(fetched).toHaveLength(1);
  expect(fetched[0]).toContain(`/api/plugins/word-count/versions/${'a'.repeat(64)}/readme`);
  expect(box.querySelector('strong')?.textContent).toBe('words');
  // A relative link points into the plugin's repository: words only.
  const links = [...box.querySelectorAll('a')].map((a) => a.textContent);
  expect(links).toEqual(['site']);
  expect(box.textContent).toContain('the guide');
  expect(box.textContent).toContain('[a cat]');
  expect(box.querySelector('img')).toBeNull();
  expect(box.querySelector('script')).toBeNull();
  expect(box.textContent).toContain('<script>alert(1)</script>');
});

it('shows a README nested too deeply as its plain text', async () => {
  const deep = `${'> '.repeat(200)}deep`;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ readme: deep, cut: false }),
  );
  const box = await draw(['wikistow-plugin.json', 'README.md']);
  await expect.poll(() => box.querySelector('pre')?.textContent).toBe(deep);
  expect(box.querySelector('blockquote')).toBeNull();
});
