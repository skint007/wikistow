import { failureDetail, sessionFailureDetail } from '@wikistow/client/assistant';
import type { AiFailure, AiFailureCode } from '@wikistow/client';
import type { TFunction } from 'i18next';

/**
 * What to tell the person about an AI failure, in the language shown, by
 * its code, with the provider's own `detail`, untranslated, where the
 * client's `aiFailureMessage` gives it. That function says the same in English.
 */
export function aiFailureText(t: TFunction<'settings'>, code: AiFailureCode, detail?: string) {
  const text = t(`aiFailure.${code}`);
  const said = failureDetail(code, detail);
  return said ? t('aiFailure.said', { text, detail: said }) : text;
}

/** `aiFailureText` of a failure a session reported, its detail read back from its message. */
export const aiFailureOf = (t: TFunction<'settings'>, failure: AiFailure) =>
  aiFailureText(t, failure.code, sessionFailureDetail(failure) ?? undefined);
