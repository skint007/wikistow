import type { InstalledPlugin } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useT } from '../i18n';
import { DeclaredSettings, type SaveFailures } from './declared-settings';
import { Place } from './places';
import { usePlugins } from './runtime';

/**
 * A plugin's own settings, for its pane in Settings → Installed: the
 * **Settings** button, the dialog it opens, and why saves failed once the
 * dialog has closed. The dialog holds the settings its manifest declares,
 * drawn by the app, then its own sections (`settings.section`), each saved
 * as it changes.
 *
 * `here` is false where another install of the ID runs instead: it has no
 * settings of its own. `asked` opens the dialog at once, as the plugin's
 * `navigate({ kind: 'settings' })` and the **_Plugin_ settings…** command
 * ask; `onAsked` then forgets the asking, so asking again opens it again.
 */
export function usePluginSettingsDialog(
  plugin: InstalledPlugin,
  {
    here = true,
    asked = false,
    onAsked,
  }: { here?: boolean; asked?: boolean; onAsked?: (() => void) | undefined },
) {
  const { t } = useT('plugins');
  const { manifest } = plugin;
  const { regions } = usePlugins();
  const [open, setOpen] = useState(false);
  // Why saves from its settings failed, kept here, as the dialog may have closed meanwhile.
  const failed = useState<SaveFailures>({});
  const opener = useRef<HTMLButtonElement>(null);
  const sections = here
    ? regions['settings.section'].filter(({ pluginId }) => pluginId === manifest.id)
    : [];
  const declared = here && (manifest.settings?.length ?? 0) > 0;
  const has = declared || sections.length > 0;
  // Asked for by the plugin: its sections come once it runs, so this may turn true later.
  const wanted = asked && has;
  // Closed for good when it has none left, as when the plugin stops, not only hidden.
  useEffect(() => {
    if (!has) setOpen(false);
  }, [has]);
  useEffect(() => {
    if (!wanted) return;
    // Where closing it goes back to, as when Settings opened it.
    opener.current?.focus({ preventScroll: true });
    setOpen(true);
    onAsked?.();
  }, [wanted]);
  return {
    /** Whether it has any settings to show now. */
    has,
    failures:
      !open &&
      Object.entries(failed[0]).map(([key, error]) => (
        <p key={key} role="alert" className="text-sm text-destructive">
          {t('settingsDialog.notSaved', { error })}
        </p>
      )),
    button: has && (
      <Button
        ref={opener}
        size="sm"
        variant="outline"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t('settingsDialog.open')}
      </Button>
    ),
    dialog: (
      <Dialog open={open && has} onOpenChange={setOpen}>
        <DialogContent className="grid gap-4" dialogClassName="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t('settingsDialog.title', { name: manifest.name })}</DialogTitle>
            <DialogDescription>{t('settingsDialog.note')}</DialogDescription>
          </DialogHeader>
          {declared && <DeclaredSettings plugin={plugin} failed={failed} />}
          <Place name="settings.section" pluginId={manifest.id} />
        </DialogContent>
      </Dialog>
    ),
  };
}
