import {
  AccountId,
  closeSession,
  groupsTyped,
  MIN_PASSPHRASE,
  pickGroups,
  prepareVault,
  recoveryGroups,
  registerVault,
  spaceOperations,
  type PreparedVault,
} from '@wikistow/client';
import { accountRoutes } from '@wikistow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Navigate, redirect, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { Field } from '@/components/form/field';
import { submitData } from '@/components/form/submit';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api, meQuery } from '../../../api';
import { notSigningOut, openUnlessSigningOut } from '../../../auth/signing-out';
import { meKeeper } from '../../../data/kept-store';
import { i18n, textLocale, useT } from '../../../i18n';
import { vaultMessage } from '../../../vault/messages';
import { keepAnchor, keepChangedWrapper, startSession } from '../../../vault/open';
import { confirmPassphrase } from '../../../vault/passphrase';
import { useStaged, vaultStore } from '../../../vault/store';
import { workerVaultCrypto } from '../../../vault/worker-crypto';

export const Route = createFileRoute('/_app/vault/setup')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.identity) throw redirect({ to: '/vault/unlock' });
  },
  // Keys made here but never registered are of no use to anyone.
  onLeave: () => vaultStore.dropStaged(),
  component: Setup,
});

const fieldText = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

/**
 * The passphrase, its repeat, and the account password, compared with it on
 * this device and checked with the server. Shared with recovery, Replace my
 * keys and Settings' passphrase change; `idPrefix` keeps two in one page apart.
 */
export function PassphraseFields({ idPrefix = '' }: { idPrefix?: string }) {
  const { t } = useT('routes');
  return (
    <>
      <Field
        id={`${idPrefix}passphrase`}
        name="passphrase"
        label={t('vaultSetup.passphrase')}
        type="password"
        autoComplete="new-password"
        minLength={MIN_PASSPHRASE}
        required
        autoFocus
      />
      <Field
        id={`${idPrefix}passphrase-repeat`}
        name="passphrase-repeat"
        label={t('vaultSetup.repeat')}
        type="password"
        autoComplete="new-password"
        required
      />
      <Field
        id={`${idPrefix}account-password`}
        name="account-password"
        label={t('vaultSetup.accountPassword')}
        type="password"
        autoComplete="current-password"
        required
      />
    </>
  );
}

/** The passphrase chosen, once it's checked against the account password (see `confirmPassphrase`). */
export const readPassphrase = (form: FormData) =>
  confirmPassphrase(
    {
      passphrase: fieldText(form, 'passphrase'),
      repeat: fieldText(form, 'passphrase-repeat'),
      accountPassword: fieldText(form, 'account-password'),
    },
    // Without a code, a right password answers `code-required` when two-factor is on.
    (password) => api.call(accountRoutes.reauthenticate, { body: { password } }),
  );

/**
 * The vault is made on this device first and registered only once the
 * recovery key is confirmed. The prepared vault is kept until registration
 * succeeds, so a retry sends the same one and the key shown stays valid.
 */
function Setup() {
  const [prepared, setPrepared] = useStaged<PreparedVault>();
  const { data: me } = useQuery(meQuery);
  // Registered, then locked before it opened, as by a sign-out that failed:
  // it is there to unlock, and another can't be made.
  if (!prepared && me?.identity) return <Navigate to="/vault/unlock" />;
  return prepared ? (
    <SaveRecoveryKey prepared={prepared} />
  ) : (
    <ChoosePassphrase onPrepared={setPrepared} />
  );
}

function ChoosePassphrase({
  onPrepared,
}: {
  onPrepared: (prepared: PreparedVault, at: number) => void;
}) {
  const { t } = useT('routes');
  const { data: me } = useQuery(meQuery);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: FormData) {
    if (!me) return;
    setBusy(true);
    setError(null);
    try {
      const passphrase = await readPassphrase(form);
      if ('error' in passphrase) return setError(passphrase.error);
      const prepared = await prepareVault({
        crypto: workerVaultCrypto,
        accountId: AccountId.parse(me.account.id),
        passphrase: passphrase.value,
      });
      vaultStore.stage(prepared.vault);
      onPrepared(prepared, vaultStore.epoch());
    } catch (caught) {
      setError(vaultMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title={t('vaultSetup.title')} description={t('vaultSetup.description')}>
      <form onSubmit={submitData(submit)} className="grid gap-4">
        <PassphraseFields />
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="submit" disabled={busy}>
          {busy ? t('vaultSetup.creating') : t('vaultSetup.create')}
        </Button>
      </form>
    </AuthCard>
  );
}

function SaveRecoveryKey({ prepared }: { prepared: PreparedVault }) {
  const { t } = useT('routes');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const groups = recoveryGroups(prepared.recoveryKey);
  const [asked] = useState(() => pickGroups(groups.length));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => groups.join(' '), [groups]);

  async function submit(form: FormData) {
    const typed = asked.map((index) => fieldText(form, `group-${index}`));
    if (!groupsTyped(groups, asked, typed)) {
      return setError(t('vaultSetup.groupsDiffer'));
    }
    const started = vaultStore.epoch();
    setBusy(true);
    setError(null);
    try {
      await notSigningOut();
      // Kept, so the vault unlocks offline from the start (ADR 0009, decision 5).
      const keep = await meKeeper();
      await keepChangedWrapper(await registerVault(api, prepared));
      // Who is signed in has a vault from now on. The answer that says so may
      // come too late, as behind another tab's sign-out, and what's kept
      // stands in for it, which would lead back here.
      const me = queryClient.getQueryData(meQuery.queryKey);
      // Someone else's by now, if the answer came after a sign-out: theirs stays.
      if (me?.account.id === prepared.vault.accountId) {
        const now = { ...me, identity: prepared.vault.identity.public };
        queryClient.setQueryData(meQuery.queryKey, now);
        await keep(now);
      }
      const ctx = await startSession(prepared.vault);
      // Named in the language shown (English under the pseudo-language); it is
      // the person's own name from then on.
      await spaceOperations.createSpace(ctx, {
        name: i18n.t('space.personal', { ns: 'routes', lng: textLocale() }),
        emoji: '🏠',
      });
      // The vault is made by now. Where it can't open yet, or a lock meanwhile
      // zeroed its keys, going on leads to the unlock page instead.
      await openUnlessSigningOut(() => {
        if (vaultStore.epoch() === started) vaultStore.unlock(ctx, prepared.vault);
        else closeSession(ctx);
      }).catch(() => closeSession(ctx));
      // The keys this device last unlocked with (section 4.6).
      await keepAnchor(prepared.vault.identity.public).catch(() => {});
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      await navigate({ to: '/' });
    } catch (caught) {
      setError(vaultMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('vaultSetup.saveTitle')} description={t('vaultSetup.saveDescription')}>
      <form onSubmit={submitData(submit)} className="grid gap-4">
        <p
          data-testid="recovery-key"
          className="rounded-control bg-muted p-3 font-mono text-sm break-words"
        >
          {shown}
        </p>
        <p className="text-sm">{t('vaultSetup.confirmHint')}</p>
        <div className="grid grid-cols-2 gap-3">
          {asked.map((index) => (
            <Field
              key={index}
              id={`group-${index}`}
              name={`group-${index}`}
              label={t('vaultSetup.group', { number: index + 1 })}
              spellCheck={false}
              required
            />
          ))}
        </div>
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="submit" disabled={busy}>
          {t('vaultSetup.saved')}
        </Button>
      </form>
    </AuthCard>
  );
}
