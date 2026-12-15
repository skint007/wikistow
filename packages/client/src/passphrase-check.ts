// The checks a new vault passphrase passes before anything is made with it,
// shared by the web, the desktop app and the phone (setup, recovery, the
// passphrase change and Replace my keys). Each app says the problem in its
// own words.
import { ApiError } from './api/client.ts';
import { MIN_PASSPHRASE } from './vault.ts';

export type PassphraseFields = { passphrase: string; repeat: string; accountPassword: string };

/** Why a new passphrase isn't taken. */
export type PassphraseProblem =
  | 'tooShort'
  | 'mismatch'
  | 'needPassword'
  | 'samePassword'
  | 'wrongPassword';

/**
 * Check a new vault passphrase. It must differ from the account password,
 * which the server sees at every sign-in: the comparison happens here, on
 * this device, and neither value is sent anywhere for it.
 */
export function passphraseProblem({
  passphrase,
  repeat,
  accountPassword,
}: PassphraseFields): Exclude<PassphraseProblem, 'wrongPassword'> | null {
  if (passphrase.length < MIN_PASSPHRASE) return 'tooShort';
  if (passphrase !== repeat) return 'mismatch';
  if (!accountPassword) return 'needPassword';
  // Spacing and capitals aside, it's still the same secret.
  const normal = (secret: string) => secret.trim().toLowerCase();
  if (normal(passphrase) === normal(accountPassword)) return 'samePassword';
  return null;
}

/**
 * `passphraseProblem`, then the account password typed is checked with the
 * server, so a typo in it can't let the real one through as the passphrase.
 * `verifyPassword` sends the account password alone (the server knows it
 * already) and throws `wrong-password` if it is wrong. It runs only once the
 * two are known to differ, so the passphrase is never what gets sent.
 */
export async function confirmNewPassphrase(
  fields: PassphraseFields,
  verifyPassword: (accountPassword: string) => Promise<unknown>,
): Promise<{ value: string } | { problem: PassphraseProblem }> {
  const problem = passphraseProblem(fields);
  if (problem) return { problem };
  try {
    await verifyPassword(fields.accountPassword);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'wrong-password')
      return { problem: 'wrongPassword' };
    throw error;
  }
  return { value: fields.passphrase };
}
