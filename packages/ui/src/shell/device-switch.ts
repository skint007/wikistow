import { z } from 'zod';
import { keptValue, type KeptValue } from './kept-value';

/**
 * An on/off setting kept on the device in `localStorage` under `key`, like
 * the idle lock: stored only while it isn't `fallback`, so a device that
 * never changed it keeps nothing. A change made in another tab applies here
 * too. Read it in a component with `useDeviceSwitch`.
 */
export const deviceSwitch = (key: string, fallback: boolean): DeviceSwitch =>
  keptValue(key, z.boolean(), fallback);

export type DeviceSwitch = KeptValue<boolean>;

/** The switch's value now, drawn again as it changes. */
export const useDeviceSwitch = (setting: DeviceSwitch): boolean => setting.use();
