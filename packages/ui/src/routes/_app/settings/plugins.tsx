import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';

/**
 * The address of the Plugins page from before Settings had sections, kept
 * for the links to it that are still about: in a bookmark, a plugin's own
 * page, or an older message. It shows nothing itself. `/settings/plugins`,
 * which was its Installed tab, goes on to Settings → Installed;
 * `?tab=library`, its Library tab, to the Catalog, where most of what that
 * tab listed now is; and `?plugin=<id>`, which opened a plugin's settings,
 * to that plugin's pane with them open.
 */
export const Route = createFileRoute('/_app/settings/plugins')({
  validateSearch: z.object({
    tab: z.literal('library').optional().catch(undefined),
    plugin: z.string().max(40).optional().catch(undefined),
  }),
  beforeLoad: ({ search }) => {
    if (search.plugin)
      throw redirect({
        to: '/settings/installed/$pluginId',
        params: { pluginId: search.plugin },
        search: { settings: 'open' },
        replace: true,
      });
    throw redirect({
      to: search.tab === 'library' ? '/settings/catalog' : '/settings/installed',
      replace: true,
    });
  },
});
