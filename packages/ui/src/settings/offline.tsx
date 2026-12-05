import { useQuery } from '@tanstack/react-query';
import { Picker } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { keepChanged, keepEveryPage, useKeeping } from '../data/keeper';
import { keptStore } from '../data/kept-store';
import { desktop } from '../desktop';
import { formatLocale, useT } from '../i18n';
import { useMeaningStatus } from '../meaning/background';
import { meaningSettingState, searchByMeaning, useMeaningOffer } from '../meaning/setting';
import { useDeviceSwitch } from '../shell/device-switch';
import { PLAIN, useVault } from '../vault/store';
import { SettingRow } from './rows';
import { useSettingsText } from './text';
import { bytes } from '../lib/format';

const KEEP_VALUES = ['every', 'opened'] as const;

/**
 * **Keep for offline** (ADR 0009, decision 1): every page, or the pages
 * opened on this device, with how much is kept, and the keeper's progress
 * while it runs. A desktop app without a trusted keyring keeps nothing
 * between launches, so the choice is off there.
 */
export function KeepForOffline() {
  const { t } = useT('settings');
  const settingText = useSettingsText().setting;
  const vault = useVault();
  const every = useDeviceSwitch(keepEveryPage());
  const { progress, runs } = useKeeping();
  const { data: onDisk } = useQuery({
    queryKey: ['kept-on-disk'],
    queryFn: async () => (await keptStore()).onDisk,
  });
  const ctx = vault.status === 'unlocked' ? vault.ctx : null;
  const { data: usage } = useQuery({
    queryKey: [PLAIN, 'kept-usage', runs],
    queryFn: () => ctx?.keptContent?.usage() ?? null,
    enabled: ctx !== null,
  });
  const options = KEEP_VALUES.map((value) => ({ value, label: t(`offline.keep.${value}`) }));
  function change(value: (typeof KEEP_VALUES)[number]) {
    keepEveryPage().set(value === 'every');
    // Asked once kept: a browser may clear storage it wasn't asked to keep.
    if (value === 'every' && !desktop) void navigator.storage?.persist?.().catch(() => false);
    if (ctx) keepChanged(ctx);
  }
  const keyless = onDisk === false;
  return (
    <SettingRow
      id="keep-for-offline"
      state={
        keyless
          ? t('offline.keep.keyless')
          : progress
            ? t('offline.keep.progress', {
                done: progress.pages.toLocaleString(formatLocale()),
                total: progress.total.toLocaleString(formatLocale()),
              })
            : usage
              ? t('offline.keep.usage', {
                  count: usage.pages,
                  pages: usage.pages.toLocaleString(formatLocale()),
                  size: bytes(usage.bytes),
                })
              : every
                ? t('offline.keep.everyState')
                : t('offline.keep.openedState')
      }
      info={settingText('keep-for-offline').explanation}
      action={
        <Picker
          label={t('rows.keep-for-offline.name')}
          className="w-40"
          value={every && !keyless ? 'every' : 'opened'}
          options={options}
          disabled={keyless}
          onChange={change}
        />
      }
    >
      {/* A warning to act on before relying on it, so it isn't behind the info button. */}
      {!keyless && onIPhoneOrIPad() && (
        <p className="text-[13px] text-muted-foreground">{t('offline.keep.safari')}</p>
      )}
    </SettingRow>
  );
}

/**
 * **Search by meaning** (ADR 0016, decision 5): on by default in the
 * desktop app, and for a computer's browser to turn on, both only with
 * **Keep for offline** on Every page, and not shown on phones yet
 * (`useShownSettings` leaves the row out there). While on, it says how far
 * indexing has got. Turning it off deletes the vectors kept and the model's
 * files the browser kept.
 */
export function SearchByMeaning() {
  const { t } = useT('settings');
  const settingText = useSettingsText().setting;
  const on = useDeviceSwitch(searchByMeaning());
  const offer = useMeaningOffer();
  const status = useMeaningStatus();
  // Turned off, each tab stops its queue, then deletes the vectors kept and
  // the model's files (`useMeaningIndex`).
  const change = (next: boolean) => searchByMeaning().set(next);
  // Not on phones yet; where it needs Every page, it says so, with no switch.
  if (offer === null || offer === 'phone') return null;
  return (
    <SettingRow
      id="search-by-meaning"
      state={meaningSettingState(t, offer, { on, desktop: desktop !== null, status })}
      info={offer === 'offered' && settingText('search-by-meaning').explanation}
      action={
        offer === 'offered' && (
          <Switch
            aria-label={t('rows.search-by-meaning.name')}
            checked={on}
            onCheckedChange={change}
          />
        )
      }
    />
  );
}

/**
 * Safari on an iPhone or iPad, where a site's storage goes after seven days
 * without a visit and an app on the home screen has storage of its own
 * (ADR 0009, decision 6). An iPad asks for the Mac site, so it is the Mac
 * that has a touch screen.
 */
const onIPhoneOrIPad = () =>
  !desktop &&
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
