import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { PluginPane } from '../../../plugins/installed-pane';

export const Route = createFileRoute('/_app/settings/installed_/$pluginId')({
  validateSearch: z.object({
    // The library's install, where a folder's of the same ID replaces it here. Otherwise the one that runs.
    from: z.literal('library').optional().catch(undefined),
    // Opens the plugin's settings at once, as it asked (`navigate({ kind: 'settings' })`).
    settings: z.literal('open').optional().catch(undefined),
  }),
  component: Pane,
});

/** One installed plugin's pane, under Settings → Installed. */
function Pane() {
  const { pluginId } = Route.useParams();
  const { from, settings } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <PluginPane
      // Another plugin's pane, or the other install of this one, starts afresh:
      // what was said of the last one, and its dialogs, are not this one's.
      key={`${pluginId}:${from ?? ''}`}
      pluginId={pluginId}
      from={from}
      settings={settings === 'open'}
      onSettingsOpened={() =>
        // Done with, so asking again opens them again. The pane stays where it was scrolled to.
        void navigate({
          search: (search) => ({ ...search, settings: undefined }),
          replace: true,
          resetScroll: false,
        })
      }
    />
  );
}
