import type { LinkablePage } from '@wikistow/client';
import { Check } from 'lucide-react';
import { Name, plainText } from '@/components/name';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { folderPath } from './link-model';
import { Trans } from 'react-i18next';
import { useT } from '../../i18n';

/**
 * Ask which page an ambiguous link means: every page with its title, by
 * where it sits. The pick is saved in the page's link table, so the link
 * keeps going there. A page not everyone who can open this one can open
 * can't be named, and is shown but can't be picked.
 */
export function LinkChooser({
  link,
  candidates,
  chosen,
  allowed,
  onPick,
  onOpenChange,
}: {
  link: { key: string; target: string } | null;
  candidates: readonly LinkablePage[];
  chosen: string | null;
  allowed: ReadonlySet<string> | null;
  onPick: (pageId: string) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT('editor');
  return (
    <Dialog open={link !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans
              t={t}
              i18nKey="links.chooser.title"
              // A name, as `Name` draws one: its own direction, as plain text.
              values={{ target: plainText(link?.target ?? '') }}
              components={{ 1: <bdi /> }}
            />
          </DialogTitle>
          <DialogDescription>{t('links.chooser.description')}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-1.5">
          {candidates.map((page) => {
            const blocked = allowed !== null && !allowed.has(page.id);
            const picked = page.id === chosen;
            return (
              <li key={page.id}>
                <button
                  type="button"
                  disabled={blocked}
                  aria-pressed={picked}
                  onClick={() => onPick(page.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-control border px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-60',
                    // The chosen page's colours sit near 4.5:1, so it takes no tint.
                    picked
                      ? 'border-primary bg-primary-soft text-primary-ink'
                      : 'enabled:hover:tint enabled:active:tint-strong',
                  )}
                >
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-bold">
                      <Name>{page.title ?? ''}</Name>
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      <Name>{folderPath(page)}</Name>
                    </span>
                    {blocked && (
                      <span className="text-xs text-muted-foreground">
                        {t('links.chooser.blocked')}
                      </span>
                    )}
                  </span>
                  {picked && <Check className="size-4 shrink-0" strokeWidth={2} />}
                </button>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
