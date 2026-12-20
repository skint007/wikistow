// The editor page's plugins (#1270): the page's runtime (`phone-runtime.ts`),
// which the visual editor draws plugin blocks and spans from, as the web's
// draft view does (`PluginsContext`), and the buttons plugins put in its
// format toolbar (`editor.toolbar`). The app sends the plugins to run
// (`plugins`) and answers what they ask (`askApp`).
import { i18n } from '@/i18n/i18n';
import type { EditorSurfaceHandle } from '@/page/editor/surface';
import { Place } from '@/plugins/places';
import type { ShownPage } from '@/plugins/runtime';
import { PluginError, type PageRef } from '@wikistow/plugin-sdk';
import { useEffect, useMemo, type RefObject } from 'react';
import { askApp, listen } from '../bridge';
import { writesKept } from './narrowed';
import { createPhoneRuntime } from './phone-runtime';

const unloaded = () => new PluginError('unloaded', 'The plugin was turned off');

/** Each plugin version's count of inserts this minute, kept across a restart (#1470). */
const insertWrite = writesKept();

/** The editor open now, which a toolbar button's `editor` works in. */
let editing: RefObject<EditorSurfaceHandle | null> | null = null;

export const editorPlugins = createPhoneRuntime({
  call: askApp,
  language: () => i18n.language,
  // In the draft view, as the web's (`drafts.ts`): it reads the draft, what
  // is typed saved first, and works at the cursor. Edits through the handle
  // aren't on the phone yet.
  handle: (caller, shown) => {
    const surface = () => {
      if (!caller.live()) throw unloaded();
      const open = editing?.current;
      if (!open) throw new PluginError('unloaded', 'The draft view was closed');
      return open;
    };
    return {
      page: { ...shown.page },
      read: async () => {
        if (!caller.live()) throw unloaded();
        const version = await askApp(caller, 'handle.read', [shown.page]);
        if (!caller.live()) throw unloaded();
        return version as never;
      },
      edit: null,
      editor: {
        selection: async () => surface().selection?.() ?? '',
        insert: async (markdown: string) => {
          if (typeof markdown !== 'string')
            throw new PluginError('invalid', 'insert takes Markdown text');
          const open = surface();
          insertWrite(caller)();
          open.insert?.(markdown);
        },
      },
    };
  },
});

listen((message) => {
  if (message.type === 'plugins') void editorPlugins.set(message.set);
});

/**
 * The plugins' buttons for the format toolbar of the editor open on `page`,
 * whose draft is `revision`, as the web's draft view gives them.
 */
export function useEditorToolbar(
  page: PageRef,
  revision: string,
  surface: RefObject<EditorSurfaceHandle | null>,
) {
  const { spaceId, pageId } = page;
  useEffect(() => {
    editing = surface;
    // Where the person is, as `host.app.location` reads it. Events aren't
    // told to plugins on the phone yet (#1270's next part).
    editorPlugins.location.routed({ kind: 'page', spaceId, pageId, version: 'draft' });
    return () => {
      if (editing === surface) editing = null;
    };
  }, [spaceId, pageId, surface]);
  const shown = useMemo<ShownPage>(
    () => ({ page: { spaceId, pageId }, version: 'draft', revision, draft: null }),
    [spaceId, pageId, revision],
  );
  return <Place name="editor.toolbar" shown={shown} />;
}
