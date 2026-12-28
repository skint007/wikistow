import { useId, type ComponentProps } from 'react';
import { useT } from '../../i18n';

/**
 * Whether the list of people shows a new account, asked before it exists:
 * confirming its address is what would list it. Changed later in
 * Settings → Account.
 */
export function ListedChoice(input: Omit<ComponentProps<'input'>, 'type' | 'id'>) {
  const { t } = useT('shell');
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-sm">
      <input
        {...input}
        id={id}
        type="checkbox"
        className="mt-0.5"
        aria-describedby={`${id}-note`}
      />
      <div className="grid gap-0.5">
        <label htmlFor={id}>{t('accountForm.listed')}</label>
        <p id={`${id}-note`} className="text-muted-foreground">
          {t('accountForm.listedNote')}
        </p>
      </div>
    </div>
  );
}
