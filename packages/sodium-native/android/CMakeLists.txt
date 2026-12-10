# The Android build of the phone app's libsodium binding. React Native's
# autolinking adds this folder to the app's own CMake build
# (`../react-native.config.js`), so both targets below end up inside the app's
# native library. There is no Gradle project here on purpose: with one, the
# autolinking would take this for a Java module.

cmake_minimum_required(VERSION 3.13)

enable_language(C ASM)

set(PACKAGE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/..)

# libsodium's source: the release pinned in `../libsodium.json`, downloaded
# once and refused unless its SHA-256 matches.
execute_process(
  COMMAND node ${PACKAGE_DIR}/scripts/fetch-libsodium.mjs
  OUTPUT_VARIABLE LIBSODIUM_DIR
  OUTPUT_STRIP_TRAILING_WHITESPACE
  RESULT_VARIABLE LIBSODIUM_FETCHED)
if(NOT LIBSODIUM_FETCHED EQUAL 0)
  message(FATAL_ERROR "libsodium's source could not be fetched (scripts/fetch-libsodium.mjs)")
endif()
set(LIBSODIUM_SRC ${LIBSODIUM_DIR}/src/libsodium)
# The step above runs when CMake configures, which a later build skips unless
# one of its inputs changed. These are inputs: a new pin has to be fetched and
# compiled, not passed over for the source the last build used.
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  ${PACKAGE_DIR}/libsodium.json
  ${PACKAGE_DIR}/scripts/fetch-libsodium.mjs)

# Every C file, as libsodium's own `build.zig` takes them: each picks at
# compile time whether its code is for this processor. The assembly is for
# x86-64 alone.
file(GLOB_RECURSE LIBSODIUM_SOURCES ${LIBSODIUM_SRC}/*.c)
if(ANDROID_ABI STREQUAL "x86_64")
  file(GLOB_RECURSE LIBSODIUM_ASSEMBLY ${LIBSODIUM_SRC}/*.S)
  list(APPEND LIBSODIUM_SOURCES ${LIBSODIUM_ASSEMBLY})
endif()

add_library(wikistow_libsodium STATIC ${LIBSODIUM_SOURCES})
target_include_directories(wikistow_libsodium
  PUBLIC ${LIBSODIUM_SRC}/include
  PRIVATE ${LIBSODIUM_SRC}/include/sodium)
# Linked into the app's library, so none of its names are exported from it.
target_compile_definitions(wikistow_libsodium PUBLIC SODIUM_STATIC=1)
target_compile_options(wikistow_libsodium PRIVATE
  # In place of running `configure`: see the header.
  -include ${PACKAGE_DIR}/cpp/libsodium-config.h
  # The flags `configure` and `build.zig` compile with. -O3 in debug builds
  # too: without it the passphrase key takes several times as long.
  -O3
  -pthread
  -fvisibility=hidden
  -fno-strict-aliasing
  -fno-strict-overflow
  -fwrapv
  -fstack-protector
  -flax-vector-conversions
  -ftls-model=global-dynamic
  -Wno-deprecated-declarations
  -Wno-unknown-pragmas
  -Wno-unused-command-line-argument)
# libsodium's own builds don't optimise across files, and its key wiping is
# written for that.
set_target_properties(wikistow_libsodium PROPERTIES INTERPROCEDURAL_OPTIMIZATION OFF)

# The module React Native loads: `cxxModuleCMakeListsModuleName`.
add_library(wikistow_sodium STATIC ${PACKAGE_DIR}/cpp/WikistowSodium.cpp)
target_include_directories(wikistow_sodium PUBLIC ${PACKAGE_DIR}/cpp)
# Without PUBLIC or PRIVATE: React Native's own CMake links this target the
# plain way too, and CMake refuses a target linked both ways.
target_link_libraries(wikistow_sodium
  # What the codegen wrote from `src/NativeWikistowSodium.ts`.
  react_codegen_WikistowSodiumSpec
  jsi
  reactnative
  fbjni
  wikistow_libsodium)
target_compile_reactnative_options(wikistow_sodium PRIVATE)
