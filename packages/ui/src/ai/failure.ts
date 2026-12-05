import type { AiFailure, AiFailureCode } from '@wikistow/client';
import type { TFunction } from 'i18next';

/** The provider's own words, which `aiFailureMessage` puts at the end of a message. */
const SAID = / The provider said: “([\s\S]*)”$/;

/** The failures whose message ends with the provider's own words, as `aiFailureMessage` writes them. */
const SAYS_DETAIL = new Set<AiFailureCode>([
  'model-unknown',
  'rate-limited',
  'unavailable',
  'failed',
]);

/**
 * What to tell the person about an AI failure, in the language shown, by
 * its code, with the provider's own `detail`, untranslated, where the
 * client's `aiFailureMessage` gives it. That function says the same in English.
 */
export function aiFailureText(t: TFunction<'settings'>, code: AiFailureCode, detail?: string) {
  const text = t(`aiFailure.${code}`);
  return detail && SAYS_DETAIL.has(code) ? t('aiFailure.said', { text, detail }) : text;
}

/** `aiFailureText` of a failure a session reported, its detail read back from its message. */
export const aiFailureOf = (t: TFunction<'settings'>, failure: AiFailure) =>
  aiFailureText(t, failure.code, SAID.exec(failure.message)?.[1]);
