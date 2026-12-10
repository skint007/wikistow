# WikiStow phone app

The app for Android and iOS is being built (#1013). It isn't released, and what is in `apps/mobile` today is not an app yet: it is a set of checks that the shared client library runs on a phone. This page says how to run them, and what they found.

- [What it is](#what-it-is)
- [What you need](#what-you-need)
- [Run it](#run-it)
- [The checks](#the-checks)
- [What a phone lacks](#what-a-phone-lacks)

## What it is

A React Native app, made with [Expo](https://docs.expo.dev), that uses `packages/client` and `packages/contracts` as the browser app does. Its ID in both stores is `dev.skint007.wikistow` (`app.config.js`), which can never change once the app is published. Its version is the release's, as every package's is ([releasing](releasing.md)).

The `android` and `ios` folders are generated from `app.config.js` and aren't kept in the repository. Change the config, not those folders. Once they exist, a build uses them as they are, so after the config or the version changes, make them again with `npx expo prebuild --clean`.

## What you need

- **Android:** the Android SDK with the platform, build tools, NDK and an emulator image that the build asks for, and a current Java. Android Studio brings its own (`jbr`), which works, and installs the SDK when it first opens. Set `ANDROID_HOME` to the SDK and `JAVA_HOME` to that Java.
- **iOS:** a Mac with Xcode, an iOS simulator and CocoaPods. If `xcode-select -p` names the Command Line Tools, set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.

Neither needs a store account.

## Run it

From `apps/mobile`, with an emulator or simulator running:

```sh
pnpm android   # builds, installs and opens the app, and starts the bundler
pnpm ios
```

The first build takes a few minutes. After it, `pnpm start` starts the bundler alone, and the installed app loads from it. The bundler reads `metro.config.js` and `babel.config.js` only when it starts.

The app writes each result on the screen and to the device's log, on lines that start `WS1014`:

```sh
adb logcat -s ReactNativeJS:V | grep WS1014
```

On iOS they show in the bundler's own output.

## The checks

`src/checks.ts` runs them in order when the app opens.

1. **The engine.** Which of the built-ins the shared packages use are there.
2. **Encryption.** libsodium loads, and derives a passphrase key that must match the one Node derives from the same input. It times that, and sealing and hashing a megabyte.
3. **The protocol's vectors.** `packages/client/test/vectors.test.ts`, the same file Node and Chromium run, with nothing changed. The app answers its `vite-plus/test` import with `src/harness.ts`, which has the matchers that file uses. `test/harness.test.ts` runs each of them beside the real one, so a matcher too lax to catch a wrong byte fails there.
4. **The rest of the shared library.** The vectors never call the Markdown reader, the reader's HTML or the three-way merge, so `src/library.ts` runs each on a small page: a table, a wikilink, math, a highlight, tasks and raw HTML must all come out, and a merge of a table with an emoji in it must line its columns up counting the emoji as one character. `test/library.test.ts` holds Node to the same.
5. **A round trip,** if a WikiStow server answers on `http://localhost:3000` with a `/__seed` address that gives a test person's email, password and passphrase: sign in, open the vault, list the spaces and a tree, read a page, hear that space's tree change twice, and give the stream up while it is open, after which the app must stop reading within a second. The test person needs a space named Kitchen with a page in it, and the server must add a page to that space a few seconds after each line in the log that starts `WS1014 listening`. With no answer at all from that address it says so and goes on; a server that answers without a seed is a failure. The app's `fetch` is Expo's own (`expo/fetch`), not React Native's, and the check says so. An Android emulator reaches the computer's port with `adb reverse tcp:3000 tcp:3000`.

On 2026-12-09 all of it passed on an Android emulator (API 36.1) and an iPhone simulator (iOS 27.2), with all 42 vector tests (#1014).

## What a phone lacks

React Native's engine, Hermes, is not a browser. What the checks found missing, and what the app does about each:

| Missing | Needed by | In the app |
| --- | --- | --- |
| WebAssembly | libsodium | libsodium's plain-JavaScript copy, from its CommonJS build (`metro.config.js`, `babel.config.js`). The bytes are the same. It is far slower: see below |
| Top-level `await` | `packages/client/src/sodium.ts` | The bundler swaps that file for `src/sodium.ts`, and the app waits for libsodium before it loads the client |
| `crypto.getRandomValues` | libsodium, Yjs | `expo-crypto` (`src/polyfills.ts`) |
| `Intl.Segmenter` | `packages/client/src/merge/body.ts` | `@formatjs/intl-segmenter` (`src/polyfills.ts`) |
| `isomorphic-webcrypto` | Yjs's lib0 asks for it under React Native | `src/webcrypto.ts` |
| `Array.prototype.toSorted`, `Intl.PluralRules`, `Intl.ListFormat`, `Intl.RelativeTimeFormat`, `Intl.DisplayNames`, the RegExp `v` flag, `Symbol.dispose` | Some of the shared code, and i18next's plurals | Nothing yet. The vectors and the round trip don't reach them |

One thing differs between the two systems. On iOS a streaming answer reaches the app only with its first bytes: the tree-change stream, whose headers arrive in milliseconds, is handed over after 15 seconds, with the first blank line the server sends to keep it open. On Android it is handed over at once. Whatever takes a stream's answer as the sign that the server is there (ADR 0009, decision 4) has to allow for that on iOS.

In plain JavaScript the passphrase key (Argon2id at the vault's limits) takes about 37 seconds, against a tenth of a second in a browser, and sealing or hashing a megabyte takes about a second. So the app will carry its own binding to libsodium for those calls, with the vector tests as its check. Until it does, unlocking is that slow.
