import {
  AccountId,
  closeSession,
  groupsTyped,
  MIN_PASSPHRASE,
  pickGroups,
  prepareVault,
  recoveryGroups,
  registerVault,
  sameKeys,
  spaceOperations,
  type PreparedVault,
} from '@wikistow/client';
import { accountRoutes } from '@wikistow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { Field } from '@/components/form/field';
import { submitData } from '@/components/form/submit';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api, meQuery, noteVaultMade } from '../../../api';
import { notSigningOut } from '../../../auth/signing-out';
import { whileKeptBy } from '../../../data/kept-store';
import { i18n, textLocale, useT } from '../../../i18n';
import { sharingT } from '../../../sharing/text';
import { useAskToUnlock } from '../../../vault/ask-to-unlock';
import { vaultMessage } from '../../../vault/messages';
import { keepAnchor, keepChangedWrapper, startSession } from '../../../vault/open';
import { confirmPassphrase } from '../../../vault/passphrase';
import { whileOpening } from '../../../vault/other-tabs';
import { vaultStore } from '../../../vault/store';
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
 * succeeds, so a retry sends the same one and the key shown stays valid. A
 * lock meanwhile, as a sign-out that then failed, wipes its keys: it is
 * registered still, which takes none of them, and its passphrase opens it
 * on the unlock page (#1686).
 */
function Setup() {
  const [prepared, setPrepared] = useState<PreparedVault | null>(null);
  const { data: me } = useQuery(meQuery);
  const navigate = useNavigate();
  // The account has a vault by now, and not this one: registered in another
  // tab, or here before this page was left and opened again. Another never
  // registers, so its recovery key would open nothing (#1710).
  // Nor does the one shown, once its keys were replaced.
  const made = me?.identity;
  const another = !!made && !(prepared && sameKeys(made, prepared.vault.identity.public));
  useEffect(() => {
    if (another) void navigate({ to: '/vault/unlock' });
  }, [another, navigate]);
  return prepared ? (
    <SaveRecoveryKey prepared={prepared} />
  ) : (
    <ChoosePassphrase onPrepared={setPrepared} />
  );
}

function ChoosePassphrase({ onPrepared }: { onPrepared: (prepared: PreparedVault) => void }) {
  const { t } = useT('routes');
  const { data: me } = useQuery(meQuery);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: FormData) {
    if (!me) return;
    const stage = vaultStore.stageLater();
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
      if (!stage(prepared.vault)) throw new Error(sharingT()('vault.errors.lockedWhileOpening'));
      onPrepared(prepared);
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
  const askToUnlock = useAskToUnlock(prepared.vault);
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
    setBusy(true);
    setError(null);
    const { accountId } = prepared.vault;
    const wiped = () => !vaultStore.isStaged(prepared.vault);
    let registered = false;
    let opened = false;
    try {
      await whileOpening(async () => {
        // Before anything is registered: a vault made now would open into what a sign-out deletes.
        await notSigningOut();
        const made = await registerVault(api, prepared);
        registered = true;
        await noteVaultMade(queryClient, prepared.vault);
        // Nothing is kept either: the answer may be to an account signed out since.
        if (wiped()) return;
        // Kept, so the vault unlocks offline from the start (ADR 0009, decision 5).
        await whileKeptBy(accountId, () => keepChangedWrapper(made));
        const ctx = await startSession(prepared.vault);
        if (wiped()) return closeSession(ctx);
        // Named in the language shown (English under the pseudo-language); it is
        // the person's own name from then on.
        await spaceOperations.createSpace(ctx, {
          name: i18n.t('space.personal', { ns: 'routes', lng: textLocale() }),
          emoji: '🏠',
        });
        if (wiped()) return closeSession(ctx);
        vaultStore.unlock(ctx, prepared.vault);
        opened = true;
        // The keys this device last unlocked with (section 4.6).
        await whileKeptBy(accountId, () => keepAnchor(prepared.vault.identity.public)).catch(
          () => {},
        );
        await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      });
      await (opened ? navigate({ to: '/' }) : askToUnlock());
    } catch (caught) {
      // What failed did with keys that were all zeroes.
      if (registered && !opened && wiped()) await askToUnlock();
      else setError(vaultMessage(caught));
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
