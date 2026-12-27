import {
  changeVaultPassphrase,
  closeSession,
  openVault,
  type UnlockedVault,
} from '@wikistow/client';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Field } from '@/components/form/field';
import { submitData } from '@/components/form/submit';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api } from '../../../api';
import { useReauth } from '../../../auth/reauth';
import { notSigningOut, openUnlessSigningOut } from '../../../auth/signing-out';
import { desktop } from '../../../desktop';
import { useT } from '../../../i18n';
import { sharingT } from '../../../sharing/text';
import { vaultMessage } from '../../../vault/messages';
import {
  judgeOpened,
  keepAnchor,
  keepChangedWrapper,
  KeysRefused,
  startSession,
} from '../../../vault/open';
import { useStaged, vaultStore } from '../../../vault/store';
import { forgetInBrowser } from '../../../vault/tab-unlock';
import { workerVaultCrypto } from '../../../vault/worker-crypto';
import { PassphraseFields, readPassphrase } from './setup';

export const Route = createFileRoute('/_app/vault/recover')({
  // Leaving before a new passphrase is saved drops the keys the recovery key opened.
  onLeave: () => vaultStore.dropStaged(),
  component: Recover,
});

/** Open the vault with the recovery key, then choose a new passphrase before going on. */
function Recover() {
  const [vault, setVault] = useStaged<UnlockedVault>();
  return vault ? <NewPassphrase vault={vault} /> : <RecoveryKey onOpened={setVault} />;
}

function RecoveryKey({ onOpened }: { onOpened: (vault: UnlockedVault, at: number) => void }) {
  const { t } = useT('routes');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: FormData) {
    const recoveryKey = form.get('recovery-key');
    if (typeof recoveryKey !== 'string' || !recoveryKey.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const vault = vaultStore.stage(
        await openVault({
          api,
          crypto: workerVaultCrypto,
          secret: { kind: 'recovery-key', recoveryKey: recoveryKey.trim() },
        }),
      );
      const at = vaultStore.epoch();
      // As an unlock is judged: never below the keys this device last
      // unlocked with, nor past them but by their chain (section 4.6).
      const judged = await judgeOpened(vault, { online: true }).catch((error: unknown) => {
        vaultStore.dropStaged();
        throw error;
      });
      if (judged !== 'ok') {
        vaultStore.dropStaged();
        throw new KeysRefused(judged);
      }
      onOpened(vault, at);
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

function NewPassphrase({ vault }: { vault: UnlockedVault }) {
  const { t } = useT('routes');
  const navigate = useNavigate();
  const withReauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: FormData) {
    const started = vaultStore.epoch();
    setBusy(true);
    setError(null);
    try {
      const passphrase = await readPassphrase(form);
      if ('error' in passphrase) return setError(passphrase.error);
      await notSigningOut();
      const changed = await withReauth(() =>
        changeVaultPassphrase({
          api,
          crypto: workerVaultCrypto,
          vault,
          passphrase: passphrase.value,
        }),
      );
      // Unlocking offline takes the new passphrase from now on (ADR 0009, decision 5).
      await keepChangedWrapper(changed);
      // A browser remembering the unlock asks for the new passphrase next visit.
      if (!desktop) await forgetInBrowser();
      const ctx = await startSession(vault);
      await openUnlessSigningOut(() => {
        // Locked meanwhile, which zeroed the keys: the page asks for the recovery key again.
        if (vaultStore.epoch() !== started)
          throw new Error(sharingT()('vault.errors.lockedWhileOpening'));
        vaultStore.unlock(ctx, vault);
      }).catch((error: unknown) => {
        closeSession(ctx);
        throw error;
      });
      await keepAnchor(vault.identity.public).catch(() => {});
      await navigate({ to: '/' });
    } catch (caught) {
      setError(vaultMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title={t('vaultRecover.newTitle')} description={t('vaultRecover.newDescription')}>
      <form onSubmit={submitData(submit)} className="grid gap-4">
        <PassphraseFields />
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="submit" disabled={busy}>
          {busy ? t('vaultRecover.saving') : t('vaultRecover.save')}
        </Button>
      </form>
    </AuthCard>
  );
}
