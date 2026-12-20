// `virtual:workshop-library` (#257): what a workshop build may import, read
// in at build time, for the web's build worker and the phone's build page
// (`apps/mobile-editor`, #1272) alike.
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REACT_FILES } from '../../packages/ui/src/workshop/library.ts';

const SDK = fileURLToPath(new URL('../../packages/plugin-sdk/', import.meta.url));
/** A package's folder, as resolved from the folder holding `from`, a package.json. */
const packageDir = (name: string, from: string) =>
  dirname(createRequire(from).resolve(`${name}/package.json`));

/**
 * `virtual:workshop-library`: what a workshop build may import, read in at
 * build time (`packages/ui/src/workshop/library.ts`). The SDK's sources,
 * and React as the SDK resolves it, the version plugins are written
 * against. Only the workshop's bundling (`bundling.ts`) imports it.
 */
async function libraryFiles() {
  const files: Record<string, string> = {};
  for (const name of await readdir(join(SDK, 'src'))) {
    // Its command-line build is Node's, never a plugin's.
    if (name === 'build.ts') continue;
    files[`plugin-sdk/${name}`] = await readFile(join(SDK, 'src', name), 'utf8');
  }
  const reactDom = packageDir('react-dom', join(SDK, 'package.json'));
  const packages = [
    ['react', packageDir('react', join(SDK, 'package.json')), REACT_FILES.react],
    ['react-dom', reactDom, REACT_FILES['react-dom']],
    ['scheduler', packageDir('scheduler', join(reactDom, 'package.json')), REACT_FILES.scheduler],
  ] as const;
  for (const [name, folder, names] of packages) {
    for (const file of names) {
      files[`${name}/${file}`] = await readFile(join(folder, 'cjs', file), 'utf8');
    }
  }
  return files;
}

const LIBRARY = 'virtual:workshop-library';
export const workshopLibrary = {
  name: 'workshop-library',
  resolveId: (id: string) => (id === LIBRARY ? `\0${LIBRARY}` : null),
  load: async (id: string) =>
    id === `\0${LIBRARY}` ? `export default ${JSON.stringify(await libraryFiles())};` : null,
};
