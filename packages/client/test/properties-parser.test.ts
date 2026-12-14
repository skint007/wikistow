import { expect, it, vi } from 'vite-plus/test';
import { parseDocument } from 'yaml';
import { readProperties, setProperty } from '../src/index.ts';

// The YAML parser's own checks that take time in the square of a block
// (9f26fc23): its duplicate-key check, and the source line it quotes with
// each complaint. A 256 KiB page of keys took 15 s. Up to the 64 KiB a
// block is read to, they cost about a second, too little for the growth
// in `properties.test.ts` to tell apart from reading in time to its size,
// so this checks they're off, as each reading of a block asks the parser
// (#1187).
vi.mock('yaml', { spy: true });

it('reads a block without the parser’s duplicate-key check or the line each complaint is on', () => {
  const block = '---\na: 1\nb: [x, y]\n---\n';
  expect(readProperties(block).ok).toBe(true);
  // Which reads the value it writes too.
  expect(setProperty(block, 'c', 2).ok).toBe(true);
  const asked = vi.mocked(parseDocument).mock.calls;
  expect(asked.length).toBeGreaterThan(0);
  for (const [, options] of asked) {
    expect(options).toMatchObject({ uniqueKeys: false, prettyErrors: false });
  }
});
