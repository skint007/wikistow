#!/bin/bash
# Builds the phone app for Android, runs it, and fails unless every check it
# makes passes (docs/mobile.md#the-checks). CI runs this, since nothing else
# there compiles the app's C++ or runs it.
#
#   scripts/check-android.sh              # on the device or emulator adb sees
#   scripts/check-android.sh --emulator   # starts an emulator of its own first
#
# With more than one device attached, ANDROID_SERIAL says which, as for adb.
# --emulator needs none: it uses the one it starts, and stops only that one.
#
# It is a release build: the JavaScript is inside the app, compiled for
# Hermes, so no bundler has to be running and a file Hermes can't compile
# fails the build. It is built for the device's processor, and for arm64
# too, which is what phones have.
#
# Needs ANDROID_HOME and a JAVA_HOME the Android build takes, as any build of
# the app does. With no test server the app skips its round trip, as here.
#
# WIKISTOW_BUILD_CACHE=1 takes from Gradle's build cache what an earlier build
# made of the same files, and keeps there what this one makes, as CI does. With
# or without it, the app's JavaScript is made again (fresh-bundle.init.gradle).
set -euo pipefail

APP_ID=dev.skint007.wikistow
# What the app's lines in the log start with (App.tsx).
TAG=WS1014
# How long the checks may take once the app is open.
WAIT=${WIKISTOW_CHECK_SECONDS:-240}
# How long a device may take to finish starting.
BOOT_WAIT=${WIKISTOW_BOOT_SECONDS:-600}
# How many times the build is tried, and how long to wait between tries.
BUILD_TRIES=${WIKISTOW_BUILD_TRIES:-3}
BUILD_PAUSE=${WIKISTOW_BUILD_PAUSE_SECONDS:-60}
# Checked here: a count that isn't a number would never end the tries.
[[ $BUILD_TRIES =~ ^[1-9][0-9]*$ ]] || {
  echo "WIKISTOW_BUILD_TRIES must be a whole number, 1 or more" >&2
  exit 2
}
[[ $BUILD_PAUSE =~ ^[0-9]+$ ]] || {
  echo "WIKISTOW_BUILD_PAUSE_SECONDS must be a whole number of seconds" >&2
  exit 2
}
# The emulator --emulator makes: a small image without Google's apps, for
# this computer's processor.
case "$(uname -m)" in
arm64 | aarch64) image_abi=arm64-v8a ;;
*) image_abi=x86_64 ;;
esac
IMAGE=${WIKISTOW_SYSTEM_IMAGE:-system-images;android-34;aosp_atd;$image_abi}
AVD=wikistow-check
# The port that emulator listens on, which is also its name to adb. Its own,
# so the script never mistakes another emulator for the one it started.
EMULATOR_PORT=5584

: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
adb=$ANDROID_HOME/platform-tools/adb
cd "$(dirname "$0")/.."

# adb for a question that should be answered at once, cut off after 15
# seconds where the system has a command for that (macOS has none of its
# own): a device that has frozen can hold a question open for good.
limit=$(command -v timeout || command -v gtimeout || true)
quick() {
  ${limit:+"$limit" 15} "$adb" "$@"
}

