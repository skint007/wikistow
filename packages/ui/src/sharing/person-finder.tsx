import {
  normalizeEmail,
  sharingOperations,
  type ClientContext,
  type Lookup,
} from '@wikistow/client';
import type { GroupId } from '@wikistow/contracts';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { ShieldAlert, Users } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { Avatar } from '@/components/avatar';
import { Name } from '@/components/name';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Picker } from '@/components/ui/picker';
import { PLAIN, useClient } from '../vault/store';
import { formatLocale, useT } from '../i18n';
import { needsKeyReview, type KeyOutcome } from './key-change';
import { sharingMessage } from './messages';
import { ACCESS_LABELS, isAccess, type Access } from './model';
import { NewMark } from './new-mark';
import { describePerson, type Person } from './people';
import { Named } from './text';
import { ErrorLine } from '@/components/use-action';

/** A person picked from the list or found by exact name or email, whose key may be sealed to. */
export type Found = { person: Person & { entry: Lookup }; access: Access };

/** The access choice, named `label`, by default "Access" in the language shown. */
export function AccessSelect({
  id,
  value,
  onChange,
  disabled,
  label,
  allowed,
}: {
  id: string;
  value: Access;
  onChange: (access: Access) => void;
  disabled?: boolean;
  label?: string;
  /** Only these choices, as for an agent, which never gets more than its person. */
  allowed?: readonly Access[];
}) {
  const { t } = useT('sharing');
  const options = Object.entries(ACCESS_LABELS).flatMap(([access, text]) =>
    isAccess(access) && (!allowed || allowed.includes(access))
      ? [{ value: access, label: text }]
      : [],
  );
  return (
    <Picker
      id={id}
      label={label ?? t('finder.access')}
      value={value}
      options={options}
      disabled={disabled}
      onChange={onChange}
      className="w-auto font-bold"
    />
  );
}

/** A group of the space that can be chosen instead of a person. */
export type GroupChoice = { groupId: GroupId; name: string; people: number };

// Everyone on the server who could be shared with. A minute old is fresh
// enough: someone missing can still be found by their whole name or email.
const serverPeopleQuery = (ctx: ClientContext) =>
  queryOptions({
    queryKey: [PLAIN, 'server-people'],
    queryFn: () => sharingOperations.listPeople(ctx),
    staleTime: 60_000,
  });

// As the server compares unique names: case ignored, each run of spaces one.
const plainName = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

const holds = (text: string | null, typed: string) =>
  text !== null && text.toLocaleLowerCase().includes(typed);

/**
 * Pick someone from the people on the server, or find them by the exact
 * name or email of their account (protocol section 7.3), as for someone who
 * chose not to be listed. The field filters the list by name or email. Pinned people show by their label, with Key changed
 * where it applies; anyone else by the directory's name and email, marked
 * new. The email a person was listed or found by travels with them, so a
 * key that differs from the pin or from that email's label is a key change,
 * which `review` must clear first. People `exclude` turns away, and
 * accounts without a vault yet, are listed with the reason and can't be
 * picked. With `withAccess`, the owner also picks their access. With
 * `groups`, the space's groups whose names hold what is typed are offered
 * beside it, and `onGroup` hears which one is chosen, with the access.
 */
