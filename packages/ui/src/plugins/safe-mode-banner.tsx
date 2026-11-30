import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { useAppPlugins } from './app-plugins';
import { usePlugins } from './runtime';

/**
 * Says the app (or, in a browser, this tab) runs without plugins, drawn by
 * the app itself so no plugin can hide it, with the way to Settings →
 * Installed, where each plugin can be turned off or removed.
 */
export function SafeModeBanner() {
  const { safeMode } = usePlugins();
  const { runtime } = useAppPlugins();
  if (!safeMode) return null;
  return (
    <div
      role="status"
      data-region="safe-mode"
      className="fixed right-4 bottom-4 z-50 flex max-[899px]:left-4 flex-wrap items-center gap-2 rounded-card bg-card px-4 py-2 text-sm shadow-card"
    >
      <strong>Safe mode:</strong> plugins are off.
      <Button asChild size="sm" variant="outline">
        <Link to="/settings/installed">Manage plugins</Link>
      </Button>
      <Button size="sm" variant="outline" onClick={() => void runtime.setSafeMode(false)}>
        Turn plugins back on
      </Button>
    </div>
  );
}

/** Says safe mode is on, with the way out, in Settings where the installed plugins are listed. */
export function SafeModeNotice() {
  const { runtime: pluginRuntime } = useAppPlugins();
  const { safeMode } = usePlugins();
  if (!safeMode) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      Safe mode: no plugins are running.
      <Button size="sm" variant="outline" onClick={() => void pluginRuntime.setSafeMode(false)}>
        Turn plugins back on
      </Button>
    </div>
  );
}
