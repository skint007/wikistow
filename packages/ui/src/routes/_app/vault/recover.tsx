import {
  changeVaultPassphrase,
  closeSession,
  openVault,
  type UnlockedVault,
} from '@wikistow/client';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Field } from '@/components/form/field';
import { submitData } from '@/components/form/submit';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api } from '../../../api';
import { useReauth } from '../../../auth/reauth';
import { notSigningOut } from '../../../auth/signing-out';
import { whileKeptBy } from '../../../data/kept-store';
import { desktop } from '../../../desktop';
import { useT } from '../../../i18n';
import { sharingT } from '../../../sharing/text';
import { useAskToUnlock } from '../../../vault/ask-to-unlock';
import { vaultMessage } from '../../../vault/messages';
import {
  judgeOpened,
  keepAnchor,
  keepChangedWrapper,
  keptWrapper,
  KeysRefused,
  startSession,
} from '../../../vault/open';
import { whileOpening } from '../../../vault/other-tabs';
import {
  passphraseOutcome,
  PassphraseUnknown,
  sendPassphraseChange,
} from '../../../vault/passphrase-outcome';
import { vaultStore } from '../../../vault/store';
import { forgetInBrowser } from '../../../vault/tab-unlock';
import { workerVaultCrypto } from '../../../vault/worker-crypto';
import { PassphraseFields, readPassphrase } from './setup';

export const Route = createFileRoute('/_app/vault/recover')({
  // Leaving before a new passphrase is saved drops the keys the recovery key opened.
  onLeave: () => vaultStore.dropStaged(),
  component: Recover,
});

/**
 * Open the vault with the recovery key, then choose a new passphrase before
 * going on. A lock meanwhile, as a sign-out that then failed, wipes the keys
 * it opened, and the recovery key is asked for again (#1686).
 */
function Recover() {
  const [vault, setVault] = useState<UnlockedVault | null>(null);
  const [wiped, setWiped] = useState(false);
  return vault ? (
    <NewPassphrase
      vault={vault}
      onWiped={() => {
        setWiped(true);
        setVault(null);
      }}
    />
  ) : (
    <RecoveryKey wiped={wiped} onOpened={setVault} />
  );
}

function RecoveryKey({
  wiped,
  onOpened,
}: {
  wiped: boolean;
  onOpened: (vault: UnlockedVault) => void;
}) {
  const { t } = useT('routes');
  const [error, setError] = useState(() =>
    wiped ? sharingT()('vault.errors.lockedWhileOpening') : null,
  );
  const [busy, setBusy] = useState(false);
  async function submit(form: FormData) {
    const recoveryKey = form.get('recovery-key');
    if (typeof recoveryKey !== 'string' || !recoveryKey.trim()) return;
    const stage = vaultStore.stageLater();
    setBusy(true);
    setError(null);
    try {
      const vault = await openVault({
        api,
        crypto: workerVaultCrypto,
        secret: { kind: 'recovery-key', recoveryKey: recoveryKey.trim() },
      });
      if (!stage(vault)) throw new Error(sharingT()('vault.errors.lockedWhileOpening'));
      // As an unlock is judged: never below the keys this device last
      // unlocked with, nor past them but by their chain (section 4.6).
      const judged = await judgeOpened(vault, { online: true }).catch((error: unknown) => {
        vaultStore.dropStaged(vault);
        throw error;
      });
      if (judged !== 'ok') {
        vaultStore.dropStaged(vault);
        throw new KeysRefused(judged);
      }
      onOpened(vault);
    } catch (caught) {
      setError(vaultMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title={t('vaultRecover.title')} description={t('vaultRecover.description')}>
      <form onSubmit={submitData(submit)} className="grid gap-4">
        <Field
          id="recovery-key"
          name="recovery-key"
          label={t('vaultRecover.recoveryKey')}
          spellCheck={false}
          required
          autoFocus
        />
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="submit" disabled={busy}>
          {busy ? t('vaultRecover.opening') : t('vaultRecover.continue')}
        </Button>
      </form>
    </AuthCard>
  );
}

function NewPassphrase({ vault, onWiped }: { vault: UnlockedVault; onWiped: () => void }) {
  const { t } = useT('routes');
  const navigate = useNavigate();
  const askToUnlock = useAskToUnlock(vault);
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  // A try's answer was lost, so its passphrase may open the vault: said until one lands,
  // beside whatever stops the next (#1788).
  const [unsure, setUnsure] = useState(false);
  const [busy, setBusy] = useState(false);
  const gone = useSyncExternalStore(
    vaultStore.subscribe,
    () => vaultStore.get().status === 'locked' && !vaultStore.isStaged(vault),
  );
  // Not while a change is on its way: it may land, and the new passphrase then opens the vault.
  useEffect(() => {
    if (gone && !busy) onWiped();
  }, [gone, busy, onWiped]);
  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    const wiped = () => !vaultStore.isStaged(vault);
    let saved = false;
    let opened = false;
    let over = () => {};
    try {
      const passphrase = await readPassphrase(form);
      if ('error' in passphrase) return setError(passphrase.error);
      await whileOpening(async () => {
        // Before the passphrase is changed: the vault then opens, into what a sign-out deletes.
        await notSigningOut();
        if (wiped()) return;
        const changed = await withReauth(() =>
          sendPassphraseChange(
            vault.accountId,
            (tracked) =>
              changeVaultPassphrase({
                api: tracked,
                crypto: workerVaultCrypto,
                vault,
                passphrase: passphrase.value,
                keptNow: keptWrapper,
              }),
            (end) => (over = end),
          ),
        );
        saved = true;
        // No wrapper is kept: a later change, or another account, may be here by now.
        if (wiped()) return;
        // Unlocking offline takes the new passphrase from now on (ADR 0009, decision 5).
        await whileKeptBy(vault.accountId, () => keepChangedWrapper(changed));
        // A browser remembering the unlock asks for the new passphrase next visit.
        if (!desktop) await forgetInBrowser(vault.accountId);
        const ctx = await startSession(vault);
        if (wiped()) return closeSession(ctx);
        vaultStore.unlock(ctx, vault);
        opened = true;
        // They are in, unless a lock waits for this, which then says it.
        passphraseOutcome.seen();
        await whileKeptBy(vault.accountId, () => keepAnchor(vault.identity.public)).catch(() => {});
      });
      if (opened) await navigate({ to: '/' });
      else if (saved) await askToUnlock();
    } catch (caught) {
      const unknown = caught instanceof PassphraseUnknown;
      // Changed, though the vault didn't open after: the unlock page says so, and with what to
      // unlock. So it does of one nobody can tell, where the keys to send it again are gone:
      // wiped keys say the vault changed elsewhere, which it didn't.
      if ((saved && !opened) || (unknown && wiped())) await askToUnlock();
      else if (unknown) setUnsure(true);
      else if (opened || !wiped()) setError(vaultMessage(caught));
    } finally {
      over();
      setBusy(false);
    }
  }
  return (
    <AuthCard title={t('vaultRecover.newTitle')} description={t('vaultRecover.newDescription')}>
      <form onSubmit={submitData(submit)} className="grid gap-4">
        <PassphraseFields />
        {unsure && <FormMessage>{t('vaultRecover.unknown')}</FormMessage>}
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="submit" disabled={busy}>
          {busy ? t('vaultRecover.saving') : t('vaultRecover.save')}
        </Button>
      </form>
    </AuthCard>
  );
}
