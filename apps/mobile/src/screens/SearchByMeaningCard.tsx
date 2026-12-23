import { useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import type { PhoneMeaning } from '../meaning';
import { meaningState } from '../meaning-state';
import type { Words } from '../words';
import { SettingRow, SettingsSection, SwitchRow } from './settings-parts';

/**
 * **Search by meaning** under You, beside **Keep for offline**, as the
 * web's Offline and search setting has it (ADR 0016, decision 5): off until
 * the person turns it on, as in a browser, and offered only with Every
 * page kept. While on, it says how far indexing has got. Turning it off
 * deletes the vectors kept and the model's files (`PhoneMeaning.forget`).
 */
export function SearchByMeaningCard({
  words,
  meaning,
  every,
  on,
  choose,
}: {
  words: Words;
  meaning: PhoneMeaning;
  /** Keep for offline is on Every page. */
  every: boolean;
  on: boolean;
  choose: (on: boolean) => Promise<void>;
}) {
  const status = useSyncExternalStore(meaning.subscribe, meaning.status);
  const [busy, setBusy] = useState(false);
  const change = (next: boolean) => {
    if (busy) return;
    setBusy(true);
    void choose(next)
      .catch(() => Alert.alert(words.keep.notChanged))
      .finally(() => setBusy(false));
  };
  return (
    <SettingsSection testID="search-by-meaning" {...(every && { note: words.meaning.explanation })}>
      {every ? (
        <SwitchRow
          testID="search-by-meaning-switch"
          name={words.meaning.name}
          note={meaningState(words, { every, on, status })}
          value={on}
          disabled={busy}
          onChange={change}
        />
      ) : (
        // Nothing to change until every page is kept: said, with no switch.
        <SettingRow
          testID="search-by-meaning"
          name={words.meaning.name}
          state={meaningState(words, { every, on, status })}
        />
      )}
    </SettingsSection>
  );
}
