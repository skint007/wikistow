import {
  confirmNewPassphrase,
  MIN_PASSPHRASE,
  passphraseProblem,
  type PassphraseFields,
  type PassphraseProblem,
} from '@wikistow/client';
import { sharingT } from '../sharing/text';

/** What a passphrase the checks refuse says (`passphraseProblem`, in the client library). */
function problemText(problem: PassphraseProblem): string {
  const t = sharingT();
  if (problem === 'tooShort') return t('vault.passphrase.tooShort', { count: MIN_PASSPHRASE });
  return t(`vault.passphrase.${problem}`);
}

/**
 * Check a new vault passphrase (`passphraseProblem`): it must differ from
 * the account password, compared on this device.
 */
export function checkPassphrase(fields: PassphraseFields): { value: string } | { error: string } {
  const problem = passphraseProblem(fields);
  return problem ? { error: problemText(problem) } : { value: fields.passphrase };
}

/**
 * `checkPassphrase`, then the account password typed is checked with the
 * server (`confirmNewPassphrase`), which never sends the passphrase.
 */
export async function confirmPassphrase(
  fields: PassphraseFields,
  verifyPassword: (accountPassword: string) => Promise<unknown>,
): Promise<{ value: string } | { error: string }> {
  const confirmed = await confirmNewPassphrase(fields, verifyPassword);
  return 'problem' in confirmed ? { error: problemText(confirmed.problem) } : confirmed;
}
