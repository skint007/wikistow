// Puts libsodium's source beside this package and prints where, for the
// Android and iOS builds to compile (`android/CMakeLists.txt`,
// `WikistowSodium.podspec`). The release and its SHA-256 are pinned in
// `libsodium.json`; a download with any other hash is refused, so nothing is
// compiled that isn't the release named there.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pinned = JSON.parse(readFileSync(join(root, 'libsodium.json'), 'utf8'));
const name = `libsodium-${pinned.version}`;
const home = join(root, 'libsodium');
const source = join(home, name);
// Written last, so a source folder without it is one that was never finished.
const stamp = join(source, '.sha256');

const done = () => existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === pinned.sha256;

async function download() {
  const failures = [];
  for (const url of pinned.urls) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== pinned.sha256) throw new Error(`its SHA-256 is ${sha256}`);
      return bytes;
    } catch (error) {
      failures.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(
    `No download of ${name} matched the pinned SHA-256 ${pinned.sha256}:\n${failures.join('\n')}`,
  );
}

if (!done()) {
  const archive = await download();
  // Unpacked under a name of this process's own and then moved into place, so
  // two builds that start together can't leave half a folder behind.
  const work = join(home, `.unpack-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    const tarball = join(work, `${name}.tar.gz`);
    writeFileSync(tarball, archive);
    execFileSync('tar', ['-xzf', tarball, '-C', work]);
    const unpacked = join(work, name);
    // The header `configure` would write. libsodium ships it filled in for
    // builds that don't run `configure`, as its own `build.zig` does.
    copyFileSync(
      join(unpacked, 'builds', 'msvc', 'version.h'),
      join(unpacked, 'src', 'libsodium', 'include', 'sodium', 'version.h'),
    );
    writeFileSync(join(unpacked, '.sha256'), `${pinned.sha256}\n`);
    if (!done()) {
      rmSync(source, { recursive: true, force: true });
      renameSync(unpacked, source);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

process.stdout.write(`${source}\n`);
