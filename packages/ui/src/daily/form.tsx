import {
  type ClientContext,
  type DailyNotes,
  type FolderId,
  type PageId,
  type SpaceId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { submitData } from '@/components/form/submit';
import { failedToLoad, LoadFailed } from '@/components/load-failed';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Picker } from '@/components/ui/picker';
import { ErrorLine, useAction } from '@/components/use-action';
import { cn } from '@/lib/utils';
import { samePlace, type ClipPlace } from '../clip/clip-places';
import { changeAccountSettings, useAccountSettings } from '../data/account-settings';
import { loadPlaces } from '../data/places';
import { treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';
import { PLAIN } from '../vault/store';
import { templatesOf } from './model';

const placeKey = ({ spaceId, folderId }: { spaceId: string; folderId: string | null }) =>
  `${spaceId}/${folderId ?? ''}`;

const placeName = ({ path }: ClipPlace) => path.map(plainText).join(' › ');

/** No template, as the Picker's values are never empty. */
const NONE = 'none';

/**
 * Where daily notes go and which template they start from (#1734), for the
 * first use and for Settings: every folder the person can add pages to, and
 * the templates of the space it is in. `onSaved` once it is kept.
 */
export function DailyNotesForm({
  ctx,
  templateGone = false,
  submit,
  onSaved,
}: {
  ctx: ClientContext;
  /** The template chosen before is gone: none is chosen then, until the person picks another. */
  templateGone?: boolean;
  /** What the button says. */
  submit: string;
  onSaved: () => void;
}) {
  // What waits on this device is read a moment after an unlock: a choice
  // made there is then the one shown.
  const { dailyNotes, ready } = useAccountSettings(ctx);
  const { t } = useT('shell');
  if (!ready) return <p className="text-sm text-muted-foreground">{t('daily.form.loading')}</p>;
  const choice = dailyNotes && templateGone ? { ...dailyNotes, template: null } : dailyNotes;
  return <ChooseFolder ctx={ctx} choice={choice} submit={submit} onSaved={onSaved} />;
}

function ChooseFolder({
  ctx,
  choice,
  submit,
  onSaved,
}: {
  ctx: ClientContext;
  choice: DailyNotes | null;
  submit: string;
  onSaved: () => void;
}) {
  const { t } = useT('shell');
  const id = useId();
  const queryClient = useQueryClient();
  const { busy, error, run } = useAction();
  const loaded = useQuery({
    queryKey: [PLAIN, 'daily-places'],
    queryFn: () => loadPlaces(queryClient, ctx),
    staleTime: 0,
    gcTime: 0,
  });
  const [picked, setPicked] = useState<{ spaceId: SpaceId; folderId: FolderId | null } | null>(
    choice,
  );
  const [template, setTemplate] = useState(choice?.template ?? null);
  const [filter, setFilter] = useState('');
  const places = loaded.data?.places ?? [];
  const needle = filter.trim().toLowerCase();
  const shown = places.filter((place) => placeName(place).toLowerCase().includes(needle));
  // One gone since it was chosen isn't taken for a choice.
  const place = picked && places.find((each) => samePlace(each, picked));

  if (!loaded.data) {
    return failedToLoad(loaded) ? (
      <LoadFailed message={t('daily.form.loadFailed')} queries={[loaded]} />
    ) : (
      <p className="text-sm text-muted-foreground">{t('daily.form.loading')}</p>
    );
  }
  return (
    <form
      className="grid gap-4"
      onSubmit={submitData(async () => {
        if (!place) return;
        const { spaceId, folderId } = place;
        const saved = await run(() =>
          changeAccountSettings(ctx, {
            kind: 'daily-notes',
            dailyNotes: { spaceId, folderId, template },
          }),
        );
        if (saved) onSaved();
      })}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-find`}>{t('daily.form.folder')}</Label>
        <Input
          id={`${id}-find`}
          placeholder={t('daily.form.find')}
          autoFocus
          disabled={busy}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        {/* In the form's flow, as the template dialog's list, so its scrolling can't cut it off. */}
        <div
          role="radiogroup"
          aria-label={t('daily.form.folders')}
          className="grid max-h-48 gap-0.5 overflow-y-auto rounded-control border border-input p-1"
        >
          {shown.length === 0 && (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              {places.length === 0 ? t('daily.form.nowhere') : t('daily.form.noMatch')}
            </p>
          )}
          {shown.map((each) => (
            <label
              key={placeKey(each)}
              className={cn(
                'relative flex cursor-pointer items-center rounded-row px-2 py-1.5 text-sm hover:tint has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                each === place && 'bg-primary-soft text-primary-ink',
              )}
            >
              <input
                type="radio"
                name={`${id}-place`}
                className="sr-only"
                disabled={busy}
                checked={each === place}
                onChange={() => setPicked(each)}
              />
              <span className="min-w-0 truncate">{placeName(each)}</span>
            </label>
          ))}
        </div>
        {loaded.data.unread.size > 0 && (
          <p className="text-xs text-muted-foreground">{t('daily.form.unread')}</p>
        )}
      </div>
      {place && (
        <ChooseTemplate
          key={place.spaceId}
          ctx={ctx}
          spaceId={place.spaceId}
          template={template}
          disabled={busy}
          onChange={setTemplate}
        />
      )}
      <ErrorLine error={error} />
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || !place}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

/** The space's templates, and the one chosen, which may be in another space, or none. */
function ChooseTemplate({
  ctx,
  spaceId,
  template,
  disabled,
  onChange,
}: {
  ctx: ClientContext;
  spaceId: SpaceId;
  template: DailyNotes['template'];
  disabled: boolean;
  onChange: (template: DailyNotes['template']) => void;
}) {
  const { t } = useT('shell');
  const tree = useQuery(treeQuery(ctx, spaceId));
  const elsewhere = template !== null && template.spaceId !== spaceId;
  const other = useQuery({
    ...treeQuery(ctx, template?.spaceId ?? spaceId),
    enabled: elsewhere,
  });
  const templates = useMemo(() => (tree.data ? templatesOf(tree.data) : []), [tree.data]);
  const chosen = template && templates.some(({ page }) => page.id === template.pageId);
  const title = other.data?.pages.find((page) => page.id === template?.pageId)?.title;
  const options = [
    { value: NONE, label: t('daily.form.noTemplate') },
    ...templates.map(({ page, label }) => ({ value: page.id as string, label })),
    // Kept until another is chosen, though the list has it no more.
    ...(template && !chosen
      ? [
          {
            value: template.pageId as string,
            label: title ? plainText(title) : t('daily.form.templateElsewhere'),
          },
        ]
      : []),
  ];
  return (
    <div className="grid gap-1.5">
      <Label>{t('daily.form.template')}</Label>
      <Picker
        label={t('daily.form.template')}
        disabled={disabled}
        value={template?.pageId ?? NONE}
        options={options}
        onChange={(value) => {
          if (value === NONE) onChange(null);
          else if (value !== template?.pageId) onChange({ spaceId, pageId: value as PageId });
        }}
      />
      <p className="text-xs text-muted-foreground">
        {tree.data && templates.length === 0
          ? shellText('daily.form.noTemplates')
          : t('daily.form.templateNote')}
      </p>
    </div>
  );
}
