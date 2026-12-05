import { Switch } from '@/components/ui/switch';
import { askBeforeMoves, useAskBeforeMoves } from '../page/ask-before-moves';
import { useT } from '../i18n';
import { showProperties, useShowProperties } from '../page/properties-shown';
import { SettingRow } from './rows';

/** Whether a drop opens Move to… on the place dropped on, instead of moving at once. */
export function AskBeforeMoves() {
  const { t } = useT('settings');
  const asking = useAskBeforeMoves();
  return (
    <SettingRow
      id="ask-before-moving"
      state={asking ? t('pages.askBeforeMoving.on') : t('pages.askBeforeMoving.off')}
      action={
        <Switch
          aria-label={t('rows.ask-before-moving.name')}
          checked={asking}
          onCheckedChange={(on) => askBeforeMoves.set(on)}
        />
      }
    />
  );
}

/** Whether a page’s properties start open, where the person hasn’t chosen otherwise on it. */
export function ShowProperties() {
  const { t } = useT('settings');
  const showing = useShowProperties();
  return (
    <SettingRow
      id="show-properties"
      state={t('pages.showProperties.state')}
      action={
        <Switch
          aria-label={t('rows.show-properties.name')}
          checked={showing}
          onCheckedChange={(on) => showProperties.set(on)}
        />
      }
    />
  );
}
