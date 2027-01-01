// Settings → Vault and keys → Replace my keys (protocol section 4.6, #327), in a
// dialog of its own that only its close button closes (#771): new
// identity keys at the next key version, a new vault, passphrase and
// recovery key, and the agents the person ticks kept at the new key; then
// their shared folders moved to the new keys. Shown only where the server
// takes it (`IDENTITY_ROTATION`).
import {
  agentOperations,
  closeSession,
  contactsOperations,
  groupsTyped,
  pickGroups,
  recoveryGroups,
  replaceKeysOperations as replaceKeys,
  type ClientContext,
  type UnlockedVault,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { accountRoutes, vaultRoutes } from '@wikistow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { Trans } from 'react-i18next';
import { Field } from '@/components/form/field';
import { submitData } from '@/components/form/submit';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api, installationQuery, meQuery } from '../api';
import { useReauth } from '../auth/reauth';
import { errorMessage } from '../errors';
import { i18n, useT } from '../i18n';
import { PassphraseFields, readPassphrase } from '../routes/_app/vault/setup';
import { vaultMessage } from '../vault/messages';
import { tellKeysReplaced, whileKeptBy } from '../data/kept-store';
import { keepReplacedAnchor, keepSentRotation, keptWrapper, startSession } from '../vault/open';
import { passphraseOutcome } from '../vault/passphrase-outcome';
import { forgetKeptUnlock, PLAIN, useVault, vaultStore, zeroVault } from '../vault/store';
import { workerVaultCrypto } from '../vault/worker-crypto';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HoldOpen, useAction } from '@/components/use-action';
import { useNeedsConnection } from '../shell/availability';
import { SettingRow } from './rows';
import { ownedQuery, SpacesAfterRotation, SpacesBeforeRotation } from './rotated-spaces';
import { finishingQuery, leftToFinish } from '../sharing/finish-rotation';
import { day } from '../lib/format';

/**
 * A rotation made here and not yet answered, kept in memory, not in the
 * form, so closing the form or a lost answer sends the same one again, never
 * new keys with a recovery key nobody saved. A lock drops it, with the keys.
 */
type Held = {
  prepared: replaceKeys.PreparedRotation;
  epoch: number;
  password: boolean;
  /** The send under way, which a panel opened again waits for too. */
  run: Promise<Outcome> | null;
  /** Sent at least once: it may have landed, so it is never replaced. */
  sent: boolean;
};
let pending: Held | null = null;

/** How a send ended. */
type Outcome =
  | { kind: 'done'; password: boolean }
  | { kind: 'not-opened' }
  // Messages are made as they're shown, in the language shown then.
  | { kind: 'dropped'; message: () => string }
  | { kind: 'again'; message: () => string };

/**
 * The last send's outcome once it landed, shown again if the panel opens
 * again, until the next lock.
 */
let finished: (Outcome & { epoch: number }) | null = null;
const finishedNow = () => {
  if (finished && finished.epoch !== vaultStore.epoch()) finished = null;
  return finished;
};
const current = () => {
  if (pending && pending.epoch !== vaultStore.epoch()) pending = null;
  return pending;
};

// A lock drops a rotation waiting to be sent, and its recovery key, at once.
vaultStore.subscribe(() => {
  current();
  finishedNow();
});

/**
 * Once a rotation landed but this tab couldn't open the new vault, what the
 * row says, so it says it after a lock too.
 */
let landedFor: string | null = null;

/** Counts preparations, so only the latest is kept. */
let preparing = 0;

/**
 * Whether Settings has the Replace my keys row: where the server lets
 * people replace their keys, or the person already did. Off on the server,
 * someone who replaced their keys still finishes and copies what the
 * rotation left; nobody can start a new one.
 */
export function useReplaceKeysShown() {
  const { data: installation } = useQuery(installationQuery);
  const { data: me } = useQuery(meQuery);
  return !!installation?.identityRotation || (me?.identity?.keyVersion ?? 1) > 1;
}

