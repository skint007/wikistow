import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { desktop } from '../../../desktop';
import {
  InstallFromFolder,
  PluginSettings,
  SafeModeNotice,
  type PluginsView,
} from '../../../plugins/plugin-settings';
import { usePlugins } from '../../../plugins/runtime';
import { useKeptInSettings } from '../../../settings/rows';

export const Route = createFileRoute('/_app/settings/plugins')({
  // The tab is in the address, so other places can link to Library.
  // `plugin` opened that plugin's settings, from before it had a pane of its own.
  validateSearch: z.object({
    tab: z.literal('library').optional().catch(undefined),
    plugin: z.string().max(40).optional().catch(undefined),
    // Which of the sidebar's entries opened the Library tab, for its mark (`OLD_PLUGINS_PAGE`).
    section: z.enum(['this-server', 'build-and-test']).optional().catch(undefined),
  }),
  // Installed is a section of its own now (#793): the page without a tab,
  // which was its Installed tab, goes on to it, and a plugin's settings to
  // that plugin's pane.
  beforeLoad: ({ search }) => {
    if (search.plugin)
      throw redirect({
        to: '/settings/installed/$pluginId',
        params: { pluginId: search.plugin },
        search: { settings: 'open' },
        replace: true,
      });
    if (search.tab !== 'library') throw redirect({ to: '/settings/installed', replace: true });
  },
  component: PluginsPage,
});

/**
 * The Plugins page from before Settings had sections, shown in Settings'
 * pane until Catalog, This server and Build and test each have a page of
 * their own (#794, #795): the install actions, the safe mode shortcut,
 * then the Library tab, searched by name and description. Its Installed
 * tab is a link to Settings → Installed, which replaced it. The sidebar's
 * other three Plugins entries lead here (`OLD_PLUGINS_PAGE`), as the links
 * from before do.
 */
function PluginsPage() {
  const { section } = Route.useSearch();
  const tab = 'library';
  const { safeMode } = usePlugins();
  // Kept while Settings stays open: Installed, which was a tab here, is another page now.
  const [query, setQuery] = useKeptInSettings('plugins-search', '');
  const view: PluginsView = { tab, query };
  const tabClass =
    'rounded-row px-3 py-1.5 text-sm font-bold text-subtle-foreground outline-offset-[-2px] hover:tint active:tint-strong aria-[current=page]:bg-primary-soft aria-[current=page]:text-primary-ink aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none';
  return (
    <div>
      <div className="grid max-w-4xl content-start gap-3.5 pb-10">
        <div className="flex flex-wrap items-center gap-2 px-1.5">
          <h2 className="flex-1 text-[28px] leading-tight font-extrabold">Plugins</h2>
          <InstallFromFolder />
          {!safeMode && (
            <Button size="sm" variant="outline" asChild>
              <Link to="/workshop">Build one with the assistant</Link>
            </Button>
          )}
        </div>
        <div className="grid gap-2 px-1.5 text-sm text-muted-foreground">
          <p>
            {desktop
              ? 'If one breaks the app, Ctrl+Shift+Alt+P restarts it without plugins.'
              : 'If one breaks the app, Ctrl+Shift+Alt+P, or ?safe-mode in the address, opens this tab without plugins.'}
          </p>
          <SafeModeNotice />
        </div>
        <div className="grid gap-4 rounded-card bg-card p-4 shadow-card">
          <div className="flex flex-wrap items-center gap-2">
            <nav aria-label="Plugins" className="flex gap-1">
              <Link to="/settings/installed" className={tabClass}>
                Installed
              </Link>
              <Link
                to="/settings/plugins"
                // The Library tab keeps which sidebar entry opened it.
                search={{ tab, section }}
                className={tabClass}
              >
                Library
              </Link>
            </nav>
            <Input
              type="search"
              aria-label="Search plugins"
              placeholder="Search plugins"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="ml-auto w-auto min-w-48 flex-1 rounded-row border-0 bg-muted sm:max-w-64"
            />
          </div>
          <PluginSettings {...view} />
        </div>
      </div>
    </div>
  );
}
