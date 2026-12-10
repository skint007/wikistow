#!/bin/bash
# Builds the phone app for Android, runs it, and fails unless every check it
# makes passes (docs/mobile.md#the-checks). CI runs this, since nothing else
# there compiles the app's C++ or runs it.
#
#   scripts/check-android.sh              # on the device or emulator adb sees
#   scripts/check-android.sh --emulator   # starts an emulator of its own first
#
# It is a release build: the JavaScript is inside the app, compiled for
# Hermes, so no bundler has to be running and a file Hermes can't compile
# fails the build. It is built for the device's processor, and for arm64
# too, which is what phones have.
#
# Needs ANDROID_HOME and a JAVA_HOME the Android build takes, as any build of
# the app does. With no test server the app skips its round trip, as here.
set -euo pipefail

APP_ID=dev.skint007.wikistow
# What the app's lines in the log start with (App.tsx).
TAG=WS1014
# How long the checks may take once the app is open.
WAIT=${WIKISTOW_CHECK_SECONDS:-240}
# How long a device may take to finish starting.
BOOT_WAIT=${WIKISTOW_BOOT_SECONDS:-600}
# The emulator --emulator makes: a small image without Google's apps.
IMAGE=${WIKISTOW_SYSTEM_IMAGE:-system-images;android-34;aosp_atd;x86_64}
AVD=wikistow-check

: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
adb=$ANDROID_HOME/platform-tools/adb
cd "$(dirname "$0")/.."

emulator_pid=
emulator_log=${TMPDIR:-/tmp}/wikistow-emulator.log
stop_emulator() {
  if [ -n "$emulator_pid" ]; then
    "$adb" emu kill >/dev/null 2>&1 || kill "$emulator_pid" 2>/dev/null || true
  fi
}
trap stop_emulator EXIT

if [ "${1:-}" = --emulator ]; then
  tools=$ANDROID_HOME/cmdline-tools/latest/bin
  # Where emulators are kept. Said out loud, since on GitHub's runner the
  # tool that makes one and the emulator itself each default to another folder.
  export ANDROID_AVD_HOME=${ANDROID_AVD_HOME:-$HOME/.android/avd}
  mkdir -p "$ANDROID_AVD_HOME"
  avds=$("$ANDROID_HOME/emulator/emulator" -list-avds 2>/dev/null || true)
  if ! grep -qx "$AVD" <<<"$avds"; then
    echo "Installing the emulator's image"
    # `yes` ends by a broken pipe, which is no failure here.
    (yes || true) | "$tools/sdkmanager" --install "$IMAGE" emulator platform-tools >/dev/null
    echo no | "$tools/avdmanager" create avd --force --name "$AVD" --package "$IMAGE" >/dev/null
  fi
  echo "Starting an emulator ($IMAGE)"
  "$ANDROID_HOME/emulator/emulator" -avd "$AVD" -no-window -no-audio -no-boot-anim \
    -no-snapshot -gpu swiftshader_indirect >"$emulator_log" 2>&1 &
  emulator_pid=$!
elif [ $# -gt 0 ]; then
  echo "usage: $0 [--emulator]" >&2
  exit 2
fi

# Waits for a device that has finished starting. An emulator that stops, or
# never shows up, ends the wait with its own log, not after the job's limit.
echo "Waiting for a device"
booted=
for _ in $(seq 1 "$((BOOT_WAIT / 2))"); do
  if [ -n "$emulator_pid" ] && ! kill -0 "$emulator_pid" 2>/dev/null; then
    echo "The emulator stopped" >&2
    break
  fi
  if [ "$("$adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then
    booted=yes
    break
  fi
  sleep 2
done
if [ -z "$booted" ]; then
  echo "No device finished starting in $BOOT_WAIT seconds" >&2
  "$adb" devices >&2 || true
  [ -z "$emulator_pid" ] || tail -40 "$emulator_log" >&2
  exit 1
fi

abi=$("$adb" shell getprop ro.product.cpu.abi | tr -d '\r')
abis=$abi
[ "$abi" = arm64-v8a ] || abis=$abi,arm64-v8a

echo "Building for $abis"
[ -d android ] || npx expo prebuild --platform android --no-install
(cd android && ./gradlew :app:assembleRelease "-PreactNativeArchitectures=$abis" --console=plain)

"$adb" install -r android/app/build/outputs/apk/release/app-release.apk
"$adb" logcat -c
"$adb" shell am force-stop "$APP_ID"
"$adb" shell monkey -p "$APP_ID" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1

lines() {
  "$adb" logcat -d -s ReactNativeJS:V | sed -n "s/^.*ReactNativeJS: \($TAG .*\)$/\1/p"
}

echo "Running the checks"
# Read into a variable each time: a search that stops at its first match
# would end the pipe early, which `pipefail` counts as a failure.
log=
finished=
for _ in $(seq 1 "$((WAIT / 2))"); do
  log=$(lines)
  if grep -qx "$TAG done" <<<"$log"; then
    finished=yes
    break
  fi
  sleep 2
done

echo "$log"
if [ -z "$finished" ]; then
  echo "The checks didn't finish in $WAIT seconds. The end of the device's log:" >&2
  "$adb" logcat -d -t 60 >&2
  exit 1
fi
if grep -q FAILED <<<"$log"; then
  echo "A check failed" >&2
  exit 1
fi
# Each of these has to have run, not only not failed.
for needed in "native calls: " "passphrase key in " "vectors made " "shared library: "; do
  grep -q "^$TAG $needed" <<<"$log" || {
    echo "No line for \"$needed\"" >&2
    exit 1
  }
done
echo "Every check passed"