export function ReplaceKeys() {
  const { t } = useT('settings');
  const { data: installation } = useQuery(installationQuery);
  const vault = useVault();
  const { data: me } = useQuery(meQuery);
  const listed = useReplaceKeysShown();
  // Past key version 1, the person replaced their keys: from the server's
  // answer, so it shows while locked too.
  const retired = (me?.identity?.keyVersion ?? 1) > 1;
  // Whether shared folders are left at keys the old key opens: unknown while locked.
  const unlockedCtx = vault.status === 'unlocked' ? vault.ctx : null;
  const checking = vault.status === 'unlocked' && retired;
  const { data: finishing } = useQuery({ ...finishingQuery(unlockedCtx), enabled: checking });
  // Spaces owned with others wait for another owner to add the person again.
  const { data: owned } = useQuery({ ...ownedQuery(unlockedCtx), enabled: checking });
  const canRotate = !!installation?.identityRotation;
  const needs = useNeedsConnection();
  const [shown, setShown] = useState(false);
  if (!listed) return null;
  const landed = landedFor !== null && landedFor === me?.account.id;
  const finishedSharing =
    leftToFinish(finishing) === 0 &&
    owned !== undefined &&
    !owned.some((s) => s.waitsForReAdd || s.confirmFirst);
  const state =
    landed && !retired
      ? t('replaceKeys.state.landed')
      : retired && finishedSharing
        ? t('replaceKeys.state.finished')
        : retired
          ? t('replaceKeys.state.unfinished')
          : t('replaceKeys.state.ready');
  return (
    <SettingRow
      id="replace-keys"
      state={state}
      action={
        <Button
          size="sm"
          variant="outline"
          aria-label={t('replaceKeys.startLabel')}
          aria-haspopup="dialog"
          // What it changes is the server's: offline it waits (ADR 0009, decision 8).
          {...needs.click(() => setShown(true))}
        >
          {t('replaceKeys.start')}
        </Button>
      }
      dialog={
        <Dialog open={shown} onOpenChange={setShown}>
          {/* Many steps, and a recovery key to save: only its close button closes it. */}
          <DialogContent
            dialogClassName="sm:max-w-2xl"
            className="grid gap-4"
            closesOnBackdrop={false}
            closesOnEscape={false}
          >
            <DialogHeader>
              <DialogTitle>{t('rows.replace-keys.name')}</DialogTitle>
              <DialogDescription>{t('replaceKeys.description')}</DialogDescription>
            </DialogHeader>
            {vault.status === 'unlocked' ? (
              <ReplaceKeysFlow
                ctx={vault.ctx}
                vault={vault.vault}
                canRotate={canRotate}
                onClose={() => setShown(false)}
              />
            ) : (
              <p className="text-sm">{t('replaceKeys.locked')}</p>
            )}
          </DialogContent>
        </Dialog>
      }
    />
  );
}

// Something changed on another device meanwhile, such as an agent enrolled.
const listChanged = (caught: unknown) => caught instanceof ApiError && caught.code === 'stale-head';
const agentRevoked = (caught: unknown) =>
  caught instanceof Error &&
  'code' in caught &&
  caught.code === 'malformed' &&
  caught.message.includes('agent');

function prepareMessage(caught: unknown): string {
  if (listChanged(caught)) {
    return i18n.t('replaceKeys.listChanged');
  }
  if (agentRevoked(caught)) {
    return i18n.t('replaceKeys.agentRevoked');
  }
  return vaultMessage(caught);
}

function ReplaceKeysFlow({
  ctx,
  vault,
  canRotate,
  onClose,
}: {
  ctx: ClientContext;
  vault: UnlockedVault;
  canRotate: boolean;
  /** Closes the dialog, as to go on to another setting. */
  onClose: () => void;
}) {
  const { t } = useT('settings');
  const [step, setStep] = useState<'choose' | 'save' | 'done'>(() =>
    finishedNow()?.kind === 'done' ? 'done' : current() ? 'save' : 'choose',
  );
  const [password, setPassword] = useState(() => {
    const now = finishedNow();
    return now?.kind === 'done' && now.password;
  });
  if (step === 'done') {
    return (
      <div className="grid gap-4 text-sm">
        <Replaced password={password} onClose={onClose} />
        {vault.identity.public.keyVersion > 1 && <SpacesAfterRotation ctx={ctx} />}
      </div>
    );
  }
  if (step === 'save') {
    return (
      <SaveAndSend
        onSent={(changePassword) => {
          setPassword(changePassword);
          setStep('done');
        }}
        onRestart={() => setStep('choose')}
      />
    );
  }
  return (
    <div className="grid gap-6 text-sm">
      {vault.identity.public.keyVersion > 1 && <SpacesAfterRotation ctx={ctx} />}
      {canRotate ? (
        // Preparing stays on this device, and closing drops it (`preparing`):
        // the dialog doesn't wait for it.
        <HoldOpen value={null}>
          <Choose ctx={ctx} vault={vault} onPrepared={() => setStep('save')} />
        </HoldOpen>
      ) : (
        <p className="text-sm text-muted-foreground">{t('replaceKeys.off')}</p>
      )}
    </div>
  );
}

