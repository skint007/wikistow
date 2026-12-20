// What every app's plugin host shares (#1270): the page operations a plugin
// is given (`pagesFor`), the rows of `host.pages.index` and `query`, the
// links `relink` rewrites, and a page's properties as a block sees them.
export * from './block-properties.ts';
export * from './page-rows.ts';
export * from './pages.ts';
export * from './relink.ts';
export * from './trash.ts';
// The SDK's refusal, for an app that doesn't depend on the SDK itself (the phone).
export { PluginError } from '@wikistow/plugin-sdk';
export * from './replaced.ts';
