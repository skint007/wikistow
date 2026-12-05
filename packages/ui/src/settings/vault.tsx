import { changeVaultPassphrase, type ClientContext, type UnlockedVault } from '@wikistow/client';
import { ApiError, outcomeUnknown, type ApiClient } from '@wikistow/client/api';
import { vaultRoutes } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import { submitData } from '@/components/form/submit';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Picker } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { api } from '../api';
import { useReauth } from '../auth/reauth';
import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { PassphraseFields, readPassphrase } from '../routes/_app/vault/setup';
import { IDLE_DELAYS, idleLockDelay, useIdleLockDelay } from '../vault/idle-lock';
import { vaultMessage } from '../vault/messages';
import { keepChangedWrapper, rememberOpenVault } from '../vault/open';
import { useVault } from '../vault/store';
import { forgetInBrowser, useRememberedInBrowser } from '../vault/tab-unlock';
import { workerVaultCrypto } from '../vault/worker-crypto';
import { Explanation, FormRow, SettingRow, useKeptInSettings } from './rows';
import { useSettingsText } from './text';

const IDLE_OPTIONS = [
  { value: 'off', label: 'Off' },
  ...IDLE_DELAYS.map((minutes) => ({
    value: String(minutes),
    label: minutes === 60 ? '1 hour' : `${minutes} minutes`,
  })),
];

export function IdleLock() {
  const settingText = useSettingsText().setting;
  const minutes = useIdleLockDelay();
  return (
    <SettingRow
      id="lock-when-idle"
      state="Locks your vault when nobody is using WikiStow"
      info={settingText('lock-when-idle').explanation}
      action={
        <Picker
          label="Lock after"
          className="w-36"
          value={minutes === null ? 'off' : String(minutes)}
          options={IDLE_OPTIONS}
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
      state={
        <>
          Skips the passphrase on later visits. Anyone using this browser profile can read your
          vault.
          {locked && !remembered && ' Unlock your vault to turn it on.'}
        </>
      }
      info={settingText('remember-unlock').explanation}
      action={
        <Switch
          aria-label="Remember unlock"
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
  return (
    <FormRow id="change-passphrase" state="Your keys and recovery key stay the same" label="Change">
      <PassphraseForm />
    </FormRow>
  );
}

const CHANGED = 'Your passphrase is changed, and your other devices are signed out.';

/** What a failed change says. Nothing changed in any of these. */
function failure(caught: unknown): string {
  if (caught instanceof Refused) return caught.message;
  if (caught instanceof ApiError && caught.code === 'stale-vault-version')
    return 'Your vault changed on another device meanwhile, so your passphrase didn’t change. Lock your vault, unlock it with the passphrase it takes now, and try again.';
  // As a change made on another device does to this one.
  if (caught instanceof ApiError && caught.status === 401)
    return 'You were signed out, so your passphrase didn’t change here. If you changed it on another device, sign in again and unlock with that one.';
  return vaultMessage(caught);
}

function PassphraseForm() {
  const vault = useVault();
  const withReauth = useReauth();
  const remembered = useRememberedInBrowser();
  const [outcome, setOutcome] = useKeptInSettings<Outcome | null>('change-passphrase', null);
  const [busy, setBusy] = useState(sending !== null);
  const formRef = useRef<HTMLFormElement>(null);

  async function send(form: FormData, unlocked: UnlockedVault, ctx: ClientContext) {
    const passphrase = await readPassphrase(form);
    if ('error' in passphrase) throw new Refused(passphrase.error);
    // Whether the change itself went out, rather than only the read before it.
    let sent = false;
    const tracked: ApiClient = {
      ...api,
      call: ((route, input) => {
        if ((route as unknown) === vaultRoutes.replaceVault) sent = true;
        return api.call(route, input as never);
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
      if (!sent || !outcomeUnknown(caught)) throw caught;
      const forgot =
        !desktop &&
        remembered &&
        (await forgetInBrowser().then(
          () => true,
          () => false,
        ));
      throw new Refused(
        `The server didn’t answer, so WikiStow can’t tell whether your passphrase changed. Keep your vault open, and once you’re back online, change it again.${forgot ? ' This browser no longer remembers your unlock.' : ''}`,
      );
    });
    // From here the passphrase is changed, whatever this device manages next.
    // A session opened offline compares the vault's version once the server
    // answers: this change is this device's own.
    if (ctx.unconfirmed) ctx.unconfirmed.vaultVersion = changed.version;
    // Unlocking offline takes the new passphrase from now on (ADR 0009,
    // decision 5); failing that, the next check with the server keeps it.
    await keepChangedWrapper(changed).catch(() => {});
    if (desktop) return CHANGED;
    // A browser remembering the unlock asks for the new passphrase next visit.
    // Its copy names the old version, so it would no longer open anyway.
    const forgot =
      remembered &&
      (await forgetInBrowser().then(
        () => true,
        () => false,
      ));
    return forgot
      ? `${CHANGED} This browser no longer remembers your unlock: turn Remember unlock on again if you want it.`
      : CHANGED;
  }

  async function submit(form: FormData) {
    if (vault.status !== 'unlocked' || sending) return;
    setBusy(true);
    setOutcome(null);
    const run = send(form, vault.vault, vault.ctx).then(
      (text) => {
        setOutcome({ tone: 'notice', text });
        // Nothing typed stays in the page once it's sent.
        formRef.current?.reset();
      },
      (caught: unknown) => setOutcome({ tone: 'error', text: failure(caught) }),
    );
    sending = run;
    void run.finally(() => {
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
      <p className="text-sm">
        Unlock your vault first. If you lost your passphrase, use your recovery key.
      </p>
    );
  }
  return (
    <form ref={formRef} onSubmit={submitData(submit)} className="grid max-w-sm gap-4">
      <Explanation of="change-passphrase" />
      <p className="text-sm text-muted-foreground">
        This signs you out on your other devices.
        {!desktop && remembered && ' This browser stops remembering your unlock.'} A device that is
        offline still opens with your old passphrase until it is back online.
      </p>
      <PassphraseFields idPrefix="change-" />
      {outcome && <FormMessage tone={outcome.tone}>{outcome.text}</FormMessage>}
      <Button type="submit" disabled={busy} className="justify-self-start">
        {busy ? 'Changing…' : 'Change passphrase'}
      </Button>
    </form>
  );
}

/** A check of what was typed that failed, said as it is. */
class Refused extends Error {}
