import type { AiFailure, AiFailureCode } from '@wikistow/client';
import type { TFunction } from 'i18next';

/** The provider's own words, which `aiFailureMessage` puts at the end of a message. */
const SAID = / The provider said: “([\s\S]*)”$/;

/**
 * What to tell the person about an AI failure, in the language shown, by
 * its code, with the provider's own `detail`, untranslated, if it gave one.
 * The client's `aiFailureMessage` says the same in English.
 */
export function aiFailureText(t: TFunction<'settings'>, code: AiFailureCode, detail?: string) {
  const text = t(`aiFailure.${code}`);
  return detail ? t('aiFailure.said', { text, detail }) : text;
}

/** `aiFailureText` of a failure a session reported, its detail read back from its message. */
export const aiFailureOf = (t: TFunction<'settings'>, failure: AiFailure) =>
  aiFailureText(t, failure.code, SAID.exec(failure.message)?.[1]);
