import { useState } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Picker } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '../errors';
import { IDLE_DELAYS, idleLockDelay, useIdleLockDelay } from '../vault/idle-lock';
import { rememberOpenVault } from '../vault/open';
import { useVault } from '../vault/store';
import { forgetInBrowser, useRememberedInBrowser } from '../vault/tab-unlock';
import { SettingRow } from './rows';
import { settingOf } from './sections';

const IDLE_OPTIONS = [
  { value: 'off', label: 'Off' },
  ...IDLE_DELAYS.map((minutes) => ({
    value: String(minutes),
    label: minutes === 60 ? '1 hour' : `${minutes} minutes`,
  })),
];

export function IdleLock() {
  const minutes = useIdleLockDelay();
  return (
    <SettingRow
      id="lock-when-idle"
      state="Locks your vault when nobody is using WikiStow"
      info={settingOf('lock-when-idle').explanation}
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
      info={settingOf('remember-unlock').explanation}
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
