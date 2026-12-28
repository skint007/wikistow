// A second build of the web app, as a deploy brings: this checkout's, by
// another commit, into the folder named. Run as a process of its own
// (`deploy.ts`), as the build reads the commit once. Without the model
// search by meaning runs, which the build would fetch, and which takes
// most of a build to compress.
import { build, type PluginOption } from 'vite-plus';

process.env['GITHUB_SHA'] = 'bbbbbbbb00000000000000000000000000000000';
const { default: config } = await import('../vite.config.ts');

const outDir = process.argv[2];
if (!outDir) throw new Error('Name the folder to build into');
const withoutModel = {
  name: 'meaning-model',
  resolveId: (id: string) => (id === 'virtual:meaning-model' ? '\0no-meaning-model' : null),
  load: (id: string) =>
    id === '\0no-meaning-model'
      ? 'export const files = {}; export const tokenizerConfig = {};'
      : null,
};
const named = (plugin: unknown) => (plugin as { name?: string } | null)?.name;
await build({
  ...config,
  configFile: false,
  root: new URL('..', import.meta.url).pathname,
  logLevel: 'warn',
  plugins: config.plugins.flatMap((plugin): PluginOption[] =>
    named(plugin) === 'meaning-files'
      ? []
      : [named(plugin) === 'meaning-model' ? withoutModel : (plugin as PluginOption)],
  ),
  worker: {
    format: 'es',
    plugins: () =>
      config.worker
        .plugins()
        .map((plugin) => (named(plugin) === 'meaning-model' ? withoutModel : (plugin as never))),
  },
  build: { ...config.build, outDir, emptyOutDir: true, sourcemap: false },
});
