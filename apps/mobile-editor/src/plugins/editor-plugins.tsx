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
import { createPhoneRuntime } from './phone-runtime';

const unloaded = () => new PluginError('unloaded', 'The plugin was turned off');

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
        const version = await askApp(caller.id, 'handle.read', [shown.page]);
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
          caller.write();
          open.insert?.(markdown);
        },
      },
    };
  },
});

/** The page the editor shows, told to plugins as shown once they have started. */
let shownNow: { page: PageRef; revision: string } | null = null;
let stopShowing: (() => void) | null = null;
/** Each set of plugins given, in turn. */
let giving: Promise<void> = Promise.resolve();
/** The first set is in place: the page is shown to plugins from then on. */
let applied = false;

listen((message) => {
  if (message.type === 'plugins') {
    const { set } = message;
    giving = giving.then(async () => {
      await editorPlugins.set(set);
      applied = true;
      // Told once they run, so they hear of it, as the web's plugins, running
      // before a page opens, do.
      if (shownNow && !stopShowing)
        stopShowing = editorPlugins.location.showing({ ...shownNow, version: 'draft' });
    });
  } else if (message.type === 'draftSaved' && shownNow) {
    // The editor's own save, as the web tells it (`editorSaved`): to every
    // plugin but one whose read saved it.
    editorPlugins.runtime.deliver(
      { event: 'draft.saved', payload: { page: shownNow.page, revision: message.revision } },
      message.except,
    );
  }
});

/**
 * The plugins' buttons for the format toolbar of the editor open on `page`,
 * whose draft is `revision`, as the web's draft view gives them; and the
 * page told to plugins as shown, in its draft, while this editor is open.
 */
export function useEditorToolbar(
  page: PageRef,
  revision: string,
  surface: RefObject<EditorSurfaceHandle | null>,
) {
  const { spaceId, pageId } = page;
  useEffect(() => {
    editing = surface;
    const { location } = editorPlugins;
    location.routed({ kind: 'page', spaceId, pageId, version: 'draft' });
    shownNow = { page: { spaceId, pageId }, revision };
    // Shown now if plugins run already; else once the first set has started (above).
    if (applied)
      void giving.then(() => {
        if (shownNow?.page.pageId !== pageId || stopShowing) return;
        stopShowing = location.showing({ ...shownNow, version: 'draft' });
      });
    return () => {
      shownNow = null;
      stopShowing?.();
      stopShowing = null;
      if (editing === surface) editing = null;
    };
  }, [spaceId, pageId, revision, surface]);
  const shown = useMemo<ShownPage>(
    () => ({ page: { spaceId, pageId }, version: 'draft', revision, draft: null }),
    [spaceId, pageId, revision],
  );
  return <Place name="editor.toolbar" shown={shown} />;
}
