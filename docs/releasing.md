# Releasing WikiStow

GitHub Actions tests every change and publishes the server image, desktop installers, CLI binaries, and browser extension. A release is an annotated tag (`v<version>`) on `main` (or a `release/<major>.<minor>` maintenance branch), and every published artifact comes from that commit's tested build.

- **CI & versioning:** [What CI does](#what-ci-does) · [Versions](#versions) · [Beta and stable](#beta-and-stable)
- **Cutting a release & changelog:** [Cut a release](#cut-a-release) · [The changelog](#the-changelog)
- **Artifacts & channels:** [Desktop downloads](#the-desktop-downloads) ([clipper helper](#the-clippers-helper), [browser extension](#the-browser-extension)) · [CLI downloads](#the-cli-downloads) · [.deb and .rpm](#the-deb-and-rpm) · [Windows installers](#the-windows-installers) · [Mac app](#the-mac-app) · [Homebrew cask](#the-homebrew-cask) · [winget](#winget) · [AUR packages](#the-aur-packages) · [apt and dnf repositories](#the-apt-and-dnf-repositories) · [Landing page](#the-landing-page) · [Server image](#the-server-image)
- **Repository settings:** [Repository settings](#repository-settings)

## What CI does

`.github/workflows/ci.yml` runs on every pull request and push to `main` on GitHub-hosted runners. The [Mac jobs](testing.md#mac-jobs) skip pull requests, and may run on [a Mac of our own](testing.md#a-mac-of-your-own) when GitHub has none for them. Pull-request jobs (including forks) get a read-only token, no secrets, and publish nothing.

| Job | Scope |
| --- | --- |
| `check` | Formatting, lint, types (`vp check`), uniform package version, [changelog](#the-changelog), and [translations](translating.md#the-check) |
| `test` | Client and unit tests |
| `test-integration` | Integration tests against Postgres 17, including backup and restore drill, over 2 runners |
| `test-browser` | Protocol vectors and editor surfaces in Chromium |
| `clip-host` | Web clipper [helper](#the-clippers-helper) vetted and tested against a fake app on Linux and Windows |
| `clip-host-mac` | The same on macOS. Skipped on pull requests, and not part of `CI passed` |
| `mobile-android` | The [phone app](mobile.md) built for Android as it ships and run on an emulator, where every [check](mobile.md#the-checks) it makes must pass. The only job that compiles the app's C++. On a PR, only when it changes the app itself (the list in `scripts/phone-changed.ts`). A change to what it shares, such as `packages/client`, is checked on `main` after the merge |
| `build` | Server, CLI, web, and desktop bundles; `app.asar`; clipper helper for every OS; [browser extension](#the-browser-extension). Committed route tree must not change |
| `clipper` | Mozilla `web-ext lint` on Firefox build, source-zip reproducibility check, and Chromium tests against a fake native host |
| `smoke` | Server and CLI bundles run outside the workspace, matching container execution |
| `e2e` | Web app browser tests against built pages across 4 runners (live tests plus 3 shards) |
| `burn-in` | On a PR, each new or changed web e2e spec 5 times with no retries, in parts of up to five specs ([testing](testing.md#burn-in)); skipped when none changed |
| `e2e-desktop` | Desktop app tests under a virtual display with GNOME Keyring |
| `macos-app` | Builds [Mac app](#the-mac-app) for Apple silicon (`macos-15`, or [our own Mac](testing.md#mac-jobs)) and Intel (`macos-15-intel`) and starts each. Skipped on pull requests, and not part of `CI passed` |
| `CI passed` | Gate job requiring every job above but the two Mac ones, and `changed-specs`, which finds burn-in's specs and whether the phone app changed. `burn-in` may be skipped only when `changed-specs` found no spec, and `mobile-android` only when it found nothing of the phone app's own changed. Require this single status check on `main` |
| `flaky` | Lists tests that passed only on retry in the run's summary ([testing](testing.md#flaky-tests)). Not part of `CI passed` |
| `flaky-issues` | On a push to `main` only, files or updates an issue for each flaky test, one run at a time. Not part of `CI passed` |

Pushes to `main` and release tags run four additional packaging jobs (skipped on PRs for speed; trigger manually on a branch via **Actions -> CI -> Run workflow**):

| Job | Scope |
| --- | --- |
| `linux-packages` | Builds `.deb` and `.rpm` ([below](#the-deb-and-rpm)) |
| `linux-packages-check` | Installs on each supported distro and verifies every library resolves |
| `windows-packages` | Builds Windows x64 and arm64 installers ([below](#the-windows-installers)) |
| `windows-packages-check` | Installs each on matching Windows architecture, launches the app, and uninstalls |

After a push to `main` passes (including packages, but not the Mac jobs), the `image` job publishes `ghcr.io/skint007/wikistow:sha-<8-char-commit>` (immutable) and moves `:main` to the newest build for test servers. If packaging fails, nothing publishes.

<details>
<summary>Job permissions and credential boundaries</summary>

| Job / Workflow | Permissions / Credentials | Blast radius |
| --- | --- | --- |
| `image`, `release-image` | Package write + repo read | Only jobs that write container images |
| `flaky-issues` | Repo read + issues write | Files and comments on `flaky` issues, only on a push to `main`. The release workflow grants CI issues write so the job's permissions are valid there; for a tag it doesn't run |
| `github-release` | Repo write | Creates GitHub Releases and uploads assets |
| `electron-patch.yml` | Repo read + issues write | Opens Electron patch reminder issues, and creates the next release's milestone when it has none |
| `aur` (release or manual AUR workflow) | `AUR_SSH_PRIVATE_KEY` | Can push to every AUR package the account maintains |
| `homebrew` (release or manual Homebrew workflow) | `HOMEBREW_TAP_KEY` | Deploy key scoped only to `skint007/homebrew-wikistow` |
| `winget` (release or manual winget workflow) | `WINGET_TOKEN` | Writes to every public repository of the maintainer's account |
| `packages` / `deploy` (package repos workflow: release, manual, or a landing page change on `main`) | `PACKAGES_SIGNING_KEY` / Pages deploy | Only `packages` accesses signing key; only `deploy` publishes GitHub Pages |
| `chrome-web-store`, `mozilla-add-ons` (release only) | Store WIF / AMO JWT credentials | Updates any Chrome publisher item or Mozilla account add-on; treat like account passwords |

</details>

## Versions

Every workspace `package.json` shares one [semantic version](https://semver.org) (e.g., `0.2.0`), except the browser extension, which has [its own](#the-browser-extension):

```sh
node scripts/version.ts         # prints version; fails if packages disagree
node scripts/version.ts 0.3.0   # updates every package
```

- **Display format:** Release builds show `0.2.0` in the account menu; non-release builds append the 8-character commit (`0.2.0+5b9e5ec4`, matching the `sha-` image tag). The same version appears in desktop `app.asar`, `wikistow --version`, the image `org.opencontainers.image.version` label, and desktop packages.
- **Prereleases:** Versions with a suffix (e.g., `0.3.0-beta.1`) are marked as prereleases on GitHub and ship only to the [beta channel](#beta-and-stable). Their `.deb` and `.rpm` packages use `0.3.0~beta.1` so `apt` and `dnf` sort them before `0.3.0`.

## Beta and stable

Every new version ships as a beta first, then promotes to stable after testing. Both are tagged on `main`; there is no beta branch.

| Channel target | Beta channel | Stable channel |
| --- | --- | --- |
| Accepts | Every release from `main` (betas and stable) | Stable releases only |
| Server image | `:beta`, plus release tag | `:latest`, `:<major>.<minor>`, release tag |
| AUR | `wikistow-desktop-beta-bin`, `wikistow-cli-beta-bin` | `wikistow-desktop-bin`, `wikistow-cli-bin` |
| apt / dnf repos | *(none)* | `wikistow-desktop` |
| GitHub Release | Marked prerelease | Marked latest |
| Desktop update notice | Newest release (betas included) | Newest stable release |

**Promotion workflow:**

1. **Cut a beta:** [Cut a release](#cut-a-release) with `-beta.1` (e.g., `0.23.0-beta.1`). Beta channel updates; stable does not move.
2. **Iterate:** Merge fixes to `main` and cut `-beta.2`, `-beta.3`, etc.
3. **Promote:** Cut the release without the suffix (`0.23.0`). The version PR changes only the version and `CHANGELOG.md`, summarizing all changes since the prior stable release ([below](#who-writes-what)). Both channels update.

Promote immediately after the final beta or cut another beta first; anything merged to `main` after the last beta ships untried in stable. Fixes for older stable releases go on a `release/` branch ([below](#cut-a-release)) and do not move either channel's latest tags.

<details>
<summary>Side-by-side beta isolation (desktop, CLI, web)</summary>

- **Desktop (AUR):** `wikistow-desktop-beta-bin` installs alongside stable under `/usr/lib/wikistow-desktop-beta`, `wikistow-desktop-beta`, **WikiStow Beta** (violet icon), separate data directory, keyring entry, and `wikistow-beta://` sign-in scheme ([desktop](desktop.md#arch-linux)).
- **CLI (AUR):** `wikistow-cli-beta-bin` installs as `wikistow-beta` with config in `~/.config/wikistow-beta` (enrolls as a separate agent) and names `wikistow-beta` in help and skill output (`apps/cli/src/program.ts`).
- **Web app:** Prerelease builds swap in the violet tab favicon (`favicon-beta.svg` via `apps/web/vite.config.ts`) so beta server tabs stand apart from stable ones. Public link pages keep the orange icon.

</details>

## Cut a release

### 1. Open and merge the version PR (from `main`)

1. Check open issues for the release (omit beta suffix):
   ```sh
   node scripts/board.ts list --release <version>
   ```
   Confirm open blockers with Scott; move deferrable issues with `board plan` once approved.
2. Set the version:
   ```sh
   node scripts/version.ts <version>
   ```
   If a newer patch exists for the Electron major in `apps/desktop/package.json`, bump it too ([below](#the-deb-and-rpm)).
3. In `CHANGELOG.md`, rename `## Unreleased` to `## <version> - <YYYY-MM-DD>` using today's UTC tag date (`date -u +%F`), and add a new empty `## Unreleased` above it.
4. Complete the entry ([below](#the-changelog)). Verify `Changes` includes every PR merged since the previous release (or previous stable release when promoting):
   ```sh
   git log --merges --first-parent --oneline v<previous>..origin/main
   ```
   Write or edit the highlights.
5. Validate the changelog and inspect generated notes:
   ```sh
   node scripts/changelog.ts --tags
   node scripts/changelog.ts notes v<version>
   ```
   Then the test steps ([testing](testing.md#prune-and-measure)):
   - **Prune (stable releases):** look for e2e tests now covered at a lower level and helpers copied into specs; delete or move them in their own PR. Any test still quarantined (`test.fixme` linking a `flaky` issue) whose issue is in this release's milestone is deleted or moved to a lower level before the release ships (`node scripts/board.ts list --release <version>` lists them).
   - **Measure (every release):** note in the version PR's body each e2e shard's wall-clock time on the newest `main` run, and the number of flakes CI recorded since the previous release (each `flaky` issue filed, and each time one was flaky again):
     ```sh
     gh run view <run-id> --json jobs -q '.jobs[] | select(.name | startswith("e2e")) | "\(.name) \(.startedAt) \(.completedAt)"'
     node scripts/flaky.ts --count-since "$(git for-each-ref --format='%(creatordate:iso-strict)' refs/tags/v<previous>)"
     ```
6. Commit, push, and merge once checks pass. A PR modifying only version files and `CHANGELOG.md` may merge once `.claude/version-check.sh` passes (provided CI already passed on `main`). Bumping Electron modifies more and must wait for full CI.

### 2. Tag and push

Wait for CI on the merged `main` commit (including desktop package jobs). On the UTC day recorded in `CHANGELOG.md`, create and push the annotated tag:

```sh
git tag -a v0.3.0 -m 'WikiStow 0.3.0' <commit>
git push origin v0.3.0
```

### 3. Automated release pipeline (`.github/workflows/release.yml`)

1. **`verify`:** Checks that the tag matches the source version, the commit is on `main` or a `release/` branch, Electron is the newest patch of its major, and every release in commit history (including this one) has a changelog entry dated its tag day.
2. **`ci` & `release-image`:** Runs all CI jobs including desktop packages and the Mac app. If GitHub had no Mac, [`Mac retry`](testing.md#mac-jobs) tries those jobs again by itself, on our own Mac in turn. If all pass, publishes `ghcr.io/skint007/wikistow:<version>`, plus `:<major>.<minor>` (stable), `:latest` (stable from `main`), and `:beta` (any release from `main`).
3. **`github-release`:** Creates the GitHub Release from changelog notes with [desktop downloads](#the-desktop-downloads), [CLI downloads](#the-cli-downloads), and `SHA256SUMS`.
4. **Package channels:**
   - Stable from `main`: `aur` (`wikistow-desktop-bin`, `wikistow-cli-bin`), `homebrew` (tap cask), `winget` (PR to `microsoft/winget-pkgs`), and `packages` (`.deb`/`.rpm` to apt/dnf repos).
   - Any release from `main`: `aur-beta` (`wikistow-desktop-beta-bin`, `wikistow-cli-beta-bin`).
5. **Extension stores:** For stable releases from `main` that bump `apps/clipper/package.json`, `chrome-web-store` and `mozilla-add-ons` submit the extension ([below](#to-the-stores)).

### 4. Close the board milestone (stable releases only)

Once the stable tag is pushed, close the release on the board ([project board](project-board.md#releases)):

```sh
node scripts/board.ts ship <version>
```

<details>
<summary>Failure recovery and maintenance branches (release/*)</summary>

- **Failure before `release-image` (`verify` or CI):** Nothing was published. Delete the tag, fix the cause, and re-tag. If the UTC date changed, update the changelog date via PR and tag that merge.
- **Transient or downstream job failure:** Use **Re-run failed jobs** on the same workflow run to reuse its build. Never move a tag that has already published artifacts; cut a new version instead.
- **Patching an older release:** Branch `release/<major>.<minor>` from its tag, merge the fix, version bump, and changelog entry via PR into that branch, and tag there. The image gets `<version>` and `<major>.<minor>` tags (no `:latest`, no `sha-` tag), the GitHub Release is not marked latest, and AUR packages remain on the newest `main` release.

</details>

## The changelog

`CHANGELOG.md` is the sole record of changes. The in-app **What's new** view (account menu) renders its built-in highlights, and `github-release` publishes release notes (highlights, technical changes, comparison link) directly from it.

### Who writes what

- **Feature/fix PRs:** Add a line under `## Unreleased` -> `### Changes` ending with the PR number (e.g., `(#51)`), grouped under `####` area headings: `App` (shared web/desktop UI), `Desktop`, `Server`, `CLI`, `Releases and packaging`, `Development`. User-visible PRs may also add a highlight.
- **Version PR:** Owns the release entry, sets the UTC date, finalizes highlights, and ensures `Changes` is complete. Parallel PR batches may defer changelog edits to the version PR.
- **Every release:** Must have an entry, including maintenance releases.
- **`release/` branches:** Record only what changed on that branch since its prior release. After publishing, the next version PR on `main` copies the entry into `main`'s `CHANGELOG.md` in newest-first version order. Until then, `main`'s newest entry must remain its own version.

### Format and guidelines

```md
## 0.6.0 - 2026-10-16

### Highlights

#### Features

- Folders can have their own emoji and colour.

### Changes

#### App

- Folder emoji and colour in New folder and the folder menu. (#55)
```

- **Headers:** `## <version> - <YYYY-MM-DD>` (tag day in UTC), newest first below `## Unreleased`.
- **Highlight kinds (in fixed display order):** `Upgrade notes`, `Features`, `Fixes`, `Optimizations`, `UI polish`, `Maintenance`. Omit empty kinds. Each highlight is a single `- ` line rendered as plain text with backticks as code (put links and PR numbers in `Changes`).
- **Changes:** Any Markdown with `####` headings or smaller, published as written.
- **Writing highlights:**
  - Use a short, plain sentence describing what people can do or will notice. Match exact UI control names, including curly apostrophes.
  - When moving or renaming a control, state both old and new name or location.
  - Put required user actions (e.g., updating other devices, changing proxy settings) under `Upgrade notes`.
  - Do not claim faster, more reliable, or more secure without measurement or proof; state what changed instead.
  - Releases with no user-visible changes get one line under `Maintenance`.
  - A stable release following a release candidate covers everything since the prior stable release (including candidate changes); a release candidate covers changes since the previous release.

### Validation and editing published notes

- `node scripts/changelog.ts` (CI `check` job): checks format, non-empty highlights and changes, real dates, newest-first ordering, and that the top version matches `package.json`.
- `node scripts/changelog.ts --tags` (release `verify` job): checks every history tag has an entry, every entry has a tag except the version being prepared, and every entry date matches its tag's UTC day.
- `node scripts/changelog.ts notes <tag>` (`github-release`): generates release notes and fails if an entry is missing.

To fix notes on an already-published release (preserving tag, files, and prerelease/latest flags), merge the `CHANGELOG.md` edit via PR and run:

```sh
node scripts/changelog.ts notes v0.5.0 > notes.md
gh release edit v0.5.0 --notes-file notes.md
```

## The desktop downloads

Each release publishes tested desktop packages for Linux x86_64, Windows, and macOS, plus the browser extension zips and checksums:

| File | Target |
| --- | --- |
| `wikistow-desktop-<version>.tar.gz` | AUR package (runs on Arch's `electron44`); reproducible from commit files and timestamp |
| `wikistow-desktop-<version>-amd64.deb` | Debian 13, Ubuntu 24.04, Ubuntu 26.04 |
| `wikistow-desktop-<version>-x86_64.rpm` | Fedora 43, Fedora 44 |
| `wikistow-desktop-<version>-x64-setup.exe` | Windows 10 and 11 (x64) |
| `wikistow-desktop-<version>-arm64-setup.exe` | Windows 11 (Arm) |
| `wikistow-desktop-<version>-macos-arm64.zip` | Apple silicon Macs, Homebrew cask |
| `wikistow-desktop-<version>-macos-x64.zip` | Intel Macs, Homebrew cask |
| `wikistow-clipper-<clipper version>-chrome.zip` | [Browser extension](#the-browser-extension) for Chrome, Edge, Brave (Chrome Web Store format) |
| `wikistow-clipper-<clipper version>-firefox.zip` | Browser extension for Firefox (Mozilla Add-ons format) |
| `SHA256SUMS` | Checksums for all desktop, clipper, and [CLI downloads](#the-cli-downloads) |

Verify any download before use:

```sh
sha256sum -c --ignore-missing SHA256SUMS
```

<details>
<summary>Contents of wikistow-desktop-&lt;version&gt;.tar.gz (Arch package layout)</summary>

| File | Installed path |
| --- | --- |
| `app.asar` | `/usr/lib/wikistow-desktop/app.asar` |
| `wikistow-clip-host` | `/usr/lib/wikistow-desktop/wikistow-clip-host` (web clipper [helper](#the-clippers-helper)) |
| `wikistow-desktop` | `/usr/bin/wikistow-desktop` (launches on system `electron44`) |
| `wikistow-desktop.desktop` | `/usr/share/applications/wikistow-desktop.desktop` |
| `wikistow-desktop.svg`, `wikistow-desktop.png` | App icons |
| `wikistow-desktop-beta.desktop`, `wikistow-desktop-beta.svg`, `wikistow-desktop-beta.png` | AUR beta equivalents under `wikistow-desktop-beta` names |
| `LICENSE` | `/usr/share/licenses/wikistow-desktop-bin/LICENSE` |

</details>

### The clipper's helper

Every desktop package bundles `wikistow-clip-host`, the Go native-messaging helper (`apps/desktop/clip-host`) started by the browser ([desktop](desktop.md#clipping-from-your-browser), [ADR 0017](adr/0017-web-clipper.md)).

- **Build:** `apps/desktop/scripts/clip-host.sh` cross-builds it during CI's `build` job for Linux x86_64, Windows x64/arm64, and macOS arm64/x64 into `apps/desktop/out/clip-host/<GOOS>-<GOARCH>/`. Because CI artifacts drop file modes, each packager sets execute permissions itself.
- **Reproducibility & Go version:** Same Go toolchain and source produce identical bytes (no paths, build IDs, or symbol tables). `go.mod` pins the Go version CI installs; raise it deliberately.
- **Verification:** `.deb` and `.rpm` checks verify their bundled helper executes and responds.

### The browser extension

Source lives in `apps/clipper` ([README](../apps/clipper/README.md), [privacy](web-clipper-privacy.md), [store listings](web-clipper-store-listing.md)). CI's `build` job produces Chrome, Firefox, and test builds in `apps/clipper/dist`, plus the reviewer source archive:

| File | Purpose |
| --- | --- |
| `wikistow-clipper-<version>-chrome.zip` | Chrome Web Store upload |
| `wikistow-clipper-<version>-firefox.zip` | Mozilla Add-ons upload |
| `wikistow-clipper-<version>-source.zip` | Firefox build source for Mozilla reviewers (clipper, the `contracts` and `plugin-sdk` packages it builds with, workspace root files, lockfile, the dependency patches in `patches/`, build README) |

- **Source reproducibility:** CI's `clipper` job unpacks `source.zip` into a clean directory, runs its README build commands, and checks that output matches `dist/firefox` byte for byte (`apps/clipper/scripts/check-source.ts`).
- **Independent versioning:** `apps/clipper/package.json` carries its own numeric version, untouched by `scripts/version.ts`. Stores accept numeric versions only and update independently from the app; bump only when the extension changes, never as a beta.
- **Firefox add-on ID:** Set via repository variable `CLIPPER_FIREFOX_ID` (**Settings -> Secrets and variables -> Actions -> Variables**) to `web-clipper@wikistow.skint007.github.io`. When unset, the build uses a placeholder no app trusts.

#### To the stores

Upload the initial version manually to create each store listing and fix Chrome's item ID ([store listing](web-clipper-store-listing.md)). Subsequent updates publish automatically from GitHub Release zips (verified against `SHA256SUMS`), only for the newest stable release from `main` (never betas) when `apps/clipper/package.json` changed since the prior stable release (which must have included the extension; determined by `verify` from tags). Stores accept each version only once.

- **`chrome-web-store`:** Uploads `wikistow-clipper-<version>-chrome.zip` via Chrome Web Store API v2 using keyless service account auth (workload identity federation), waits for processing, checks the reported version when returned immediately, and submits for review (`apps/clipper/scripts/chrome-store.ts`). Publishes automatically once approved.
- **`mozilla-add-ons`:** Submits `wikistow-clipper-<version>-firefox.zip` as a listed version with `wikistow-clipper-<version>-source.zip`, MIT license, and Bookmarks category (`apps/clipper/amo-metadata.json`) via `web-ext sign` from the lockfile. Verifies the build uses `web-clipper@wikistow.skint007.github.io` first so builds lacking `CLIPPER_FIREFOX_ID` cannot create a duplicate add-on. Does not wait for Mozilla review.

**Failure handling:** Both jobs run in the `stores` environment. Missing credentials cause a warning and clean skip (upload manually from the GitHub Release). When credentials are configured, store rejections fail the run; fix the issue and use **Re-run failed jobs** or upload manually. If Mozilla accepted the version but not the source zip, attach the source zip on that version's page in the AMO dashboard. Chrome Web Store refuses new uploads while a prior version is in review; wait for or cancel that review in the dashboard, then re-run. Delete a store's environment keys/variables to disable uploads.

<details>
<summary>One-time store API setup (Google Cloud WIF, Mozilla Add-ons, and stores environment)</summary>

1. **Chrome Web Store ([service accounts](https://developer.chrome.com/docs/webstore/service-accounts), [workload identity federation](https://github.com/google-github-actions/auth#workload-identity-federation-through-a-service-account)):** Uses keyless OIDC token exchange (new Google Cloud organizations disallow service account keys).
   1. In [Google Cloud console](https://console.cloud.google.com/), create a project and enable **Chrome Web Store API** under **APIs & Services -> Library**.
   2. Under **IAM & Admin -> Service accounts**, create a service account (e.g., `wikistow-release`) with no roles and no keys.
   3. In Cloud Shell, bind this repository's `stores` environment (`1419777112` is from `gh api repos/skint007/wikistow --jq .id`, preventing renamed or recreated repos from matching):
      ```sh
      PROJECT=<project ID>
      SA=wikistow-release@$PROJECT.iam.gserviceaccount.com
      NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
      gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project=$PROJECT
      gcloud iam workload-identity-pools create github --project=$PROJECT --location=global --display-name="GitHub Actions"
      gcloud iam workload-identity-pools providers create-oidc wikistow --project=$PROJECT --location=global \
        --workload-identity-pool=github --display-name="WikiStow releases" \
        --issuer-uri=https://token.actions.githubusercontent.com \
        --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment" \
        --attribute-condition="assertion.repository_id == '1419777112' && assertion.environment == 'stores'"
      gcloud iam service-accounts add-iam-policy-binding $SA --project=$PROJECT --role=roles/iam.workloadIdentityUser \
        --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/1419777112"
      echo projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/wikistow
      ```
      The final line outputs the workload identity provider name.
   4. In [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) -> **Account**, add the service account email (`...@....iam.gserviceaccount.com`; one per publisher).
   5. Record the publisher ID (**Publisher -> Settings**) and 32-letter item ID.
2. **Mozilla Add-ons:** Generate a JWT issuer (e.g., `user:12345:67`) and JWT secret at [Manage API Keys](https://addons.mozilla.org/developers/addon/api/key/).
3. **Configure `Settings -> Environments -> stores`** (restricted to `v*` tags; see [Repository settings](#repository-settings)):

   | Name | Kind | Value |
   | --- | --- | --- |
   | `CHROME_WORKLOAD_IDENTITY_PROVIDER` | Variable | `projects/<number>/locations/global/workloadIdentityPools/github/providers/wikistow` |
   | `CHROME_SERVICE_ACCOUNT` | Variable | Service account email |
   | `CHROME_PUBLISHER_ID` | Variable | Publisher ID |
   | `CHROME_ITEM_ID` | Variable | Extension ID in Chrome Web Store |
   | `AMO_API_KEY` | Secret | JWT issuer |
   | `AMO_API_SECRET` | Secret | JWT secret |

   Upload secrets without echoing them: `gh secret set AMO_API_SECRET --env stores`. Neither credential grants access to WikiStow's repository or releases; only `stores` jobs on `v*` tags can assume the Chrome service account. If Mozilla credentials leak, revoke and replace them immediately.

</details>

## The CLI downloads

Each release ships standalone `wikistow` binaries requiring no runtime dependencies, plus install scripts and a Node.js fallback archive:

| File | Target |
| --- | --- |
| `wikistow-linux-x64`, `wikistow-linux-arm64` | Linux (glibc) |
| `wikistow-darwin-arm64`, `wikistow-darwin-x64` | macOS |
| `wikistow-windows-x64.exe` | Windows |
| `install.sh`, `install.ps1` | Installers from `apps/cli/install/` |
| `wikistow-cli-<version>.tar.gz` | `wikistow.mjs` + license for non-binary systems (`node wikistow.mjs` on Node.js 26+); reproducible per commit |
| `LICENSE` | Standalone license file for the Arch package |

**Install scripts:**
- **Linux / macOS:** `curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh`. Detects OS/arch, checks `SHA256SUMS`, installs to `~/.local/bin`, updates shell startup file (`.zshrc`, `.bashrc`, `.bash_profile` on macOS, fish's `config.fish`, or `.profile`), and cleanly refuses musl systems such as Alpine.
- **Windows:** `irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex`. Verifies `SHA256SUMS`, installs to `%LOCALAPPDATA%\Programs\wikistow`, and updates the user's stored `PATH` while preserving existing `%VARIABLES%`.
- Re-running either script updates the CLI at once; the CLI also [updates itself](#the-clis-own-updates). Set `WIKISTOW_RELEASE_URL` (e.g., `https://github.com/skint007/wikistow/releases/download/v0.13.0` or a local directory URL) to install a specific release or test locally.

### The CLI's own updates

A copy the install scripts put in place updates itself (`apps/cli/src/update.ts`, #833). The scripts leave `.wikistow-updates` beside the binary, and only a binary named `wikistow` (`wikistow.exe`) with that file beside it updates itself, and on Linux and macOS only when the user running it owns the binary (Windows has no such owner to check; the folder's permissions decide). The AUR packages, `wikistow.mjs` on Node.js and dev builds run from the repository have no marker, so they never try; a binary someone copies over the scripts' copy counts as theirs. A copy installed another way refuses `wikistow update` (exit 2).

- **When:** A command (not help, `--version` or `update`), or a tool call to `wikistow mcp`, whose marker is a day old sets the marker's time to now and starts `wikistow update` as a detached background process, with its output discarded. The command never waits for it. `WIKISTOW_NO_AUTO_UPDATE` or `CI` (set to any value, even empty) stops that, and so does a marker holding the word `manual`, which the install scripts write when `WIKISTOW_NO_AUTO_UPDATE` is set and keep when run again (emptying the file undoes it); `wikistow update` still runs on request.
- **What:** It asks `api.github.com` for the releases, with no token and nothing about the person, and takes the newest stable release, or on a beta the newest of any kind (`@wikistow/contracts/versions`, as the desktop's notice does). It never goes back. It downloads `v<version>/SHA256SUMS` and this system's binary, checks the hash, writes the binary beside the old one under a name of its own (`.wikistow-<random>.new`), runs it with `--version`, and renames it into place only if it says `wikistow <version>` and the old binary is still the file it started from (an install while it downloaded stays). A failure changes nothing.
- **Running copies:** On Linux and macOS the rename replaces a running copy at once; it carries on with its old file. Windows won't replace a running `.exe` but lets it be renamed, so when a plain replace fails the update moves it aside as `.wikistow-<random>.old.exe` and removes it then or at the next update. `install.ps1` always moves the old copy aside first, so it never deletes it before the new one is in. A lock file, `.wikistow-update.lock`, keeps two updates from running together; one older than 15 minutes is taken as left by an update that died, as is a staged binary that old.
- **What releases must keep:** Every installed copy depends on the `v<version>` tag, GitHub's prerelease flag, the binary names above and `SHA256SUMS` listing them. Renaming an asset, or dropping one, stops every copy on that system from updating. The release's Linux x64 check (below) runs the binary; nothing runs the other four before they reach people.

<details>
<summary>CLI build details, verification, and local build</summary>

- **Build:** `apps/cli/scripts/binaries.sh` cross-compiles all five binaries on the Linux runner via `bun build --compile` from CI's tested `wikistow.mjs` bundle, with Bun's `.env` and `bunfig.toml` autoloading disabled. `release.yml` pins Bun's version; bump intentionally and test binaries on every OS.
- **Signing:** Bun ad-hoc signs macOS binaries (required by Apple silicon). They are not notarized, so browser downloads need their quarantine flag removed; `curl` sets no quarantine flag.
- **Verification:** Before publish, the Linux x64 binary is copied outside the workspace and checked for version output and exit code `5` when unenrolled; `wikistow-cli-<version>.tar.gz` is unpacked outside the workspace and checked for version output.
- **Local build:** After running the README build, put Oven's official Bun at the pinned version from [Bun releases](https://github.com/oven-sh/bun/releases) on your `PATH` (distro packages such as Arch's `bun` link local libraries and produce non-portable binaries):
  ```sh
  cd apps/cli
  scripts/binaries.sh "$(node ../../scripts/version.ts)" dist/binaries
  ```

</details>

## The .deb and .rpm

`apps/desktop/scripts/linux-packages.sh` builds both packages reproducibly per commit using [nfpm](https://nfpm.goreleaser.com) (`apps/desktop/packaging/nfpm.yaml`; CI pins nfpm's version and checksum in `linux-packages`). Each package contains the archive files (including the clipper helper), bundled Electron in `/usr/lib/wikistow-desktop` renamed `wikistow-desktop` with `resources/app.asar`, setuid-root `chrome-sandbox`, and the [install source](desktop.md#how-it-was-installed). The launcher starts the bundled Electron when present.

**Electron maintenance policy:** Unlike Arch's system `electron44`, the bundled Electron (`apps/desktop/package.json`) updates only when WikiStow releases:
- Before every release, bump to the newest patch of the current major (`pnpm -C apps/desktop add -DE electron@<version>`, listed at [Electron releases](https://releases.electronjs.org)). `verify` rejects older patches.
- Ship a release for Electron security fixes even with no other changes.
- `.github/workflows/electron-patch.yml` runs every Monday (or manually via **Actions -> Electron patch -> Run workflow**) and opens `"Raise Electron to its newest patch"` if outdated and no such issue is open.
- Upgrade to a newer Electron major before EOL; review PKGBUILD's `electron44`, the launcher, and package dependencies.

<details>
<summary>Dependency checks and local build</summary>

- `nfpm.yaml` declares Electron's shared library dependencies plus `libsecret` (keyring) and `xdg-utils` (sign-in).
- `linux-packages-check` installs each package in containers for every supported distro and verifies `ldd -r` resolves all libraries and symbols (it does not launch the UI). After an Electron major upgrade or adding a distro release, manually start the app on each distro and open a `wikistow://` link.
- **Local build** (requires `nfpm` on `PATH` after the README build):
  ```sh
  cd apps/desktop
  SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) scripts/linux-packages.sh "$(node ../../scripts/version.ts)" out/packages
  ```

</details>

## The Windows installers

`apps/desktop/scripts/windows-packages.sh` builds both x64 and arm64 installers on Linux (the app has no native modules) in parallel CI jobs. They are not byte-for-byte reproducible.

- **Pipeline:** Downloads Windows Electron at the pinned version (verified against the `electron` package checksums), renames `electron.exe` to `WikiStow.exe` and embeds icon and metadata (`scripts/windows-exe.ts` via [resedit](https://github.com/jet2jet/resedit-js)), bundles `app.asar`, [install source](desktop.md#how-it-was-installed), and the clipper helper, and packs with [NSIS](https://nsis.sourceforge.io) (`apps/desktop/packaging/windows.nsi`).
- **Behavior:** Per-user install (no admin required) adding the Start menu entry, `wikistow://` scheme, and uninstaller.
- **Verification:** `windows-packages-check` runs `scripts/windows-check.ts` on GitHub's Windows x64 and Windows 11 Arm runners: silent install, sign-in page, DPAPI secret store, second-launch `wikistow://` handover, clipper helper pipe communication (including responding after app exit), and clean silent uninstall leaving no files, host manifests, or registry keys behind.
- **Signing:** Unsigned, so SmartScreen prompts until users select **More info -> Run anyway** ([desktop](desktop.md#windows)). Code signing requires an external certificate kept outside this repository like the AUR key.

<details>
<summary>Local Windows installer build</summary>

With `makensis` on `PATH` (`apt install nsis` or Arch `nsis`), after running the README build:

```sh
cd apps/desktop
scripts/windows-packages.sh "$(node ../../scripts/version.ts)" out/windows-packages
```

</details>

## The Mac app

`apps/desktop/scripts/macos-app.sh` builds and zips `WikiStow.app` natively on macOS for Apple silicon and Intel.

- **Pipeline:** Fetches darwin Electron at the pinned `apps/desktop/package.json` version (verified against npm package checksums), renames it to `WikiStow.app`, places tested `app.asar`, `install-source`, and `packaging/wikistow-desktop.icns` in `Resources`, places the clipper helper beside the executable in `MacOS`, and sets `Info.plist` (app name, `io.github.skint007.wikistow`, release version, `wikistow` URL scheme). Because editing breaks Electron's signature and Apple silicon refuses unsigned code, it ad-hoc signs the helper and then the app (`codesign --sign -`).
- **Signing:** No Apple Developer ID or notarization, so Gatekeeper prompts users to allow it on first launch ([desktop](desktop.md#the-first-time-it-opens)).
- **Verification:** CI's `macos-app` job runs on every push to `main` and every release on matching architecture runners, verifies app and helper architectures, and runs Playwright without a server (`MAC_APP`, `e2e/packed.spec.ts`) checking pages, menu bar, Keychain secret store, absence of custom window buttons, and clipper helper socket communication. Releases publish the two resulting zips; raising Electron updates the Mac app automatically.

## The Homebrew cask

The tap `skint007/homebrew-wikistow` hosts the cask (`brew install --cask skint007/wikistow/wikistow`). Source lives at `apps/desktop/packaging/homebrew/wikistow.rb` (update via PR). Homebrew's core cask repository rejects unsigned apps that Gatekeeper blocks.

- **Publishing (`.github/workflows/homebrew.yml`):** Runs after release assets upload; populates version and both macOS zip checksums from `SHA256SUMS`, validates Ruby syntax, and pushes `Casks/wikistow.rb` as `github-actions[bot]` via the tap deploy key (skips no-op pushes). Missing key causes a warning and clean skip.
- **Manual republish:** Merge fixes, then run **Actions -> Homebrew -> Run workflow** on `main` with the release version.

## winget

[Windows Package Manager](https://learn.microsoft.com/windows/package-manager/) installs the app as `WikiStow.WikiStow` (`winget install WikiStow.WikiStow` / `winget upgrade`) from `microsoft/winget-pkgs`. Manifest sources live in `apps/desktop/packaging/winget` ([1.28 schema](https://github.com/microsoft/winget-pkgs/tree/master/doc/manifest/schema/1.28.0); update via PR). Stable releases only: betas install into the same directory and **Settings -> Apps** entry, so a beta package would conflict with stable.

- **Publishing (`.github/workflows/winget.yml`):** Runs after release assets upload; injects version, release date, and installer checksums from `SHA256SUMS`, strips internal repo comments, validates parsing, creates a branch on the token owner's fork of `winget-pkgs` (creating the fork if missing), and opens a PR (`"New package: ..."` initially, `"New version: ..."` thereafter). Skips versions already merged or with an open PR. Missing token warns and skips cleanly.
- **Manual republish:** Run **Actions -> winget -> Run workflow** on `main` with the release version.
- **Review timing & install path:** `winget-pkgs` CI silently installs/uninstalls both installers, scans with Microsoft Defender and other AV engines, and awaits moderator approval (six weeks or more for the first version in December 2026, as new packages queue oldest first; update notices do not wait for it; PR URL appears in workflow logs). While the first PR waits, move that one to newer releases instead of opening more, which keeps its place. `PrivacyUrl` points at [PRIVACY.md](../PRIVACY.md), which winget policy 1.5.1 asks for: keep it true when the app stores or sends something new. The first PR requires signing Microsoft's CLA via bot comment; unsigned installers lack SmartScreen reputation and may wait longer. The installer always targets `%LOCALAPPDATA%\Programs\WikiStow Desktop` and ignores `/D` (`winget install --location`) because installs wipe top-level files in the folder (verified by `windows-packages-check`).

## The AUR packages

| Channel | Packages | Follows |
| --- | --- | --- |
| Stable | `wikistow-desktop-bin`, `wikistow-cli-bin` | Stable releases from `main` (rejects betas) |
| Beta | `wikistow-desktop-beta-bin`, `wikistow-cli-beta-bin` | Every release from `main` ([Beta and stable](#beta-and-stable)) |

- **Sources:** `aur/wikistow-desktop-bin/PKGBUILD` (desktop tarball) and `aur/wikistow-cli-bin/PKGBUILD` (Linux CLI binary for x86_64/aarch64 plus `LICENSE`). Edit via PR; publishing replaces versions and checksums.
- **Beta generation:** Beta packages have no separate PKGBUILDs. Publishing renames the package, appends `"(beta channel)"` to its description, and sets `_channel=beta`. The desktop package writes `_channel` to its `channel` file (enabling beta update notices) and installs under beta names so stable and beta coexist (`/usr/lib/wikistow-desktop-beta`, detected by `apps/desktop/src/install.ts`). Release archives include beta files from `0.23.0-beta.2` onward; republishing older versions to beta fails.
- **Publishing (`.github/workflows/aur.yml`):** Runs parallel jobs per package (one failure does not block the other). Updates version, `pkgrel`, and checksums from `SHA256SUMS`, builds as non-root to verify downloads (x86_64 runner downloads only x86_64; aarch64 checksum comes from `SHA256SUMS`), generates `.SRCINFO`, and pushes only `PKGBUILD` and `.SRCINFO` to `ssh://aur@aur.archlinux.org/<package>.git` as `AUR_USERNAME` / `AUR_EMAIL`. Skips no-op pushes; first push creates the AUR package.
- **Manual republish (packaging fix):** Merge the fix, then run **Actions -> AUR -> Run workflow** on `main` with version, package (or both), channel, and incremented `pkgrel` (e.g., `2`). Each package tracks `pkgrel` independently; the next release resets both to `1`.

## The apt and dnf repositories

GitHub Pages serves the apt and dnf repositories at `https://skint007.github.io/wikistow` ([desktop](desktop.md#from-the-repository)), beside [the landing page](#the-landing-page). They host the newest stable release only (no betas).

`scripts/package-repos.sh` generates the repositories from a release's `.deb` and `.rpm`:

| Path | Contents |
| --- | --- |
| `wikistow.asc` | Public signing key, fingerprint `3059DE560FA2DC27146F5940D3580799A10871D8` |
| `wikistow.sources`, `wikistow.repo` | Repo definitions for `/etc/apt/sources.list.d` and `/etc/yum.repos.d` (app checks these filenames) |
| `apt/` | Suite `stable`, component `main`, arch `amd64`. `dists/stable/InRelease` and `Release.gpg` sign `Release` -> index -> byte-identical `.deb` |
| `rpm/` | Signed `.rpm` (signing changes checksum vs GitHub Release; contents unchanged) and `repodata` with `repomd.xml.asc` signing `repomd.xml` |

**Workflow (`.github/workflows/packages.yml`):** each run replaces the whole site, so each run publishes the repositories and the page. Given a version, it builds and signs that release's repositories, as each stable release's run does. Given none, it keeps the repositories as served and only the page is new ([the landing page](#the-landing-page)).
1. **`version`:** Takes the version it was given, or the newest stable release (the one GitHub marks as latest), and the commit on `main` the page comes from.
2. **`build` (`packages` environment):** With a version: downloads `.deb` and `.rpm`, checks `SHA256SUMS`, imports `PACKAGES_SIGNING_KEY`, verifies it matches the workflow's expected fingerprint, and builds/signs the repositories. Without: copies the served repositories with `scripts/published-repos.sh`, touching no key. Either way, adds the landing page.
3. **`check`:** Configures the repo on every supported distro using the generated files and public key, installs via `apt` or `dnf`, and verifies version and `.rpm` signature.
4. **`fresh`:** Stops the run if its version is no longer the newest stable release. The site holds only the newest, so a run for an older release fails here.
5. **`deploy`:** Publishes to GitHub Pages (only `main` and release tags), after checking the version once more.

To republish after a script fix, merge the fix and run **Actions -> Package repositories -> Run workflow** on `main` with the newest stable version.

<details>
<summary>Local repo build and signing key expiry / rotation</summary>

**Local build (Debian 13 with `apt-utils`, `createrepo-c`, `rpm`, `gnupg`, and a GPG key in keyring):**

```sh
SIGNING_KEY=<fingerprint> scripts/package-repos.sh <packages> <site> file://<site>
```

Point a container's `/etc/apt/sources.list.d/wikistow.sources` or `/etc/yum.repos.d/wikistow.repo` at `<site>` as `check` does.

**The signing key:**
- RSA 4096 without passphrase, stored only in the `packages` environment. Expires 5 years after creation (current key: `2031-11-07`), after which `apt` and `dnf` reject the repositories.
- **Extending expiry:** GitHub secrets cannot be read back, so this requires an offline backup of the private key:
  ```sh
  gpg --quick-set-expire 3059DE560FA2DC27146F5940D3580799A10871D8 5y
  ```
  Re-upload the updated key to `packages` (fingerprint stays identical), republish the newest release, and tell users to re-fetch `wikistow.asc` (since `apt` and `dnf` cache their copy). Without a backup, rotate the key instead.
- **Rotating the key (e.g., on leak):**
  1. Generate a new key, upload it to `packages`, and update `SIGNING_KEY` in the workflow plus the fingerprint in docs.
  2. Republish the newest release via **Package repositories**.
  3. Instruct users to re-fetch `wikistow.asc`, and on Fedora remove the old key with `rpmkeys --delete`.

</details>

## The landing page

`https://skint007.github.io/wikistow/` is the project's landing page: what WikiStow is, what the server can read, and how to install each part. Its source is the `landing/` folder: one `index.html` with its styles and script inline, its pictures in `img/` and its fonts in `fonts/`, each font beside its license. The page loads nothing from any other server.

- **Version:** `index.html` says `@VERSION@` wherever it names the release (the footer, the server image's tag). `scripts/landing-page.sh <site> <version>` copies the folder into the built site and puts the version in. It refuses a file name the repositories already use, so `wikistow.asc`, `wikistow.sources`, `wikistow.repo`, `apt/` and `rpm/` keep their addresses.
- **Publishing:** The page goes out with the repositories, in the same [workflow](#the-apt-and-dnf-repositories). A push to `main` that changes `landing/`, `scripts/landing-page.sh` or `scripts/published-repos.sh` runs it with no version, so a change to the page needs no release. To publish the page by hand, run **Actions -> Package repositories -> Run workflow** on `main` and leave the version empty.
- **A page run signs nothing:** It copies the repositories from the site as served (`scripts/published-repos.sh`), byte for byte, so packages keep their checksums and the signing key isn't used. `check` installs from the copy on every supported distro before anything is deployed.
- **A release's run:** takes the page from `main`, not from its tag, as the tag can be older than the page.
- **A page run during a release:** If the newest release isn't on the site yet, the page run waits up to 30 minutes for the release's own run to put it there, then publishes the page after it. If a release comes out while a page run is under way, `fresh` fails the page run, and the release's run publishes the page.
- **Two page changes close together:** A page run that finds `main`'s page has changed since it started publishes nothing and says so in a warning. The run for the later change publishes it.
- **If the page is behind `main`:** A page run failed or was canceled. Run the workflow by hand on `main` with no version.
- **Words:** It is a promo page, not the threat model. It says what is encrypted and, briefly, what the server still sees, and links to the [protocol](../wikistow/protocol.md) for the rest. No em dashes.
- **Look at it locally:** `scripts/landing-page.sh /tmp/page 0.36.0`, then open `/tmp/page/index.html`.

## The server image

Run a release version tag or pin its digest, and upgrade deliberately ([operations](operations.md#choose-an-image)). Inspect the version and commit labels of any image:

```sh
docker image inspect ghcr.io/skint007/wikistow:0.3.0 \
  --format '{{ index .Config.Labels "org.opencontainers.image.version" }} {{ index .Config.Labels "org.opencontainers.image.revision" }}'
```

## Repository settings

One-time administrator configuration for the public repository:

1. **Settings -> Actions -> General:** Keep default workflow permissions at **Read repository contents and packages permissions** (publish jobs elevate explicitly). Require approval before outside-contributor fork PRs run workflows.
2. **Settings -> Rules -> Rulesets (`main`):** Require pull requests, require status check **CI passed** from GitHub Actions, and block force pushes and deletion.
3. **Tag ruleset (`v*`):** Restrict creation, updates, and deletion to maintainers in the bypass list (pushing a `v*` tag publishes a release).
4. **GHCR package visibility:** After the first `main` push publishes `wikistow`, open **Packages -> `wikistow` -> Package settings** and change visibility to **Public** (new packages start private; the source label preserves workflow write access).
5. **Settings -> Pages:** Set source to **GitHub Actions**.
6. **Repository variable (`Settings -> Secrets and variables -> Actions -> Variables`):** Set `CLIPPER_FIREFOX_ID` to `web-clipper@wikistow.skint007.github.io`.

### Environments, secrets, and variables

| Environment | Allowed refs | Secrets & Variables | Notes |
| --- | --- | --- | --- |
| `aur` | `v*`, `main` | `AUR_SSH_PRIVATE_KEY` (Secret)<br>`AUR_KNOWN_HOSTS`, `AUR_USERNAME`, `AUR_EMAIL` (Variables) | Passphrase-less key registered on maintainer's AUR account (pushes to any package on account). `AUR_KNOWN_HOSTS` from `ssh-keyscan aur.archlinux.org` verified against AUR home page fingerprints. Upload via `gh secret set AUR_SSH_PRIVATE_KEY --env aur < <key file>` |
| `homebrew` | `v*`, `main` | `HOMEBREW_TAP_KEY` (Secret) | Deploy key with write access on public repo `skint007/homebrew-wikistow` (with `Casks` folder); pushes only to the tap |
| `winget` | `v*`, `main` | `WINGET_TOKEN` (Secret) | Classic PAT with only `public_repo` (PRs to `winget-pkgs`) and `workflow` (syncing fork when upstream workflows change). Writes to all maintainer public repos: set expiry, store nowhere else, upload via `gh secret set WINGET_TOKEN --env winget`. Workflow creates fork on first run |
| `github-pages` | `v*`, `main` | *(none)* | Created when Pages uses GitHub Actions; `v*` tag rule enables release `deploy` job |
| `packages` | `v*`, `main` | `PACKAGES_SIGNING_KEY` (Secret) | ASCII-armored passphrase-less RSA 4096 private key (5y expiry) |
| `stores` | `v*` only | `CHROME_WORKLOAD_IDENTITY_PROVIDER`, `CHROME_SERVICE_ACCOUNT`, `CHROME_PUBLISHER_ID`, `CHROME_ITEM_ID` (Variables)<br>`AMO_API_KEY`, `AMO_API_SECRET` (Secrets) | Configure after first manual store upload ([To the stores](#to-the-stores)). Release creates an empty environment if missing |

<details>
<summary>Key generation commands (Homebrew tap key & apt/dnf signing key)</summary>

**Homebrew tap deploy key (`skint007/homebrew-wikistow`):**

```sh
ssh-keygen -t ed25519 -N '' -f homebrew-tap
# Add homebrew-tap.pub under tap Settings -> Deploy keys with "Allow write access"
gh secret set HOMEBREW_TAP_KEY --env homebrew < homebrew-tap
rm homebrew-tap homebrew-tap.pub
```

**Packages signing key (scratch keyring, never persisted on disk):**

```sh
export GNUPGHOME=$(mktemp -d)
gpg --batch --passphrase '' --quick-gen-key 'WikiStow packages' rsa4096 sign 5y
gpg --armor --export-secret-keys | gh secret set PACKAGES_SIGNING_KEY --env packages
rm -rf "$GNUPGHOME"
```

</details>

<details>
<summary>Moving from the private repository</summary>

The public repository started from fresh history (`main` only). Create `release/` branches and `v*` tags here; do not import branches or tags from the private repository.

- Remove the public repository from Woodpecker or delete its webhook so pull requests never run on runners with access to private networks or credentials.
- Private deployments that pulled from a private registry can pull `ghcr.io/skint007/wikistow` tags instead. Keep deployment configuration, hostnames, and credentials in private deployment config, not in this repository.
- Arch packages built from the old `release` branch were named `wikistow-desktop`; installing `wikistow-desktop-bin` replaces them. The `release` branch is no longer used.

</details>
