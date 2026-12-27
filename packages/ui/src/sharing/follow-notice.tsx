import {
  fingerprint,
  followOperations,
  type ClientContext,
  type FollowedEntry,
  type IdentityId,
} from '@wikistow/client';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { followKey } from '@wikistow/client/sharing-model';
import { Trans } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import { KeyRound, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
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
import { useSpaceNames } from '../agents/pick-form';
import { refreshAccess, sharedWithMeQuery, spacesQuery } from '../data/queries';
import { PLAIN, useVault } from '../vault/store';
import { describePerson } from './people';
import { Explanation, FormRow } from '../settings/rows';
import { ErrorLine, useAction } from '@/components/use-action';
import { sharingMessage } from './messages';
import { useT } from '../i18n';
import { Named, listedIn, Nodes } from './text';

// The follow someone asked to see again, from where that person appears.
let asked: IdentityId | null = null;
const listeners = new Set<() => void>();
const setAsked = (id: IdentityId | null) => {
  asked = id;
  for (const listener of listeners) listener();
};

/** How long the notice is on screen before its buttons take a click. */
const ARMING_MS = 600;

/** One follow: whom, and the key it reached (in the client). */
export { followKey };

/** Show again the details of a follow of `id`: both keys, and **Not them?** */
export const showFollow = (id: IdentityId) => setAsked(id);

/** The follows the person's record holds, seen or not, read again every few seconds. */
export const followsQuery = (ctx: ClientContext) => ({
  queryKey: [PLAIN, 'follows'],
  queryFn: () => followOperations.followsOf(ctx),
  // What lookups follow lands in the session's record as it goes.
  refetchInterval: 3_000,
});

/**
 * The one-time notice that a contact replaced their keys (protocol section
 * 8.4): the app followed a chain of statements, signed with the key it had,
 * to their new key, unchecked. It shows the key they had and the new one,
 * once on every device, until the person says OK, or **Not them?**, which
 * declines the new key. A click outside it doesn't close it, and closing it
 * otherwise puts it away until the app next starts (#771). Shown again from where the person appears
 * (`showFollow`).
 */
export function FollowNotice({ ctx }: { ctx: ClientContext }) {
  const { data: follows } = useQuery(followsQuery(ctx));
  const again = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked,
  );
  const queryClient = useQueryClient();
  // The follow on screen stays there, through a decline that takes it out
  // of the record, until the person closes it.
  const [open, setOpen] = useState<FollowedEntry | null>(null);
  // Notices closed in this session, until the record says they were seen;
  // one closed without OK comes back in the next.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const next =
    follows?.find((entry) => entry.from.identity.id === again) ??
    follows?.find((entry) => !entry.seen && !closed.has(followKey(entry))) ??
    null;
  useEffect(() => {
    if (!open && next) setOpen(next);
  }, [open, next]);
  const done = (seen: FollowedEntry | null) => {
    if (open) setClosed((before) => new Set(before).add(followKey(open)));
    setOpen(null);
    setAsked(null);
    // OK is seeing it.
    if (seen && !seen.seen) {
      void followOperations
        .seeFollow(ctx, seen)
        .then(() => queryClient.invalidateQueries({ queryKey: [PLAIN, 'follows'] }))
        .catch(() => {});
    }
  };
  return open ? <FollowDialog key={followKey(open)} ctx={ctx} follow={open} onDone={done} /> : null;
}

