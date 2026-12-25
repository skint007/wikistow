import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { z } from 'zod';
import { keptFolder, keptJson, keptJsonSync, moveIntoPlace, writeWhole } from '../src/kept-file.ts';

// A path whose `stat` fails as a file the app can't look at would.
const unreadable = { path: '' };
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: (path: string, ...rest: []) =>
      path === unreadable.path
        ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
        : actual.stat(path, ...rest),
  };
});

const Counted = z.object({ count: z.number().int() });

const folders: string[] = [];
const newFolder = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'wikistow-kept-'));
  folders.push(folder);
  return folder;
};
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const failure = (code: string) => Object.assign(new Error(code), { code });

describe('keptJson', () => {
  it('runs writes one at a time, in order, so the last one asked for is kept', async () => {
    const file = keptJson(join(await newFolder(), 'state.json'), Counted);
    // Overlapping writes share `state.json.next`: one's rename would find it
    // gone, or move another's half-written copy into place.
    const writes = Array.from({ length: 25 }, (_, count) => file.write({ count }));
    await Promise.all(writes);
    expect(await file.read()).toEqual({ count: 24 });
  });

  it('reads after the writes already asked for', async () => {
    const file = keptJson(join(await newFolder(), 'state.json'), Counted);
    void file.write({ count: 1 });
    expect(await file.read()).toEqual({ count: 1 });
  });

  it('reads nothing from a file missing, damaged or not of its schema', async () => {
    const path = join(await newFolder(), 'state.json');
    const file = keptJson(path, Counted);
    expect(await file.read()).toBeNull();
    await writeFile(path, '{"count": 1');
    expect(await file.read()).toBeNull();
    await writeFile(path, '{"count": "one"}');
    expect(await file.read()).toBeNull();
    await writeFile(path, '{"count": 1}');
    expect(await file.read()).toEqual({ count: 1 });
  });

  it('keeps the file private unless told otherwise, even over a .next a crash left', async () => {
    const folder = await newFolder();
    const path = join(folder, 'state.json');
    await writeFile(`${path}.next`, 'left over', { mode: 0o644 });
    await keptJson(path, Counted).write({ count: 1 });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    // 644 as the umask leaves it, which a plain write shows.
    const plain = join(folder, 'plain');
    await writeFile(plain, '', { mode: 0o644 });
    const shared = join(folder, 'shared.json');
    await keptJson(shared, Counted, { mode: 0o644 }).write({ count: 1 });
    expect((await stat(shared)).mode & 0o777).toBe((await stat(plain)).mode & 0o777);
  });

  it('reports a failed write, and still runs the next', async () => {
    const folder = join(await newFolder(), 'not yet');
    const file = keptJson(join(folder, 'state.json'), Counted);
    const failed = file.write({ count: 1 });
    const next = file.write({ count: 2 });
    await expect(failed).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(next).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(folder);
    await file.write({ count: 3 });
    expect(await file.read()).toEqual({ count: 3 });
  });

  it('removes the file and a half-written copy beside it', async () => {
    const path = join(await newFolder(), 'state.json');
    const file = keptJson(path, Counted);
    await file.write({ count: 1 });
    await writeFile(`${path}.next`, 'half');
    await file.remove();
    await expect(stat(path)).rejects.toThrow();
    await expect(stat(`${path}.next`)).rejects.toThrow();
  });
});

describe('keptFolder', () => {
  it('lists nothing for a folder not made yet, and never leaves out an item it can’t look at (#1049)', async () => {
    const path = join(await newFolder(), 'items');
    const folder = keptFolder(path);
    expect(await folder.list()).toEqual([]);
    await folder.write('a', new Uint8Array([1]));
    expect(await folder.list()).toEqual([{ name: 'a', size: 1 }]);
    unreadable.path = join(path, 'a');
    try {
      expect(await folder.list()).toEqual([{ name: 'a', size: 0 }]);
    } finally {
      unreadable.path = '';
    }
  });

  it('never lists a folder it can’t read as an empty one (#1552)', async () => {
    const path = join(await newFolder(), 'items');
    // There, but not to be listed.
    await writeFile(path, 'not a folder');
    await expect(keptFolder(path).list()).rejects.toThrow();
  });
});

describe('moveIntoPlace', () => {
  it('tries again while Windows says another program holds the file open', async () => {
    const tried: string[] = [];
    const answers = [failure('EPERM'), failure('EBUSY'), failure('EACCES')];
    await moveIntoPlace('a.next', 'a', async (from, to) => {
      tried.push(`${from}->${to}`);
      const answer = answers.shift();
      if (answer) throw answer;
    });
    expect(tried).toHaveLength(4);
  });

  it('gives up after a moment, with the last error', async () => {
    let tries = 0;
    const moving = moveIntoPlace('a.next', 'a', async () => {
      tries += 1;
      throw failure('EPERM');
    });
    await expect(moving).rejects.toMatchObject({ code: 'EPERM' });
    expect(tries).toBe(10);
  });

  it('fails at once on anything else', async () => {
    let tries = 0;
    const moving = moveIntoPlace('a.next', 'a', async () => {
      tries += 1;
      throw failure('ENOENT');
    });
    await expect(moving).rejects.toMatchObject({ code: 'ENOENT' });
    expect(tries).toBe(1);
  });
});

describe('writeWhole', () => {
  it('writes text or bytes whole, leaving no .next behind', async () => {
    const path = join(await newFolder(), 'file');
    await writeWhole(path, 'one');
    await writeWhole(path, new Uint8Array([116, 119, 111]));
    expect(await readFile(path, 'utf8')).toBe('two');
    await expect(stat(`${path}.next`)).rejects.toThrow();
  });
});

describe('keptJsonSync', () => {
  it('reads what it wrote, privately, and nothing from a bad file', async () => {
    const path = join(await newFolder(), 'window.json');
    const file = keptJsonSync(path, Counted);
    expect(file.read()).toBeNull();
    file.write({ count: 1 });
    expect(file.read()).toEqual({ count: 1 });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await writeFile(path, 'not json');
    expect(file.read()).toBeNull();
  });

  it('throws a failed write, for its caller to try again', async () => {
    const file = keptJsonSync(join(await newFolder(), 'gone', 'window.json'), Counted);
    expect(() => file.write({ count: 1 })).toThrow();
  });
});
