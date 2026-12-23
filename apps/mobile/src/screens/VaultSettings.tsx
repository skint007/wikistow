// You → Vault and keys (#1265): the face or finger switch, lock when idle,
// lock on leaving the app, and the passphrase, as the web's Settings →
// Vault and keys has them (`packages/ui/src/settings/vault.tsx`). Lock
// itself is on You's first screen.
import { View } from 'react-native';
import { space, themed } from '../theme';
import { IDLE_DELAYS } from '../vault-keys';
import { filled, type Words } from '../words';
import type { VaultKeysTools } from './VaultPanel';
import { useIsFocused } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { PassphraseForm } from './VaultForms';
import { reloadApps } from './SignInSettings';
import { ReplaceKeysRow } from './ReplaceKeys';
import { ReplacedKeysRow } from './ReplacedKeys';
import { Problem } from './parts';
import {
  Choices,
  Hint,
  Listed,
  SettingRow,
  SettingsSection,
  SwitchRow,
  useOpenRow,
} from './settings-parts';

/**
 * You → Vault and keys. An open row is drawn only while its screen is shown,
 * as the sign-in settings' are: leaving it drops whatever was typed into the
 * passphrase form. A change under way goes on with the vault panel, and the
 * row opened again joins it.
 */
export function VaultSettings(props: Parameters<typeof VaultSection>[0]) {
  const listed = useOpenRow() === null;
  return useIsFocused() || listed ? <VaultSection {...props} /> : null;
}

function VaultSection({
  words,
  keys,
  online,
  server,
  remember,
  notices,
}: {
  words: Words;
  keys: VaultKeysTools;
  online: boolean;
  server: string;
  /** The face or finger switch, where the phone has a check (`VaultParts`). */
  remember: ReactNode;
  /** What the vault says, such as what a passphrase change came to. */
  notices: ReactNode;
}) {
  const styles = useStyles();
  const w = words.vaultKeys;
  const { lockChoice } = keys;
  // Kept with the vault panel, not the row's form: closing the row, or
  // leaving You, mid-send neither starts a second change nor loses what the
  // first came to.
  const sending = keys.passphrase;
  // A change signs the other devices out: the list of them is loaded again.
  const queries = useQueryClient();
  const { landed } = keys;
  useEffect(() => {
    if (landed > 0) void reloadApps(queries);
  }, [landed, queries]);
  const [notKept, setNotKept] = useState(false);
  const chooseLock = async (choice: typeof lockChoice) =>
    setNotKept(!(await keys.chooseLock(choice)));
  const delayText = (minutes: number | null) =>
    minutes === null
      ? w.idleOff
      : minutes === 60
        ? w.idleHour
        : filled(w.idleMinutes, { number: minutes.toLocaleString() });
  const options = [null, ...IDLE_DELAYS];
  return (
    <View style={styles.stack}>
      {notices}
      <SettingsSection testID="vault-settings">
        <Listed>{remember}</Listed>
        <SettingRow name={w.idle} state={delayText(lockChoice.idle)} testID="row-idle">
          <Hint>{w.idleNote}</Hint>
          <Choices
            label={w.idle}
            options={options.map((minutes) => ({ value: minutes, label: delayText(minutes) }))}
            value={lockChoice.idle}
            choose={(minutes) => void chooseLock({ ...lockChoice, idle: minutes })}
            testID="idle"
          />
          {notKept && <Problem>{w.choiceNotKept}</Problem>}
        </SettingRow>
        <Listed>
          <SwitchRow
            testID="lock-background"
            name={w.background}
            note={w.backgroundNote}
            value={lockChoice.background}
            onChange={(on) => void chooseLock({ ...lockChoice, background: on })}
          />
        </Listed>
        <SettingRow name={w.passphrase} state={w.passphraseState} testID="row-passphrase">
          <Hint>{w.passphraseNote}</Hint>
          {!online && <Hint>{filled(w.offline, { server })}</Hint>}
          <PassphraseForm
            words={words}
            testID="change-passphrase"
            submitLabel={w.changePassphrase}
            busyLabel={w.changing}
            sending={sending}
          />
        </SettingRow>
        {keys.rotation && (
          <>
            <ReplaceKeysRow
              words={words}
              rotation={keys.rotation}
              online={online}
              server={server}
            />
            <ReplacedKeysRow words={words} rotation={keys.rotation} />
          </>
        )}
      </SettingsSection>
      <Listed>{notKept && <Problem>{w.choiceNotKept}</Problem>}</Listed>
    </View>
  );
}

const useStyles = themed(() => ({
  stack: { gap: space.medium },
}));
