// The phone's own forms for the vault's keys (#1265), as the web's pages are
// (`packages/ui/src/routes/_app/vault/setup.tsx`, `recover.tsx`, and
// Settings' passphrase change): a new passphrase with its repeat and the
// account password, the recovery key to save with two of its groups typed
// back, and the recovery key to open the vault with. What they do is the
// vault panel's; these only ask, and say what came of it.
import type { PassphraseFields as Fields, PassphraseProblem } from '@wikistow/client';
import { useCallback, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { Hint, LabelledField, Notice } from './settings-parts';

/** What a passphrase the checks refuse says. */
export function passphraseText(words: Words, problem: PassphraseProblem, min: number): string {
  const w = words.vaultKeys;
  if (problem === 'tooShort') return filled(w.tooShort, { number: min.toLocaleString() });
  return w[problem];
}

/** What a passphrase form says under it. */
export type Said = { tone: 'problem' | 'notice'; text: string } | null;

/**
 * Sending a passphrase form, one at a time, and what came of it: kept by
 * whoever outlives the form, as a settings row that closes and opens again
 * joins the send under way and still says how the last one ended.
 */
export type Sending = {
  busy: boolean;
  said: Said;
  submit: (fields: Fields) => Promise<boolean>;
  /** Forget what the last one came to, as a form shown afresh. */
  reset: () => void;
};

export function useSending(send: (fields: Fields) => Promise<Said>): Sending {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const running = useRef(false);
  const latest = useRef(send);
  latest.current = send;
  const submit = useCallback(async (fields: Fields) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setSaid(null);
    try {
      const outcome = await latest.current(fields);
      setSaid(outcome);
      return outcome?.tone !== 'problem';
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  const reset = useCallback(() => setSaid(null), []);
  return { busy, said, submit, reset };
}

/**
 * The new passphrase, its repeat, and the account password, compared with
 * it on the phone and checked with the server, as the web's `PassphraseFields`.
 * Nothing typed outlives the form.
 */
export function PassphraseForm({
  words,
  submitLabel,
  busyLabel,
  testID,
  send,
  sending: given,
}: {
  words: Words;
  submitLabel: string;
  busyLabel: string;
  testID: string;
  /**
   * Sends what was typed. Answers what to say under the form, or null when
   * it is done, which clears the fields.
   */
  send?: (fields: Fields) => Promise<Said>;
  /** The sending, when something that outlives the form keeps it (`useSending`). */
  sending?: Sending;
}) {
  const w = words.vaultKeys;
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const own = useSending(send ?? (async () => null));
  const { busy, said, submit: sendNow } = given ?? own;
  const submit = async () => {
    // Nothing typed stays once it is taken.
    if (await sendNow({ passphrase, repeat, accountPassword })) {
      setPassphrase('');
      setRepeat('');
      setAccountPassword('');
    }
  };
  return (
    <>
      <LabelledField
        testID={`${testID}-passphrase`}
        label={w.newPassphrase}
        value={passphrase}
        onChangeText={setPassphrase}
        secureTextEntry
        textContentType="newPassword"
        autoComplete="new-password"
        editable={!busy}
      />
      <LabelledField
        testID={`${testID}-repeat`}
        label={w.repeat}
        value={repeat}
        onChangeText={setRepeat}
        secureTextEntry
        textContentType="newPassword"
        autoComplete="new-password"
        editable={!busy}
      />
      <LabelledField
        testID={`${testID}-password`}
        label={w.accountPassword}
        value={accountPassword}
        onChangeText={setAccountPassword}
        secureTextEntry
        textContentType="password"
        autoComplete="current-password"
        editable={!busy}
      />
      {said &&
        (said.tone === 'problem' ? (
          <Problem>{said.text}</Problem>
        ) : (
          <Notice testID={`${testID}-outcome`}>{said.text}</Notice>
        ))}
      <Button
        testID={`${testID}-submit`}
        label={busy ? busyLabel : submitLabel}
        busy={busy}
        onPress={() => void submit()}
      />
    </>
  );
}

/** The recovery key typed, to open the vault with, as the web's `RecoveryKey`. */
export function RecoveryKeyForm({
  words,
  busy,
  problem,
  onOpen,
  onBack,
}: {
  words: Words;
  busy: boolean;
  problem: string | null;
  onOpen: (recoveryKey: string) => void;
  onBack: () => void;
}) {
  const styles = useStyles();
  const w = words.vaultKeys;
  const [key, setKey] = useState('');
  return (
    <>
      <Text style={styles.title} accessibilityRole="header">
        {w.recoverTitle}
      </Text>
      <Hint>{w.recoverDescription}</Hint>
      <LabelledField
        testID="recovery-key-field"
        label={w.recoveryKey}
        value={key}
        onChangeText={setKey}
        editable={!busy}
        autoFocus
        onSubmitEditing={() => key.trim() && onOpen(key.trim())}
      />
      {problem && <Problem>{problem}</Problem>}
      <Button
        testID="recovery-open"
        label={busy ? w.opening : w.continue}
        busy={busy}
        onPress={() => key.trim() && onOpen(key.trim())}
      />
      {!busy && <Button testID="recovery-back" quiet label={w.back} onPress={onBack} />}
    </>
  );
}

/**
 * A new vault's recovery key to save, with two of its groups typed back,
 * as the web's setup asks (`SaveRecoveryKey`). What was typed goes with the form.
 */
export function SaveRecoveryKeyForm({
  words,
  groups,
  asked,
  busy,
  problem,
  onSave,
}: {
  words: Words;
  groups: readonly string[];
  asked: readonly [number, number];
  busy: boolean;
  problem: string | null;
  onSave: (typed: readonly string[]) => void;
}) {
  const styles = useStyles();
  const w = words.vaultSetup;
  const [typed, setTyped] = useState<[string, string]>(['', '']);
  return (
    <>
      <Text style={styles.title} accessibilityRole="header">
        {w.saveTitle}
      </Text>
      <Hint>{w.saveDescription}</Hint>
      <View style={styles.key}>
        <Text testID="setup-recovery-key" style={styles.mono} selectable>
          {groups.join(' ')}
        </Text>
      </View>
      <Hint>{w.confirmHint}</Hint>
      {asked.map((index, i) => (
        <LabelledField
          key={index}
          testID={`setup-group-${i}`}
          label={filled(w.group, { number: (index + 1).toLocaleString() })}
          value={typed[i] ?? ''}
          onChangeText={(text) => setTyped((was) => (i === 0 ? [text, was[1]] : [was[0], text]))}
          spellCheck={false}
          editable={!busy}
        />
      ))}
      {problem && <Problem>{problem}</Problem>}
      <Button testID="setup-saved" label={w.saved} busy={busy} onPress={() => onSave(typed)} />
    </>
  );
}

export const useFormStyles = themed((colors) => ({
  title: { fontSize: 18, fontWeight: '700', color: colors.foreground },
}));

const useStyles = themed((colors) => ({
  // As the forms' title (`useFormStyles`).
  title: { fontSize: 18, fontWeight: '700', color: colors.foreground },
  key: { backgroundColor: colors.background, borderRadius: 12, padding: space.medium },
  mono: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 15,
    lineHeight: 22,
    color: colors.foreground,
  },
}));
