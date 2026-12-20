// The phone's own signs that the person is leaving the app (#1378), read by
// the app's own module (`android/`): the screen going off, and Home or
// Recents. Android only: iOS shows its pickers inside the app, so going to
// the background there is always leaving.
import { Platform } from 'react-native';
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

type Native = {
  addListener(event: 'onLeave', listener: (event: { reason: string }) => void): EventSubscription;
};

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<Native>('WikistowLeave') : null;

/** Calls `listener` each time the phone says the person is leaving the app. Answers how to stop. */
export function onLeave(listener: (reason: string) => void): () => void {
  const subscription = native?.addListener('onLeave', ({ reason }) => listener(reason));
  return () => subscription?.remove();
}
