import type { pluginRoutes } from '@wikistow/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { LibraryRow } from '../src/plugins/library-settings.tsx';

// A plugin from the public plugin catalog (#780) in the library: marked as
// the catalog's, with its author and source, removed from this server
// only, and its README read as a comment is, so nothing in it loads.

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

async function draw(files: string[], catalog = true) {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  const plugin: pluginRoutes.LibraryPlugin = {
    id: 'word-count',
    owner: { name: 'Ada Lovelace' },
    mine: false,
    versions: [version(files)],
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ul>
          <LibraryRow
            plugin={plugin}
            catalog={
              catalog
                ? {
                    id: 'word-count',
                    author: { login: 'ada', name: 'Ada Lovelace' },
                    repo: 'ada/word-count',
                  }
                : null
            }
            installed={false}
            removable
            visibility="shared"
            onInstall={() => {}}
            onChange={null}
            onRemove={() => {}}
            onVisibility={async () => {}}
          />
        </ul>
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    root.unmount();
    box.remove();
  });
  return box;
}

it('marks a catalog plugin, names its author and source, and removes it from this server only', async () => {
  const box = await draw(['wikistow-plugin.json', 'ui.js']);
  const row = box.querySelector('li[aria-label="Word count"]');
  expect(row?.textContent).toContain('Catalog');
  expect(row?.textContent).toContain('From the public plugin catalog, by Ada Lovelace (@ada).');
  expect(row?.textContent).not.toContain('Uploaded by');
  const source = [...(row?.querySelectorAll('a') ?? [])].find(
    (a) => a.textContent === 'Its source',
  );
  expect(source?.getAttribute('href')).toBe('https://github.com/ada/word-count');
  expect(row?.textContent).toContain('Remove from this server');
  // No README in its files: nothing to open.
  expect(row?.textContent).not.toContain('Read me');
});

it('says who uploaded a plugin of this server’s own', async () => {
  const box = await draw(['wikistow-plugin.json'], false);
  const row = box.querySelector('li[aria-label="Word count"]');
  expect(row?.textContent).toContain('Uploaded by Ada Lovelace.');
  expect(row?.textContent).not.toContain('Catalog');
  expect(row?.textContent).toContain('Remove from library');
});

it('reads its README when opened, with nothing in it loading', async () => {
  const fetched: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    fetched.push(input instanceof Request ? input.url : input.toString());
    return Response.json({
      readme:
        '# Word count\n\nCounts **words**. ![a cat](https://example.com/cat.png)\n\n<script>alert(1)</script>',
      cut: false,
    });
  });
  const box = await draw(['wikistow-plugin.json', 'source/README.md']);
  expect(fetched).toEqual([]);
  const summary = [...box.querySelectorAll('summary')].find((s) => s.textContent === 'Read me');
  await act(async () => userEvent.click(summary!));
  await expect.poll(() => box.querySelector('h1')?.textContent).toBe('Word count');
  expect(fetched[0]).toContain(`/api/plugins/word-count/versions/${'a'.repeat(64)}/readme`);
  expect(box.querySelector('strong')?.textContent).toBe('Word count');
  expect(box.textContent).toContain('[a cat]');
  expect(box.querySelector('img')).toBeNull();
  expect(box.querySelector('script')).toBeNull();
  expect(box.textContent).toContain('<script>alert(1)</script>');
});
