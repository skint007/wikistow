#!/bin/bash
# Prints what libsodium's `configure` defines for each system the phone app is
# built for, to compare with `cpp/libsodium-config.h` when moving to a new
# libsodium release. Nothing is built: `configure` runs in a temporary folder
# and its DEFS line is printed, less what every C compiler has.
#
#   scripts/configure-defs.sh android   # on a computer with the Android NDK
#   scripts/configure-defs.sh ios       # on a Mac with Xcode
#
# For Android, ANDROID_NDK_HOME names the NDK, or ANDROID_HOME the SDK it is in.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
source=$(node "$root/scripts/fetch-libsodium.mjs")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Runs configure for the host $2 in a folder named $1, with the rest as its
# environment.
defs() {
  local name=$1 host=$2
  shift 2
  mkdir "$work/$name"
  (
    cd "$work/$name"
    env "$@" "$source/configure" --host="$host" --disable-shared >configure.log 2>&1 || {
      tail -20 configure.log >&2
      exit 1
    }
    echo "== $name"
    grep -E '^DEFS = ' Makefile | tr ' ' '\n' | grep -E '^-D' |
      grep -vE 'PACKAGE|VERSION|STDC_HEADERS|LT_OBJDIR|_ALL_SOURCE|_DARWIN|_HPUX|_NETBSD|_OPENBSD|_POSIX_PTHREAD|__STDC_|_TANDEM|__EXTENSIONS__|_XOPEN' |
      grep -vE 'HAVE_(STDIO|STDLIB|STRING|STRINGS|UNISTD|SYS_STAT|SYS_TYPES|DLFCN|WCHAR|MEMORY)_H' |
      sort | tr '\n' ' '
    echo
  )
}

case "${1:-}" in
android)
  ndk=${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:?set ANDROID_NDK_HOME or ANDROID_HOME}"/ndk/* | sort -V | tail -1)}
  tools=$(ls -d "$ndk"/toolchains/llvm/prebuilt/*/bin | head -1)
  # The lowest Android version React Native builds for.
  api=24
  for target in aarch64-linux-android armv7a-linux-androideabi x86_64-linux-android i686-linux-android; do
    defs "$target" "${target/armv7a/arm}" \
      CC="$tools/$target$api-clang" AR="$tools/llvm-ar" RANLIB="$tools/llvm-ranlib"
  done
  ;;
ios)
  export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
  one() {
    local sdk=$1 arch=$2 minimum=$3 host=$4
    local path
    path=$(xcrun --sdk "$sdk" --show-sdk-path)
    defs "$sdk-$arch" "$host" CC="$(xcrun --sdk "$sdk" -f clang)" \
      CFLAGS="-O3 -arch $arch -isysroot $path $minimum" \
      LDFLAGS="-arch $arch -isysroot $path $minimum"
  }
  # As libsodium's own dist-build/apple-xcframework.sh calls it.
  one iphoneos arm64 -mios-version-min=15.1 aarch64-apple-darwin23
  one iphonesimulator arm64 -mios-simulator-version-min=15.1 aarch64-apple-darwin23
  one iphonesimulator x86_64 -mios-simulator-version-min=15.1 x86_64-apple-darwin23
  ;;
*)
  echo "usage: $0 android|ios" >&2
  exit 2
  ;;
esac
