# Releasing WikiStow

GitHub Actions checks every change and publishes the server image and the desktop app. A release is a tag, `v` and the version, on a commit of `main`. Everything it publishes comes from that commit's build, after its checks pass.

## What CI does

`.github/workflows/ci.yml` runs on every pull request and every push to `main`, on GitHub-hosted runners:

| Job | What it checks |
| --- | --- |
| `check` | Formatting, lint and types (`vp check`), that every package carries the same version, and the [changelog](#the-changelog) |
| `test` | The client and unit tests |
| `test-integration` | The integration tests against a Postgres 17 service, including the backup and restore drill |
| `test-browser` | The protocol vectors and editor surfaces in Chromium |
| `clip-host` | The web clipper's [helper](#the-clippers-helper), vetted and tested against a fake app on Linux, Windows and macOS |
| `build` | The server, CLI, web and desktop bundles, the desktop `app.asar`, the clipper's helper for every system, and the [browser extension](#the-browser-extension). The committed route tree must not change |
| `clipper` | Mozilla's `web-ext lint` on the extension's Firefox build, and its tests in Chromium against a fake native host |
| `smoke` | The server and CLI bundles, run outside the workspace as the image runs them |
| `e2e` | The web app's browser tests against the built pages, split across four runners: the live tests, and the rest in three shards |
| `e2e-desktop` | The desktop app's tests under a virtual display, with GNOME Keyring |
| `macos-app` | Builds the [Mac app](#the-mac-app) for Apple silicon on a `macos-15` runner and for Intel on `macos-15-intel`, and starts each |
| `CI passed` | Passes only when every job above passed. Require this one check on `main` |

Pull-request jobs, forks' included, get a token that can only read the repository, and no secrets. They publish nothing.

A push to `main` or a release tag also runs four more jobs, which pull requests skip for time. To run them on a branch before it merges, start CI by hand: **Actions → CI → Run workflow**, and pick the branch.

| Job | What it does |
| --- | --- |
| `linux-packages` | Builds the `.deb` and `.rpm` from the build ([below](#the-deb-and-rpm)) |
| `linux-packages-check` | Installs them on each supported distribution, and checks every library resolves |
| `windows-packages` | Builds the Windows installers from the build, x64 and arm64 ([below](#the-windows-installers)) |
| `windows-packages-check` | Installs each on Windows of its architecture, starts the app, and uninstalls it |

After a push to `main` passes, the `image` job publishes the server image from the same build as `ghcr.io/skint007/wikistow:sha-<commit>`, with the commit's first 8 characters. Each commit gets its own tag, and the tag never moves. The `main` tag moves to the newest of these builds, for a test server that follows `main`. It waits for the packages too, so a release whose packages fail publishes nothing.

Only that job can write packages, and only that job and the release's `github-release` job can write to the repository. The Electron patch check can only read the repository and open issues. Only the release's `aur` job, or a run of the AUR workflow by hand, can use the AUR key, which can push to every AUR package its account maintains. Only the release's `homebrew` job, or a run of the Homebrew workflow by hand, can use the tap's deploy key, which can push only to the tap. Only the release's `winget` job, or a run of the winget workflow by hand, can use the winget token, which can write to every public repository of the maintainer's account. Only the release's `packages` job, or a run of the package repositories workflow by hand, can use the packages' signing key, and only its `deploy` job can publish the site on GitHub Pages. Only the release's `chrome-web-store` and `mozilla-add-ons` jobs can use the stores' keys. The Chrome key can update any item of the publisher, and Mozilla's any add-on of the account, so they are as precious as the accounts' passwords.

## Versions

WikiStow has one version, such as `0.2.0`. Every `package.json` in the workspace carries it, save the browser extension's, which has [its own](#the-browser-extension):

```sh
node scripts/version.ts         # prints it, and fails if any disagree
node scripts/version.ts 0.3.0   # sets it everywhere
```

A release build shows the version alone in the account menu, as `0.2.0`. Any other build adds the commit it was built from, as `0.2.0+5b9e5ec4`, the same 8 characters as its image's `sha-` tag. The desktop app's `app.asar`, the CLI's `wikistow --version`, the image's `org.opencontainers.image.version` label and the desktop packages all carry the same version.

Versions follow [semantic versioning](https://semver.org). A version with a suffix, such as `0.3.0-beta.1`, is a prerelease. Its GitHub Release is marked as one, and only the [beta channel](#beta-and-stable) takes it. Its `.deb` and `.rpm` carry `0.3.0~beta.1`, which apt and dnf sort before `0.3.0`.

## Beta and stable

Each new version goes out as a beta first, then as a stable release once it has been tried. Both are tagged on `main`; there is no beta branch.

| | Beta channel | Stable channel |
| --- | --- | --- |
| Takes | every release from `main`: betas, and stable releases too | stable releases only |
| Server image | `:beta`, plus each release's own tag | `:latest`, `:<major>.<minor>`, each release's own tag |
| AUR | `wikistow-desktop-beta-bin`, `wikistow-cli-beta-bin` | `wikistow-desktop-bin`, `wikistow-cli-bin` |
| apt and dnf repositories | | `wikistow-desktop` |
| GitHub Release | marked as a prerelease | marked as the latest |
| Desktop update notice | the newest release, betas included | the newest stable release |

1. **Cut a beta.** [Cut a release](#cut-a-release) with the next version and `-beta.1`, such as `0.23.0-beta.1`. The beta channel takes it; nothing changes for stable.
2. **Fix what the beta finds.** Merge the fixes to `main`, then cut `-beta.2`, and so on.
3. **Promote it.** Cut a release of the version without its suffix, `0.23.0`. Its version pull request changes only the version and the changelog. Its entry describes everything since the stable release before, the betas' changes included ([below](#who-writes-what)). Both channels take it.

A stable release is cut from `main` as it is then, so whatever merged after the last beta ships in it untried. Promote right after the last beta, or cut another beta first. A fix to an older stable release still goes on a `release/` branch ([below](#cut-a-release)), which neither channel's newest moves for.

The desktop app's two AUR packages install side by side: the beta goes under names of its own (`/usr/lib/wikistow-desktop-beta`, `wikistow-desktop-beta`, **WikiStow Beta** with a violet icon), with its own data folder, keyring key and `wikistow-beta://` sign-in link ([desktop](desktop.md#arch-linux)). The CLI's two do as well: the beta installs as `wikistow-beta`, which keeps its files in `~/.config/wikistow-beta` and so enrolls as an agent of its own, and its help and skill name `wikistow-beta` (`apps/cli/src/program.ts`). The web app built from a prerelease version shows the same violet mark as its tab's icon (`favicon-beta.svg`, swapped in by `apps/web/vite.config.ts`), so a beta server's tab stands apart from a stable one's; public link pages keep the orange one.

## Cut a release

1. Open the version pull request, from a branch of `main`:
   1. Check what is left in the version's release: `node scripts/board.ts list --release <version>` without the suffix. Ask Scott about any issue still open that the release needs; anything that can wait moves to the next version with `board plan`, once he says so.
   2. Run `node scripts/version.ts <version>`. If Electron has a newer patch of the major in `apps/desktop/package.json`, raise it too ([below](#the-deb-and-rpm)).
   3. In `CHANGELOG.md`, rename `## Unreleased` to `## <version> - <day>`, with the day you will tag it in UTC (`date -u +%F`). Put a new, empty `## Unreleased` above it.
   4. Finish the entry ([below](#the-changelog)). Check that its Changes list every pull request merged since the release before, or for a stable release, since the stable release before: `git log --merges --first-parent --oneline v<previous>..origin/main`. Write or edit its highlights.
   5. Run `node scripts/changelog.ts --tags`, then read the notes the release will publish: `node scripts/changelog.ts notes v<version>`.
   6. Commit, and merge once CI passes. A pull request that changes only the version and `CHANGELOG.md` can merge as soon as `.claude/version-check.sh` passes, if CI passed on `main`. Raising Electron changes more, so it waits for CI.
2. Wait for CI on the merged commit of `main`, which also builds and checks the desktop packages. Then, on the day the entry names in UTC, tag that commit and push the tag:

   ```sh
   git tag -a v0.3.0 -m 'WikiStow 0.3.0' <commit>
   git push origin v0.3.0
   ```

3. `.github/workflows/release.yml` then runs on the tag:
   1. `verify` checks that the tag names the version in the source, that the commit is on `main` or a `release/` branch, that Electron is its major's newest patch, and that every release in the commit's history, this one too, has a changelog entry dated the day of its tag.
   2. `ci` runs every CI job on the tagged commit, including the desktop packages. With the release's build, `image` publishes `ghcr.io/skint007/wikistow:0.3.0`, `:0.3` for a stable release, `:latest` for a stable release from `main`, and `:beta` for any release from `main`.
   3. `github-release` publishes a GitHub Release named after the version, with the notes made from its changelog entry. It holds the [desktop downloads](#the-desktop-downloads), the [CLI downloads](#the-cli-downloads) and their `SHA256SUMS`.
   4. For a stable release from `main`, `aur` publishes `wikistow-desktop-bin` and `wikistow-cli-bin` to the AUR ([below](#the-aur-packages)), `homebrew` the cask to the Homebrew tap ([below](#the-homebrew-cask)), `winget` a pull request to winget's catalog ([below](#winget)), and `packages` the `.deb` and `.rpm` to the apt and dnf repositories ([below](#the-apt-and-dnf-repositories)). For any release from `main`, `aur-beta` publishes `wikistow-desktop-beta-bin` and `wikistow-cli-beta-bin`.
   5. For a stable release from `main` that changes the browser extension's version, `chrome-web-store` and `mozilla-add-ons` send it to the stores ([below](#to-the-stores)).

4. For a stable release, close its release on the board once the tag is pushed: `node scripts/board.ts ship <version>` ([project board](project-board.md#releases)).

If `verify` fails, or a CI job before `image` does, nothing was published. Delete the tag, fix the cause, and tag again. If the tag's day isn't the entry's, change the date through a pull request and tag its merge. If a job fails by chance, or a later job fails, use **Re-run failed jobs** on the same run, which keeps the build it made. Never move a tag that published anything: release a new version instead.

To fix an older release while `main` has moved on, branch `release/<major>.<minor>` from its tag, merge the fix and the version change, with its changelog entry, into that branch through a pull request, and tag there. Its image gets its version and `<major>.<minor>` tags, but not `latest`. Its GitHub Release isn't marked as the latest, and the AUR packages stay on the newest release. Only `main` builds get `sha-` images.

## The changelog

`CHANGELOG.md` is the one record of what each release changed. The app's **What's new** page, in the account menu, shows each release's highlights from the copy built into it. The release publishes each GitHub Release's notes from its entry: the highlights, the technical changes, and a link comparing it with the release before. Nothing else needs writing.

### Who writes what

- Each pull request that changes what ships adds a line under `## Unreleased`, in `### Changes`, ending with its number, such as `(#51)`. Lines go under `####` headings by area: App (the interface the web and desktop share), Desktop, Server, CLI, Releases and packaging, Development. One that people will notice can add a highlight too.
- The version pull request owns the entry. It dates it, writes the final highlights, and checks that its changes are complete. In a batch of parallel pull requests, they leave this to it.
- Every release gets an entry, a maintenance release too.
- A fix on a `release/` branch gets its entry in that branch's `CHANGELOG.md`, describing only what the branch changed since its last release. Once it's released, the next version pull request on `main` copies that entry into its place by version, newest first, so later builds list it. Before then, `main`'s newest entry must stay its own version.

### The format

```md
## 0.6.0 - 2026-10-16

### Highlights

#### Features

- Folders can have their own emoji and colour.

### Changes

#### App

- Folder emoji and colour in New folder and the folder menu. (#55)
```

- Each release starts `## <version> - <YYYY-MM-DD>`, newest first, below `## Unreleased`. The day is the tag's, in UTC.
- Highlights go under these kinds, which the app and the notes show in this order: `Upgrade notes`, `Features`, `Fixes`, `Optimizations`, `UI polish`, `Maintenance`. Leave out a kind with nothing in it. Each highlight is one line starting with `- `. The app shows them as plain text, with backticks as code, so links and pull request numbers go under Changes.
- Changes are any Markdown, with `####` headings or smaller, published as written.

### Writing highlights

- Say in a short, plain sentence what people can do or will notice. Name controls as the app shows them, with curly apostrophes as its text has.
- When a control moves or is renamed, give its old and new name or place.
- Put anything someone has to do, such as updating other devices or changing a proxy setting, under Upgrade notes.
- Don't say something is faster, more reliable or more secure unless the change measured or proved it. Say what changed instead.
- A release with nothing people notice gets one line under Maintenance, rather than a benefit made up for it.
- A stable release after a release candidate describes everything since the stable release before, the candidate's changes included. A release candidate describes what it has since the release before it.

### What checks it

- `node scripts/changelog.ts`, in CI's `check` job: the file follows the format, every release has highlights and changes, each day is real, versions run newest first, and the newest is the version in `package.json`. So a version change can't merge without its entry.
- `node scripts/changelog.ts --tags`, in the release's `verify` job, which has the tags a pull request's checkout lacks: every tag in the history has an entry, every entry has a tag apart from the version being prepared, and each entry has its tag's day.
- `github-release` makes the notes with `node scripts/changelog.ts notes <tag>`, which fails without an entry, so nothing is published without notes.

To correct a published release's notes, fix its entry through a pull request, then replace only its description. That keeps its tag, files, and prerelease and latest marks:

```sh
node scripts/changelog.ts notes v0.5.0 > notes.md
gh release edit v0.5.0 --notes-file notes.md
```

## The desktop downloads

Each release has the desktop app, for Linux on x86_64, for Windows and for macOS, from the tested build:

| File | For |
| --- | --- |
| `wikistow-desktop-<version>.tar.gz` | The AUR package, which runs it on Arch's `electron44` |
| `wikistow-desktop-<version>-amd64.deb` | Debian 13, Ubuntu 24.04 and Ubuntu 26.04 |
| `wikistow-desktop-<version>-x86_64.rpm` | Fedora 43 and 44 |
| `wikistow-desktop-<version>-x64-setup.exe` | Windows 10 and 11 on x64 |
| `wikistow-desktop-<version>-arm64-setup.exe` | Windows 11 on Arm |
| `wikistow-desktop-<version>-macos-arm64.zip` | Macs with Apple silicon, and the Homebrew cask |
| `wikistow-desktop-<version>-macos-x64.zip` | Intel Macs, and the Homebrew cask |
| `wikistow-clipper-<clipper version>-chrome.zip` | The [browser extension](#the-browser-extension) for Chrome, Edge and Brave, as the Chrome Web Store takes it |
| `wikistow-clipper-<clipper version>-firefox.zip` | The browser extension for Firefox, as Mozilla Add-ons takes it |
| `SHA256SUMS` | The checksums of these, and of the [CLI downloads](#the-cli-downloads) |

Check a download before you use it:

```sh
sha256sum -c --ignore-missing SHA256SUMS
```

`wikistow-desktop-<version>.tar.gz` holds what the Arch package installs:

| File | Installed as |
| --- | --- |
| `app.asar` | `/usr/lib/wikistow-desktop/app.asar` |
| `wikistow-clip-host` | `/usr/lib/wikistow-desktop/wikistow-clip-host`, the web clipper's [helper](#the-clippers-helper) |
| `wikistow-desktop` | `/usr/bin/wikistow-desktop`, which runs the app on the system `electron44` |
| `wikistow-desktop.desktop` | `/usr/share/applications/wikistow-desktop.desktop` |
| `wikistow-desktop.svg`, `wikistow-desktop.png` | The app's icons |
| `wikistow-desktop-beta.desktop`, `wikistow-desktop-beta.svg`, `wikistow-desktop-beta.png` | The same for the AUR's beta app, under `wikistow-desktop-beta` names |
| `LICENSE` | `/usr/share/licenses/wikistow-desktop-bin/LICENSE` |

The archive is built the same way every time, from the commit's files and time.

### The clipper's helper

Every desktop package carries `wikistow-clip-host`, the program the browser starts for the web clipper ([desktop](desktop.md#clipping-from-your-browser), [ADR 0017](adr/0017-web-clipper.md)). It is Go, in `apps/desktop/clip-host`. `apps/desktop/scripts/clip-host.sh` builds it in CI's `build` job for every system a package ships on (Linux x86_64, Windows x64 and arm64, macOS arm64 and x64), into `apps/desktop/out/clip-host/<GOOS>-<GOARCH>/`, where each package takes it from; a CI artifact keeps no file modes, so each sets the mode itself. The same Go and source give the same bytes: no paths, build IDs or symbol tables go in. `go.mod` names the Go version CI installs; raise it on purpose. The `.deb` and `.rpm` check that their copy runs and answers.

### The browser extension

The web clipper's extension is `apps/clipper` ([its README](../apps/clipper/README.md), [privacy](web-clipper-privacy.md), [store listings](web-clipper-store-listing.md)). CI's `build` job builds it for Chrome and Firefox, and its tests' build, into `apps/clipper/dist`, with the source zip Mozilla Add-ons takes beside the Firefox build. Each release carries the three zips:

| File | What |
| --- | --- |
| `wikistow-clipper-<version>-chrome.zip` | What the Chrome Web Store takes |
| `wikistow-clipper-<version>-firefox.zip` | What Mozilla Add-ons takes |
| `wikistow-clipper-<version>-source.zip` | The Firefox build's source, for Mozilla's reviewers: the clipper, the workspace's root files and lockfile, and a README that says how to build it |

CI's `clipper` job unpacks the source zip in a folder of its own, runs its README's commands, and checks that they give `dist/firefox` byte for byte, as Mozilla's reviewers compare it (`apps/clipper/scripts/check-source.ts`).

The extension has versions of its own, in `apps/clipper/package.json`, which `scripts/version.ts` leaves alone: the stores take numbers only, and update it apart from the app, so raise it when the extension changes, never as a beta. The Firefox build's add-on ID comes from the repository variable `CLIPPER_FIREFOX_ID` (**Settings → Secrets and variables → Actions → Variables**), `web-clipper@wikistow.skint007.github.io`; unset, it names a placeholder no app trusts.

#### To the stores

The first version of the extension goes to each store by hand, which makes its listing and fixes Chrome's ID ([the store listing](web-clipper-store-listing.md)). After that, the release sends each new version itself, from the files in the GitHub Release, checked against its `SHA256SUMS`. It does so only for the newest stable release from `main`, never a beta, and only when `apps/clipper/package.json`'s version changed since the stable release before it, which must have had the extension (`verify` works that out, from the tags). The stores take each version once.

- `chrome-web-store` uploads `wikistow-clipper-<version>-chrome.zip` to the item through the Chrome Web Store API v2, as a service account it signs in as through workload identity federation, with no key, waits for the store to read it, checks the version it read when the store says at once, and submits it for review (`apps/clipper/scripts/chrome-store.ts`). The store publishes it once it's approved.
- `mozilla-add-ons` submits `wikistow-clipper-<version>-firefox.zip` to Mozilla Add-ons as a listed version, with `wikistow-clipper-<version>-source.zip` as its source, the MIT license and the category Bookmarks (`apps/clipper/amo-metadata.json`), which a listed version needs, through `web-ext sign` from the lockfile. It first checks the build names the published ID, `web-clipper@wikistow.skint007.github.io`, so a release built without `CLIPPER_FIREFOX_ID` can't make a second add-on. It doesn't wait for Mozilla's review, which signs the version and offers it as an update once it passes.

Both run in the `stores` environment. Without a store's keys there, its job warns, sends nothing and passes, so the release never fails for it: upload that version by hand from the GitHub Release. A job that fails once it has its keys, such as when a store refuses the version, fails the run; fix the cause and use **Re-run failed jobs**, or upload by hand. A store that already has the version refuses it again: if Mozilla Add-ons took the version but not its source, attach the source zip on that version's page in its dashboard instead. The Chrome Web Store refuses a new version while the one before is still in review; wait for that review, or cancel it in the dashboard, then re-run.

The keys, set once after the first version is in each store:

1. **Chrome Web Store** ([service accounts](https://developer.chrome.com/docs/webstore/service-accounts)). The job signs in as a service account with no key: Google trades the job's GitHub token for an hour's token for the account ([workload identity federation](https://github.com/google-github-actions/auth#workload-identity-federation-through-a-service-account)). New Google Cloud organizations forbid service account keys anyway.
   1. In the [Google Cloud console](https://console.cloud.google.com/), make a project, and under **APIs & Services → Library**, enable the **Chrome Web Store API**.
   2. Under **IAM & Admin → Service accounts**, make a service account, such as `wikistow-release`. It needs no roles and no key.
   3. In Cloud Shell, let this repository's jobs in `stores` act as it. `1419777112` is the repository's ID (`gh api repos/skint007/wikistow --jq .id`), which a renamed or re-made repository of the same name wouldn't have:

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

      The last line prints the provider's name.
   4. In the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole), under **Account**, add the service account's email (`…@….iam.gserviceaccount.com`). A publisher can have only one.
   5. Note the publisher ID, under **Publisher → Settings**, and the item's ID, the extension's 32-letter ID.
2. **Mozilla Add-ons:** at [Manage API Keys](https://addons.mozilla.org/developers/addon/api/key/), generate credentials: a JWT issuer, such as `user:12345:67`, and a JWT secret.
3. **Settings → Environments → `stores`**, limited to the `v*` tags, so nothing but a release sees what it holds ([repository settings](#repository-settings)). Give it:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `CHROME_WORKLOAD_IDENTITY_PROVIDER` | Variable | The provider's name, `projects/<number>/locations/global/workloadIdentityPools/github/providers/wikistow` |
   | `CHROME_SERVICE_ACCOUNT` | Variable | The service account's email |
   | `CHROME_PUBLISHER_ID` | Variable | The publisher ID |
   | `CHROME_ITEM_ID` | Variable | The extension's ID in the Chrome Web Store |
   | `AMO_API_KEY` | Secret | The JWT issuer |
   | `AMO_API_SECRET` | Secret | The JWT secret |

   Upload the secrets so they never show on screen: `gh secret set AMO_API_SECRET --env stores`, which asks for it. The Chrome service account can update every item the publisher has, and Mozilla's credentials act as the account for every add-on it owns, but neither reaches WikiStow's code or releases. Only a job in `stores`, which runs for `v*` tags, can act as the Chrome service account. If Mozilla's leak, revoke them and make others.

To stop the uploads, delete a store's keys or variables from the environment.

## The CLI downloads

Each release has the `wikistow` command-line client as one binary per system, which runs with nothing else installed:

| File | System |
| --- | --- |
| `wikistow-linux-x64`, `wikistow-linux-arm64` | Linux with glibc |
| `wikistow-darwin-arm64`, `wikistow-darwin-x64` | macOS |
| `wikistow-windows-x64.exe` | Windows |

`apps/cli/scripts/binaries.sh` builds them with `bun build --compile` from `wikistow.mjs`, the one-file bundle CI built and tested. Bun cross-builds every system from the Linux runner, putting the bundle into the Bun runtime for that system. `release.yml` pins Bun's version; raise it on purpose, and check the binaries on each system when you do. The script then copies the Linux x64 binary outside the workspace and checks that it prints the release's version and, unenrolled, exits with status 5. A `.env` or `bunfig.toml` in the folder a binary runs in changes nothing: the build turns off Bun's loading of both.

Bun signs the macOS binaries ad hoc, which Apple Silicon requires before it runs anything. They aren't notarized, so macOS refuses one downloaded in a browser until its quarantine flag is removed. `curl` sets no such flag, so the install script needs nothing more.

Beside the binaries are their install scripts, from `apps/cli/install/`:

- `install.sh`, for Linux and macOS: `curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh`. It picks the binary for the system, checks it against `SHA256SUMS`, puts it in `~/.local/bin`, and adds that to `PATH` in the shell's startup file (`.zshrc`, `.bashrc`, `.bash_profile` on macOS, fish's `config.fish`, or `.profile`) if it's missing. Musl systems such as Alpine get a plain refusal.
- `install.ps1`, for Windows: `irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex`. The same checks, into `%LOCALAPPDATA%\Programs\wikistow`, added to the user's `PATH` as stored, so its other entries keep their `%VARIABLES%`.

Running either again updates the CLI. Both install the latest release; `WIKISTOW_RELEASE_URL` points them at another release's downloads, such as `https://github.com/skint007/wikistow/releases/download/v0.13.0`, or a local copy for testing.

The release also has `wikistow-cli-<version>.tar.gz`, with `wikistow.mjs` and the licence, for systems without a binary: run it as `node wikistow.mjs` on Node.js 26 or newer. Before publishing, the release unpacks it outside the workspace and checks that it prints the release's version. Like the desktop archive, it comes out the same every time from the same commit. `LICENSE` is a download of its own too, for the Arch package.

To build the binaries yourself, after the build in the README, put Oven's own Bun at the pinned version on your `PATH`, from [its releases](https://github.com/oven-sh/bun/releases). A distribution's package, such as Arch's `bun`, builds the binary for its own system with the libraries it links to, so that one won't run elsewhere:

```sh
cd apps/cli
scripts/binaries.sh "$(node ../../scripts/version.ts)" dist/binaries
```

## The .deb and .rpm

`apps/desktop/scripts/linux-packages.sh` builds both with [nfpm](https://nfpm.goreleaser.com), from `apps/desktop/packaging/nfpm.yaml`. They hold the same files as the archive, the clipper's helper included, with Electron in `/usr/lib/wikistow-desktop`, renamed `wikistow-desktop`, and the app as its `resources/app.asar`. The launcher starts that Electron when it's there. Chromium's sandbox helper, `chrome-sandbox`, is setuid root. Each package also writes the [install source](desktop.md#how-it-was-installed), as the PKGBUILD does. Like the archive, both come out the same every time from the same commit.

The Electron is the one `apps/desktop/package.json` pins, which the desktop tests run on. Arch's `electron44` gets security fixes from Arch, but this copy only changes when WikiStow releases. So:

- Before each release, raise `electron` to the newest patch of its major: `pnpm -C apps/desktop add -DE electron@<version>`. [Electron's releases](https://releases.electronjs.org) list them. `verify` fails until it is the newest.
- When Electron ships a security fix, raise it and release, even with nothing else to ship.
- Each Monday, `.github/workflows/electron-patch.yml` runs the same check as `verify`. When a newer patch is out, it opens the issue "Raise Electron to its newest patch", unless one is already open. Run it by hand with **Actions → Electron patch → Run workflow**.
- Before Electron's major leaves support, move to a newer one. That changes the PKGBUILD's `electron44`, the launcher, and maybe the packages' dependencies.

The dependencies in `nfpm.yaml` are the libraries Electron links against, plus libsecret for the keyring and `xdg-utils` for signing in. On every push to `main` and every release, `linux-packages-check` installs each package in a container of every supported distribution, and fails if `ldd -r` can't resolve a library or symbol. It doesn't start the app. After a new Electron major, or to support a new distribution release, also start the app on each one and open a `wikistow://` link.

To build them yourself, with nfpm on your `PATH`, after the build in the README. CI gives the files the commit's time:

```sh
cd apps/desktop
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) scripts/linux-packages.sh "$(node ../../scripts/version.ts)" out/packages
```

CI pins nfpm's version and checksum in `linux-packages`.

## The Windows installers

`apps/desktop/scripts/windows-packages.sh` builds both on Linux, as the app has no native modules. For each architecture it downloads Electron's Windows build of the pinned version, checked against the checksums the `electron` package ships, renames `electron.exe` to `WikiStow.exe` and gives it the app's icon and name (`scripts/windows-exe.ts`, with [resedit](https://github.com/jet2jet/resedit-js)), adds `app.asar`, the [install source](desktop.md#how-it-was-installed) and the clipper's helper, and packs it with [NSIS](https://nsis.sourceforge.io) from `apps/desktop/packaging/windows.nsi`. The installer is per-user, so it needs no administrator, and adds the Start menu entry, the `wikistow://` links and the uninstaller. Compressing takes a few minutes per architecture, so CI builds them in parallel jobs. Unlike the Linux packages, they don't come out byte for byte the same each time.

`windows-packages-check` runs `scripts/windows-check.ts` on GitHub's Windows x64 and Windows 11 Arm runners: a silent install, the app's sign-in page, DPAPI as its secret store, a second launch handing over a `wikistow://` link, the clipper's helper reaching the app over its pipe and answering for it once it's closed, and a silent uninstall that leaves nothing behind, the host manifests and their keys included.

The installers aren't signed, so SmartScreen warns until people choose **More info → Run anyway** ([desktop](desktop.md#windows)). Signing them needs a code-signing certificate, kept outside this repository like the AUR key.

To build them yourself, with `makensis` on your `PATH` (`apt install nsis`, or `nsis` on Arch), after the build in the README:

```sh
cd apps/desktop
scripts/windows-packages.sh "$(node ../../scripts/version.ts)" out/windows-packages
```

## The Mac app

`apps/desktop/scripts/macos-app.sh` builds `WikiStow.app` for one kind of Mac, on a Mac, and zips it. It takes Electron's own darwin build at the version `apps/desktop/package.json` pins, checked against the checksums in its npm package, renames it WikiStow, puts the tested `app.asar` in its `Resources`, with `install-source` and the icon (`packaging/wikistow-desktop.icns`), and the clipper's helper beside its executable in `MacOS`, and sets its `Info.plist`: its name, `io.github.skint007.wikistow`, the release's version, and the `wikistow` scheme. Changing the bundle breaks Electron's signature, and Apple silicon runs nothing unsigned, so it signs the helper and then the app again ad hoc (`codesign --sign -`), which names nobody. There is no Apple Developer ID or notarization, so Gatekeeper asks the person to allow it ([desktop](desktop.md#the-first-time-it-opens)).

CI's `macos-app` job builds each on a Mac of its own kind, checks the app's and the helper's architecture, and starts the app it built with Playwright and no server (`MAC_APP`, `e2e/packed.spec.ts`): its pages, its menu bar, the Keychain as its secret store, no window buttons of its own, and the helper reaching it on its socket. It runs on every pull request, since nothing else starts the Mac app. The release publishes the two zips it made. Raising Electron raises the Mac app's too.

## The Homebrew cask

The tap `skint007/homebrew-wikistow` holds the cask, so `brew install --cask skint007/wikistow/wikistow` installs the app. Its source is `apps/desktop/packaging/homebrew/wikistow.rb`; change it through a pull request. Homebrew's own cask repository takes no app that Gatekeeper refuses, so the cask can't go there unsigned.

`.github/workflows/homebrew.yml` publishes it, once the release's files are up: it fills in the version and the two zips' checksums from the release's `SHA256SUMS`, checks Ruby parses it, and pushes it to the tap's `Casks/wikistow.rb` with the tap's deploy key, as `github-actions[bot]`. A push that would change nothing is skipped. Without the key it warns and publishes nothing, so a release never fails for it. To publish again, such as after a fix to the cask or once the tap exists, merge the fix, then run **Actions → Homebrew → Run workflow** on `main` with the release's version.

## winget

The [Windows Package Manager](https://learn.microsoft.com/windows/package-manager/) installs the app as `WikiStow.WikiStow`: `winget install WikiStow.WikiStow`, then `winget upgrade` with the rest. Its catalog is the `microsoft/winget-pkgs` repository, which takes each version as a pull request. The manifests' source is `apps/desktop/packaging/winget`: the version, the two installers and the English description, as the [1.28 schema](https://github.com/microsoft/winget-pkgs/tree/master/doc/manifest/schema/1.28.0) has them. Change them through a pull request. winget takes stable releases alone: a beta installs over the stable app, in its folder and under its Settings → Apps entry, so a beta package would fight it.

`.github/workflows/winget.yml` sends it, once the release's files are up. It fills in the version, the release's day and the two installers' checksums from its `SHA256SUMS`, drops the files' comments, which point into this repository, and checks each parses. It then makes a branch on the token owner's fork of `winget-pkgs` through the API, making the fork if it's missing, and opens the pull request, "New package: …" the first time and "New version: …" after. A version `winget-pkgs` already has, or one with a pull request open, is left alone. Without the token it warns and sends nothing, so a release never fails for it. To send a release again, such as once the token is set, run **Actions → winget → Run workflow** on `main` with the release's version.

The pull request then waits on `winget-pkgs`' own checks: they download both installers, install and uninstall them silently on Windows, scan them with Microsoft Defender and other antivirus programs, and a moderator approves it. That takes from hours to days, and the update notice doesn't wait for it, so for a while after a release `winget upgrade` doesn't see it yet. Each run's log has the pull request's link. The first one needs the maintainer to sign Microsoft's Contributor License Agreement, by answering the bot's comment on it. The installers aren't signed, so a new release has no SmartScreen reputation yet and may wait longer for a moderator.

The installer always installs into `%LOCALAPPDATA%\Programs\WikiStow Desktop` and ignores `/D`, which `winget install --location` passes, since each install deletes every top-level file of its folder. `windows-packages-check` checks that.

## The AUR packages

Two packages follow each stable release: `wikistow-desktop-bin` installs the desktop archive, and `wikistow-cli-bin` the CLI's Linux binary for its architecture, x86_64 or aarch64, with `LICENSE`. Their packaging sources are `aur/wikistow-desktop-bin/PKGBUILD` and `aur/wikistow-cli-bin/PKGBUILD`. Change them through a pull request like any other file. Their versions and checksums are only where publishing starts; it replaces them.

Their beta twins, `wikistow-desktop-beta-bin` and `wikistow-cli-beta-bin`, follow every release from `main` ([beta and stable](#beta-and-stable)). They have no sources of their own: publishing takes the same PKGBUILDs and renames the package, adds "(beta channel)" to its description, and sets `_channel=beta`. The desktop package writes `_channel` to its folder's `channel`, so the app offers betas. With `_channel=beta` it installs under the beta's names instead of the stable app's, so the two sit side by side; the app knows it is the beta from running in `/usr/lib/wikistow-desktop-beta` (`apps/desktop/src/install.ts`). Release archives have the beta's files from 0.23.0-beta.2 on, so publishing an older release to the beta channel again fails. The stable channel's job refuses a beta version.

`.github/workflows/aur.yml` publishes both, once the release's files are up, in a job for each. Each job sets its PKGBUILD's version, `pkgrel` and checksums from the release's `SHA256SUMS`, builds the package as a user who isn't root, checking what it downloads against them, and generates `.SRCINFO`. The runner is x86_64, so the build downloads only the x86_64 binary; the aarch64 checksum comes from `SHA256SUMS` alone. Then it pushes only those two files to `ssh://aur@aur.archlinux.org/<package>.git`, as `AUR_USERNAME` with `AUR_EMAIL`. A push that would change nothing is skipped. The AUR creates a package on its first push. One package failing doesn't stop the other.

To publish again without a new release, such as after a packaging fix, merge the fix, then run **Actions → AUR → Run workflow** on `main` with the release's version, the package (or both), the channel and the next `pkgrel`, such as `2`. Each package counts its own `pkgrel`, and the next release starts both again at 1.

## The apt and dnf repositories

GitHub Pages serves the desktop app's apt and dnf repositories at `https://skint007.github.io/wikistow`, so Debian, Ubuntu and Fedora update it with their other packages ([desktop](desktop.md#from-the-repository)). They hold the newest stable release only: apt and dnf need no other to upgrade. Betas aren't in them.

`scripts/package-repos.sh` builds the site from a release's `.deb` and `.rpm`:

| Path | What it is |
| --- | --- |
| `wikistow.asc` | The signing key's public half, fingerprint `3059DE560FA2DC27146F5940D3580799A10871D8` |
| `wikistow.sources`, `wikistow.repo` | What people put in `/etc/apt/sources.list.d` and `/etc/yum.repos.d`. The app looks for these names |
| `apt/` | One suite, `stable`, with one component, `main`, for `amd64`. `dists/stable/InRelease` and `Release.gpg` sign its `Release`, which names the index's checksum, which names the `.deb`'s. The `.deb` is the release's, byte for byte |
| `rpm/` | The `.rpm`, signed with the key, and its `repodata`, with `repomd.xml.asc` signing `repomd.xml`. Signing changes the `.rpm`, so it doesn't match the release's checksum, only its contents |

`.github/workflows/packages.yml` publishes it, once the release's files are up:

1. `build`, in the `packages` environment, downloads the release's `.deb` and `.rpm`, checks them against its `SHA256SUMS`, imports `PACKAGES_SIGNING_KEY`, refuses any other key than the one the workflow names, and builds and signs the site.
2. `check` adds the repository on each supported distribution from the site's own files, with the key it publishes, installs the app with apt or dnf, and checks the version and the `.rpm`'s signature.
3. `deploy` publishes the site to GitHub Pages, replacing what was there. Only `main` and the release tags publish.

To publish again, such as after a fix to the script, merge the fix, then run **Actions → Package repositories → Run workflow** on `main` with the release's version, which must be stable.

To build the site yourself, in Debian 13 with `apt-utils`, `createrepo-c`, `rpm` and `gnupg`, and a key in gpg's keyring, from a folder holding one `.deb` and one `.rpm`:

```sh
SIGNING_KEY=<fingerprint> scripts/package-repos.sh <packages> <site> file://<site>
```

Then point a container's `/etc/apt/sources.list.d/wikistow.sources` or `/etc/yum.repos.d/wikistow.repo` at it, as `check` does.

### The signing key

The key is RSA 4096, without a passphrase, kept only in the `packages` environment. Every install trusts it, so a new key means every install changes its key by hand.

It expires five years after it's made, the current one on 2031-11-07, after which apt and dnf refuse the repositories. GitHub never shows a secret again, so extending it needs a copy of the private key kept elsewhere: `gpg --quick-set-expire 3059DE560FA2DC27146F5940D3580799A10871D8 5y`, then put it back in the environment. Its fingerprint stays the same. Without a copy, change the key as below. Either way, publish the newest release again and tell people to fetch `wikistow.asc` again, since apt and dnf keep the copy they have.

To change the key, such as if it leaks:

1. Make a new key, put it in the environment, and change `SIGNING_KEY` in the workflow and the fingerprint in the docs.
2. Publish the newest release again with the workflow.
3. Tell people to fetch `wikistow.asc` again, and on Fedora remove the old key with `rpmkeys --delete`.

## The server image

Run a release's version tag, or pin its digest, and change it on purpose to upgrade ([operations](operations.md#choose-an-image)). The image's labels name its version and source commit:

```sh
docker image inspect ghcr.io/skint007/wikistow:0.3.0 \
  --format '{{ index .Config.Labels "org.opencontainers.image.version" }} {{ index .Config.Labels "org.opencontainers.image.revision" }}'
```

## Repository settings

The workflows use the token GitHub gives each run, the AUR key, the tap's key, the winget token, the packages' signing key and the stores' keys. Set up the public repository once, as an administrator:

1. **Settings → Actions → General.** Keep the default workflow permissions at **Read repository contents and packages permissions**. The workflows ask for more only in the jobs that publish. Require approval before fork pull requests from outside contributors run workflows.
2. **Settings → Rules → Rulesets**, for `main`: require a pull request, require the status check **CI passed** from GitHub Actions, and block force pushes and deletion.
3. A tag ruleset for `v*`: restrict creation, updates and deletion to the maintainers in its bypass list. Anyone who can push such a tag can publish a release.
4. After the first push to `main` publishes the image, open the `wikistow` package from the repository's **Packages** and, under **Package settings**, change its visibility to **Public**. A new package is private until then. Its source label links it to this repository, so the repository's workflows keep write access.
5. **Settings → Environments → `aur`**: limit deployments to the `v*` tags and `main`, so pull requests and other branches never see what it holds. Give it:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `AUR_SSH_PRIVATE_KEY` | Secret | A private key without a passphrase whose public half is on the maintainer's AUR account. Any key there can push to every package the account maintains |
   | `AUR_KNOWN_HOSTS` | Variable | `ssh-keyscan aur.archlinux.org`, checked against the fingerprints on the AUR's home page |
   | `AUR_USERNAME`, `AUR_EMAIL` | Variables | The name and email the AUR commits carry |

   Upload the key from the computer that holds it, so it never shows on screen: `gh secret set AUR_SSH_PRIVATE_KEY --env aur < <key file>`.
6. The tap: a public repository `skint007/homebrew-wikistow`, with a `Casks` folder. Make a key for it with `ssh-keygen -t ed25519 -N '' -f homebrew-tap`, and add `homebrew-tap.pub` under the tap's **Settings → Deploy keys**, with **Allow write access**. That key can push only to the tap. Then **Settings → Environments → `homebrew`** here, limited to the `v*` tags and `main`, with the private half as the secret `HOMEBREW_TAP_KEY`: `gh secret set HOMEBREW_TAP_KEY --env homebrew < homebrew-tap`. Delete both files after.

7. **Settings → Environments → `winget`**, limited to the `v*` tags and `main`, with the secret `WINGET_TOKEN`: a classic personal access token of the maintainer's GitHub account with only the `public_repo` and `workflow` scopes: pull requests to `winget-pkgs` from a fork need the first, and syncing the fork once `winget-pkgs` changes its own workflows needs the second. It can write to every public repository the account owns, workflows included, so keep it nowhere else, give it an expiry, and set a new one before it runs out: `gh secret set WINGET_TOKEN --env winget`, which asks for it without showing it. The workflow makes the account's fork of `winget-pkgs` the first time.
8. **Settings → Pages**: the source **GitHub Actions**. Then **Settings → Environments → `github-pages`**, which that makes, limited to `main` and the `v*` tags. Its tag rule is what lets a release's `deploy` job publish.
9. **Settings → Environments → `packages`**, limited to the `v*` tags and `main`, with the signing key as the secret `PACKAGES_SIGNING_KEY`: an ASCII-armored private key without a passphrase. Make it in a scratch keyring, so it's kept nowhere else, and upload it without showing it:

   ```sh
   export GNUPGHOME=$(mktemp -d)
   gpg --batch --passphrase '' --quick-gen-key 'WikiStow packages' rsa4096 sign 5y
   gpg --armor --export-secret-keys | gh secret set PACKAGES_SIGNING_KEY --env packages
   rm -rf "$GNUPGHOME"
   ```
10. **Settings → Environments → `stores`**, limited to the `v*` tags, with the Chrome Web Store's and Mozilla Add-ons' keys, once the extension's first version is in each store ([to the stores](#to-the-stores)). A release makes the environment, empty, if it's missing.

## Moving from the private repository

The public repository started from fresh history, with only `main`. Create `release/` branches and `v*` tags here, from that history. Don't import branches or tags from the private repository.

- Remove the public repository from Woodpecker, or delete its webhook. Its pull requests must not run on runners that can reach private networks or credentials.
- Private deployments that pulled images from a private registry can pull `ghcr.io/skint007/wikistow` tags instead. Keep their configuration, hostnames and credentials in your private deployment configuration, not here.
- Arch packages built from the old `release` branch are named `wikistow-desktop`. Installing `wikistow-desktop-bin` replaces them. The `release` branch is no longer used.
