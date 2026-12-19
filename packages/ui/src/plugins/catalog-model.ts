// What the Catalog section lists (#794): the library's plugins that come
// from the public plugin catalog, searched, narrowed by kind and device,
// counted and sorted. Kept apart from what draws it, so a catalog of
// hundreds is filtered from text prepared once, not read again at each key.
import {
  ago,
  shownEntries as shownOf,
  type CatalogEntry,
  type CatalogKind,
  type CatalogView,
} from '@wikistow/client/plugin-manage';
import type { TFunction } from 'i18next';
import type { Device, Manifest } from '@wikistow/plugin-sdk/manifest';
import { deviceTagLine } from './devices';
import { perLocale } from '../i18n/format';

export {
  catalogEntries,
  type CatalogEntry,
  type CatalogKind,
  type CatalogSort,
  type CatalogView,
} from '@wikistow/client/plugin-manage';

const byName = perLocale(
  (locale) => new Intl.Collator(locale, { sensitivity: 'base', numeric: true }),
);

/**
 * The entries the grid shows for `view`, in its order, and how many each
 * kind would show (`shownEntries` in the client library), names compared
 * in the language shown.
 */
export const shownEntries = (
  entries: readonly CatalogEntry[],
  view: CatalogView,
  device: Device,
): { shown: CatalogEntry[]; counts: Record<CatalogKind, number> } =>
  shownOf(entries, view, device, (a, b) => byName().compare(a, b));

/**
 * How long ago `time` was, by the calendar's days where the person is:
 * "today", "yesterday", "5 days ago", then weeks, months and years. A time
 * ahead of this device's clock is today.
 */
export function daysAgo(t: TFunction<'plugins'>, time: number, now: number): string {
  const said = ago(time, now);
  return 'count' in said ? t(`ago.${said.unit}`, { count: said.count }) : t(`ago.${said.unit}`);
}

/**
 * The devices a plugin is for, where it says it doesn't work on `device`,
 * as the card's label adds them: "Desktop app only". Null where it works
 * here, or doesn't say.
 */
export const forOtherDevices = (
  t: TFunction<'plugins'>,
  manifest: Manifest,
  device: Device,
): string | null =>
  manifest.platforms?.[device] === 'none' ? deviceTagLine(t, manifest.platforms) : null;
