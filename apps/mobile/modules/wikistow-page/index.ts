// Runs a script in a web view's page, the app in front or not (#1855), by
// the app's own module (`android/`). Android only: iOS runs what React
// Native sends a view whether the app is in front or not.
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

type Native = { run(view: number, script: string): Promise<void> };

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<Native>('WikistowPage') : null;

/** Run `script` in the web view with the React tag `view`. False if this phone has another way to. */
export function runInPage(view: number, script: string): boolean {
  if (!native) return false;
  // A view that is gone has no page to run it in.
  void native.run(view, script).catch(() => {});
  return true;
}
