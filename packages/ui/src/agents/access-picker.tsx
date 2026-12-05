import { Picker } from '@/components/ui/picker';
import { useT } from '../i18n';
import type { Access } from '../sharing/model';

/** Every access an agent can be given, lowest first. */
const ACCESSES = ['reader', 'editor', 'publisher'] as const satisfies readonly Access[];

/**
 * The access an agent gets somewhere, named `label` (by default "Access"),
 * offering only `allowed`: an agent never gets more than its person. Its
 * choices are the agents screens' own words (`agents.access`).
 */
export function AgentAccessPicker({
  id,
  value,
  onChange,
  disabled,
  label,
  allowed,
}: {
  id: string;
  value: Access;
  onChange: (access: Access) => void;
  disabled?: boolean;
  label?: string;
  allowed: readonly Access[];
}) {
  const { t } = useT('settings');
  const options = ACCESSES.filter((access) => allowed.includes(access)).map((access) => ({
    value: access,
    label: t(`agents.access.${access}`),
  }));
  return (
    <Picker
      id={id}
      label={label ?? t('agents.pick.access')}
      value={value}
      options={options}
      disabled={disabled}
      onChange={onChange}
      className="w-auto font-bold"
    />
  );
}
