import { Button } from '@/components/ui/button';
import { Picker, type PickerOption } from '@/components/ui/picker';
import { linkHint } from '../desktop';
import { SettingRow } from '../settings/rows';
import { REPOSITORY } from '@wikistow/client/whats-new';
import { useT } from './i18n';
import { offeredLanguages, useLanguage, type Choice } from './language';
import { LANGUAGE_INFO, PSEUDO, languageInfo, languagesPreviewed } from './languages';

/** Where someone who reads a language well learns to improve its translation. */
export const TRANSLATING_GUIDE = `${REPOSITORY}/blob/main/docs/translating.md`;

/**
 * Settings' Language row: System, then each language the app offers, by
 * its own name, synced to the account. A language translated by machine
 * says so under the picker, with a link to improve it.
 */
export function LanguageRow() {
  const { t } = useT('settings');
  const { choice, shown, unsaved, setLanguage } = useLanguage();
  // The languages offered here, and the one chosen, which another device
  // previewing languages not shipped yet may have chosen.
  const listed = LANGUAGE_INFO.filter(
    (each) => offeredLanguages().includes(each) || each.code === choice,
  );
  const options: PickerOption<Choice>[] = [
    { value: 'system', label: t('appearance.language.system') },
    ...listed.map((each) => ({ value: each.code, label: each.name })),
    ...(languagesPreviewed() || choice === PSEUDO
      ? [{ value: PSEUDO, label: t('appearance.language.pseudo') } as const]
      : []),
  ];
  const info = shown === PSEUDO ? null : languageInfo(shown);
  return (
    <SettingRow
      id="language"
      state={
        unsaved !== null
          ? t('appearance.language.unsaved')
          : choice === 'system' && info
            ? t('appearance.language.systemState', { language: info.name })
            : t('appearance.language.state')
      }
      info={t('rows.language.explanation')}
      action={
        <Picker
          label={t('appearance.language.label')}
          className="w-48"
          value={choice}
          options={options}
          onChange={setLanguage}
        />
      }
    >
      {unsaved !== null && (
        <div>
          <Button size="sm" variant="outline" onClick={() => setLanguage(unsaved)}>
            {t('appearance.language.retry')}
          </Button>
        </div>
      )}
      {info?.machine && (
        <p className="text-[13px] text-muted-foreground">
          <span className="font-bold">{t('appearance.language.machine')}</span>{' '}
          {t('appearance.language.machineNote')}{' '}
          <a
            href={TRANSLATING_GUIDE}
            {...linkHint(TRANSLATING_GUIDE)}
            target="_blank"
            rel="noreferrer"
            className="font-bold text-primary-ink underline-offset-4 hover:underline"
          >
            {t('appearance.language.improve')}
          </a>
        </p>
      )}
    </SettingRow>
  );
}
