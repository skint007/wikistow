import type { ClientContext, DailyNotes } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { plainText } from '@/components/name';
import { useAccountSettings } from '../data/account-settings';
import { treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { folderPath, foldersById } from '../lib/folder-paths';
import { Explanation, FormRow, SettingRow, useOpenedRow } from '../settings/rows';
import { nameOf } from '../sharing/names';
import { useVault } from '../vault/store';
import { DailyNotesForm } from './form';

/** Where daily notes go, and the template they start from (#1734): sealed, so shown once the vault is open. */
export function DailyNotesRow() {
  const { t } = useT('settings');
  const vault = useVault();
  return vault.status === 'unlocked' ? (
    <Unlocked ctx={vault.ctx} />
  ) : (
    <SettingRow id="daily-notes" state={t('pages.dailyNotes.locked')} />
  );
}

function Unlocked({ ctx }: { ctx: ClientContext }) {
  const { t } = useT('settings');
  const { setOpen } = useOpenedRow();
  const { dailyNotes, ready } = useAccountSettings(ctx);
  return (
    <FormRow
      id="daily-notes"
      offline
      {...(!dailyNotes && { label: t('pages.dailyNotes.choose') })}
      state={
        dailyNotes ? <Chosen ctx={ctx} choice={dailyNotes} /> : ready && t('pages.dailyNotes.none')
      }
    >
      <div className="grid max-w-md gap-4">
        <Explanation of="daily-notes" />
        <DailyNotesForm
          ctx={ctx}
          submit={t('pages.dailyNotes.save')}
          onSaved={() => setOpen(null)}
        />
      </div>
    </FormRow>
  );
}

/** The choice in words: the folder by its path, then the template. */
function Chosen({ ctx, choice }: { ctx: ClientContext; choice: DailyNotes }) {
  const { t } = useT('settings');
  const { data: tree, isError } = useQuery(treeQuery(ctx, choice.spaceId));
  const from = choice.template;
  const { data: other } = useQuery({
    ...treeQuery(ctx, from?.spaceId ?? choice.spaceId),
    enabled: from !== null,
  });
  if (!tree) return isError ? t('pages.dailyNotes.unread') : null;
  const { folderId } = choice;
  const folders = foldersById(
    tree.folders.map(({ id, parentId, metadata }) => ({ id, parentId, name: nameOf(metadata) })),
  );
  // Moved to another space, or gone: the next Today's note finds out which.
  if (folderId !== null && !folders.has(folderId)) return t('pages.dailyNotes.missing');
  const space = nameOf(tree.space?.metadata);
  const folder = [...(space === null ? [] : [space]), ...folderPath(folders, folderId)]
    .map(plainText)
    .join(' › ');
  const title = from && other?.pages.find((page) => page.id === from.pageId)?.title;
  return title
    ? t('pages.dailyNotes.withTemplate', { folder, template: plainText(title) })
    : folder;
}
