import { useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import type { Words } from '../words';
import { useAccountStores } from './account-stores';
import { SettingsSection, SwitchRow } from './settings-parts';

/** Whether pages' Properties boxes start open (**Show properties**). */
export function useShowProperties(): boolean {
  const shown = useAccountStores().showProperties;
  return useSyncExternalStore(shown.subscribe, shown.get);
}

/** **Show properties** under You → Appearance, as the web's Settings has it under Pages. */
export function ShowPropertiesCard({ words }: { words: Words }) {
  const shown = useAccountStores().showProperties;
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
