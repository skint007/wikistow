import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { KeptWrapperRefused } from './open';
import { day } from '../lib/format';
import { sharingT } from '../sharing/text';

/** What to say when a vault step fails. Settings are never weakened to make it work. */
export function vaultMessage(error: unknown): string {
  const t = sharingT();
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  switch (code) {
    case 'decrypt-failed':
      // Offline, against the wrapper kept at the last online unlock (ADR 0009, decision 5).
      return error instanceof KeptWrapperRefused
        ? t('vault.errors.keptRefused', { day: day(error.keptAt) })
        : t('vault.errors.decryptFailed');
    case 'kdf-failed':
      return t('vault.errors.kdfFailed');
    case 'unsupported-format':
      // As after someone replaced their keys with a newer app (section 4.6).
      return t('vault.errors.unsupportedFormat');
    case 'keys-replaced-elsewhere':
      return t('vault.errors.replacedElsewhere');
    case 'keys-rollback':
      // Neither the keys this device last unlocked with, nor keys that follow from them.
      return t('vault.errors.rollback');
    case 'signing-out':
      return desktop ? t('vault.errors.signingOutDesktop') : t('vault.errors.signingOut');
    case 'malformed':
      return t('vault.errors.malformed');
    default:
      return errorMessage(error);
  }
}
