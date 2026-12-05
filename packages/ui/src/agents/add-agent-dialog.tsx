import {
  agentOperations,
  appAgentOperations,
  type ClientContext,
  type IdentityId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bot, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Trans } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Name, plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReauth } from '../auth/reauth';
import { runCommand } from '../commands/command';
import {
  approveAgent,
  claimAgent,
  rejectAgent,
  type ApprovalStep,
} from '../commands/agent-commands';
import { requirementsHere } from '../commands/ui-commands';
import { refreshAccess } from '../data/queries';
import { i18n, useT } from '../i18n';
import { accessOf } from '../sharing/model';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { PLAIN, useClient } from '../vault/store';
import { EnrollCommand } from './enroll-command';
import { Fingerprint } from './fingerprint';
import { agentMessage, PartlyDone } from './messages';
import {
  checkAgentName,
  checkGroup,
  enrollmentPoll,
  GROUP_ORDINALS,
  lookupCodeInput,
  MAX_AGENT_NAME,
  withPick,
} from './model';
import { PickForm, type ChosenPick } from './pick-form';
import { time } from '../lib/format';

type Claim = agentOperations.Claim;
/** A claim, with the lookup code that named it as the CLI shows it. */
type Claimed = { claim: Claim; code: string };

/** This person's agents as their contacts record lists them, for telling names apart. */
export function listedAgents(ctx: Pick<ClientContext, 'contacts'>) {
  const { shared } = ctx.contacts.book.payloads;
  const revoked = new Map(shared.revokedAgents.map((entry) => [entry.agentId, entry.revokedAt]));
  return shared.agents.map((agent) => ({
    agentId: agent.enrollment.agent.id,
    name: agent.label.name,
    revokedAt: revoked.get(agent.enrollment.agent.id) ?? null,
  }));
}

/** "Space › Folder", or the whole space, for a pick in a sentence or list, in the language shown. */
export const pickPath = (pick: Pick<ChosenPick, 'path'>) =>
  pick.path.length === 0 ? i18n.t('agents.add.everything') : pick.path.join(' › ');

/**
 * Add an agent (protocol section 9.2): enter the code the CLI shows, compare
 * the fingerprint both sides show, name the agent and pick its folders, then
 * approve behind a recent sign-in. Closing it before approving turns the
 * enrollment down, so the CLI stops waiting.
 */
