const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const stand = (file) => ({ type: 'sourceFile', filePath: path.join(__dirname, 'src', file) });

// Modules asked for by name that the app answers with its own.
const stands = {
  // The client's tests import their runner by this name: see `src/harness.ts`.
  'vite-plus/test': stand('harness.ts'),
  // What Yjs's lib0 asks for under React Native: see `src/webcrypto.ts`.
  'isomorphic-webcrypto/src/react-native': stand('webcrypto.ts'),
};

// libsodium's CommonJS builds. Only they carry the plain-JavaScript copy it
// falls back to where there is no WebAssembly, as in Hermes; an `import`
// would get the ES build, which has none.
const commonJs = {
  'libsodium-wrappers-sumo': 'dist/modules-sumo/libsodium-wrappers.js',
  'libsodium-sumo': 'dist/modules-sumo/libsodium-sumo.js',
};

// The client library's loader, which the app replaces: see `src/sodium.ts`.
const clientSodium = path.resolve(__dirname, '../../packages/client/src/sodium.ts');

// The reader's own script, which the app reads as text and gives the
// reader's WebView: a file of the app, not code of it (apps/mobile-editor).
config.resolver.assetExts.push('txt');

// Markdown the app imports is its text (`markdown-transformer.js`), as
// What's new reads CHANGELOG.md and the agents' setup guide its steps
// (`src/agent-guide.ts`). The transformer runs in Metro's workers, which
// are told Expo's own transformer, which it wraps, by name.
process.env.WIKISTOW_UPSTREAM_TRANSFORMER = config.transformer.babelTransformerPath;
config.transformer.babelTransformerPath = path.join(__dirname, 'markdown-transformer.js');
config.resolver.sourceExts.push('md');
// A web font the app imports is its bytes, in base64, for the reader's page
// (`src/reader-fonts.ts`): code, not a file the app ships beside it.
config.resolver.assetExts = config.resolver.assetExts.filter((ext) => ext !== 'woff2');
config.resolver.sourceExts.push('woff2');

const upstream = config.resolver.resolveRequest;

// Those builds also name Node's modules, on paths only Node takes.
const fromLibsodium = new RegExp(
  `\\${path.sep}libsodium(-wrappers)?-sumo\\${path.sep}dist\\${path.sep}`,
);
const nodeOnly = /^(node:.+|fs|path|crypto|stream)$/;

// React Native, for the app's own modules, with its text in the app's face
// (`src/native/index.tsx`, #1500). Libraries, and that module itself, get
// React Native's own. It is alone in its folder: Metro keeps what a name
// resolved to by the folder asking, so a module beside it would share its
// answer, React Native's own, or give it the stand-in, itself.
const native = path.join(__dirname, 'src', 'native', 'index.tsx');
const ownModule = (origin) =>
  origin.startsWith(__dirname + path.sep) &&
  !origin.includes(`${path.sep}node_modules${path.sep}`) &&
  origin !== native;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (stands[moduleName]) return stands[moduleName];
  if (moduleName === 'react-native' && ownModule(context.originModulePath)) {
    return { type: 'sourceFile', filePath: native };
  }
  if (nodeOnly.test(moduleName) && fromLibsodium.test(context.originModulePath)) {
    return { type: 'empty' };
  }
  const resolve = upstream ?? context.resolveRequest;
  const found = resolve(context, moduleName, platform);
  if (found.type !== 'sourceFile') return found;
  if (found.filePath === clientSodium) return stand('sodium.ts');
  const build = commonJs[moduleName];
  if (!build) return found;
  // From wherever the package was found, to its CommonJS file.
  const root = found.filePath.slice(0, found.filePath.lastIndexOf(`${path.sep}dist${path.sep}`));
  return { type: 'sourceFile', filePath: path.join(root, build) };
};

module.exports = config;