function Choose({
  ctx,
  vault,
  onPrepared,
}: {
  ctx: ClientContext;
  vault: UnlockedVault;
  onPrepared: () => void;
}) {
  const { t } = useT('settings');
  // The spaces the person owns, named before they confirm (`SpacesBeforeRotation`).
  const owned = useQuery(ownedQuery(ctx));
  // Names from the contacts record: under PLAIN, so a lock drops them.
  const agents = useQuery({
    queryKey: [PLAIN, 'rotation-agents', vault.identity.public.keyVersion],
    queryFn: async () => {
      // From the record as the server has it now, as preparing reads it.
      const book = await contactsOperations.readContacts(
        { api: ctx.api, installationId: ctx.installationId, identity: ctx.identity },
        ctx.contacts.book.mark,
      );
      const keepable = await replaceKeys.keepableAgents(ctx, book.payloads);
      const ids = new Set<string>(keepable.map((agent) => agent.agentId));
      // Every other live agent is revoked: listed too, as the server names it.
      const others = (await agentOperations.listAgents(ctx)).filter(
        (agent) => agent.revokedAt === null && !ids.has(agent.agentId),
      );
      return { keepable, others };
    },
  });
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  // The list again, and the ticks only of agents still on it.
  const refresh = async () => {
    const { data } = await agents.refetch();
    const listed = new Set<string>(data?.keepable.map((agent) => agent.agentId) ?? []);
    setKept((was) => new Set([...was].filter((id) => listed.has(id))));
  };
  const [password, setPassword] = useState(false);
  const { busy, error, setError, run } = useAction(prepareMessage);

  async function submit(form: FormData) {
    // Numbered first, so only the latest submit's preparation can be kept.
    const mine = ++preparing;
    // Taken as it starts: a lock during the slow steps below stops it.
    const epoch = vaultStore.epoch();
    await run(async () => {
      try {
        const passphrase = await readPassphrase(form);
        if ('error' in passphrase) return setError(passphrase.error);
        // A new vault under the old passphrase would open to whoever knows it.
        const { wrapper } = await api.call(vaultRoutes.getVault);
        const reused = await workerVaultCrypto
          .unlock({ wrapper, secret: { kind: 'passphrase', passphrase: passphrase.value } })
          .then(
            (opened) => {
              zeroVault(opened);
              return true;
            },
            (error: unknown) => {
              // Only a passphrase that doesn't open it is new; any other failure stops here.
              if (error instanceof Error && 'code' in error && error.code === 'decrypt-failed') {
                return false;
              }
              throw error;
            },
          );
        if (reused) return setError(t('replaceKeys.reused'));
        if (vaultStore.epoch() !== epoch) return;
        const keepable = (agents.data?.keepable ?? []).map((agent) => agent.agentId);
        const others = (agents.data?.others ?? []).map((agent) => agent.agentId);
        const prepared = await replaceKeys.prepareRotation(ctx, {
          vault,
          crypto: workerVaultCrypto,
          passphrase: passphrase.value,
          keep: [...kept],
          shown: { live: [...keepable, ...others], keepable },
        });
        // Locked meanwhile, or another preparation started since, as in a
        // panel closed and opened again: this one goes.
        // Nor ever over a rotation being sent, or sent with no answer yet.
        const sending = pending !== null && (pending.run !== null || pending.sent);
        if (vaultStore.epoch() !== epoch || mine !== preparing || sending) {
          zeroVault(prepared.vault);
          if (sending) {
            setError(t('replaceKeys.alreadySent'));
          }
          return;
        }
        vaultStore.stage(prepared.vault);
        pending = { prepared, epoch, password, run: null, sent: false };
        landedFor = null;
        finished = null;
        onPrepared();
      } catch (caught) {
        // The list again, to choose from.
        if (listChanged(caught) || agentRevoked(caught)) void refresh();
        throw caught;
      }
    });
  }

  const toggle = (agentId: string, on: boolean) =>
    setKept((was) => {
      const next = new Set(was);
      if (on) next.add(agentId);
      else next.delete(agentId);
      return next;
    });

  return (
    <form onSubmit={submitData(submit)} className="grid max-w-xl gap-4 text-sm">
      <p>{t('replaceKeys.intro.what')}</p>
      <p>{t('replaceKeys.intro.shared')}</p>
      <p>
        <Trans t={t} i18nKey="replaceKeys.intro.update" components={{ code: <code /> }} />
      </p>
      <SpacesBeforeRotation ctx={ctx} />
      <fieldset className="grid gap-2">
        <legend className="mb-1 font-bold">{t('replaceKeys.agents.legend')}</legend>
        {agents.isPending ? (
          <p className="text-muted-foreground">{t('replaceKeys.agents.loading')}</p>
        ) : agents.error ? (
          <FormMessage>{errorMessage(agents.error)}</FormMessage>
        ) : (
          <>
            {agents.data.keepable.length === 0 ? (
              <p className="text-muted-foreground">{t('replaceKeys.agents.none')}</p>
            ) : (
              <p className="text-muted-foreground">
                <Trans t={t} i18nKey="replaceKeys.agents.check" components={{ code: <code /> }} />
              </p>
            )}
            {agents.data.keepable.map((agent) => (
              <label key={agent.agentId} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={kept.has(agent.agentId)}
                  onChange={(event) => toggle(agent.agentId, event.target.checked)}
                />
                <span>
                  <AgentEnrolled name={agent.name} day={day(agent.enrolledAt)} />
                  <br />
                  <code className="break-all text-muted-foreground">{agent.agentId}</code>
                </span>
              </label>
            ))}
            {agents.data.others.length > 0 && (
              <div className="grid gap-1">
                <p className="text-muted-foreground">{t('replaceKeys.agents.others')}</p>
                {agents.data.others.map((agent) => (
                  <p key={agent.agentId}>
                    <AgentEnrolled name={agent.name} day={day(agent.enrolledAt)} />
                    <br />
                    <code className="break-all text-muted-foreground">{agent.agentId}</code>
                  </p>
                ))}
              </div>
            )}
          </>
        )}
        <p className="text-muted-foreground">{t('replaceKeys.agents.chat')}</p>
      </fieldset>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={password}
          onChange={(event) => setPassword(event.target.checked)}
        />
        <span>{t('replaceKeys.password')}</span>
      </label>
      <PassphraseFields />
      {error && <FormMessage>{error}</FormMessage>}
      <Button
        type="submit"
        // Not before the spaces the person owns are named (#327, item 7).
        disabled={busy || agents.isPending || Boolean(agents.error) || !owned.isSuccess}
        className="justify-self-start"
      >
        {busy ? t('replaceKeys.making') : t('replaceKeys.make')}
      </Button>
    </form>
  );
}

