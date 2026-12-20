// The phone's own signs that the person is leaving the app while one of
// its pickers is up (#1378), read by the app's own module (`android/`):
// the app's task hidden ("hidden"), the app away in a picker too long
// ("long"), the screen going off ("screenOff"), and Home or Recents.
// Android only: iOS shows its pickers inside the app, so going to the
// background there is always leaving.
import { Platform } from 'react-native';
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

type Native = {
  canWatch: boolean;
  watch(on: boolean): void;
  addListener(event: 'onLeave', listener: (event: { reason: string }) => void): EventSubscription;
};

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<Native>('WikistowLeave') : null;

/** Whether this phone can tell its pickers from leaving the app: Android 12L and later, with the module built in. */
export const canWatchLeaving = native?.canWatch === true;

/** Watches for leaving while one of the app's own pickers is open. Answers what to call once it settles. */
export function watchLeaving(): () => void {
  if (!native) return () => {};
  native.watch(true);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    native.watch(false);
  };
}

/** Calls `listener` each time the phone says the person is leaving the app. Answers how to stop. */
export function onLeave(listener: (reason: string) => void): () => void {
  const subscription = native?.addListener('onLeave', ({ reason }) => listener(reason));
  return () => subscription?.remove();
}
