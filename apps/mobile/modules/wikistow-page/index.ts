// Runs a script in a web view's page, the app in front or not (#1855), by
// the app's own module (`android/`). Android only: iOS runs what React
// Native sends a view whether the app is in front or not. And a timer for
// the background (#1910).
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

type Native = {
  run(view: number, script: string): Promise<void>;
  wait(ms: number): Promise<void>;
  nameOf(uri: string): Promise<string | null>;
  letGo(uri: string): void;
};

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<Native>('WikistowPage') : null;

/** Run `script` in the web view with the React tag `view`; null where the web view's own way is the one. */
export const runInPage: ((view: number, script: string) => void) | null =
  native &&
  ((view, script) => {
    // A view that is gone has no page to run it in.
    void native.run(view, script).catch(() => {});
  });

/** Runs `run` once `ms` have passed, unless the returned function is called first. */
export type Timer = (run: () => void, ms: number) => () => void;

/**
 * A timer that runs while the app is in the background too, on Android,
 * which holds React Native's own until the app is back (#1910): for as long
 * as Android lets the app's process run. Null where the phone has no need
 * of it: iOS isn't known to hold them.
 */
export const awayTimer: Timer | null =
  native &&
  ((run, ms) => {
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      run();
    };
    void native.wait(ms).then(end, () => setTimeout(end, ms));
    return () => {
      over = true;
    };
  });

/** `awayTimer`, or React Native's own where there is none. */
export const runAfter: Timer =
  awayTimer ??
  ((run, ms) => {
    const set = setTimeout(run, ms);
    return () => clearTimeout(set);
  });

/** What the file at `uri`, from the system's picker, is called (#1891); null where nothing says. */
export const pickedName = async (uri: string): Promise<string | null> =>
  (await native?.nameOf(uri)) ?? null;

/** Give up the access to the file at `uri` that the system's picker gave for good (#1891). */
export const letGoOfPicked = (uri: string): void => {
  try {
    native?.letGo(uri);
  } catch {
    // Gone already.
  }
};