/** "Name, enrolled Dec 4, 2026", the name in bold. */
function AgentEnrolled({ name, day }: { name: string; day: string }) {
  const { t } = useT('settings');
  // The name is an element, never a value: Trans reads tags in its values.
  return (
    <Trans
      t={t}
      i18nKey="replaceKeys.agents.enrolled"
      values={{ day }}
      components={{ name: <span className="font-bold">{name}</span> }}
    />
  );
}

/** The vault locked while a rotation waited to be sent. */
class LockedMeanwhile extends Error {}

/**
 * A refusal that stored nothing, so these keys are of no use: the server
 * answered with one of the rotation's own refusals. A cancelled sign-in, a
 * busy or failing server, or an answer that couldn't be read may come before
 * or after it landed, so the same request is sent again.
 */
function definitelyRefused(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![
      'reauth-required',
      'request-timeout',
      'rate-limited',
      'account-rate-limited',
      'unreadable-response',
      'network',
    ].includes(error.code)
  );
}

/**
 * Send `held`, once at a time, and finish: what a panel shows comes from
 * here, so closing the panel mid-send and opening it again shows the same
 * send's end.
 */
function send(
  held: Held,
  withReauth: ReturnType<typeof useReauth>,
  queryClient: ReturnType<typeof useQueryClient>,
): Promise<Outcome> {
  held.run ??= sendAndFinish(held, withReauth, queryClient).finally(() => {
    held.run = null;
  });
  return held.run;
}

