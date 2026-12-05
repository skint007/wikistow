import { groupOperations, sharingOperations, type FolderId, type SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Folder } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { runCommand } from '../commands/command';
import { createShare } from '../commands/sharing-commands';
import { groupsQuery, refreshAccess } from '../data/queries';
import { useT } from '../i18n';
import { pageTitle } from '../shell/sidebar';
import { PLAIN, useClient } from '../vault/store';
import { useOwnerRequirements } from './owner-standing';
import type { KeyOutcome } from './key-change';
import { sharingMessage } from './messages';
import { groupName, peopleIn } from './groups';
import { ACCESS_LABELS, grantOf, historyNotice, type Access } from './model';
import { nameOf } from './names';
import { describePerson, type Person } from './people';
import { PersonFinder, type Found } from './person-finder';
import { NewMark } from './new-mark';
import { Named } from './text';
import { ErrorLine, useAction } from '@/components/use-action';
import { UnreadableCommentFix } from '../comments/unreadable';

type Preview = sharingOperations.SharePreview;

/** Who the first share is with: a person, or one of the space's groups. */
type Chosen =
  | { kind: 'person'; found: Found }
  | { kind: 'group'; group: groupOperations.Group; access: Access };

/**
 * The first share of a folder or space (protocol sections 6.7 and 7.3):
 * find a person or pick a group, look over everything that will be shared
 * with them, then share. Milestone 1 spaces take the same path. Once
 * shared, the dialog shows the access list.
 */
