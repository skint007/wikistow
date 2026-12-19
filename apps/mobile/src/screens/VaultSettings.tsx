// You → Vault and keys (#1265): lock when idle, lock on leaving the app,
// and the passphrase, as the web's Settings → Vault and keys has them
// (`packages/ui/src/settings/vault.tsx`). Lock and the face or finger
// switch stay on the vault's card above.
import { Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { space, themed, useColors } from '../theme';
import { IDLE_DELAYS } from '../vault-keys';
import { filled, type Words } from '../words';
import type { VaultKeysTools } from './VaultPanel';
import { useIsFocused } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { PassphraseForm } from './VaultForms';
import { reloadApps } from './SignInSettings';
import { ReplaceKeysRow } from './ReplaceKeys';
import { ReplacedKeysRow } from './ReplacedKeys';
import { Problem } from './parts';
import { Hint, SettingRow, SettingsSection } from './settings-parts';

/**
 * You → Vault and keys, drawn only while You is shown, as the sign-in
 * settings are: leaving it drops whatever was typed into the passphrase
 * form. A change under way goes on with the vault panel, and the section
 * drawn again joins it.
 */
export function VaultSettings(props: Parameters<typeof VaultSection>[0]) {
  return useIsFocused() ? <VaultSection {...props} /> : null;
}

function VaultSection({
  words,
  keys,
  online,
  server,
  openInBrowser,
}: {
  words: Words;
  keys: VaultKeysTools;
  online: boolean;
  server: string;
  openInBrowser: (url: string) => Promise<void>;
}) {
  const colors = useColors();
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
    <SettingsSection title={w.title} note={w.note} testID="vault-settings">
      <SettingRow
        name={w.idle}
        state={delayText(lockChoice.idle)}
        testID="row-idle"
        openLabel={words.security.open}
        closeLabel={words.security.close}
      >
        <Hint>{w.idleNote}</Hint>
        <View style={styles.choices} accessibilityRole="radiogroup">
          {options.map((minutes) => {
            const chosen = lockChoice.idle === minutes;
            return (
              <Pressable
                key={minutes ?? 'off'}
                testID={`idle-${minutes ?? 'off'}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: chosen }}
                onPress={() => void chooseLock({ ...lockChoice, idle: minutes })}
                style={[styles.choice, chosen && styles.chosen]}
              >
                <Text style={[styles.choiceText, chosen && styles.chosenText]}>
                  {delayText(minutes)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </SettingRow>
      <View style={styles.switchRow}>
        <View style={styles.switchText}>
          <Text style={styles.name}>{w.background}</Text>
          <Hint>{w.backgroundNote}</Hint>
        </View>
        <Switch
          testID="lock-background"
          accessibilityLabel={w.background}
          value={lockChoice.background}
          onValueChange={(on) => void chooseLock({ ...lockChoice, background: on })}
          trackColor={{ true: colors.primary, false: colors.border }}
          {...(Platform.OS === 'android' && { thumbColor: colors.card })}
        />
      </View>
      {notKept && (
        <View style={styles.switchRow}>
          <Problem>{w.choiceNotKept}</Problem>
        </View>
      )}
      <SettingRow
        name={w.passphrase}
        state={w.passphraseState}
        testID="row-passphrase"
        openLabel={words.security.open}
        closeLabel={words.security.close}
      >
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
            openInBrowser={openInBrowser}
            server={server}
          />
          <ReplacedKeysRow
            words={words}
            rotation={keys.rotation}
            openInBrowser={openInBrowser}
            server={server}
          />
        </>
      )}
    </SettingsSection>
  );
}

const useStyles = themed((colors) => ({
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  choice: {
    minHeight: 40,
    paddingHorizontal: space.medium,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chosen: { backgroundColor: colors.primary, borderColor: colors.primary },
  choiceText: { fontSize: 15, color: colors.foreground },
  chosenText: { color: colors.onPrimary, fontWeight: '700' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    padding: space.medium,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  switchText: { flex: 1, gap: 2 },
  name: { fontSize: 16, fontWeight: '700', color: colors.foreground },
}));
