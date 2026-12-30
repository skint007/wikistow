import { changeVaultPassphrase, type ClientContext, type UnlockedVault } from '@wikistow/client';
import { ApiError, outcomeUnknown, type ApiClient } from '@wikistow/client/api';
import { vaultRoutes } from '@wikistow/contracts';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useEffect, useRef, useState } from 'react';
import { submitData } from '@/components/form/submit';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Picker } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { api, meQuery } from '../api';
import { useReauth } from '../auth/reauth';
import { whileKeptBy } from '../data/kept-store';
import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { PassphraseFields, readPassphrase } from '../routes/_app/vault/setup';
import { IDLE_DELAYS, idleLockDelay, useIdleLockDelay } from '../vault/idle-lock';
import { vaultMessage } from '../vault/messages';
import { keepChangedWrapper, rememberOpenVault } from '../vault/open';
import { onceUsed, passphraseOutcome, usePassphraseOutcome } from '../vault/passphrase-outcome';
import { useVault } from '../vault/store';
import { forgetInBrowser, useRememberedInBrowser } from '../vault/tab-unlock';
import { workerVaultCrypto } from '../vault/worker-crypto';
import { Explanation, FormRow, SettingRow, useKeptInSettings } from './rows';
import { useSettingsText } from './text';

export function IdleLock() {
  const { t } = useT('settings');
  const minutes = useIdleLockDelay();
  const options = [
    { value: 'off', label: t('vault.idle.off') },
    ...IDLE_DELAYS.map((delay) => ({
      value: String(delay),
      label: delay === 60 ? t('vault.idle.hour') : t('vault.idle.minutes', { count: delay }),
    })),
  ];
  return (
    <SettingRow
      id="lock-when-idle"
      state={t('vault.idle.state')}
      action={
        <Picker
          label={t('vault.idle.label')}
          className="w-36"
          value={minutes === null ? 'off' : String(minutes)}
          options={options}
          onChange={(value) => idleLockDelay.set(value === 'off' ? null : Number(value))}
        />
      }
    />
  );
}

/**
 * Whether this browser opens the vault on later visits without the
 * passphrase. Turning it on takes the open vault's key, so it needs the vault
 * open; a lock, sign-out or passphrase change turns it off.
 */
