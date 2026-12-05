import { useEffect, useState, useSyncExternalStore } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useT } from '../i18n';
import { pageTitle } from '../shell/sidebar';
import { pluginTrashPrompts } from './trash-prompts';

/** The request asked now, if any: one prompt listing every page it would move to the trash. */
export function PluginTrashPrompt() {
  const asked = useSyncExternalStore(pluginTrashPrompts.subscribe, pluginTrashPrompts.current);
  const count = asked?.pages.length ?? 0;
  const { t } = useT('plugins');
  return (
    <Dialog open={asked !== null} onOpenChange={(open) => !open && asked?.answer(false)}>
      {asked && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('trash.title', { count })}</DialogTitle>
            <DialogDescription>
              <Trans
                t={t}
                i18nKey="trash.asks"
                count={count}
                components={{ 1: <Name>{asked.plugin}</Name> }}
              />
            </DialogDescription>
          </DialogHeader>
          <ul
            aria-label={t('trash.list')}
            className="grid max-h-64 list-disc gap-1 overflow-y-auto pl-5 text-sm"
          >
            {/* Titles may repeat: each in the plugin's order. */}
            {asked.pages.map(({ title, folders }, i) => (
              <li key={`${i}`}>
                <Name>{pageTitle(title)}</Name>
                {folders.length > 0 && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    <Name>
                      {folders.map((name) => name || t('trash.unreadableFolder')).join(' / ')}
                    </Name>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <Answers key={asked.id} count={count} answer={asked.answer} />
        </DialogContent>
      )}
    </Dialog>
  );
}

/** How long a new request's buttons wait, so a click meant for the one before can't answer it. */
const SETTLE_MS = 600;

/** Keep or Move to trash, for one request: drawn afresh for each, waiting `SETTLE_MS` first. */
function Answers({ count, answer }: { count: number; answer: (agreed: boolean) => void }) {
  const { t } = useT('plugins');
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <DialogFooter>
      <Button variant="outline" disabled={!settled} onClick={() => answer(false)}>
        {t('trash.keep', { count })}
      </Button>
      <Button variant="destructive" disabled={!settled} onClick={() => answer(true)}>
        {t('trash.move')}
      </Button>
    </DialogFooter>
  );
}
