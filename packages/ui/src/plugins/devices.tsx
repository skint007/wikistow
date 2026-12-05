// Which devices a plugin works on (#405): its manifest's `platforms` as
// tags, in the library and the approval dialog, and the device this app
// is running on, which the library can filter by.
import {
  DEVICES,
  type Device,
  type PlatformLevel,
  type Platforms,
} from '@wikistow/plugin-sdk/manifest';
import type { TFunction } from 'i18next';
import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { desktop } from '../desktop';
import { textLocale, useT } from '../i18n';
import { usePhoneLayout } from '../shell/phone-layout';

/** The device this app runs on: the desktop app, or by the layout it shows, a phone or a computer's browser. */
export function useDevice(): Device {
  const phone = usePhoneLayout();
  return desktop ? 'desktop' : phone ? 'phone' : 'browser';
}

/** A device tag's text, with the device it names where it names one. */
export type DeviceTag = { text: string; device?: Device };

/**
 * `platforms` as tags: Devices not stated; All devices; one device
 * alone, as Desktop app only; or each device it works on, as Desktop
 * app or Phone partial. A device it doesn't work on gets no tag.
 */
export function deviceTags(t: TFunction<'plugins'>, platforms: Platforms | undefined): DeviceTag[] {
  if (!platforms) return [{ text: t('devices.tags.notStated') }];
  const on = DEVICES.filter((device) => platforms[device] !== 'none');
  if (on.length === DEVICES.length && on.every((device) => platforms[device] === 'full'))
    return [{ text: t('devices.tags.all') }];
  const partial = (device: Device) => platforms[device] === 'partial';
  const [only] = on;
  if (on.length === 1 && only)
    return [
      {
        device: only,
        text: partial(only) ? t(`devices.onlyPartial.${only}`) : t(`devices.only.${only}`),
      },
    ];
  if (on.length === 0) return [{ text: t('devices.tags.none') }];
  return on.map((device) => ({
    device,
    text: partial(device) ? t(`devices.partial.${device}`) : t(`devices.tag.${device}`),
  }));
}

/** `platforms`' tags in one line, as a card's label adds them: "Desktop app only". */
export const deviceTagLine = (t: TFunction<'plugins'>, platforms: Platforms | undefined) =>
  new Intl.ListFormat(textLocale(), { type: 'unit', style: 'short' }).format(
    deviceTags(t, platforms).map(({ text }) => text),
  );

/** Whether a plugin says it works on `device`, fully or partly. Not stated isn't. */
export const worksOn = (platforms: Platforms | undefined, device: Device) =>
  platforms !== undefined && platforms[device] !== 'none';

const HOW: Record<PlatformLevel, 'fully' | 'partly' | 'not'> = {
  full: 'fully',
  partial: 'partly',
  none: 'not',
};

/** `platforms` as a sentence: "It says it works fully in the desktop app, partly in …". */
function devicesSentence(t: TFunction<'plugins'>, platforms: Platforms | undefined) {
  if (!platforms) return t('devices.sentence.unstated');
  if (DEVICES.every((device) => platforms[device] === 'full')) return t('devices.sentence.allFull');
  const parts = DEVICES.map((device) => t(`devices.works.${HOW[platforms[device]]}.${device}`));
  const list = new Intl.ListFormat(textLocale(), { type: 'conjunction' }).format(parts);
  return t('devices.sentence.list', { list });
}

/** A plugin’s device tags, as outline badges. */
export function DeviceTags({ platforms }: { platforms: Platforms | undefined }) {
  const { t } = useT('plugins');
  return deviceTags(t, platforms).map((tag) => (
    <Badge
      key={tag.text}
      variant="outline"
      title={tag.device === 'browser' ? t('devices.onComputer') : undefined}
    >
      {tag.text}
    </Badge>
  ));
}

/** A warning line, in the draft colour, as Settings shows one. */
export function Warning({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-1.5 rounded-row bg-status-draft px-2 py-1 text-status-draft-foreground"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" strokeWidth={2} />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}

/**
 * What the approval dialog says of a plugin's devices: its tags, the
 * sentence they stand for, the author's note, and a warning when it says
 * it doesn't work on the device the person is using. Approving still works.
 */
export function ApprovalDevices({ platforms }: { platforms: Platforms | undefined }) {
  const { t } = useT('plugins');
  const device = useDevice();
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <DeviceTags platforms={platforms} />
      </div>
      <p>
        {devicesSentence(t, platforms)}
        {platforms?.note && ` ${platforms.note}`}
      </p>
      {platforms?.[device] === 'none' && <Warning>{t(`devices.notHere.${device}`)}</Warning>}
    </>
  );
}