export function PersonFinder({
  withAccess = true,
  exclude,
  submitLabel,
  review,
  onFound,
  groups = [],
  onGroup,
}: {
  withAccess?: boolean;
  groups?: readonly GroupChoice[];
  onGroup?: (groupId: GroupId, access: Access) => void;
  /** Why this person can't be chosen here, such as already having access; null if they can. */
  exclude?: (person: Person) => ReactNode;
  submitLabel: string;
  review: (person: Person) => Promise<KeyOutcome>;
  onFound: (found: Found) => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const id = useId();
  const listing = useQuery(serverPeopleQuery(ctx));
  const [access, setAccess] = useState<Access>('reader');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  // One pick at a time, even for a second click before `busy` renders.
  const looking = useRef(false);

  // Why `person` can't be picked here, or null if they can.
  const refusal = (person: Person): ReactNode => {
    if (person.self) return t('finder.self');
    if (person.nameless) {
      return person.pinnedKey ? t('finder.namelessPinned') : t('finder.nameless');
    }
    return exclude?.(person) ?? null;
  };

  const typed = plainName(query);
  const people = (listing.data?.people ?? [])
    .map((lookup) => describePerson(ctx, lookup.identity.id, lookup, lookup.foundBy))
    .filter((person) => holds(person.name, typed) || holds(person.email, typed))
    .sort((a, b) => a.name.localeCompare(b.name, formatLocale()));
  const withoutVault = (listing.data?.withoutVault ?? []).filter(
    (account) => holds(account.name, typed) || holds(account.email, typed),
  );
  const offered = onGroup
    ? groups.filter((group) => group.name.toLocaleLowerCase().includes(typed))
    : [];

  // Seal-ready `lookup`, once its person may be picked and any key change is
  // confirmed. `foundBy` is the email they were listed or found by.
  async function choose(lookup: Lookup) {
    const seen = () => describePerson(ctx, lookup.identity.id, lookup, lookup.foundBy);
    let person = seen();
    const why = refusal(person);
    if (why) {
      setError(why);
      return;
    }
    if (needsKeyReview(person)) {
      if ((await review(person)) !== 'confirmed') {
        setError(
          <Trans
            t={t}
            i18nKey="finder.notShared"
            components={{ name: <Named text={person.name} /> }}
          />,
        );
        return;
      }
      person = seen();
    }
    const { entry } = person;
    if (entry) onFound({ person: { ...person, entry }, access });
  }

  async function pick(find: () => Promise<Lookup | null>) {
    if (looking.current) return;
    looking.current = true;
    setBusy(true);
    setError(null);
    try {
      const lookup = await find();
      if (lookup) await choose(lookup);
    } catch (caught) {
      setError(sharingMessage(caught));
    } finally {
      looking.current = false;
      setBusy(false);
    }
  }

  // A plain submit handler, not a form action: React resets a form after
  // its action, which would clear the field after every failed lookup.
  // A whole email picks the listed person with it, or is looked up, for
  // someone the list missed. Other text picks the person or group with
  // exactly that name, or else whoever the server knows by it: "Ann Lee",
  // who isn't listed, must not come out as the listed Ann Leeson. Then it
  // picks the one person or group it matches.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    const [group] = offered;
    const isNamed = ({ name }: { name: string }) => plainName(name) === typed;
    const oneGroup = group && offered.length === 1 && people.length === 0 ? group : null;
    if (!text.includes('@') && oneGroup && isNamed(oneGroup)) {
      onGroup?.(oneGroup.groupId, access);
      return;
    }
    void pick(async () => {
      if (text.includes('@')) {
        const email = normalizeEmail(text);
        const listed = listing.data?.people.find((p) => normalizeEmail(p.email) === email);
        if (listed) return listed;
        const lookup = await sharingOperations.findPerson(ctx, text);
        if (!lookup) {
          setError(t('finder.noEmail'));
        }
        return lookup;
      }
      const named = people.filter(isNamed);
      if (named.length === 1 && named[0]?.entry && !offered.some(isNamed)) return named[0].entry;
      if (named.length === 0) {
        const lookup = await sharingOperations.findPersonNamed(ctx, text);
        if (lookup) return lookup;
        if (oneGroup) {
          onGroup?.(oneGroup.groupId, access);
          return null;
        }
      }
      const [only, ...more] = people;
      if (only?.entry && more.length === 0 && offered.length === 0) return only.entry;
      setError(
        only || group
          ? t('finder.pickOne')
          : withoutVault.length > 0
            ? t('finder.noVault')
            : listing.data
              ? t('finder.noMatch')
              : t('finder.typeEmail'),
      );
      return null;
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-2">
      <Label htmlFor={`${id}-query`}>
        {onGroup && groups.length > 0 ? t('finder.labelGroups') : t('finder.label')}
      </Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={`${id}-query`}
          name="query"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('finder.placeholder')}
          className="min-w-48 flex-1"
        />
        {withAccess && <AccessSelect id={`${id}-access`} value={access} onChange={setAccess} />}
        <Button type="submit" disabled={busy}>
          {busy ? t('finder.looking') : submitLabel}
        </Button>
      </div>
      {offered.length > 0 && (
        <ul aria-label={t('finder.groups')} className="flex flex-wrap gap-2">
          {offered.map((group) => (
            <li key={group.groupId}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onGroup?.(group.groupId, access)}
              >
                <Users strokeWidth={1.75} /> <Name>{group.name}</Name>
                <span className="text-muted-foreground">
                  {t('finder.people', { count: group.people })}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {listing.isError ? (
        <p className="text-xs text-muted-foreground">{t('finder.listFailed')}</p>
      ) : (
        (people.length > 0 || withoutVault.length > 0) && (
          <ul aria-label={t('finder.peopleList')} className="grid max-h-64 gap-0.5 overflow-y-auto">
            {people.map((person) => {
              const why = refusal(person);
              const entry = person.entry;
              return (
                <li key={person.id}>
                  <PersonChoice
                    name={person.name}
                    email={person.email}
                    disabled={busy || why !== null}
                    onPick={entry ? () => void pick(async () => entry) : undefined}
                    marks={
                      needsKeyReview(person) ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-destructive">
                          <ShieldAlert strokeWidth={1.75} className="size-3.5" />{' '}
                          {t('finder.keyChanged')}
                        </span>
                      ) : person.status === 'new' ? (
                        <NewMark />
                      ) : null
                    }
                    reason={why}
                  />
                </li>
              );
            })}
            {withoutVault.map((account) => (
              <li key={account.email}>
                <PersonChoice
                  name={account.name}
                  email={account.email}
                  disabled
                  reason={t('finder.noVaultYet')}
                />
              </li>
            ))}
          </ul>
        )
      )}
      <ErrorLine error={error} />
    </form>
  );
}

/** One row of `PersonFinder`'s list: a person to pick, or why they can't be. */
function PersonChoice({
  name,
  email,
  marks,
  reason,
  disabled,
  onPick,
}: {
  name: string;
  email: string | null;
  marks?: ReactNode;
  reason: ReactNode;
  disabled: boolean;
  onPick?: (() => void) | undefined;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onPick}
      className="flex w-full items-center gap-2 rounded-row px-2 py-1 text-left enabled:cursor-pointer enabled:hover:tint enabled:active:tint-strong"
    >
      <Avatar name={name} avatar={null} letters={1} className="size-8 text-xs" />
      <span className="grid min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={
              reason ? 'truncate text-sm text-muted-foreground' : 'truncate text-sm font-bold'
            }
          >
            <Name>{name}</Name>
          </span>
          {marks && <span className="shrink-0">{marks}</span>}
        </span>
        {email && (
          <span className="truncate text-xs text-muted-foreground">
            <Name>{email}</Name>
          </span>
        )}
        {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
      </span>
    </button>
  );
}
