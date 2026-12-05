import { useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ariaShortcut, shortcutLabel } from '@/lib/shortcuts';
import { ScopePill } from '../settings/rows';
import { isApple } from '../shell/search-model';
import { PaneCard } from './installed-parts';
import { pluginName } from './places';
import { usePlugins } from './runtime';
import {
  pluginShortcuts,
  normalShortcut,
  shortcutOf,
  shortcutProblem,
  usePluginShortcuts,
  type CommandKey,
} from './shortcuts';
import { ErrorLine } from '@/components/use-action';
import { desktop } from '../desktop';
import { useT } from '../i18n';

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS']);

/**
 * The shortcuts of a running plugin's commands, in its pane in Settings →
 * Installed (#404): each command with its keys, **Set** to press new ones
 * and **Clear**. Keys the app or another command already uses are refused,
 * saying whose they are. Kept on this device (`pluginShortcuts`). A kept
 * shortcut of a command it hasn't registered now is listed to clear, as
 * it still holds its keys. Nothing shows while the plugin registers no
 * command and keeps none, as while it is off.
 */
export function CommandShortcuts({ pluginId }: { pluginId: string }) {
  const { t } = useT('plugins');
  const { commands, plugins } = usePlugins();
  const shortcuts = usePluginShortcuts();
  const [recording, setRecording] = useState<string | null>(null);
  const [problem, setProblem] = useState<{
    commandId: string;
    message: string;
    /** Keys kept for a command not running here, which pressing again takes. */
    keys?: string;
  } | null>(null);
  const own = commands.filter((command) => command.pluginId === pluginId);
  // Every shortcut kept on this device, so none is given twice: a running
  // command's is refused; one kept for a command not running here (its
  // plugin off, removed, loaded in another tab, or one it registers only
  // at times) is said, and pressing it again takes it.
  const kept = Object.entries(shortcuts).flatMap(([at, keys]) => {
    const slash = at.indexOf('/');
    const [of, commandId] = [at.slice(0, slash), at.slice(slash + 1)];
    if (slash < 0) return [];
    const running = commands.find((each) => each.pluginId === of && each.id === commandId);
    const title = `${pluginName(plugins, of)}: ${running?.title ?? commandId}`;
    return [{ pluginId: of, commandId, title, keys, running: running !== undefined }];
  });
  // This plugin's that no command of it has now, to clear here: one renamed by an update, say.
  const unregistered = kept.filter((each) => each.pluginId === pluginId && !each.running);
  if (own.length === 0 && unregistered.length === 0) return null;
  const name = pluginName(plugins, pluginId);

  const pressed = (command: CommandKey, event: KeyboardEvent<HTMLButtonElement>) => {
    if (MODIFIER_KEYS.has(event.key)) return;
    // Not the app's own key, nor a plugin's, while it is pressed here.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setRecording(null);
      return;
    }
    const keys = shortcutOf(event.nativeEvent, isApple());
    const running = kept.filter((each) => each.running);
    const message = keys
      ? shortcutProblem(keys, command, running, shortcutLabel)
      : t('commandKeys.badKey');
    if (message || !keys) {
      setProblem({ commandId: command.commandId, message: message ?? '' });
      return;
    }
    const normal = normalShortcut(keys);
    const holder = kept.find(
      (each) =>
        normalShortcut(each.keys) === normal &&
        (each.pluginId !== command.pluginId || each.commandId !== command.commandId),
    );
    const again = problem?.commandId === command.commandId && problem.keys === normal;
    if (holder && !again) {
      setProblem({
        commandId: command.commandId,
        keys: normal,
        message: t('commandKeys.keptFor', { keys: shortcutLabel(normal), title: holder.title }),
      });
      return;
    }
    pluginShortcuts.set(command, keys, holder);
    setProblem(null);
    setRecording(null);
  };

  return (
    <PaneCard
      title={t('commandKeys.title')}
      label={t('commandKeys.label', { name })}
      pill={<ScopePill>{desktop ? t('pane.thisComputer') : t('pane.thisBrowser')}</ScopePill>}
    >
      <ul className="grid gap-1.5">
        {own.map((command) => {
          const key: CommandKey = { pluginId, commandId: command.id };
          const keys = shortcuts[`${pluginId}/${command.id}`];
          const listening = recording === command.id;
          return (
            <li key={command.id} className="grid gap-1">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">{command.title}</span>
                {listening ? (
                  <Button
                    size="sm"
                    variant="outline"
                    // Focused at once, to hear the keys pressed next.
                    autoFocus
                    aria-label={t('commandKeys.pressFor', { title: command.title })}
                    onKeyDown={(event) => pressed(key, event)}
                    onBlur={() => setRecording(null)}
                  >
                    {t('commandKeys.press')}
                  </Button>
                ) : (
                  <>
                    {keys === undefined ? (
                      <span className="text-muted-foreground">{t('commandKeys.none')}</span>
                    ) : (
                      <kbd
                        aria-keyshortcuts={ariaShortcut(keys)}
                        className="rounded-control border border-border px-1.5 font-mono text-xs"
                      >
                        {shortcutLabel(keys)}
                      </kbd>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={t('commandKeys.setFor', { title: command.title })}
                      onClick={() => {
                        setProblem(null);
                        setRecording(command.id);
                      }}
                    >
                      {t('commandKeys.set')}
                    </Button>
                    {keys !== undefined && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('commandKeys.clearFor', { title: command.title })}
                        onClick={() => pluginShortcuts.set(key, null)}
                      >
                        {t('commandKeys.clear')}
                      </Button>
                    )}
                  </>
                )}
              </div>
              <ErrorLine error={problem?.commandId === command.id && problem.message} />
            </li>
          );
        })}
        {unregistered.map(({ commandId, keys }) => (
          <li key={commandId} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 text-muted-foreground">
              {t('commandKeys.unregistered', { id: commandId })}
            </span>
            <kbd
              aria-keyshortcuts={ariaShortcut(keys)}
              className="rounded-control border border-border px-1.5 font-mono text-xs"
            >
              {shortcutLabel(keys)}
            </kbd>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('commandKeys.clearFor', { title: commandId })}
              onClick={() => pluginShortcuts.set({ pluginId, commandId }, null)}
            >
              {t('commandKeys.clear')}
            </Button>
          </li>
        ))}
      </ul>
    </PaneCard>
  );
}