emulator_pid=
emulator_log=${TMPDIR:-/tmp}/wikistow-emulator.log
# Only the emulator this script started, by its process: never one that was
# already running.
stop_emulator() {
  if [ -n "$emulator_pid" ]; then
    kill "$emulator_pid" 2>/dev/null || true
    wait "$emulator_pid" 2>/dev/null || true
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
    echo "Installing the emulator's image ($IMAGE)"
    # `yes` ends by a broken pipe, which is no failure here.
    (yes || true) | "$tools/sdkmanager" --install "$IMAGE" emulator platform-tools >/dev/null
    echo no | "$tools/avdmanager" create avd --force --name "$AVD" --package "$IMAGE" >/dev/null
  fi
  # Checked before starting, since adb would answer for whatever emulator is
  # on that port as readily as for the one about to start there.
  if [ "$(quick -s "emulator-$EMULATOR_PORT" get-state 2>/dev/null)" = device ]; then
    echo "An emulator is already running on port $EMULATOR_PORT. Stop it first." >&2
    exit 1
  fi
  # Not naming the image: an emulator made by an earlier run keeps the image
  # it was made with.
  echo "Starting the emulator $AVD"
  "$ANDROID_HOME/emulator/emulator" -avd "$AVD" -port "$EMULATOR_PORT" -no-window -no-audio \
    -no-boot-anim -no-snapshot -gpu swiftshader_indirect >"$emulator_log" 2>&1 &
  emulator_pid=$!
  # Every adb call below goes to that emulator, whatever else is attached.
  export ANDROID_SERIAL=emulator-$EMULATOR_PORT
elif [ $# -gt 0 ]; then
  echo "usage: $0 [--emulator]" >&2
  exit 2
elif [ -z "${ANDROID_SERIAL:-}" ]; then
  # The one device attached, by name from here on: each adb call would
  # otherwise pick again, and could pick another one plugged in meanwhile.
  # adb's own start-up says things too, so it is started first and only what
  # the question prints is read.
  "$adb" start-server >/dev/null 2>&1 || true
  serial=$(quick get-serialno 2>/dev/null) || serial=
  case "$serial" in
  '' | unknown)
    echo "No one device to use:" >&2
    "$adb" devices >&2 || true
    echo "Attach one, set ANDROID_SERIAL to one of them, or use --emulator." >&2
    exit 1
    ;;
  esac
  export ANDROID_SERIAL=$serial
fi

# Whether the device is still there. adb's other commands wait for a device
# that has gone, for as long as it takes; this one answers at once.
present() {
  [ -z "$emulator_pid" ] || kill -0 "$emulator_pid" 2>/dev/null || return 1
  [ "$(quick get-state 2>/dev/null)" = device ]
}

# adb on the device, or the end of the script if the device has gone.
device() {
  if ! present; then
    echo "The device went away" >&2
    [ -z "$emulator_pid" ] || tail -40 "$emulator_log" >&2
    exit 1
  fi
  "$adb" "$@"
}

# Waits for a device that has finished starting. An emulator that stops, or
# never shows up, ends the wait with its own log, not after the job's limit.
echo "Waiting for a device"
booted=
# By the clock, not by turns of the loop: a question to a device that has
# stopped answering takes time of its own.
until=$((SECONDS + BOOT_WAIT))
while [ "$SECONDS" -lt "$until" ]; do
  if [ -n "$emulator_pid" ] && ! kill -0 "$emulator_pid" 2>/dev/null; then
    echo "The emulator stopped" >&2
    break
  fi
  if [ "$(quick shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then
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

abi=$(device shell getprop ro.product.cpu.abi | tr -d '\r')
abis=$abi
[ "$abi" = arm64-v8a ] || abis=$abi,arm64-v8a

# The editor page the app ships (apps/mobile-editor), which the build bundles.
echo "Building the editor page"
pnpm --filter @wikistow/mobile-editor build

echo "Building for $abis"
[ -d android ] || npx expo prebuild --platform android --no-install
# The folder is used as it is once it exists (docs/mobile.md), and one made
# before the app claimed its links can't be opened by the checks' link.
grep -q 'android:scheme="wikistow"' android/app/src/main/AndroidManifest.xml || {
  echo "android/ was made before the app's config last changed. Make it again:" >&2
  echo "  npx expo prebuild --platform android --clean" >&2
  exit 1
}
# Again if it fails, after a pause: the build fetches its plugins and
# libraries from Gradle's and Google's servers, and trouble there can last a
# minute or two (#1023), so trying again at once meets the same trouble. A
# build that is really broken fails every time; Gradle skips what it already
# built, so each try after the first fails quickly.
options=(--console=plain --init-script "$PWD/scripts/fresh-bundle.init.gradle")
[ -z "${WIKISTOW_BUILD_CACHE:-}" ] || options+=(--build-cache)
build() {
  (cd android && ./gradlew :app:assembleRelease "-PreactNativeArchitectures=$abis" "${options[@]}")
}
try=1
until build; do
  if [ "$try" -ge "$BUILD_TRIES" ]; then
    echo "The build failed on all $BUILD_TRIES tries." >&2
    exit 1
  fi
  echo "The build failed on try $try of $BUILD_TRIES. Trying again in $BUILD_PAUSE seconds." >&2
  sleep "$BUILD_PAUSE"
  try=$((try + 1))
done
echo "The build passed on try $try of $BUILD_TRIES"

device install -r android/app/build/outputs/apk/release/app-release.apk
device shell am force-stop "$APP_ID"
# By the link that opens the checks in place of the sign-in screen (App.tsx).
device shell am start -W -a android.intent.action.VIEW -d wikistow://checks "$APP_ID" >/dev/null

# The app's process, whose lines in the log are this run's. The device's log
# is left as it is: on a developer's phone it holds other apps' lines too.
app_pid=
for _ in $(seq 1 15); do
  app_pid=$(device shell pidof "$APP_ID" | tr -d '\r' || true)
  [ -z "$app_pid" ] || break
  sleep 1
done
[ -n "$app_pid" ] || {
  echo "The app didn't start" >&2
  exit 1
}

lines() {
  "$adb" logcat -d --pid="$app_pid" -s ReactNativeJS:V | sed -n "s/^.*ReactNativeJS: \($TAG .*\)$/\1/p"
}

echo "Running the checks"
# Read into a variable each time: a search that stops at its first match
# would end the pipe early, which `pipefail` counts as a failure.
log=
finished=
gone=
until=$((SECONDS + WAIT))
while [ "$SECONDS" -lt "$until" ]; do
  if ! present; then
    gone=yes
    break
  fi
  # Added to what earlier reads found: a busy device's log can let go of a
  # line before the run ends.
  log=$(printf '%s\n%s\n' "$log" "$(lines)" | awk 'NF && !seen[$0]++')
  if grep -qx "$TAG done" <<<"$log"; then
    finished=yes
    break
  fi
  sleep 2
done

# Left once the rest is done: a page asked something as the app goes has to
# answer while it is away (#1855). Nothing brings it back, so a page heard
# only then never says so, and the line is missing.
if [ -n "$finished" ]; then
  quick shell input keyevent KEYCODE_HOME || true
  for _ in $(seq 1 15); do
    if ! present; then
      gone=yes
      break
    fi
    log=$(printf '%s\n%s\n' "$log" "$(lines)" | awk 'NF && !seen[$0]++')
    ! grep -q "^$TAG away page" <<<"$log" || break
    sleep 1
  done
fi

echo "$log"
if [ -n "$gone" ]; then
  echo "The device went away while the checks ran" >&2
  [ -z "$emulator_pid" ] || tail -40 "$emulator_log" >&2
  exit 1
fi
if [ -z "$finished" ]; then
  echo "The checks didn't finish in $WAIT seconds. The end of the device's log:" >&2
  ! present || "$adb" logcat -d -t 60 >&2
  exit 1
fi
if grep -q FAILED <<<"$log"; then
  echo "A check failed" >&2
  exit 1
fi
# Each of these has to have run, not only not failed.
for needed in "native calls: " "passphrase key in " "hashed 1 MiB in " "vectors made " \
  "shared library: " "sign-in: " "hidden page: heard" "away page: heard"; do
  grep -q "^$TAG $needed" <<<"$log" || {
    echo "No line for \"$needed\"" >&2
    exit 1
  }
done
# And the two that count have to count all of theirs, whether or not the line
# for each one that failed is still there to read.
all_of() {
  local line
  line=$(grep -m1 "^$TAG $1" <<<"$log" || true)
  [[ $line =~ ([0-9]+)\ of\ ([0-9]+) ]] && [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[2]}" ]
}
for counted in "native calls: " "vectors [0-9]"; do
  all_of "$counted" || {
    echo "Not all passed: $(grep -m1 "^$TAG $counted" <<<"$log" || echo "no line for \"$counted\"")" >&2
    exit 1
  }
done
grep -q "^$TAG passphrase key in .*: as Node\$" <<<"$log" || {
  echo "The passphrase key isn't Node's, or took too long" >&2
  exit 1
}
grep -q "^$TAG hashed 1 MiB in .*: seal and hash as JavaScript\$" <<<"$log" || {
  echo "The megabyte's seal and hash aren't JavaScript's" >&2
  exit 1
}
echo "Every check passed"
