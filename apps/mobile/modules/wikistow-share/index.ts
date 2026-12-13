// What another app shares to WikiStow (#1046), read by the app's own module
// (`android/`): its text, a subject, and the files copied into the app's
// cache. Android only for now; elsewhere nothing is ever shared.
import { Platform } from 'react-native';
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** A file shared, copied into the app's cache at `path`. */
export type SharedFile = { path: string; name: string; mediaType: string; size: number };

/** What was shared: the text or link, a subject, its files, and how many couldn't be taken. */
export type Shared = {
  text: string | null;
  subject: string | null;
  files: SharedFile[];
  refused: number;
};

type Native = {
  take(): Promise<Shared | null>;
  drop(path: string): void;
  clear(): void;
  addListener(event: 'onShare', listener: () => void): EventSubscription;
};

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<Native>('WikistowShare') : null;

/** The oldest share waiting, its files copied, taken once; or null. */
export const takeShared = (): Promise<Shared | null> => native?.take() ?? Promise.resolve(null);

/** A shared file's copy, deleted once the app is done with it. */
export const dropShared = (path: string): void => native?.drop(path);

/** Every share waiting and every copy deleted, as on signing out. */
export const clearShared = (): void => native?.clear();

/** Calls `listener` when something is shared while the app runs. Answers how to stop. */
export function onShared(listener: () => void): () => void {
  const subscription = native?.addListener('onShare', listener);
  return () => subscription?.remove();
}