async function sendAndFinish(
  held: Held,
  withReauth: ReturnType<typeof useReauth>,
  queryClient: ReturnType<typeof useQueryClient>,
): Promise<Outcome> {
  const { prepared, epoch, password } = held;
  const { accountId } = prepared.vault;
  // Kept until a definite answer, so a reload meanwhile knows the
  // statement as this device's own (#764).
  await keepSentRotation(replaceKeys.rotationHash(prepared.request.rotation)).catch(() => {});
  try {
    await withReauth(() => {
      // Locked meanwhile, as while signing in again: nothing is sent.
      if (current() !== held) throw new LockedMeanwhile();
      held.sent = true;
      return replaceKeys.sendRotation(api, prepared);
    });
  } catch (caught) {
    if (caught instanceof LockedMeanwhile) {
      return {
        kind: 'dropped',
        message: () => i18n.t('replaceKeys.lockedMeanwhile'),
      };
    }
    // A first send whose answer was lost may have landed: a refusal now,
    // or no clear answer, says nothing of it until the server is asked.
    const landedBefore = await replaceKeys.rotationLanded(api, prepared).catch(() => null);
    if (landedBefore !== true) {
      if (landedBefore === false && definitelyRefused(caught)) {
        // Nothing was stored, and these keys are of no use now.
        if (pending === held) pending = null;
        await keepSentRotation(null).catch(() => {});
        // These keys only: another vault may be staged by now.
        zeroVault(prepared.vault);
        return {
          kind: 'dropped',
          message: () =>
            caught.code === 'rotation-exists'
              ? i18n.t('replaceKeys.exists')
              : i18n.t('replaceKeys.refused', { error: errorMessage(caught) }),
        };
      }
      return {
        kind: 'again',
        message: () =>
          caught instanceof ApiError && caught.code === 'reauth-required'
            ? vaultMessage(caught)
            : i18n.t('replaceKeys.noAnswer'),
      };
    }
  }
  let served: Parameters<typeof startSession>[1] = {};
  // It landed: the device keeps what follows from it, while the same
  // account is signed in here, even if the vault locked meanwhile.
  landedFor = accountId;
  try {
    // The old vault key opens nothing served now: a remembered unlock goes,
    // whoever is signed in, so nothing reopens the old vault on its own.
    await forgetKeptUnlock(accountId);
    // Asked afresh: another tab may have signed in as someone else meanwhile.
    const me = await api.call(accountRoutes.me).catch(() => null);
    // They may yet, between any two of these: each is kept only over what is
    // this account's (#1737).
    if (me?.account.id === accountId) {
      await whileKeptBy(accountId, () => keepReplacedAnchor(prepared.vault.identity.public));
      await whileKeptBy(accountId, () => keepSentRotation(null)).catch(() => {});
      // The new vault as served, kept for unlocking offline if it is this
      // rotation's, at the version served, once the session below has moved
      // the rest to it (#1948). Without an answer, the next online unlock keeps it.
      const before = await keptWrapper();
      const now = await api.call(vaultRoutes.getVault).catch(() => null);
      if (now && sameKeyring(now.wrapper, prepared.request.wrapper)) {
        served = { served: { ...now, before } };
      }
    }
    // An earlier passphrase change says nothing of the new vault (#1323).
    passphraseOutcome.settled(accountId);
    // The browser's other tabs hold the old keys: they lock, now the anchor moved.
    tellKeysReplaced();
    if (vaultStore.epoch() !== epoch) throw new LockedMeanwhile();
    const ctx = await startSession(prepared.vault, { ...served, replacing: true });
    // Locked while it opened: nothing opens.
    if (vaultStore.epoch() !== epoch) {
      closeSession(ctx);
      throw new LockedMeanwhile();
    }
    vaultStore.unlock(ctx, prepared.vault);
    landedFor = null;
    await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    finished = { kind: 'done', password, epoch: vaultStore.epoch() };
    // Only now, so a panel opened again meanwhile waited for this send.
    if (pending === held) pending = null;
  } catch {
    passphraseOutcome.settled(accountId);
    // The browser's other tabs hold the old keys whatever failed here.
    tellKeysReplaced();
    // The old keys open nothing the server takes now: this tab locks too.
    if (vaultStore.epoch() === epoch) vaultStore.lock({ forget: false });
    finished = { kind: 'not-opened', epoch: vaultStore.epoch() };
    if (pending === held) pending = null;
  }
  return finished;
}

