import { notesBeside, type PageId, type SpaceId } from '@wikistow/client';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import { useAccountSettings } from '../data/account-settings';
import { useT } from '../i18n';
import { useClient } from '../vault/store';

type Listed = { id: PageId; parentId: string | null; title: string | null };

/**
 * On a daily note: the notes of the day before and the day after, where
 * there are any, and another of the same day, as two devices that were both
 * offline make (#1734). Nothing on any other page.
 */
export function BesideNote({
  page,
  pages,
}: {
  page: { spaceId: SpaceId; pageId: PageId };
  /** The space's pages as its tree lists them, once loaded. */
  pages: readonly Listed[] | undefined;
}) {
  const { t } = useT('shell');
  const { dailyNotes } = useAccountSettings(useClient());
  const { spaceId, pageId } = page;
  const beside = useMemo(
    () => (pages ? notesBeside(pages, dailyNotes, { spaceId, pageId }) : null),
    [pages, dailyNotes, spaceId, pageId],
  );
  if (!beside) return null;
  const { before, after, same } = beside;
  if (before.length + after.length + same.length === 0) return null;
  const link = 'inline-flex items-center gap-1 rounded-row text-primary-ink hover:underline';
  const to = (id: PageId) =>
    ({ to: '/s/$spaceId/p/$pageId', params: { spaceId, pageId: id } }) as const;
  return (
    <nav aria-label={t('daily.beside.label')} className="grid gap-2 text-sm">
      {before.length + after.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <span className="flex flex-wrap gap-x-4">
            {before.map((note) => (
              <Link
                key={note.id}
                {...to(note.id)}
                aria-label={t('daily.beside.before', { day: note.title?.trim() })}
                className={link}
              >
                <ChevronLeft aria-hidden className="size-4" strokeWidth={1.75} />
                {note.title?.trim()}
              </Link>
            ))}
          </span>
          <span className="flex flex-wrap gap-x-4">
            {after.map((note) => (
              <Link
                key={note.id}
                {...to(note.id)}
                aria-label={t('daily.beside.after', { day: note.title?.trim() })}
                className={link}
              >
                {note.title?.trim()}
                <ChevronRight aria-hidden className="size-4" strokeWidth={1.75} />
              </Link>
            ))}
          </span>
        </div>
      )}
      {same.length > 0 && (
        <p className="flex flex-wrap gap-x-3 rounded-control bg-muted px-3 py-2">
          <span>{t('daily.beside.same')}</span>
          {same.map((note) => (
            <Link key={note.id} {...to(note.id)} className={link}>
              {t('daily.beside.openOther')}
            </Link>
          ))}
        </p>
      )}
    </nav>
  );
}