export function RememberUnlock() {
  const { t } = useT('settings');
  const settingText = useSettingsText().setting;
  const vault = useVault();
  const remembered = useRememberedInBrowser();
  const [error, setError] = useState<string | null>(null);
  async function change(on: boolean) {
    setError(null);
    try {
      if (!on) await forgetInBrowser();
      else if (vault.status === 'unlocked') await rememberOpenVault(vault.vault);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }
  const locked = vault.status !== 'unlocked';
  return (
    <SettingRow
      id="remember-unlock"
      state={locked && !remembered ? t('vault.remember.stateLocked') : t('vault.remember.state')}
      info={settingText('remember-unlock').explanation}
      action={
        <Switch
          aria-label={t('rows.remember-unlock.name')}
          checked={remembered}
          disabled={locked && !remembered}
          onCheckedChange={(on) => void change(on)}
        />
      }
    >
      {error && <FormMessage>{error}</FormMessage>}
    </SettingRow>
  );
}

/**
 * A change being sent, kept outside the form, so closing and opening it
 * again joins the same one rather than sending another. What came of it is
 * kept with Settings (`useKeptInSettings`), so the form opened again says it.
 * One that landed, or may have, is kept past Settings and the lock too, for as
 * long as the person may not know it (`passphraseOutcome`, #1323).
 */
let sending: Promise<void> | null = null;

type Outcome = { tone: 'error' | 'notice'; text: string };

/**
 * A new vault passphrase (#817): the same vault key, keys and recovery key,
 * wrapped under the new passphrase (`changeVaultPassphrase`). It needs a
 * recent sign-in, and the server signs out every other device. This browser
 * stops remembering the unlock, so a later visit asks for the new one.
 */
export function ChangePassphrase() {
  const { t } = useT('settings');
  return (
    <FormRow id="change-passphrase" state={t('vault.passphrase.state')}>
      <PassphraseForm />
    </FormRow>
  );
}

const vaultMoved = (caught: unknown) =>
  caught instanceof ApiError && caught.code === 'stale-vault-version';

/** What a failed change says. Nothing changed in any of these. */
function failure(t: TFunction<'settings'>, caught: unknown): string {
  if (caught instanceof Refused) return caught.message;
  if (vaultMoved(caught)) return t('vault.passphrase.stale');
  // As a change made on another device does to this one.
  if (caught instanceof ApiError && caught.status === 401) return t('vault.passphrase.signedOut');
  return vaultMessage(caught);
}

function PassphraseForm() {
  const { t } = useT('settings');
  const vault = useVault();
  const withReauth = useReauth();
  const remembered = useRememberedInBrowser();
  const [outcome, setOutcome] = useKeptInSettings<Outcome | null>('change-passphrase', null);
  const [busy, setBusy] = useState(sending !== null);
  const formRef = useRef<HTMLFormElement>(null);
  const { data: me } = useQuery(meQuery);
  // Said here while no answer of this visit's is, as after Settings was left mid-send.
  const left = usePassphraseOutcome(me?.account.id);
  const leftText =
    left &&
    ({
      tone: left === 'changed' ? 'notice' : 'error',
      text: t(`vault.passphrase.${left}`),
    } as const);
  const shown = outcome ?? (busy ? null : leftText);
  useEffect(() => {
    // Not while a refusal shows in its place: another tab may have sent it.
    if (!left || busy || outcome?.tone === 'error' || vault.status !== 'unlocked') return;
    return onceUsed(() => {
      // It stays on screen for as long as Settings does.
      if (!outcome) setOutcome(leftText);
      passphraseOutcome.seen();
    });
  });

  async function send(
    form: FormData,
    unlocked: UnlockedVault,
    ctx: ClientContext,
    /** Told as the write goes, with what says it is over. */
    written: (over: () => void) => void,
  ) {
    const { accountId } = unlocked;
    const passphrase = await readPassphrase(form);
    if ('error' in passphrase) throw new Refused(passphrase.error);
    // Whether the change itself went out, rather than only the read before it.
    let sent = false;
    let refused = () => {};
    const tracked: ApiClient = {
      ...api,
      call: ((route, input) => {
        if ((route as unknown) !== vaultRoutes.replaceVault) return api.call(route, input as never);
        sent = true;
        const write = passphraseOutcome.writing(accountId);
        written(write.over);
        refused = write.refused;
        return api.call(route, input as never).catch((caught: unknown) => {
          // Refused, it changed nothing: a lock needn't wait on, as for a recent sign-in asked for now.
          // But a vault that moved may have moved by this very change, sent twice on its way:
          // `changeVaultPassphrase` reads it to tell (#1774).
          if (!outcomeUnknown(caught) && !vaultMoved(caught)) write.refused();
          throw caught;
        });
      }) as ApiClient['call'],
    };
    const changed = await withReauth(() => {
      // Each try on its own: a first one refused for a recent sign-in sent nothing that stuck.
      sent = false;
      return changeVaultPassphrase({
        api: tracked,
        crypto: workerVaultCrypto,
        vault: unlocked,
        passphrase: passphrase.value,
      });
    }).catch(async (caught: unknown) => {
      // The server may have changed it and lost only its answer: a copy
      // remembered here would no longer open, so it goes as after a change.
      // Offline, an unlock takes the wrapper kept here, which is the old one,
      // so locking to find out could lock the person out: sending it again
      // once back online is safe, whichever way it went.
      if (!sent || !outcomeUnknown(caught)) {
        refused();
        throw caught;
      }
      passphraseOutcome.landed(accountId, 'unknown');
      const forgot =
        !desktop &&
        remembered &&
        (await forgetInBrowser().then(
          () => true,
          () => false,
        ));
      throw new Refused(
        forgot ? t('vault.passphrase.unknownForgot') : t('vault.passphrase.unknown'),
      );
    });
    // From here the passphrase is changed, whatever this device manages next.
    passphraseOutcome.landed(accountId, 'changed');
    // A session opened offline compares the vault's version once the server
    // answers: this change is this device's own.
    if (ctx.unconfirmed) ctx.unconfirmed.vaultVersion = changed.version;
    // Unlocking offline takes the new passphrase from now on (ADR 0009,
    // decision 5); failing that, the next check with the server keeps it.
    // Someone else may have signed in since it was sent (#1737).
    await whileKeptBy(accountId, () => keepChangedWrapper(changed)).catch(() => {});
    if (desktop) return t('vault.passphrase.changed');
    // A browser remembering the unlock asks for the new passphrase next visit.
    // Its copy names the old version, so it would no longer open anyway.
    const forgot =
      remembered &&
      (await forgetInBrowser().then(
        () => true,
        () => false,
      ));
    return forgot ? t('vault.passphrase.changedForgot') : t('vault.passphrase.changed');
  }

  async function submit(form: FormData) {
    if (vault.status !== 'unlocked' || sending) return;
    setBusy(true);
    setOutcome(null);
    let over = () => {};
    const run = send(form, vault.vault, vault.ctx, (end) => (over = end)).then(
      (text) => {
        setOutcome({ tone: 'notice', text });
        // Nothing typed stays in the page once it's sent.
        formRef.current?.reset();
      },
      (caught: unknown) => setOutcome({ tone: 'error', text: failure(t, caught) }),
    );
    sending = run;
    void run.finally(() => {
      over();
      if (sending === run) sending = null;
      setBusy(false);
    });
  }

  // Joined after the form was closed and opened again mid-send.
  useEffect(() => {
    const run = sending;
    if (!run) return;
    let live = true;
    void run.finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, []);

  if (vault.status !== 'unlocked') {
    return (
      <div className="grid gap-2">
        {left && (
          <FormMessage tone={left === 'changed' ? 'notice' : 'error'}>
            {t(`vault.passphrase.${left === 'changed' ? 'lockedChanged' : 'lockedUnknown'}`)}
          </FormMessage>
        )}
        <p className="text-sm">{t('vault.passphrase.locked')}</p>
      </div>
    );
  }
  return (
    <form ref={formRef} onSubmit={submitData(submit)} className="grid max-w-sm gap-4">
      <Explanation of="change-passphrase" />
      <p className="text-sm text-muted-foreground">
        {!desktop && remembered ? t('vault.passphrase.noteRemembered') : t('vault.passphrase.note')}
      </p>
      <PassphraseFields idPrefix="change-" />
      {shown && <FormMessage tone={shown.tone}>{shown.text}</FormMessage>}
      <Button type="submit" disabled={busy} className="justify-self-start">
        {busy ? t('vault.passphrase.changing') : t('vault.passphrase.submit')}
      </Button>
    </form>
  );
}

/** A check of what was typed that failed, said as it is. */
class Refused extends Error {}