const sameKeyring = (
  a: { format: number },
  b: { keyring: { nonce: string; ciphertext: string } },
) =>
  'keyring' in a &&
  typeof a.keyring === 'object' &&
  a.keyring !== null &&
  (a.keyring as { nonce?: unknown }).nonce === b.keyring.nonce &&
  (a.keyring as { ciphertext?: unknown }).ciphertext === b.keyring.ciphertext;

function SaveAndSend({
  onSent,
  onRestart,
}: {
  onSent: (changePassword: boolean) => void;
  onRestart: () => void;
}) {
  const { t } = useT('settings');
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [held] = useState(current);
  const groups = held ? recoveryGroups(held.prepared.recoveryKey) : [];
  const [asked] = useState(() => pickGroups(groups.length));
  // Kept as what makes it, so it is said in the language shown as it shows.
  const [error, setError] = useState<(() => string) | null>(() =>
    finishedNow()?.kind === 'not-opened' ? notOpened : null,
  );
  const [busy, setBusy] = useState(false);
  // Sent and landed, or dropped: never sent again.
  const [dropped, setDropped] = useState(() => finishedNow() !== null);

  const show = (outcome: Outcome) => {
    setBusy(false);
    if (outcome.kind === 'done') return onSent(outcome.password);
    if (outcome.kind === 'not-opened') {
      setDropped(true);
      return setError(() => notOpened);
    }
    if (outcome.kind === 'dropped') setDropped(true);
    setError(() => outcome.message);
  };
  // A send this panel didn't start, as before it was closed and opened again.
  useEffect(() => {
    if (!held?.run) return;
    setBusy(true);
    void held.run.then(show);
    // Once, for the send under way as the panel opens.
  }, []);

  if (!held) {
    return finishedNow()?.kind === 'not-opened' || landedFor !== null ? (
      <p className="text-sm">{notOpened()}</p>
    ) : (
      <div className="grid gap-3 text-sm">
        <p>{t('replaceKeys.lockedBefore')}</p>
        <Button size="sm" className="justify-self-start" onClick={onRestart}>
          {t('replaceKeys.again')}
        </Button>
      </div>
    );
  }

  async function submit(form: FormData) {
    if (!held) return;
    const typed = asked.map((index) => {
      const value = form.get(`rotation-group-${index}`);
      return typeof value === 'string' ? value : '';
    });
    if (!groupsTyped(groups, asked, typed)) {
      return setError(() => () => i18n.t('replaceKeys.save.mismatch'));
    }
    setBusy(true);
    setError(null);
    show(await send(held, withReauth, queryClient));
  }

  return (
    <form onSubmit={submitData(submit)} className="grid max-w-xl gap-4 text-sm">
      <p className="font-bold">{t('replaceKeys.save.title')}</p>
      <p>{t('replaceKeys.save.warning')}</p>
      <p
        data-testid="rotation-recovery-key"
        className="rounded-control bg-muted p-3 font-mono break-words"
      >
        {groups.join(' ')}
      </p>
      <p>{t('replaceKeys.save.confirm')}</p>
      <div className="grid grid-cols-2 gap-3">
        {asked.map((index) => (
          <Field
            key={index}
            id={`rotation-group-${index}`}
            name={`rotation-group-${index}`}
            label={t('replaceKeys.save.group', { number: index + 1 })}
            spellCheck={false}
            required
          />
        ))}
      </div>
      {error && <FormMessage>{error()}</FormMessage>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || dropped}>
          {busy ? t('replaceKeys.save.replacing') : t('rows.replace-keys.name')}
        </Button>
        {dropped && landedFor === null && error && (
          <Button type="button" variant="outline" onClick={onRestart}>
            {t('replaceKeys.again')}
          </Button>
        )}
      </div>
    </form>
  );
}

const notOpened = () => i18n.t('replaceKeys.notOpened');

function Replaced({ password, onClose }: { password: boolean; onClose: () => void }) {
  const { t } = useT('settings');
  const navigate = useNavigate();
  return (
    <div className="grid gap-3 text-sm" role="status">
      <p className="font-bold">{t('replaceKeys.done.title')}</p>
      <p>{t('replaceKeys.done.devices')}</p>
      {password && (
        <Button
          size="sm"
          className="justify-self-start"
          onClick={() => {
            onClose();
            // Password is under Sign-in: there, the link opens its form.
            void navigate({ to: '/settings/sign-in', hash: 'password' });
          }}
        >
          {t('replaceKeys.done.password')}
        </Button>
      )}
    </div>
  );
}
