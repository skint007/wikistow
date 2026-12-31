import { CryptoError } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { submitData } from '@/components/form/submit';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { safeRedirect } from '@/lib/redirect';
import { OtherAccounts } from '../../../account/accounts-here';
import { meQuery } from '../../../api';
import { useWaitingClips } from '../../../clip/clip-receiver';
import { desktop } from '../../../desktop';
import { useT } from '../../../i18n';
import { tabSafeMode } from '../../../plugins/safe-mode';
import { isApple } from '../../../shell/search-model';
import { vaultMessage } from '../../../vault/messages';
import {
  checkKeptKeys,
  KeysRefused,
  noLongerOpens,
  rememberOpenVault,
  unlockWith,
} from '../../../vault/open';
import { passphraseOutcome, usePassphraseOutcome } from '../../../vault/passphrase-outcome';
import { vaultStore } from '../../../vault/store';
import { forgetInBrowser } from '../../../vault/tab-unlock';

export const Route = createFileRoute('/_app/vault/unlock')({
  validateSearch: z.object({ redirect: z.string().optional().catch(undefined) }),
  // A browser's kept or remembered unlock may have opened the vault on the
  // way here (`_app`): go on, rather than ask, and forget it on unlocking.
  beforeLoad: ({ search }) => {
    if (!desktop && vaultStore.get().status === 'unlocked') {
      throw redirect({ href: safeRedirect(search.redirect) });
    }
  },
  onLeave: () => vaultStore.dropStaged(),
  component: Unlock,
});

function Unlock() {
  const { t } = useT('routes');
  const { redirect } = Route.useSearch();
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(false);
  // The desktop app can keep the unlock only in a secret store it trusts.
  // A browser always can.
  const { data: canRemember } = useQuery({
    queryKey: ['desktop-secure-storage'],
    queryFn: () => desktop?.secureStorage() ?? true,
  });
  const accountId = me?.account.id;
  // What a passphrase change sent before the lock came to, if nobody has seen it (#1323).
  const changed = usePassphraseOutcome(accountId);
  const [checkedRemembered, setCheckedRemembered] = useState(!desktop);
  // Once per page: React may run the effect twice, and two unlocks at once
  // would trip over each other's staged keys.
  const tried = useRef(false);
  // Clips from the browser save once it's unlocked (ADR 0017, decision 7).
  const clips = useWaitingClips();
  // Before a passphrase is asked for, or a remembered unlock tried: were the
  // keys this device last unlocked with replaced elsewhere (section 4.6)?
  // A check that failed shows the form, and is tried again, so a replacement
  // the directory shows once it answers still asks.
  const { data: keys, isPending: checking } = useQuery({
    queryKey: ['kept-keys-check', accountId],
    queryFn: async () => {
      // However the answer stalls, the form shows within moments.
      const stalled = new Promise<null>((resolve) => setTimeout(resolve, 8_000, null));
      const check = await Promise.race([checkKeptKeys().catch(() => null), stalled]);
      return check ?? { kind: 'unknown' as const };
    },
    enabled: accountId !== undefined,
    staleTime: Infinity,
    gcTime: 0,
    refetchInterval: (query) => (query.state.data?.kind === 'unknown' ? 15_000 : false),
  });
  const [answer, setAnswer] = useState<'did' | 'didnt' | null>(null);
  const replaced = keys?.kind === 'replaced' && answer !== 'did';

  // At launch, a remembered unlock opens the vault without asking.
  useEffect(() => {
    // Once keys were replaced, or the directory shows keys that don't follow,
    // a remembered unlock is neither tried nor forgotten (section 4.6).
    const held = keys?.kind === 'replaced' || keys?.kind === 'substituted';
    if (checking || held) {
      if (held) setCheckedRemembered(true);
      return;
    }
    if (!desktop || !accountId || tried.current) return;
    tried.current = true;
    void (async () => {
      const started = vaultStore.epoch();
      const vaultKey = await desktop.rememberedVault(accountId).catch(() => null);
      try {
        if (vaultKey) {
          await unlockWith({ kind: 'vault-key', vaultKey }, started);
          await navigate({ to: safeRedirect(redirect) });
          return;
        }
      } catch (caught) {
        // A key that no longer opens this vault is no use to keep. Anything
        // else, such as the server being away, leaves it for next time; a
        // vault this version can't unlock says so before anyone types.
        if (caught instanceof KeysRefused) setError(vaultMessage(caught));
        else if (noLongerOpens(caught)) await desktop.forgetVault().catch(() => {});
        else if (caught instanceof CryptoError) setError(vaultMessage(caught));
      } finally {
        vaultKey?.fill(0);
      }
      setCheckedRemembered(true);
    })();
  }, [accountId, navigate, redirect, checking, keys]);

  async function submit(form: FormData) {
    const passphrase = form.get('passphrase');
    if (typeof passphrase !== 'string' || !passphrase) return;
    const started = vaultStore.epoch();
    // Open without plugins: safe mode for this tab, set before unlocking,
    // which starts the plugins, and kept only if it opens.
    const safe = form.get('plugins') === 'off' && !tabSafeMode.on();
    if (safe) tabSafeMode.set(true);
    setBusy(true);
    setError(null);
    try {
      const settle = passphraseOutcome.settling();
      const vault = await unlockWith({ kind: 'passphrase', passphrase }, started);
      // They know now which passphrase opens it. Not offline, where it was
      // the one this device kept, which a change since may have replaced.
      const now = vaultStore.get();
      if (now.status === 'unlocked' && !now.ctx.unconfirmed) settle(vault.accountId);
      // The switch says what happens at the next launch or visit, whatever was kept before.
      if (desktop) {
        if (remember) await desktop.rememberVault(vault.accountId, vault.vaultKey);
        else await desktop.forgetVault();
      } else {
        // The vault is open by now: failing to remember it isn't failing to unlock.
        await (remember ? rememberOpenVault(vault) : forgetInBrowser(vault.accountId)).catch(
          () => {},
        );
      }
      await navigate({ to: safeRedirect(redirect) });
    } catch (caught) {
      if (safe) tabSafeMode.set(false);
      setError(vaultMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!checkedRemembered || checking) return null;
  if (replaced) {
    return answer === 'didnt' ? (
      <NotThem onDid={() => setAnswer('did')} />
    ) : (
      <DidYouReplace onDid={() => setAnswer('did')} onDidnt={() => setAnswer('didnt')} />
    );
  }
  return (
    <AuthCard title={t('vaultUnlock.title')} description={t('vaultUnlock.description')}>
      <form onSubmit={submitData(submit)} className="grid gap-4">
        {changed && (
          <FormMessage tone={changed === 'changed' ? 'notice' : 'error'}>
            {t(
              changed === 'changed'
                ? 'vaultUnlock.passphraseChanged'
                : 'vaultUnlock.passphraseUnknown',
            )}
          </FormMessage>
        )}
        {keys?.kind === 'substituted' && <FormMessage>{t('vaultUnlock.substituted')}</FormMessage>}
        <Field
          id="passphrase"
          name="passphrase"
          label={t('vaultSetup.passphrase')}
          type="password"
          autoComplete="off"
          required
          autoFocus
        />
        {clips > 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('vaultUnlock.clipsWait', { count: clips })}
          </p>
        )}
        {canRemember && (
          <div className="grid gap-1.5">
            <div className="flex items-center gap-3">
              <Switch id="remember" checked={remember} onCheckedChange={setRemember} />
              <Label htmlFor="remember">
                {desktop ? t('vaultUnlock.rememberComputer') : t('vaultUnlock.rememberBrowser')}
              </Label>
            </div>
            <p className="text-sm text-muted-foreground">
              {desktop
                ? isApple()
                  ? t('vaultUnlock.rememberKeychain')
                  : t('vaultUnlock.rememberSecretStore')
                : t('vaultUnlock.rememberBrowserNote')}
            </p>
          </div>
        )}
        {error && <FormMessage>{error}</FormMessage>}
        <Button type="submit" disabled={busy}>
          {busy ? t('vaultUnlock.unlocking') : t('vaultUnlock.unlock')}
        </Button>
        {!desktop && (
          <Button type="submit" name="plugins" value="off" variant="outline" disabled={busy}>
            {t('vaultUnlock.withoutPlugins')}
          </Button>
        )}
        <Link to="/vault/recover" className="text-sm quiet-link">
          {t('vaultUnlock.useRecoveryKey')}
        </Link>
      </form>
      <OtherAccounts />
    </AuthCard>
  );
}

