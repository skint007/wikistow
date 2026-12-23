import { useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { showPropertiesChoice } from '../device';
import { ShowProperties } from '../show-properties';
import type { Words } from '../words';
import { SettingsSection, SwitchRow } from './settings-parts';

let choice: ShowProperties | null = null;
/** The phone's **Show properties**, read from the phone the first time it's asked for. */
const shownChoice = () => (choice ??= new ShowProperties(showPropertiesChoice));

/** Whether pages' Properties boxes start open (**Show properties**). */
export function useShowProperties(): boolean {
  const shown = shownChoice();
  return useSyncExternalStore(shown.subscribe, shown.get);
}

/** **Show properties** under You → Appearance, as the web's Settings has it under Pages. */
export function ShowPropertiesCard({ words }: { words: Words }) {
  const shown = shownChoice();
  const on = useSyncExternalStore(shown.subscribe, shown.get);
  return (
    <SettingsSection>
      <SwitchRow
        testID="show-properties"
        name={words.reader.showProperties}
        note={words.reader.showPropertiesState}
        value={on}
        onChange={(next) => void shown.choose(next).catch(() => Alert.alert(words.keep.notChanged))}
      />
    </SettingsSection>
  );
}
