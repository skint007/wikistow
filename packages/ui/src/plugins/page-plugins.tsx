import { Puzzle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { panelKey, pluginName, type OpenPanel } from './places';
import { useAppPlugins } from './app-plugins';
import { usePluginRuntime, usePlugins, type ShownPage } from './runtime';
import { desktop } from '../desktop';
import { useT } from '../i18n';
import { useNeedsConnection } from '../shell/availability';

/**
 * The page toolbar's plugin menu: each running plugin's commands, run on
 * the page shown, its panels, which `onOpenPanel` opens in the page's
 * `page.panel` place, and for each with settings (declared, or a
 * `settings.section`) a way to them. Nothing shows without any.
 */
export function PagePlugins({
  shown,
  onOpenPanel,
}: {
  shown: ShownPage;
  onOpenPanel: (panel: OpenPanel) => void;
}) {
  const runtime = usePluginRuntime();
  // The editor is the app's, in the workshop's preview too.
  const { openDraft } = useAppPlugins().runtime;
  const { commands, regions, plugins, safeMode } = usePlugins();
  const panels = regions['page.panel'];
  const sections = new Set(regions['settings.section'].map(({ pluginId }) => pluginId));
  const withSettings = safeMode
    ? []
    : plugins
        .map(({ plugin }) => plugin)
        .filter(
          ({ enabled, manifest }) =>
            enabled && ((manifest.settings?.length ?? 0) > 0 || sections.has(manifest.id)),
        );
  const [notice, setNotice] = useState<string | null>(null);
  const needs = useNeedsConnection();
  const { pageId, spaceId } = shown.page;

  // While the draft is open here, the app's plugins change it through the editor.
  const editing = shown.draft !== null;
  const { ready, flush, saved, fits, revise, selection, insert } = shown.draft ?? {};
  useEffect(() => {
    if (!editing || !ready || !flush || !saved || !fits || !revise || !selection || !insert) return;
    return openDraft({ spaceId, pageId }, { ready, flush, saved, fits, revise, selection, insert });
    // The editor's functions are new each render; the editor behind them isn't.
  }, [editing, spaceId, pageId]);

  const { t } = useT('plugins');
  const nameOf = (pluginId: string) => pluginName(plugins, pluginId);

  if (commands.length === 0 && panels.length === 0 && withSettings.length === 0) return null;
  // A browser's plugins load from the server; the desktop's run from disk (ADR 0009, decision 8).
  const select = (run: () => void) => (desktop ? { onSelect: run } : needs.select(run));
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={t('pageMenu.label')}>
            <Puzzle strokeWidth={1.75} />{' '}
            <span className="max-[899px]:sr-only">{t('pageMenu.label')}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label={t('pageMenu.label')}>
          {panels.length > 0 && <DropdownMenuLabel>{t('pageMenu.panels')}</DropdownMenuLabel>}
          {panels.map((panel) => (
            <DropdownMenuItem
              key={`${panel.pluginId}:${panel.id}`}
              {...select(() => onOpenPanel(panelKey(panel)))}
            >
              {panel.title}
            </DropdownMenuItem>
          ))}
          {panels.length > 0 && commands.length > 0 && <DropdownMenuSeparator />}
          {commands.length > 0 && <DropdownMenuLabel>{t('pageMenu.commands')}</DropdownMenuLabel>}
          {commands.map((command) => (
            <DropdownMenuItem
              key={`${command.pluginId}:${command.id}`}
              {...select(() => {
                setNotice(null);
                runtime.runCommand(command.pluginId, command.id, shown).catch((error: unknown) => {
                  const message = error instanceof Error ? error.message : t('pageMenu.itFailed');
                  setNotice(
                    t('pageMenu.commandFailed', {
                      name: nameOf(command.pluginId),
                      title: command.title,
                      message,
                    }),
                  );
                });
              })}
            >
              {command.title}
            </DropdownMenuItem>
          ))}
          {(panels.length > 0 || commands.length > 0) && withSettings.length > 0 && (
            <DropdownMenuSeparator />
          )}
          {/* Opening settings needs no connection, so it is never held offline. */}
          {withSettings.map(({ manifest }) => (
            <DropdownMenuItem
              key={`settings:${manifest.id}`}
              onSelect={() => {
                setNotice(null);
                runtime.openSettings(manifest.id).catch((error: unknown) => {
                  const message = error instanceof Error ? error.message : t('pageMenu.itFailed');
                  setNotice(t('pageMenu.settingsFailed', { name: manifest.name, message }));
                });
              }}
            >
              {t('pageMenu.settings', { name: manifest.name })}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {notice && (
        <p role="alert" className="basis-full text-sm text-destructive">
          {notice}{' '}
          <button type="button" className="underline" onClick={() => setNotice(null)}>
            {t('pageMenu.dismiss')}
          </button>
        </p>
      )}
    </>
  );
}
