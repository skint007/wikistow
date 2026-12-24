# WikiStow

Self-hosted, end-to-end encrypted wiki for people and their agents. Pages support Markdown, attachments, sharing, drafts, live editing, and published versions.

Available as a **browser app**, **desktop app** (Linux, Windows, macOS), **command-line client** for agents, and **browser web clipper**. See it at [skint007.github.io/wikistow](https://skint007.github.io/wikistow/).

- [Security model](#security-model)
- [Languages](#languages)
- [Install](#install)
- [Deploy](#deploy)
- [Local development](#local-development)
- [Check, test, and build](#check-test-and-build)
- [Documentation](#documentation)

## Security model

Clients encrypt page content before sending it to the server. A few things remain readable to the server:

- **Metadata:** accounts, permissions, and operational metadata.
- **Public links:** while a public link is enabled on a page, its published version is stored readable on the server so anyone with the link can view it.
- **Optional AI assistant:** off by default; when enabled, content a user chooses to send passes through the server to the configured provider.

See the [protocol](wikistow/protocol.md) and [operations guide](docs/operations.md) for full details and limits.

## Languages

The browser app, the desktop app and the web clipper are in English, Spanish, French, German, Portuguese (Brazil), Italian, Chinese (Simplified), Japanese, Korean, Russian and Norwegian Bokmål. In the app, pick one in **Settings → Appearance → Language**, or leave it on **System** to follow your device. The web clipper follows the browser's language. Every language but English is machine-translated: if you read one well, [help improve it](docs/translating.md).

## Install

### Desktop app

| Platform | Recommended install | Notes |
| --- | --- | --- |
| **Arch Linux** (x86_64) | `yay -S wikistow-desktop-bin` | AUR package ([details](docs/desktop.md#arch-linux)) |
| **Debian / Ubuntu** (x86_64) | Add apt repo, then `sudo apt install wikistow-desktop` | Debian 13, Ubuntu 24.04 & 26.04 ([repo setup](docs/desktop.md#from-the-repository)) |
| **Fedora** (x86_64) | Add dnf repo, then `sudo dnf install wikistow-desktop` | Fedora 43 & 44 ([repo setup](docs/desktop.md#from-the-repository)) |
| **Windows** (x64 / Arm) | `winget install WikiStow.WikiStow` | Unsigned: click **More info -> Run anyway** ([details](docs/desktop.md#windows)) |
| **macOS** (13+, Apple silicon / Intel) | `brew install --cask skint007/wikistow/wikistow` | Unsigned: allow in **Privacy & Security -> Open Anyway** ([details](docs/desktop.md#macos)) |

Direct downloads (`.deb`, `.rpm`, Windows installers, macOS zips, and `SHA256SUMS`) are on the [latest release](https://github.com/skint007/wikistow/releases/latest). See [docs/desktop.md](docs/desktop.md) for updating, uninstalling, and beta channels.

### Command-line client (for agents)

The `wikistow` CLI lets an agent read and write pages shared with it after `wikistow agent enroll`. Run `wikistow skill` to print a skill for your agent harness, or follow **Setup guide** on the in-app **Agents** page.

**Linux (x86_64 / arm64, glibc) & macOS:**

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

Run the script again to update.

<details>
<summary>Other CLI install options (AUR, manual binaries, Alpine / non-glibc)</summary>

- **Install paths:** Linux/macOS installs to `~/.local/bin` and updates your shell startup file; Windows installs to `%LOCALAPPDATA%\Programs\wikistow` (config in `%APPDATA%\wikistow`). Installs beside the desktop app (`wikistow-desktop`).
- **Arch Linux (AUR):** `wikistow-cli-bin` (stable) or `wikistow-cli-beta-bin` (installs alongside as `wikistow-beta`, config in `~/.config/wikistow-beta`).
- **Manual download:** grab a binary and `SHA256SUMS` from the [latest release](https://github.com/skint007/wikistow/releases/latest). On macOS, browser downloads need `xattr -d com.apple.quarantine <binary>` (the install script avoids this).
- **Alpine / non-glibc:** download `wikistow-cli-<version>.tar.gz` and run `node wikistow.mjs` on Node.js 26+.

</details>

### Browser web clipper

Save web pages directly to the desktop app as drafts: [Chrome Web Store](https://chromewebstore.google.com/detail/wikistow-web-clipper/gldgjbchfcmlbbmjbgmamconolliokpj) (Chrome, Edge, Brave) or [Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/wikistow-clipper/) (Firefox). See [clipping from your browser](docs/desktop.md#clipping-from-your-browser).

## Deploy

Pull a tagged server image from GitHub Container Registry:

```sh
docker pull ghcr.io/skint007/wikistow:<version>
```

Or build locally after running the build commands below:

```sh
docker build -f docker/Dockerfile -t wikistow:local .
```

**Production checklist:**

1. Configure environment variables from [.env.example](.env.example) (keep real env files outside this repo).
2. Provide PostgreSQL and persistent attachment storage (the root `compose.yaml` is for local development only).
3. Start the server and open its URL immediately to claim the first administrator account on **Set up WikiStow** before sharing the address ([details](docs/operations.md#first-administrator)).

See [docs/operations.md](docs/operations.md) for image tags, restart policies, HTTP/2, mail, AI setup, backups, and restore drills.

## Local development

**Prerequisites:** Node.js 26+, pnpm 10.34.5, and Docker Compose.

```sh
pnpm install --frozen-lockfile
docker compose up -d
cp .env.example .env
```

Set `BETTER_AUTH_SECRET` in `.env` using `openssl rand -base64 48` (the remaining defaults use the local Postgres and Mailpit containers).

Start the server and web app in two terminals:

```sh
# Terminal 1: server (runs DB migrations on startup)
pnpm --filter @wikistow/server-app dev

# Terminal 2: web app
pnpm --filter @wikistow/web dev
```

- **App:** `http://localhost:5173` (on a fresh database, **Set up WikiStow** creates the first admin immediately without email verification)
- **Mailpit:** `http://127.0.0.1:8025` (captures local verification and invite emails)

## Check, test, and build

```sh
# Lint, typecheck, and repo checks
pnpm check
node scripts/version.ts
node scripts/changelog.ts

# Tests
pnpm exec vp test --project client --project unit
pnpm exec vp test --project integration
pnpm exec vp test --project client-browser --project ui-browser
pnpm --filter @wikistow/web e2e

# Build bundles
pnpm exec vp -C apps/server pack
pnpm exec vp -C apps/cli pack
pnpm exec vp -C apps/web build
pnpm exec vp -C apps/desktop pack
node apps/desktop/scripts/asar.ts
```

<details>
<summary>Test prerequisites, search model cache, and CI notes</summary>

- **Integration tests:** require the local Postgres container. Backup and restore tests also need Postgres 17 `pg_dump`, `pg_restore`, and `psql`.
- **Browser & E2E tests:** install Playwright Chromium once with `pnpm --filter @wikistow/web exec playwright install chromium`. E2E runs two projects: `chromium` (standard flows) and `live` (`e2e/live-*.spec.ts`, which starts a second HTTPS server using `openssl`). Pass `--project chromium` to skip `live` and `openssl` (except in UI and watch mode).
- **Desktop checks:** see [docs/desktop.md](docs/desktop.md#while-you-work-on-it).
- **Web build search model:** the first build downloads ~35 MB from Hugging Face (pinned in `packages/ui/src/meaning/model.ts`, ADR 0016), verifies its SHA-256, and caches Brotli copies in `node_modules/.cache/wikistow-meaning` (or `WIKISTOW_MODEL_CACHE`) for offline rebuilds.
- **CI & releases:** GitHub Actions runs checks on every PR and push to `main`. Pushes to `main` publish a server image; release tags publish versioned images plus desktop and CLI releases. PRs that change shipped behavior add an entry to [`CHANGELOG.md`](CHANGELOG.md) ([guide](docs/releasing.md#the-changelog)).

</details>

## Documentation

| Guide | Covers |
| --- | --- |
| [Desktop app](docs/desktop.md) | Installing, updating, removing, browser clipping, desktop dev |
| [Privacy](PRIVACY.md) | What the desktop app stores, what it sends, and where |
| [Operations](docs/operations.md) | Image tags, first admin, HTTP/2, mail, AI provider, backup & restore |
| [Releasing](docs/releasing.md) | Versioning, betas, changelog rules, CI publishing, repo settings |
| [Testing](docs/testing.md) | Where a test goes, flaky tests, quarantine, burn-in |
| [Translating](docs/translating.md) | Improving a translation, the glossary, adding app text and languages |
| [Protocol](wikistow/protocol.md) | Encryption design, security boundaries, and protocol details |
| [Product specification](wikistow.md) | Full product behavior and design notes |
| [Plugin SDK](packages/plugin-sdk/README.md) | Building WikiStow plugins |
| [Web clipper](apps/clipper/README.md) | Building and testing the browser extension |
| [Phone app](docs/mobile.md) | The Android and iOS app being built: running its checks, what a phone lacks |
| [Restore verification](deploy/test-instance/README.md) | Testing restores against a test instance |

*Note: issue numbers in early design notes refer to development before the public repository was created.*

## License

[MIT](LICENSE)