function FollowDialog({
  ctx,
  follow,
  onDone,
}: {
  ctx: ClientContext;
  follow: FollowedEntry;
  /**
   * With the follow when the person said OK, or null after a decline or
   * when they only closed it, which isn't seeing it: a stray click or key
   * mustn't take the notice away for good.
   */
  onDone: (seen: FollowedEntry | null) => void;
}) {
  const { t } = useT('sharing');
  const queryClient = useQueryClient();
  const { busy, error, run } = useAction(sharingMessage);
  const [step, setStep] = useState<'notice' | 'decline'>('notice');
  const [warnings, setWarnings] = useState<followOperations.DeclinedOwnerSpace[] | null>(null);
  // It opens on its own, maybe under a click or a key already on its way:
  // its buttons take a press only once it has been on screen a moment, and
  // the focus starts on its title, where Enter does nothing.
  const [armed, setArmed] = useState(false);
  const armedNow = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      armedNow.current = true;
      setArmed(true);
    }, ARMING_MS);
    return () => clearTimeout(timer);
  }, []);
  // A press under way that began before it was armed, by pointer or by
  // Enter or Space (held down, its repeats included), until it ends: a click
  // it makes, as on a button still dimmed, doesn't count. Heard anywhere, so
  // a press dragged off and released elsewhere ends too. A click with no
  // press, as a screen reader sends, counts once armed.
  const early = useRef({ pointer: false, key: false });
  useEffect(() => {
    const activates = (event: globalThis.KeyboardEvent) =>
      event.key === 'Enter' || event.key === ' ';
    // A press's click comes as it ends, so the press is over a task later.
    const later = (end: () => void) => setTimeout(end);
    const pointerDown = () => {
      early.current.pointer = !armedNow.current;
    };
    const pointerUp = () =>
      later(() => {
        early.current.pointer = false;
      });
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (activates(event) && !event.repeat) early.current.key = !armedNow.current;
    };
    const keyUp = (event: globalThis.KeyboardEvent) => {
      if (activates(event))
        later(() => {
          early.current.key = false;
        });
    };
    const listeners = [
      ['pointerdown', pointerDown],
      ['pointerup', pointerUp],
      ['pointercancel', pointerUp],
      ['keydown', keyDown],
      ['keyup', keyUp],
    ] as const;
    for (const [type, listener] of listeners)
      document.addEventListener(type, listener as EventListener, true);
    return () => {
      for (const [type, listener] of listeners)
        document.removeEventListener(type, listener as EventListener, true);
    };
  }, []);
  const onceArmed = (act: () => void) => ({
    'aria-disabled': armed ? undefined : true,
    onClick: () => {
      if (armedNow.current && !early.current.pointer && !early.current.key) act();
    },
  });
  const title = useRef<HTMLHeadingElement>(null);
  const id = follow.from.identity.id;
  const person = describePerson(ctx, id, null);
  const name = person.name;
  const current = ctx.trust.pinOf(id)?.identity ?? null;
  const settle = async () => {
    await queryClient.invalidateQueries({ queryKey: [PLAIN, 'follows'] });
    await refreshAccess(queryClient, ctx);
  };
  // OK sees it; the close button and Escape only put it away for now.
  const close = (seen: boolean) => {
    if (busy) return;
    onDone(seen && warnings === null ? follow : null);
  };
  const decline = () =>
    run(async () => {
      const spaces = await followOperations.declineFollow(ctx, follow);
      setWarnings(spaces);
      await settle();
    });

  return (
    <Dialog open onOpenChange={(open) => !open && close(false)}>
      {/* Nor does a click outside it close it. */}
      <DialogContent dialogClassName="sm:max-w-lg" locked={busy} closesOnBackdrop={false}>
        {warnings !== null ? (
          <DeclinedWarnings
            name={name}
            spaces={warnings}
            ctx={ctx}
            busy={busy}
            onCheckAgain={() =>
              void run(async () => {
                // Their names too, which the same failure may have kept from loading.
                void queryClient.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
                void queryClient.invalidateQueries({ queryKey: sharedWithMeQuery(ctx).queryKey });
                setWarnings(await followOperations.declinedOwnerSpaces(ctx, id, warnings));
              })
            }
            onDone={() => onDone(null)}
          />
        ) : step === 'notice' ? (
          <>
            <DialogHeader>
              <FocusOnOpen target={title} />
              <DialogTitle
                ref={title}
                tabIndex={-1}
                className="flex items-center gap-2 outline-none"
              >
                <KeyRound className="size-5" strokeWidth={1.75} />
                <span>
                  <Trans
                    t={t}
                    i18nKey="follow.title"
                    components={{ name: <Named text={name} /> }}
                  />
                </span>
              </DialogTitle>
              <DialogDescription>
                <Trans t={t} i18nKey="follow.about" components={{ name: <Named text={name} /> }} />
              </DialogDescription>
            </DialogHeader>
            <dl className="grid gap-2 rounded-control bg-muted p-3 text-sm">
              <div>
                <dt className="font-bold">{t('keyChange.keyYouHad')}</dt>
                <dd className="font-mono break-all" data-testid="earlier-fingerprint">
                  {fingerprint(follow.from.identity)}
                </dd>
              </div>
              {current && (
                <div>
                  <dt className="font-bold">{t('keyChange.newKey')}</dt>
                  <dd className="font-mono break-all" data-testid="new-fingerprint">
                    {fingerprint(current)}
                  </dd>
                </div>
              )}
            </dl>
            <ErrorLine error={error} />
            <DialogFooter>
              <Button variant="outline" disabled={busy} {...onceArmed(() => setStep('decline'))}>
                {t('follow.notThem')}
              </Button>
              <Button disabled={busy} {...onceArmed(() => close(true))}>
                {t('follow.ok')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ShieldAlert className="size-5 text-destructive" strokeWidth={1.75} />
                <span>
                  <Trans
                    t={t}
                    i18nKey="follow.declineTitle"
                    components={{ name: <Named text={name} /> }}
                  />
                </span>
              </DialogTitle>
              <DialogDescription>
                <Trans
                  t={t}
                  i18nKey="follow.declineAbout"
                  components={{ name: <Named text={name} /> }}
                />
              </DialogDescription>
            </DialogHeader>
            <ErrorLine error={error} />
            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={() => setStep('notice')}>
                {t('follow.back')}
              </Button>
              <Button variant="destructive" disabled={busy} onClick={() => void decline()}>
                {t('keyChange.decline')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Moves the focus to `target` once the dialog it is in has opened: an
 * effect runs after the dialog's own, which focuses its first control.
 */
function FocusOnOpen({ target }: { target: RefObject<HTMLElement | null> }) {
  useEffect(() => {
    target.current?.focus();
  }, []);
  return null;
}

// Where an owner accepted the declined key (protocol section 8.4, **An
// owner's key the person declined**): the decline closes nothing there, so
// the app says who accepted it and what the person can do. And which spaces
// it couldn't check, with Try again (#1349).
export function DeclinedWarnings({
  name,
  spaces: found,
  ctx,
  busy,
  onCheckAgain,
  onDone,
}: {
  name: string;
  spaces: readonly followOperations.DeclinedOwnerSpace[];
  ctx: ClientContext;
  /** Checking again, or taking up the decline just made. */
  busy: boolean;
  onCheckAgain: () => void;
  onDone: () => void;
}) {
  const spaces = found.filter((space) => !space.unchecked);
  const unchecked = found.filter((space) => space.unchecked);
  const { t } = useT('sharing');
  const spaceNames = useSpaceNames();
  const spaceName = (spaceId: string) =>
    spaceNames.find((space) => space.spaceId === spaceId)?.name ?? t('follow.unnamedSpace');
  const nameOf = (id: string) => describePerson(ctx, id, null).name;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <Trans
            t={t}
            i18nKey="follow.declinedTitle"
            components={{ name: <Named text={name} /> }}
          />
        </DialogTitle>
        <DialogDescription>
          {spaces.length > 0 ? t('follow.declinedAboutSpaces') : t('follow.declinedAbout')}
        </DialogDescription>
      </DialogHeader>
      {spaces.length > 0 && (
        <ul className="grid gap-3 text-sm" aria-label={t('follow.spacesLabel')}>
          {spaces.map((space) => (
            <li key={space.spaceId} className="grid gap-1 rounded-control bg-muted p-3">
              <p className="font-bold">
                <Name>{spaceName(space.spaceId)}</Name>
              </p>
              <p>
                {!space.known ? (
                  t('follow.unknownAdder')
                ) : space.addedBy.length > 0 ? (
                  <Trans
                    t={t}
                    i18nKey="follow.acceptedBy"
                    components={{
                      names: (
                        <Nodes
                          nodes={listedIn(
                            space.addedBy.map((by) => <Name key={by}>{nameOf(by)}</Name>),
                          )}
                        />
                      ),
                    }}
                  />
                ) : (
                  t('follow.firstSeen')
                )}{' '}
                <Trans
                  t={t}
                  i18nKey={
                    space.stillOwner === false
                      ? 'follow.noLongerOwner'
                      : space.owner === true
                        ? 'follow.youCanRemove'
                        : space.owner === false
                          ? 'follow.askOwners'
                          : 'follow.ifOwner'
                  }
                  components={{ name: <Named text={name} /> }}
                />
              </p>
              {space.owner !== false && space.stillOwner !== false && (
                <Link
                  to="/s/$spaceId/members"
                  params={{ spaceId: space.spaceId }}
                  className="text-primary underline"
                  onClick={onDone}
                >
                  {t('follow.openPeople')}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {unchecked.length > 0 && (
        <p className="text-sm">
          <Trans
            t={t}
            i18nKey="follow.notChecked"
            components={{
              names: (
                <Nodes
                  nodes={listedIn(
                    unchecked.map(({ spaceId }) => <Name key={spaceId}>{spaceName(spaceId)}</Name>),
                  )}
                />
              ),
            }}
          />
        </p>
      )}
      <DialogFooter>
        {unchecked.length > 0 && (
          <Button variant="outline" disabled={busy} onClick={onCheckAgain}>
            {t('common.tryAgain')}
          </Button>
        )}
        <Button onClick={onDone}>{t('follow.done')}</Button>
      </DialogFooter>
    </>
  );
}

/**
 * The people this app followed to a new key that nobody has confirmed or
 * declined yet. None while the vault is locked.
 */
export function useUncheckedFollows(): readonly FollowedEntry[] {
  const vault = useVault();
  const ctx = vault.status === 'unlocked' ? vault.ctx : null;
  const { data } = useQuery(
    ctx ? followsQuery(ctx) : { queryKey: [PLAIN, 'follows', 'locked'], queryFn: skipToken },
  );
  return (ctx && data) || NO_FOLLOWS;
}
const NO_FOLLOWS: readonly FollowedEntry[] = [];

/**
 * Settings → Vault and keys: the people this app followed to a new key that
 * nobody has confirmed or declined yet (`useUncheckedFollows`; none, and
 * there is no row). Review lists them, each with their details again (both
 * keys, and **Not them?**). The contact's details, wherever they share.
 */
export function ReplacedKeysRow() {
  const { t } = useT('sharing');
  const vault = useVault();
  const follows = useUncheckedFollows();
  if (vault.status !== 'unlocked' || follows.length === 0) return null;
  const { ctx } = vault;
  return (
    <FormRow
      id="replaced-keys"
      label={t('follow.review')}
      close={t('common.close')}
      // Looking is the device's own; what a decline sends says so itself.
      offline
      state={t('follow.toCheck', { count: follows.length })}
    >
      <div className="grid gap-3">
        <Explanation of="replaced-keys" />
        <ul className="grid gap-2" aria-label={t('follow.peopleLabel')}>
          {follows.map((entry) => {
            const id = entry.from.identity.id;
            return (
              <li key={id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <Name>{describePerson(ctx, id, null).name}</Name>
                <Button size="xs" variant="outline" onClick={() => showFollow(id)}>
                  {t('follow.details')}
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </FormRow>
  );
}
