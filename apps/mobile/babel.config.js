// libsodium's CommonJS builds end in `}(this)`, as scripts do, and read the
// global object from it. In a bundle's module that `this` is undefined, and
// they stop there. So in those two files only, a top-level `this` becomes
// `globalThis`.
const libsodiumBuild = /libsodium(-wrappers)?-sumo[\\/]dist[\\/]modules-sumo[\\/]/;

function topLevelThisIsGlobal({ types }) {
  return {
    visitor: {
      ThisExpression(path) {
        if (!path.getFunctionParent()) path.replaceWith(types.identifier('globalThis'));
      },
    },
  };
}

module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    overrides: [
      {
        // A function, since Expo also loads this with no file name, for its
        // cache key, and Babel refuses a pattern then.
        test: (file) => typeof file === 'string' && libsodiumBuild.test(file),
        sourceType: 'script',
        plugins: [topLevelThisIsGlobal],
      },
    ],
  };
};
