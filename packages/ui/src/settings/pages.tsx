import { Switch } from '@/components/ui/switch';
import { askBeforeMoves, useAskBeforeMoves } from '../page/ask-before-moves';
import { showProperties, useShowProperties } from '../page/properties-shown';
import { SettingRow } from './rows';

/** Whether a drop opens Move to… on the place dropped on, instead of moving at once. */
export function AskBeforeMoves() {
  const asking = useAskBeforeMoves();
  return (
    <SettingRow
      id="ask-before-moving"
      state={
        asking
          ? 'Dropping a page or folder opens Move to…, for you to press Move'
          : 'Dropping a page or folder moves it at once, with Undo'
      }
      action={
        <Switch
          aria-label="Ask before moving"
          checked={asking}
          onCheckedChange={(on) => askBeforeMoves.set(on)}
        />
      }
    />
  );
}

/** Whether a page’s properties start open, where the person hasn’t chosen otherwise on it. */
export function ShowProperties() {
  const showing = useShowProperties();
  return (
    <SettingRow
      id="show-properties"
      state="Starts a page’s properties open, not collapsed to one line"
      action={
        <Switch
          aria-label="Show properties"
          checked={showing}
          onCheckedChange={(on) => showProperties.set(on)}
        />
      }
    />
  );
}
