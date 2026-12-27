import type { spaceOperations, SpaceId, SpaceKeys } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { use, useRef, useState } from 'react';
import { Avatar } from '@/components/avatar';
import { Name } from '@/components/name';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArrowDownAZ,
  ChevronDown,
  Copy,
  Download,
  FolderInput,
  Palette,
  Share,
  ShieldAlert,
  Trash2,
  Upload,
  Users,
  UsersRound,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePaletteEntries } from '../commands/palette-entries';
import { createShare, deleteSpace } from '../commands/sharing-commands';
import { exportMarkdown, requirementsHere } from '../commands/ui-commands';
import { sharesQuery } from '../data/queries';
import { OwnerDialog, type OwnerAction } from '../sharing/owner-dialog';
import { askAgain, type OwnerStanding } from '../sharing/owner-standing';
import { peopleQuery } from '../sharing/people';
import { useClient } from '../vault/store';
import { controls, needsConnection, useAvailability, useNeedsConnection } from './availability';
import { useT } from '../i18n';
import { shellEnglish } from '../lib/shell-text';
import { SpaceIcon, SpaceLookDialog } from './space-look';
import { SpaceMoveOpener } from './space-moves';

/**
 * The sidebar's head: the space tile and name, and for owners, how many
 * people have access. Its menu exports the space, imports into it for those
 * who can publish there, and for owners changes its
 * name and look, shares it, shows its members or its groups, moves or
 * copies everything in it into another space (#339), or deletes it, unless
 * it is their home space.
 * A new owner who hasn't confirmed who added them gets a way back to that
 * question instead (section 6.5). Keyed by space, so a dialog open in one
 * space doesn't follow to the next. Someone who holds only folders of a
 * space sees no space name (section 7.7), just that the folders were
 * shared with them. The palette offers the menu's commands too. Where
 * the person stands as an owner, the space's keys and their home space
 * come from the sidebar, which read them before the header appeared.
 */
