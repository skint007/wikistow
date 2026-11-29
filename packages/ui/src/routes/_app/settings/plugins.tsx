import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { PluginsPage } from '../../../settings/plugins-page';

export const Route = createFileRoute('/_app/settings/plugins')({
  // The tab is in the address, so other places can link to Library. Installed has none.
  // `plugin` opens that plugin's settings, as it asked (`navigate({ kind: 'settings' })`).
  validateSearch: z.object({
    tab: z.literal('library').optional().catch(undefined),
    plugin: z.string().max(40).optional().catch(undefined),
  }),
  component: Plugins,
});

/**
 * The address of the Plugins page from before Settings had sections, which
 * links elsewhere in the app still use. The sidebar marks Installed for
 * it, or Catalog on its Library tab.
 */
function Plugins() {
  const { tab = 'installed' } = Route.useSearch();
  return <PluginsPage tab={tab} />;
}
