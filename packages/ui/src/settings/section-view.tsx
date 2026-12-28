import type { ComponentType } from 'react';
import { AvatarSettings } from '../account/avatar-settings';
import { AiSettings } from '../ai/ai-settings';
import { DailyNotesRow } from '../daily/settings-row';
import { desktop } from '../desktop';
import { LanguageRow } from '../i18n/language-row';
import { ReplacedKeysRow } from '../sharing/follow-notice';
import { PaletteRow, PluginThemesRow } from '../theme/theme-picker';
import { ChangeEmail, ChangeName, ListedToOthers } from './account';
import { BrowserClipping } from './browser-clipping';
import { KeepForOffline, SearchByMeaning } from './offline';
import { AskBeforeMoves, ShowProperties } from './pages';
import { ReplaceKeys } from './replace-keys';
import { SettingsCard, SettingsPage } from './rows';
import type { SectionId, Setting, SettingId } from './sections';
import { useShownSettings } from './shown';
import { ChangePassword, DesktopApps, Passkeys, TwoFactor } from './sign-in';
import { ChangePassphrase, IdleLock, RememberUnlock } from './vault';

/** What draws each setting's row. */
const ROWS: Record<SettingId, ComponentType> = {
  name: ChangeName,
  avatar: AvatarSettings,
  email: ChangeEmail,
  listed: ListedToOthers,
  password: ChangePassword,
  'two-factor': TwoFactor,
  passkeys: Passkeys,
  'desktop-apps': DesktopApps,
  'lock-when-idle': IdleLock,
  'remember-unlock': RememberUnlock,
  'change-passphrase': ChangePassphrase,
  'replace-keys': ReplaceKeys,
  'replaced-keys': ReplacedKeysRow,
  language: LanguageRow,
  palette: PaletteRow,
  'plugin-themes': PluginThemesRow,
  'daily-notes': DailyNotesRow,
  'ask-before-moving': AskBeforeMoves,
  'show-properties': ShowProperties,
  'browser-clipping': () => desktop && <BrowserClipping desktop={desktop} />,
  'keep-for-offline': KeepForOffline,
  'search-by-meaning': SearchByMeaning,
  'ai-provider': AiSettings,
};

type Card = { here: boolean; rows: (Setting & { id: SettingId })[] };

/**
 * One section of Settings: its title, then the rows this device shows
 * (`useShownSettings`), in cards. Rows kept on this device only get a card
 * of their own, headed "On this browser" or "On this computer", so a
 * section with both kinds of row has two cards.
 */
export function SettingsSectionView({ id }: { id: SectionId }) {
  const section = useShownSettings().find((each) => each.id === id);
  if (!section) return null;
  const cards: Card[] = [];
  for (const row of section.rows) {
    const here = row.here === true;
    const last = cards.at(-1);
    if (last && last.here === here) last.rows.push(row);
    else cards.push({ here, rows: [row] });
  }
  return (
    <SettingsPage id={id}>
      {cards.map((card) => (
        <SettingsCard key={card.rows[0]?.id} here={card.here}>
          {card.rows.map((row) => {
            const Row = ROWS[row.id];
            return <Row key={row.id} />;
          })}
        </SettingsCard>
      ))}
    </SettingsPage>
  );
}