export function SpaceHeader({
  spaceId,
  standing,
  ownerKeys,
  homeId,
  name,
  metadata,
  onShare,
  onExport,
  onImport,
  onSortByName,
}: {
  spaceId: SpaceId;
  /** Where this person stands as an owner of the space (`useOwnerCheck`). */
  standing: OwnerStanding;
  /** The space's keys the owner check worked out, for an owner. */
  ownerKeys: SpaceKeys | undefined;
  /** This person's home space, null for none, undefined until known. */
  homeId: SpaceId | null | undefined;
  /** Null for someone who holds only folder shares in the space. */
  name: string | null;
  /** The space's own metadata, for its emoji and image; null when it failed its checks. */
  metadata: spaceOperations.LoadedMetadata | null | undefined;
  /** Unset when the space can't be shared whole, as when its own name failed its checks. */
  onShare: (() => void) | undefined;
  onExport: () => void;
  /** Unset for someone who can't edit and publish at the top of the space. */
  onImport: (() => void) | undefined;
  /** Sort by name, for an editor at the top of a space with an order of its own (#400). */
  onSortByName: (() => void) | undefined;
}) {
  const { t } = useT('shell');
  const ctx = useClient();
  const navigate = useNavigate();
  const owner = standing === 'owner';
  const [restyling, setRestyling] = useState(false);
  const [action, setAction] = useState<OwnerAction | null>(null);
  const moveSpace = use(SpaceMoveOpener);
  // Everything in the space's menu needs the server (ADR 0009, decision 8).
  const needs = useNeedsConnection();
  // What waits here for Sort by name of the space's top, which goes after it.
  const top = controls(needs.offline, useAvailability().toSort(spaceId, null));
  const deletable = owner && homeId !== undefined && homeId !== spaceId;
  const satisfies = requirementsHere({ owner });
  const waiting = needs.offline ? needsConnection() : null;
  const titled = (key: 'exportSpace' | 'shareSpace' | 'deleteSpace') => ({
    title: t(`spaceHeader.${key}`),
    english: shellEnglish(`spaceHeader.${key}`),
  });
  // Only from the sidebar shown: the wide layout's stays mounted, hidden, on phones.
  const shown = useRef<HTMLDivElement>(null);
  usePaletteEntries(
    [
      { command: exportMarkdown, satisfies, ...titled('exportSpace'), waiting, run: onExport },
      ...(onShare
        ? [{ command: createShare, satisfies, ...titled('shareSpace'), waiting, run: onShare }]
        : []),
      ...(deletable
        ? [
            {
              command: deleteSpace,
              satisfies,
              ...titled('deleteSpace'),
              waiting,
              run: () => setAction({ kind: 'delete' }),
            },
          ]
        : []),
    ],
    shown,
  );
  return (
    <div ref={shown} className="flex items-center gap-3 px-1">
      <span className="grid size-[38px] shrink-0 place-items-center overflow-hidden rounded-tile bg-linear-to-br from-primary-2 to-primary text-sm font-extrabold text-primary-foreground">
        {name === null ? (
          <Users className="size-4" strokeWidth={1.75} />
        ) : (
          <SpaceIcon metadata={metadata} name={name} />
        )}
      </span>
      <div className="grid min-w-0 flex-1">
        <h2 className="truncate text-base font-extrabold">
          {name === null ? t('spaceHeader.sharedWithYou') : <Name>{name}</Name>}
        </h2>
        {owner && ownerKeys && <MemberCount spaceId={spaceId} keys={ownerKeys} />}
        {standing === 'unconfirmed' && (
          <button
            type="button"
            onClick={() => askAgain(ctx, spaceId)}
            className="flex items-center gap-1 text-left text-xs font-bold text-primary-ink underline decoration-current/40 underline-offset-2 hover:decoration-current"
          >
            <ShieldAlert className="size-3.5 shrink-0" strokeWidth={1.75} />
            {t('spaceHeader.confirmAdder')}
          </button>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t('spaceHeader.menu')}
          className="grid size-8 shrink-0 place-items-center rounded-control text-muted-foreground hover:tint active:tint-strong"
        >
          <ChevronDown className="size-4" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {owner && (
            <>
              <DropdownMenuItem {...needs.select(() => setRestyling(true))}>
                <Palette strokeWidth={1.75} /> {t('spaceHeader.look')}
              </DropdownMenuItem>
              {onShare && (
                <DropdownMenuItem {...needs.select(onShare)}>
                  <Share strokeWidth={1.75} /> {t('spaceHeader.shareSpace')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                {...needs.select(
                  () => void navigate({ to: '/s/$spaceId/members', params: { spaceId } }),
                )}
              >
                <Users strokeWidth={1.75} /> {t('spaceHeader.members')}
              </DropdownMenuItem>
              <DropdownMenuItem
                {...needs.select(
                  () => void navigate({ to: '/s/$spaceId/groups', params: { spaceId } }),
                )}
              >
                <UsersRound strokeWidth={1.75} /> {t('spaceHeader.groups')}
              </DropdownMenuItem>
              {name !== null && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    {...needs.select(() => moveSpace({ spaceId, name, action: 'move', deletable }))}
                  >
                    <FolderInput strokeWidth={1.75} /> {t('spaceHeader.moveInto')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    {...needs.select(() => moveSpace({ spaceId, name, action: 'copy', deletable }))}
                  >
                    <Copy strokeWidth={1.75} /> {t('spaceHeader.copyInto')}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem {...needs.select(onExport)}>
            <Download strokeWidth={1.75} /> {t('spaceHeader.export')}
          </DropdownMenuItem>
          {onImport && (
            <DropdownMenuItem {...needs.select(onImport)}>
              <Upload strokeWidth={1.75} /> {t('spaceHeader.import')}
            </DropdownMenuItem>
          )}
          {onSortByName && (
            <DropdownMenuItem {...top.select('sort', onSortByName)}>
              <ArrowDownAZ strokeWidth={1.75} /> {t('spaceHeader.sortByName')}
            </DropdownMenuItem>
          )}
          {deletable && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                {...needs.select(() => setAction({ kind: 'delete' }))}
              >
                <Trash2 strokeWidth={1.75} /> {t('spaceHeader.deleteSpace')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <SpaceLookDialog spaceId={spaceId} open={restyling} onOpenChange={setRestyling} />
      <OwnerDialog
        spaceId={spaceId}
        action={action}
        onAction={setAction}
        onClose={() => setAction(null)}
      />
    </div>
  );
}

/**
 * Everyone with access to the space, owners included, as a count and a
 * stack of avatars; the owners as the space's `keys` list them.
 */
function MemberCount({ spaceId, keys }: { spaceId: SpaceId; keys: SpaceKeys }) {
  const { t } = useT('shell');
  const ctx = useClient();
  const { data: shares } = useQuery(sharesQuery(ctx, spaceId));
  const ids = [
    ...new Set([
      ...keys.listed.map((o) => o.identity.id),
      ...(shares?.flatMap((s) => s.members.map((m) => m.identityId)) ?? []),
    ]),
  ];
  const { data: people } = useQuery({ ...peopleQuery(ctx, ids), enabled: ids.length > 0 });
  if (!shares) return null;
  return (
    <Link
      to="/s/$spaceId/members"
      params={{ spaceId }}
      className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground hover:text-foreground"
    >
      <span aria-hidden className="flex -space-x-1.5">
        {ids.slice(0, 3).map((id) => {
          const person = people?.get(id);
          return (
            <Avatar
              key={id}
              name={person?.name ?? '?'}
              avatar={person?.avatar ?? null}
              letters={1}
              className="size-5 text-[9px] ring-2 ring-card"
            />
          );
        })}
      </span>
      <span className="underline decoration-current/40 underline-offset-2">
        {t('spaceHeader.people', { count: ids.length })}
      </span>
    </Link>
  );
}