export function FirstShare({
  spaceId,
  rootId,
  ownerIds,
  review,
}: {
  spaceId: SpaceId;
  rootId: FolderId | null;
  ownerIds: ReadonlySet<string>;
  review: (person: Person) => Promise<KeyOutcome>;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const { data: groups } = useQuery(groupsQuery(ctx, spaceId));
  const [chosen, setChosen] = useState<Chosen | null>(null);
  if (!chosen) {
    return (
      <PersonFinder
        submitLabel={t('firstShare.next')}
        review={review}
        groups={
          groups?.groups
            .filter((g) => g.name)
            .map((g) => ({ groupId: g.groupId, name: groupName(g), people: peopleIn(g).length })) ??
          []
        }
        onGroup={(groupId, access) => {
          const group = groups?.groups.find((g) => g.groupId === groupId);
          if (group) setChosen({ kind: 'group', group, access });
        }}
        exclude={(person) =>
          ownerIds.has(person.id) ? (
            <Trans
              t={t}
              i18nKey="firstShare.ownsAlready"
              components={{ name: <Named text={person.name} /> }}
            />
          ) : null
        }
        onFound={(found) => setChosen({ kind: 'person', found })}
      />
    );
  }
  return (
    <ConfirmShare
      spaceId={spaceId}
      rootId={rootId}
      chosen={chosen}
      onBack={() => setChosen(null)}
    />
  );
}

/**
 * A group's people as the preview lists them, by label, each marked if
 * they would wait for keys: their key changed and nobody confirmed it.
 */
function GroupPeople({ spaceId, group }: { spaceId: SpaceId; group: groupOperations.Group }) {
  const { t } = useT('sharing');
  const ctx = useClient();
  // Loaded again as it shows, since sharing seals to the group's people as they are then.
  const { data } = useQuery({ ...groupsQuery(ctx, spaceId), refetchOnMount: 'always' });
  const members = peopleIn(data?.groups.find((g) => g.groupId === group.groupId) ?? group);
  if (members.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('firstShare.emptyGroup')}</p>;
  }
  return (
    <ul className="grid gap-1 text-sm">
      {members.map((member) => {
        const who = describePerson(ctx, member.identity.id, member);
        const waits = who.status === 'changed' || who.status === 'declined';
        return (
          <li key={who.id} className="flex flex-wrap justify-between gap-x-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">
                <Name>{who.name}</Name>
              </span>
              {who.status === 'new' && (
                <span className="shrink-0">
                  <NewMark />
                </span>
              )}
            </span>
            {waits && <span className="text-destructive">{t('firstShare.waitsKey')}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function ConfirmShare({
  spaceId,
  rootId,
  chosen,
  onBack,
}: {
  spaceId: SpaceId;
  rootId: FolderId | null;
  chosen: Chosen;
  onBack: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { busy, error, failure, run } = useAction(sharingMessage);
  const [records, setRecords] = useState<number | null>(null);
  // Looked over afresh every time: it is what the owner confirms.
  const preview = useQuery({
    queryKey: [PLAIN, 'share-preview', spaceId, rootId],
    queryFn: () => sharingOperations.previewShare(ctx, { spaceId, rootId }),
    staleTime: 0,
    gcTime: 0,
  });
  const access = chosen.kind === 'person' ? chosen.found.access : chosen.access;
  // Who gets it, as the preview's last line names them.
  const whom = chosen.kind === 'person' ? chosen.found.person.name : groupName(chosen.group);
  const unreadable = preview.data ? unreadableIn(preview.data) : 0;

  const share = (shown: Preview) =>
    run(async () => {
      setRecords(0);
      try {
        await runCommand(
          createShare,
          chosen.kind === 'person'
            ? {
                preview: shown,
                people: [{ person: chosen.found.person.entry, ...grantOf(access) }],
              }
            : { preview: shown, groups: [{ groupId: chosen.group.groupId, ...grantOf(access) }] },
          {
            satisfies,
            ctx,
            onProgress: ({ records: done }) => setRecords(done),
          },
        );
      } finally {
        setRecords(null);
      }
      await refreshAccess(queryClient, ctx);
    });

  return (
    <div className="grid gap-4">
      {chosen.kind === 'person' ? (
        <>
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey={
                chosen.found.person.email ? 'firstShare.withPersonEmail' : 'firstShare.withPerson'
              }
              values={{ access: ACCESS_LABELS[access] }}
              components={{
                strong: <strong />,
                muted: <span className="text-muted-foreground" />,
                name: <Named text={chosen.found.person.name} />,
                email: <Named text={chosen.found.person.email ?? ''} />,
              }}
            />{' '}
            {chosen.found.person.status === 'new' && <NewMark />}
          </p>
          <p className="rounded-control bg-muted p-3 text-sm">
            <Trans
              t={t}
              i18nKey={historyNotice(access)}
              components={{ name: <Named text={chosen.found.person.name} /> }}
            />
          </p>
        </>
      ) : (
        <>
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey="firstShare.withGroup"
              values={{ access: ACCESS_LABELS[access] }}
              components={{ strong: <strong />, name: <Named text={groupName(chosen.group)} /> }}
            />
          </p>
          <section aria-label={t('firstShare.whoGets')} className="grid gap-2">
            <h3 className="text-sm font-bold text-subtle-foreground">{t('firstShare.whoGets')}</h3>
            <GroupPeople spaceId={spaceId} group={chosen.group} />
          </section>
          <p className="rounded-control bg-muted p-3 text-sm">{t('groups.historyNotice')}</p>
        </>
      )}
      <section aria-label={t('firstShare.what')} className="grid gap-2">
        <h3 className="text-sm font-bold text-subtle-foreground">{t('firstShare.what')}</h3>
        {preview.error && <ErrorLine error={sharingMessage(preview.error)} />}
        {preview.data ? (
          <PreviewTree preview={preview.data} />
        ) : (
          !preview.error && (
            <p className="text-sm text-muted-foreground">{t('firstShare.listing')}</p>
          )
        )}
        {unreadable > 0 && (
          <p role="alert" className="text-sm text-destructive">
            {unreadable === 1
              ? t('firstShare.unreadableOne')
              : t('firstShare.unreadable', { count: unreadable })}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          <Trans
            t={t}
            i18nKey="firstShare.checkList"
            components={{ name: <Named text={whom} /> }}
          />
        </p>
      </section>
      {records !== null && (
        <p role="status" className="text-sm font-bold">
          {t('firstShare.sharing', { count: records })}
        </p>
      )}
      <ErrorLine error={error} />
      <UnreadableCommentFix failure={failure} spaceId={spaceId} />
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          {t('firstShare.back')}
        </Button>
        <Button
          disabled={busy || !preview.data || unreadable > 0}
          onClick={() => preview.data && void share(preview.data)}
        >
          {t('firstShare.share')}
        </Button>
      </DialogFooter>
    </div>
  );
}

// Folders with a name this app couldn't open, and pages with no title it could read.
const unreadableIn = ({ folders, pages }: Preview) =>
  folders.filter((f) => nameOf(f.metadata) === null).length +
  pages.filter((p) => p.title === null).length;

/** The previewed folders and pages, nested as the server's tree has them. */
export function PreviewTree({ preview }: { preview: Preview }) {
  const { t } = useT('sharing');
  const { rootId, folders, pages } = preview;
  const walk = (parentId: string | null, depth: number): ReactNode[] => [
    ...folders
      .filter((f) => f.parentId === parentId && f.id !== rootId)
      .map((f) => (
        <li key={f.id} className="grid gap-1">
          <Item depth={depth} kind="folder" name={nameOf(f.metadata)} />
          <ul className="grid gap-1">{walk(f.id, depth + 1)}</ul>
        </li>
      )),
    ...pages
      .filter((p) => p.parentId === parentId)
      .map((p) => (
        <li key={p.id}>
          <Item depth={depth} kind="page" name={p.title === null ? null : pageTitle(p.title)} />
        </li>
      )),
  ];
  const root = rootId === null ? null : folders.find((f) => f.id === rootId);
  const items = walk(rootId, root ? 1 : 0);
  return (
    <ul className="grid max-h-56 gap-1 overflow-y-auto rounded-control border p-2 text-sm">
      {root && (
        <li>
          <Item depth={0} kind="folder" name={nameOf(root.metadata)} />
        </li>
      )}
      {items}
      {!root && items.length === 0 && (
        <li className="text-muted-foreground">{t('firstShare.nothingYet')}</li>
      )}
    </ul>
  );
}

function Item({
  depth,
  kind,
  name,
}: {
  depth: number;
  kind: 'folder' | 'page';
  name: string | null;
}) {
  const { t } = useT('sharing');
  const Icon = kind === 'folder' ? Folder : FileText;
  return (
    <span className="flex items-center gap-1.5" style={{ paddingLeft: `${depth * 16}px` }}>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      {name !== null ? (
        <Name>{name}</Name>
      ) : (
        <span className="font-bold text-destructive">
          {kind === 'folder' ? t('names.unreadableFolder') : t('firstShare.unreadablePage')}
        </span>
      )}
    </span>
  );
}
