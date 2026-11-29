import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { desktop } from '../desktop';
import {
  InstallFromFolder,
  PluginSettings,
  SafeModeNotice,
  type PluginsView,
} from '../plugins/plugin-settings';
import { usePlugins } from '../plugins/runtime';
import { useKeptInSettings } from './rows';

const TABS = [
  { tab: 'installed', search: undefined, label: 'Installed' },
  { tab: 'library', search: 'library', label: 'Library' },
] as const;

/**
 * The Plugins page from before Settings had sections, shown in the pane
 * until each Plugins section has a page of its own (#793 to #795): the
 * install actions, the safe mode shortcut, then the Installed and Library
 * tabs, searched by name and description. `tab` is the one shown: the
 * tabs themselves lead to `/settings/plugins`, which the links from before
 * still open.
 */
export function PluginsPage({ tab }: { tab: PluginsView['tab'] }) {
  const { safeMode } = usePlugins();
  // Kept across the tabs, which are routes of their own here.
  const [query, setQuery] = useKeptInSettings('plugins-search', '');
  const view: PluginsView = { tab, query };
  const tabClass =
    'rounded-row px-3 py-1.5 text-sm font-bold text-subtle-foreground outline-offset-[-2px] hover:tint active:tint-strong aria-[current=page]:bg-primary-soft aria-[current=page]:text-primary-ink aria-[current=page]:hover:bg-none aria-[current=page]:active:bg-none';
  return (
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
            {TABS.map(({ tab: value, search, label }) => (
              <Link
                key={label}
                to="/settings/plugins"
                search={{ tab: search }}
                // By the tab shown, whichever address shows it. Never by the
                // address alone: Installed's is also the start of Library's.
                activeOptions={{ exact: true }}
                aria-current={value === tab ? 'page' : undefined}
                className={tabClass}
              >
                {label}
              </Link>
            ))}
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
  );
}
