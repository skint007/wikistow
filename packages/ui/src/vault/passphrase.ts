import { MIN_PASSPHRASE } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { sharingT } from '../sharing/text';

type Fields = { passphrase: string; repeat: string; accountPassword: string };

/**
 * Check a new vault passphrase. It must differ from the account password,
 * which the server sees at every sign-in: the comparison happens here, on
 * this device, and neither value is sent anywhere for it.
 */
export function checkPassphrase({
  passphrase,
  repeat,
  accountPassword,
}: Fields): { value: string } | { error: string } {
  if (passphrase.length < MIN_PASSPHRASE)
    return { error: sharingT()('vault.passphrase.tooShort', { count: MIN_PASSPHRASE }) };
  if (passphrase !== repeat) return { error: sharingT()('vault.passphrase.mismatch') };
  if (!accountPassword) return { error: sharingT()('vault.passphrase.needPassword') };
  // Spacing and capitals aside, it's still the same secret.
  const normal = (secret: string) => secret.trim().toLowerCase();
  if (normal(passphrase) === normal(accountPassword))
    return { error: sharingT()('vault.passphrase.samePassword') };
  return { value: passphrase };
}

/**
 * `checkPassphrase`, then the account password typed is checked with the
 * server, so a typo in it can't let the real one through as the passphrase.
 * `verifyPassword` sends the account password alone (the server knows it
 * already) and throws `wrong-password` if it is wrong. It runs only once the
 * two are known to differ, so the passphrase is never what gets sent.
 */
export async function confirmPassphrase(
  fields: Fields,
  verifyPassword: (accountPassword: string) => Promise<unknown>,
): Promise<{ value: string } | { error: string }> {
  const checked = checkPassphrase(fields);
  if ('error' in checked) return checked;
  try {
    await verifyPassword(fields.accountPassword);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'wrong-password')
      return { error: sharingT()('vault.passphrase.wrongPassword') };
    throw error;
  }
  return checked;
}
