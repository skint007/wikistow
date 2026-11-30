# WikiStow

WikiStow is a self-hosted encrypted wiki for people and their agents. It has a browser app, a desktop app for Linux, Windows and macOS, and a command-line client. Pages support Markdown, attachments, sharing, drafts, and published versions.

The clients encrypt page content before sending it to the server. Accounts, permissions, and some operational metadata remain on the server. The optional AI assistant sends the content a person chooses to their configured provider through the server. A page someone gives a public link has its published version stored readable on the server while the link is on, so anyone with the link can read it. See the [protocol](wikistow/protocol.md) and [operations guide](docs/operations.md) for the details and limits.

## Install the desktop app

On Linux the desktop app runs on x86_64. On Arch Linux, install `wikistow-desktop-bin` from the AUR. On Debian 13, Ubuntu 24.04 and 26.04, and Fedora 43 and 44, add WikiStow's apt or dnf repository and install `wikistow-desktop`, so `apt upgrade` and `dnf upgrade` update it ([desktop](docs/desktop.md#from-the-repository)), or install the `.deb` or `.rpm` from the [latest release](https://github.com/skint007/wikistow/releases/latest).

On Windows 10 and 11 on x64, or Windows 11 on Arm, install it with `winget install WikiStow.WikiStow`, or run `wikistow-desktop-<version>-x64-setup.exe` or `…-arm64-setup.exe` from the [latest release](https://github.com/skint007/wikistow/releases/latest). It isn't signed yet, so Windows says **Windows protected your PC** at first: choose **More info**, then **Run anyway**. Update with `winget upgrade`, or run each new release's installer.

On a Mac (macOS 13 or newer, Apple silicon or Intel), install it with Homebrew, `brew install --cask skint007/wikistow/wikistow`, or download the zip for your Mac from the latest release. The app isn't signed by an Apple developer, so the first time it opens, allow it under **System Settings → Privacy & Security → Open Anyway**.

[docs/desktop.md](docs/desktop.md) covers installing, updating and removing it.

## Install the command-line client

The `wikistow` command is how an agent reads and writes the pages shared with it, once enrolled with `wikistow agent enroll`. Run `wikistow --help` for the rest. `wikistow skill` prints a skill that teaches an agent to use it, to save wherever its harness reads skills.

It's one file, with nothing else to install. On Linux (x86_64 or arm64, with glibc) and macOS:

```sh
curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh
```

That puts `wikistow` in `~/.local/bin`, and adds that folder to `PATH` in your shell's startup file if it isn't there. Run it again to update. On Arch Linux, you can install `wikistow-cli-bin` from the AUR instead. Its beta, `wikistow-cli-beta-bin`, installs beside it as `wikistow-beta`, with its own enrollment in `~/.config/wikistow-beta`. Either installs beside the desktop app, whose command is `wikistow-desktop`.

On Windows, in PowerShell:

```powershell
irm https://github.com/skint007/wikistow/releases/latest/download/install.ps1 | iex
```

That installs it in `%LOCALAPPDATA%\Programs\wikistow` and adds that folder to your `PATH`. On Windows the CLI keeps its files in `%APPDATA%\wikistow`.

You can also download your system's binary from the [latest release](https://github.com/skint007/wikistow/releases/latest) and check it against `SHA256SUMS`. On a Mac, a binary downloaded in a browser won't run until you run `xattr -d com.apple.quarantine` on it; the install script doesn't need that. Systems without glibc, such as Alpine, can run `node wikistow.mjs` from the release's `wikistow-cli-<version>.tar.gz` on Node.js 26 or newer.

The setup guide in WikiStow (**Setup guide** on the Agents page) walks through installing the CLI with these scripts, enrolling it, and handing it to an AI tool, on Linux, macOS and Windows, with your server's address in the enroll command.

## Run locally

Install Node.js 26 or newer, pnpm 10.34.5, and Docker Compose.

```sh
pnpm install --frozen-lockfile
docker compose up -d
cp .env.example .env
```

Set `BETTER_AUTH_SECRET` in `.env` to a fresh value from `openssl rand -base64 48`. The other defaults connect to the local Postgres and Mailpit services. These credentials are for local development only.

Start the server and web app in separate terminals:

```sh
pnpm --filter @wikistow/server-app dev
```

```sh
pnpm --filter @wikistow/web dev
```

Open `http://localhost:5173`. The server applies database migrations when it starts. Mailpit shows verification emails at `http://127.0.0.1:8025`.

On a fresh database the app opens **Set up WikiStow**. The account you create there is the administrator. It signs in at once, without a verification email. Invite other people from the admin page.

## Check and build

```sh
pnpm check
node scripts/version.ts
node scripts/changelog.ts
pnpm exec vp test --project client --project unit
pnpm exec vp test --project integration
pnpm exec vp test --project client-browser --project ui-browser
pnpm exec vp -C apps/server pack
pnpm exec vp -C apps/cli pack
pnpm exec vp -C apps/web build
pnpm exec vp -C apps/desktop pack
node apps/desktop/scripts/asar.ts
```

The web build fetches the search model (ADR 0016) from Hugging Face the first time, about 35 MB at the revision `packages/ui/src/meaning/model.ts` pins, checks its SHA-256, and makes its Brotli copies, which takes about a minute. It keeps both in `node_modules/.cache/wikistow-meaning`, or in `WIKISTOW_MODEL_CACHE`, so later builds need no connection.

Integration tests use the local Postgres service. The backup and restore tests also need Postgres 17's `pg_dump`, `pg_restore`, and `psql`. Browser tests need Playwright's Chromium, installed with `pnpm --filter @wikistow/web exec playwright install chromium`.

Run the web workflow checks with `pnpm --filter @wikistow/web e2e`. They run as two Playwright projects. `chromium` runs most of them against a server on a fresh database. `live`, the live editing tests (`e2e/live-*.spec.ts`), also needs a second server and database, over HTTPS with a certificate made by `openssl`. `--project chromium` leaves that second server out, so `openssl` isn't needed, except in UI and watch mode, where any project can be chosen later. Desktop setup and checks are in [docs/desktop.md](docs/desktop.md).

GitHub Actions runs these checks on every pull request and every push to `main`. Pull-request jobs only read the repository and publish nothing. Each push to `main` publishes a server image, and each release tag publishes the image under its version, and the desktop app and the CLI as a GitHub Release. [Releasing](docs/releasing.md) describes versions, releases and the repository settings they need. A pull request that changes what ships adds a line to [`CHANGELOG.md`](CHANGELOG.md), as [Releasing](docs/releasing.md#the-changelog) describes.

## Deploy and operate

Releases publish the server image as `ghcr.io/skint007/wikistow:<version>`:

```sh
docker pull ghcr.io/skint007/wikistow:0.2.0
```

To build it yourself, build the bundles above, then the runtime image:

```sh
docker build -f docker/Dockerfile -t wikistow:local .
```

The root Compose file runs development services only. For a server, configure the environment described in [.env.example](.env.example), provide Postgres and persistent attachment storage, and follow [docs/operations.md](docs/operations.md). Keep real environment files and deployment configuration outside this repository.

To set up the first administrator, start the server, open its address, and create the account on the **Set up WikiStow** page. Until then anyone who can reach the server can claim it, so do this before you share the address ([details](docs/operations.md#first-administrator)).

- [Desktop app and its packages](docs/desktop.md)
- [Images, first administrator, backup, restore, and AI configuration](docs/operations.md)
- [Versions and releases](docs/releasing.md)
- [Restore verification against a test instance](deploy/test-instance/README.md)
- [Desktop plugin SDK](packages/plugin-sdk/README.md)
- [Product specification](wikistow.md)

Issue numbers in the design notes refer to development before the public repository was created.

## License

[MIT](LICENSE).
