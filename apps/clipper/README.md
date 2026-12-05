# WikiStow Web Clipper

Browser extension for saving web pages as drafts in the WikiStow desktop app via native messaging ([ADR 0017](../../docs/adr/0017-web-clipper.md), [privacy](../../docs/web-clipper-privacy.md)).

- **Stores:** [Chrome Web Store](https://chromewebstore.google.com/detail/wikistow-web-clipper/gldgjbchfcmlbbmjbgmamconolliokpj) (Chrome, Edge, Brave) and [Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/wikistow-clipper/) (Firefox)
- **Jump to:** [Building it](#building-it) | [Trying it](#trying-it) | [Tests](#tests) | [Languages](#languages) | [The stores' pictures](#the-stores-pictures) | [Versions](#versions)

## Building it

Requires Node.js 26 and pnpm 10 (matching the root `package.json` `packageManager`). Run from the repository root:

```sh
pnpm install --frozen-lockfile
./node_modules/.bin/vp -C apps/clipper pack
node apps/clipper/scripts/assemble.ts
node apps/clipper/scripts/source.ts        # Firefox source zip for Mozilla Add-ons
node apps/clipper/scripts/check-source.ts  # verifies source zip reproduces dist/firefox byte-for-byte
```

### Build outputs (`apps/clipper/dist/`)

| Path | Purpose |
| --- | --- |
| `chrome/`, `wikistow-clipper-<version>-chrome.zip` | Chrome Web Store build (Chrome, Edge, Brave) |
| `firefox/`, `wikistow-clipper-<version>-firefox.zip` | Mozilla Add-ons build |
| `wikistow-clipper-<version>-source.zip` | Firefox review source bundle (this folder, `packages/contracts` and `packages/plugin-sdk`, root workspace files, lockfile, and build README) |
| `chrome-test/` | Test build with fixed ID and `<all_urls>` access (no toolbar click needed in tests/screenshots) |
| `chrome-keyed/` | Unpacked Chrome Web Store build stamped with the store public key (only when `CLIPPER_CHROME_KEY` is set; never zipped) |

### Build environment variables (`scripts/builds.ts`)

| Variable | Effect |
| --- | --- |
| `CLIPPER_FIREFOX_ID` | Sets the Firefox add-on ID (`web-clipper@wikistow.skint007.github.io`; CI reads it from the matching repo variable). Without it, Firefox uses a placeholder ID that no desktop app trusts. Pass it to `source.ts` too so its README matches. |
| `CLIPPER_CHROME_KEY` | Public key from the Chrome Web Store dashboard (**Package -> View public key**), with or without `BEGIN`/`END` lines. Adds `chrome-keyed/` and prints its derived ID. Store zips never include a `key`. |

<details>
<summary>Bundling details and linter notes</summary>

- `vp pack` (Rolldown) bundles scripts unminified: `background.js` (`src/background.ts`), `capture.js` (`src/capture.ts` + Mozilla Readability), `area.js` (`src/area.ts`, screenshot area overlay), and `popup.js` (`src/popup/popup.ts`).
- `scripts/assemble.ts` writes each build's `manifest.json` (`src/manifest.ts`) and copies popup HTML, CSS, icons, and `src/_locales`.
- `scripts/check-source.ts` unpacks the source zip into a temp directory, runs its README commands, and asserts a byte-for-byte match against `dist/firefox` (also run by CI's `clipper` job).
- `web-ext lint` emits two `innerHTML` warnings in `capture.js`: both come from Mozilla Readability running on a detached `document.implementation.createHTMLDocument` copy where nothing loads or executes.

</details>

## Trying it

1. Load the extension in your browser:
   - **Chrome / Chromium:** load `dist/chrome-test` unpacked (or `dist/chrome-keyed` to match the store ID).
   - **Firefox:** load `dist/firefox` as a temporary add-on.
2. Start a dev desktop build with native messaging manifests enabled ([desktop docs](../../docs/desktop.md#clipping-from-your-browser)):
   - Pass `--clip-manifests` and `--clip-extension=chrome-extension://mnoeboefdgcplmejicllacedgejajmdo/` (or the Firefox ID).
   - Release desktop builds already trust the Firefox ID and the Chrome store ID once listed in `PUBLISHED_EXTENSIONS` (`apps/desktop/src/clip/manifests.ts`), so `dist/chrome-keyed` connects with no flags.

## Tests

| Command / suite | What it checks |
| --- | --- |
| `vp test --project unit apps/clipper` | Store manifests match ADR 0017 permissions, zips omit `key`, screenshot area pixel math |
| `pnpm -C apps/clipper e2e` | `chrome-test` build in Chromium against `e2e/fake-host.ts` (requires build first) |
| `apps/desktop/e2e/clip.spec.ts` | End-to-end clipping into the real desktop app through the real native helper |
| CI `clipper` job | `web-ext lint` on `dist/firefox` plus `scripts/check-source.ts` |

## Languages

The extension follows the browser's language, with no setting of its own, through the browser's extension i18n: `src/_locales/<language>/messages.json`, English (`en`) the default. The manifest names its text as `__MSG_…__`; the scripts read it with `words` and `counted` (`src/words.ts`), and the popup's page fills its own from `data-i18n` attributes. `node scripts/locales.ts check` checks the catalogs, and [translating](../../docs/translating.md) says how to change them. To try one, start Chromium with `--lang=de` (and `LANGUAGE=de` on Linux).

## The stores' pictures

Regenerate store listing assets in `docs/screenshots/clipper` whenever the popup UI changes (requires a build first):

```sh
STORE_SCREENSHOTS=1 ./node_modules/.bin/playwright test -c screenshots
```

Produces four 1280x800 screenshots, the store icon, and Chrome's promo tile and marquee using `chrome-test` against the fake host ([store listing](../../docs/web-clipper-store-listing.md)).

## Versions

The extension uses its own numeric version in `apps/clipper/package.json`, independent of WikiStow's version (both stores require numeric versions and update extensions separately).

- Bump `apps/clipper/package.json` whenever the extension changes.
- Every WikiStow release attaches the three clipper zips; stable releases that bump the extension version also publish to both stores ([releasing](../../docs/releasing.md#to-the-stores)).
- Store listing copy lives in [docs/web-clipper-store-listing.md](../../docs/web-clipper-store-listing.md).