export function AddAgentDialog({
  open,
  onOpenChange,
  inApp = false,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A chat assistant this app runs itself, rather than a CLI. */
  inApp?: boolean;
  /** Hears the agent once it is approved (and, in this app, ready to use). */
  onAdded?: (agentId: IdentityId) => void;
}) {
  const ctx = useClient();
  const [claimed, setClaimed] = useState<Claimed | null>(null);
  const claim = claimed?.claim ?? null;
  const [approved, setApproved] = useState<{ name: string; warning: string | null } | null>(null);
  const { locked, hold } = useHoldOpen();
  // `rejected`: the person already turned the claim down, so it isn't again.
  const close = (next: boolean, rejected = false) => {
    if (next) return;
    // Not approved: the CLI hears no, rather than waiting out its ten minutes.
    if (claim && !approved && !rejected) {
      void runCommand(rejectAgent, { claim }, { satisfies: requirementsHere(), ctx }).catch(
        () => {},
      );
    }
    setClaimed(null);
    setApproved(null);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        // Never taller than the window: inside, only the name and picks scroll,
        // so the fingerprint and Approve stay on screen together.
        dialogClassName="max-h-[calc(100dvh-2rem)] open:flex open:flex-col sm:max-w-xl"
        className="flex min-h-0 flex-col"
        locked={locked}
      >
        <HoldOpen value={hold}>
          {approved ? (
            <Approved {...approved} inApp={inApp} onClose={() => close(false)} />
          ) : inApp ? (
            <InApp
              onApproved={(done) => {
                setApproved(done);
                onAdded?.(done.agentId);
              }}
            />
          ) : claimed ? (
            <Compare
              {...claimed}
              onApproved={setApproved}
              onCancel={(rejected) => close(false, rejected)}
            />
          ) : (
            <EnterCode onClaim={setClaimed} />
          )}
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

/** Step 2: the code the CLI shows, claimed behind a recent sign-in. */
function EnterCode({ onClaim }: { onClaim: (claimed: Claimed) => void }) {
  const { t } = useT('settings');
  const ctx = useClient();
  const withReauth = useReauth();
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useAction(agentMessage);
  const code = lookupCodeInput(typed);
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!code) return;
        void run(() =>
          withReauth(() =>
            runCommand(
              claimAgent,
              { lookupCode: code },
              { satisfies: requirementsHere(), ctx, onClaim: (claim) => onClaim({ claim, code }) },
            ),
          ),
        );
      }}
    >
      <DialogHeader>
        <DialogTitle>{t('agents.add.title')}</DialogTitle>
        <DialogDescription>
          {t('agents.add.intro')}{' '}
          <Link
            to="/agents/guide"
            className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-current"
          >
            {t('agents.add.guide')}
          </Link>
        </DialogDescription>
      </DialogHeader>
      <EnrollCommand />
      <div className="grid gap-2">
        <Label htmlFor="lookup-code">{t('agents.add.code')}</Label>
        <Input
          id="lookup-code"
          name="lookup-code"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="XXXX-XXXX"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={32}
          className="font-mono text-lg tracking-widest uppercase"
          required
          autoFocus
        />
      </div>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button type="submit" disabled={busy || !code}>
          {busy ? t('agents.add.lookingUp') : t('agents.add.next')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What an enrollment that ended says, by its state. */
const stateNote = (t: TFunction<'settings'>, state: string | undefined) =>
  state === 'expired' || state === 'cancelled' || state === 'rejected'
    ? t(`agents.compare.ended.${state}`)
    : undefined;

/** "the third group", as the person is asked for it. */
const groupOrdinal = (t: TFunction<'settings'>, index: number) =>
  t(`agents.compare.ordinals.${GROUP_ORDINALS[index] ?? 'first'}`);

/**
 * Steps 3 to 5: the fingerprint to compare next to the lookup code, while
 * the CLI's user confirms theirs; the agent's name and picks; then
 * approve, or say they don't match. The CLI's yes is only the server's
 * report, so approving also takes one group of the fingerprint, picked at
 * random, typed back from the CLI.
 */
function Compare({
  claim,
  code,
  onApproved,
  onCancel,
}: {
  claim: Claim;
  code: string;
  onApproved: (done: { name: string; warning: string | null }) => void;
  /** `rejected` when the person turned the claim down here. */
  onCancel: (rejected: boolean) => void;
}) {
  const { t } = useT('settings');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const { data: state, error: stateError } = useQuery({
    queryKey: [PLAIN, 'enrollment', claim.enrollmentId],
    queryFn: () => agentOperations.enrollmentState(ctx, claim),
    refetchInterval: (query) => enrollmentPoll(query.state.data),
  });
  const form = useAgentForm();
  const { picks, trimmed, check } = form;
  const [step, setStep] = useState<ApprovalStep | null>(null);
  // Which group to ask for, fixed for this claim, so it can't be guessed ahead.
  const [asked] = useState(
    () => (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % GROUP_ORDINALS.length,
  );
  const [typedGroup, setTypedGroup] = useState('');
  const group = checkGroup(claim.fingerprint, asked, typedGroup);
  const { busy, error, run } = useAction(agentMessage);
  const cliSaidYes = state === 'cli-confirmed';
  const ended = stateNote(t, state);
  const until = time(claim.deadline);

  const approve = () =>
    run(async () => {
      try {
        await withReauth(() =>
          runCommand(
            approveAgent,
            {
              claim,
              comparedFingerprint: claim.fingerprint,
              name: trimmed,
              renameRevoked:
                check.kind === 'revoked' ? { agentId: check.agentId, name: check.rename } : null,
              // The command keeps what it needs of each pick.
              picks,
            },
            { satisfies: requirementsHere(), ctx, onStep: setStep },
          ),
        );
        onApproved({ name: trimmed, warning: null });
      } catch (caught) {
        if (!(caught instanceof PartlyDone)) throw caught;
        onApproved({ name: trimmed, warning: caught.message });
      } finally {
        setStep(null);
        await refreshAccess(queryClient, ctx);
      }
    });

  const reject = () =>
    run(async () => {
      await runCommand(rejectAgent, { claim }, { satisfies: requirementsHere(), ctx });
      onCancel(true);
    });

  const stepText = approvalStepText(t, step, picks);
  const ordinal = groupOrdinal(t, asked);

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <DialogHeader>
        <DialogTitle>{t('agents.compare.title')}</DialogTitle>
        <DialogDescription>{t('agents.compare.description', { until })}</DialogDescription>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="agents.compare.forCode"
          components={{
            code: (
              <code data-testid="claimed-code" className="font-mono font-bold text-foreground">
                {code}
              </code>
            ),
          }}
        />
      </p>
      <Fingerprint value={claim.fingerprint} />
      <p role="status" className="text-sm">
        {ended ??
          (stateError ? (
            <span className="text-destructive">
              {t('agents.compare.checkFailed', { error: agentMessage(stateError) })}
            </span>
          ) : cliSaidYes ? (
            t('agents.compare.cliYes')
          ) : (
            t('agents.compare.waiting')
          ))}
      </p>
      {!ended && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Label htmlFor="fingerprint-group" className="min-w-0 flex-1 basis-56 leading-snug">
            {t('agents.compare.typeGroup', { ordinal })}
          </Label>
          <Input
            id="fingerprint-group"
            value={typedGroup}
            onChange={(event) => setTypedGroup(event.target.value)}
            maxLength={9}
            disabled={busy}
            spellCheck={false}
            className="w-32 font-mono text-lg tracking-wider"
            aria-invalid={group === 'mismatch'}
            aria-describedby="fingerprint-group-note"
            autoFocus
          />
          <p
            id="fingerprint-group-note"
            className={group === 'mismatch' ? 'basis-full text-sm text-destructive' : 'sr-only'}
          >
            {group === 'mismatch'
              ? t('agents.compare.groupMismatch', { ordinal })
              : t('agents.compare.groupNote')}
          </p>
        </div>
      )}
      {!ended && <NameAndPicks form={form} busy={busy} />}
      {stepText && (
        <p role="status" className="text-sm font-bold">
          {t('agents.add.keepOpen', { step: stepText })}
        </p>
      )}
      <ErrorLine error={error} />
      <DialogFooter>
        <Button
          variant="outline"
          disabled={busy}
          onClick={ended ? () => onCancel(false) : () => void reject()}
        >
          {ended ? t('row.close') : t('agents.compare.noMatch')}
        </Button>
        {!ended && (
          <Button
            disabled={
              busy || !cliSaidYes || group !== 'match' || !trimmed || check.kind === 'taken'
            }
            onClick={() => void approve()}
          >
            {t('agents.compare.approve')}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

/**
 * A chat assistant this app runs itself (protocol section 9.2, local
 * approval): the same enrollment as a CLI's, with both sides here
 * (`beginLocalEnrollment`), so there is no code to type and no fingerprint
 * to compare. The person names it and picks its folders, then it is
 * created behind a recent sign-in. If approving fails, the enrollment is
 * turned down, and an agent the server made anyway is revoked; a failure
 * after it, before its keys are kept, revokes it too.
 */
function InApp({
  onApproved,
}: {
  onApproved: (done: { name: string; warning: string | null; agentId: IdentityId }) => void;
}) {
  const { t } = useT('settings');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const form = useAgentForm();
  const { picks, trimmed, check } = form;
  const [step, setStep] = useState<ApprovalStep | null>(null);
  const { busy, error, run } = useAction(agentMessage);
  const env = { satisfies: requirementsHere(), ctx };

  const create = () =>
    run(async () => {
      try {
        await withReauth(async () => {
          setStep({ kind: 'approving' });
          const enrollment = await appAgentOperations.beginLocalEnrollment(ctx);
          const { claim } = enrollment;
          let warning: string | null = null;
          try {
            await runCommand(
              approveAgent,
              {
                claim,
                comparedFingerprint: claim.fingerprint,
                name: trimmed,
                renameRevoked:
                  check.kind === 'revoked' ? { agentId: check.agentId, name: check.rename } : null,
                picks,
              },
              { ...env, onStep: setStep },
            );
          } catch (caught) {
            if (!(caught instanceof PartlyDone)) {
              await appAgentOperations.abandonLocalEnrollment(ctx, enrollment).catch(() => {});
              throw caught;
            }
            warning = caught.message;
          }
          await appAgentOperations.finishLocalEnrollment(ctx, enrollment);
          onApproved({ name: trimmed, warning, agentId: claim.agent.id });
        });
      } finally {
        setStep(null);
        await refreshAccess(queryClient, ctx);
      }
    });

  const stepText = approvalStepText(t, step, picks);
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <DialogHeader>
        <DialogTitle>{t('agents.inApp.title')}</DialogTitle>
        <DialogDescription>{t('agents.inApp.description')}</DialogDescription>
      </DialogHeader>
      <NameAndPicks form={form} busy={busy} placeholder={t('agents.inApp.placeholder')} />
      {stepText && (
        <p role="status" className="text-sm font-bold">
          {t('agents.add.keepOpen', { step: stepText })}
        </p>
      )}
      <ErrorLine error={error} />
      <DialogFooter>
        <Button disabled={busy || !trimmed || check.kind === 'taken'} onClick={() => void create()}>
          {t('agents.inApp.add')}
        </Button>
      </DialogFooter>
    </div>
  );
}

/** The agent's name and picks, as the person fills them in. */
function useAgentForm() {
  const ctx = useClient();
  const [name, setName] = useState('');
  const [picks, setPicks] = useState<ChosenPick[]>([]);
  const trimmed = name.trim();
  return {
    name,
    setName,
    picks,
    setPicks,
    trimmed,
    check: checkAgentName(trimmed, listedAgents(ctx)),
  };
}
type AgentForm = ReturnType<typeof useAgentForm>;

/** What an approval is doing now, for the person to wait for. */
function approvalStepText(
  t: TFunction<'settings'>,
  step: ApprovalStep | null,
  picks: readonly ChosenPick[],
) {
  if (!step) return null;
  if (step.kind === 'approving') return t('agents.add.approving');
  const pick = picks.find((p) => p.spaceId === step.spaceId && p.folderId === step.folderId);
  return t('agents.add.makingShare', { label: plainText(pickPath(pick ?? { path: [] })) });
}

/** Name the agent and pick what it can reach. */
function NameAndPicks({
  form: { name, setName, picks, setPicks, trimmed, check },
  busy,
  placeholder,
}: {
  form: AgentForm;
  busy: boolean;
  placeholder?: string;
}) {
  const { t } = useT('settings');
  placeholder ??= t('agents.add.placeholder');
  const [addingPick, setAddingPick] = useState(false);
  // Two picks that become shares, one inside the other: only the outer is kept.
  const [merged, setMerged] = useState<{ inner: ChosenPick; outer: ChosenPick } | null>(null);
  // Focus goes back to Add a folder once the form it opened closes.
  const addButton = useRef<HTMLButtonElement>(null);
  const wasAdding = useRef(false);
  useEffect(() => {
    if (wasAdding.current && !addingPick) addButton.current?.focus();
    wasAdding.current = addingPick;
  }, [addingPick]);
  return (
    <div className="-mx-1 grid min-h-0 grid-cols-1 gap-4 overflow-y-auto border-y px-1 py-3">
      <div className="grid gap-2">
        <Label htmlFor="agent-name">{t('agents.add.name')}</Label>
        <Input
          id="agent-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={MAX_AGENT_NAME}
          placeholder={placeholder}
          disabled={busy}
        />
        {trimmed && check.kind === 'taken' && (
          <p className="text-sm text-destructive">{t('agents.add.taken')}</p>
        )}
        {trimmed && check.kind === 'revoked' && (
          <p className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="agents.add.revokedName"
              components={{ name: <Name>{check.rename}</Name> }}
            />
          </p>
        )}
      </div>
      <section aria-labelledby="picks-heading" className="grid grid-cols-1 gap-2">
        <h3 id="picks-heading" className="text-sm font-bold text-subtle-foreground">
          {t('agents.add.reach')}
        </h3>
        <ChosenPicks
          picks={picks}
          disabled={busy}
          onRemove={(pick) => {
            setPicks((all) => all.filter((p) => p !== pick));
            setMerged(null);
          }}
        />
        {merged && (
          <p role="status" className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="agents.add.merged"
              values={{ access: t(`agents.access.${accessOf(merged.outer)}`) }}
              components={{
                inner: <Name>{pickPath(merged.inner)}</Name>,
                outer: <Name>{pickPath(merged.outer)}</Name>,
              }}
            />
          </p>
        )}
        {addingPick ? (
          <div className="grid gap-2">
            <PickForm
              disabled={busy}
              onPick={(pick) => {
                const next = withPick(picks, pick);
                setPicks(next.picks);
                setMerged(next.merged);
                setAddingPick(false);
              }}
            />
            <div>
              <Button size="sm" variant="outline" onClick={() => setAddingPick(false)}>
                {t('row.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button
              ref={addButton}
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => setAddingPick(true)}
            >
              <Plus strokeWidth={1.75} /> {t('agents.card.addFolder')}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('agents.add.never')}</p>
      </section>
    </div>
  );
}

/** The picks so far, each with its access and a way to take it off. */
export function ChosenPicks({
  picks,
  disabled,
  onRemove,
}: {
  picks: readonly ChosenPick[];
  disabled: boolean;
  onRemove: (pick: ChosenPick) => void;
}) {
  const { t } = useT('settings');
  if (picks.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('agents.add.noPicks')}</p>;
  }
  return (
    <ul className="grid grid-cols-1 gap-1">
      {picks.map((pick) => {
        const label = pickPath(pick);
        return (
          <li
            key={`${pick.spaceId}:${pick.folderId ?? ''}`}
            className="flex items-center gap-2 rounded-row bg-muted px-3 py-1.5 text-sm"
          >
            <span className="min-w-0 flex-1 truncate font-bold">
              <Name>{label}</Name>
              {pick.newShare && (
                <span className="font-normal text-muted-foreground">
                  {' '}
                  {t('agents.add.becomesShare')}
                </span>
              )}
            </span>
            <span className="text-muted-foreground">{t(`agents.access.${accessOf(pick)}`)}</span>
            <button
              type="button"
              aria-label={t('agents.add.remove', { label: plainText(label) })}
              disabled={disabled}
              onClick={() => onRemove(pick)}
              className="grid size-7 place-items-center rounded-control enabled:hover:tint enabled:active:tint-strong disabled:opacity-50"
            >
              <X className="size-4" strokeWidth={1.75} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Approved({
  name,
  warning,
  inApp,
  onClose,
}: {
  name: string;
  warning: string | null;
  inApp: boolean;
  onClose: () => void;
}) {
  const { t } = useT('settings');
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Bot className="size-5 text-primary" strokeWidth={1.75} />
          <span>
            <Trans
              t={t}
              i18nKey="agents.approved.title"
              components={{ name: <Name>{name}</Name> }}
            />
          </span>
        </DialogTitle>
        <DialogDescription>
          {inApp ? t('agents.approved.inApp') : t('agents.approved.cli')}
        </DialogDescription>
      </DialogHeader>
      <ErrorLine error={warning} />
      <DialogFooter>
        <Button autoFocus onClick={onClose}>
          {t('agents.revoke.done')}
        </Button>
      </DialogFooter>
    </div>
  );
}