/**
 * The directory shows the keys this device last unlocked with replaced, by
 * a chain only someone holding them could sign: the person, on another
 * device, or someone who has their old key (section 4.6, A15). Only the
 * person knows which.
 */
function DidYouReplace({ onDid, onDidnt }: { onDid: () => void; onDidnt: () => void }) {
  const { t } = useT('routes');
  return (
    <AuthCard
      title={t('vaultUnlock.replacedTitle')}
      description={t('vaultUnlock.replacedDescription')}
    >
      <div className="grid gap-3">
        <Button onClick={onDid}>{t('vaultUnlock.didIt')}</Button>
        <Button variant="outline" onClick={onDidnt}>
          {t('vaultUnlock.didntDoIt')}
        </Button>
        <p className="text-sm text-muted-foreground">{t('vaultUnlock.didItNote')}</p>
      </div>
    </AuthCard>
  );
}

/**
 * Someone else holds the person's keys. This device keeps the vault it had,
 * and the remembered unlock, and opens nothing with the replaced keys:
 * nothing more is signed or sealed with them here.
 */
function NotThem({ onDid }: { onDid: () => void }) {
  const { t } = useT('routes');
  return (
    <AuthCard
      title={t('vaultUnlock.notThemTitle')}
      description={t('vaultUnlock.notThemDescription')}
    >
      <div className="grid gap-3 text-sm">
        <p>{t('vaultUnlock.warnPeople')}</p>
        <p>{t('vaultUnlock.changePasswordNote')}</p>
        <Link to="/settings" hash="password" className="quiet-link">
          {t('vaultUnlock.changePassword')}
        </Link>
        <Button variant="outline" onClick={onDid}>
          {t('vaultUnlock.wasMe')}
        </Button>
      </div>
    </AuthCard>
  );
}
