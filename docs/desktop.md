# WikiStow desktop app

The desktop app packages the WikiStow web app for Linux (x86_64), Windows (x64 and Arm), and macOS (13 Ventura+, Apple silicon and Intel). Arch Linux uses the system Electron (`electron44`, shipping app code only); the `.deb`, `.rpm`, Windows, and macOS packages bundle their own copy of Electron.

| Platform | Launch | Data directory (sign-in, settings, plugins) |
| --- | --- | --- |
| **Linux** (Arch; Debian 13; Ubuntu 24.04, 26.04; Fedora 43, 44) | **WikiStow** or `wikistow-desktop` | `~/.config/WikiStow` (beta: `~/.config/WikiStow Beta`) |
| **Windows** (10/11 x64, 11 Arm) | **WikiStow** (Start menu) | `%APPDATA%\WikiStow Desktop` (separate from CLI's `%APPDATA%\wikistow`) |
| **macOS** (13+, Apple silicon & Intel) | **WikiStow** (Applications) | `~/Library/Application Support/WikiStow` |

- [Install](#install) ([Arch Linux](#arch-linux), [Debian, Ubuntu and Fedora](#debian-ubuntu-and-fedora), [Windows](#windows), [macOS](#macos), [How it was installed](#how-it-was-installed), [Updates](#updates))
- [The window](#the-window)
- [Signing in](#signing-in)
- [Several accounts](#several-accounts)
- [The keyring](#the-keyring)
- [What the app keeps](#what-the-app-keeps)
- [Clipping from your browser](#clipping-from-your-browser)
- [While you work on it](#while-you-work-on-it)
- [Releasing](#releasing)

## Install

Each [GitHub Release](https://github.com/skint007/wikistow/releases) publishes a `.deb`, `.rpm`, `wikistow-desktop-<version>.tar.gz` (installed by the Arch package), Windows installers (x64 and Arm), and macOS zips (Apple silicon and Intel) ([releasing](releasing.md#the-desktop-downloads)).

- **Launching:** On Linux, open **WikiStow** from your app launcher or run `wikistow-desktop` (the agent CLI owns `wikistow`). See [Windows](#windows) and [macOS](#macos) for those platforms.
- **Updates:** The app never updates itself. Update it through your package manager or a newer installer; the app notifies you when a newer release is available ([Updates](#updates)).
- **User data:** Updating or uninstalling keeps your data directory intact. Delete it manually to remove local sign-in, settings, and plugins.

### Arch Linux

Install [`wikistow-desktop-bin`](https://aur.archlinux.org/packages/wikistow-desktop-bin) from the AUR. It installs the CI-built release archive (verified against the release checksum) and runs on Arch's `electron44`.

With an AUR helper (`yay` or `paru`):

```sh
yay -S wikistow-desktop-bin
```

Without a helper:

```sh
git clone https://aur.archlinux.org/wikistow-desktop-bin.git
cd wikistow-desktop-bin
makepkg -si
```

**Updating:** `pacman -Syu` alone does not update AUR packages. Run your helper (such as `yay -Syu`), or run `git pull` and `makepkg -si` in the cloned directory.

<details>
<summary>Beta channel (wikistow-desktop-beta-bin)</summary>

Install [`wikistow-desktop-beta-bin`](https://aur.archlinux.org/packages/wikistow-desktop-beta-bin) to receive both betas and stable releases, with update notices that include betas ([releasing](releasing.md#beta-and-stable)).

- **Side-by-side install:** Installs beside `wikistow-desktop-bin` as **WikiStow Beta** (violet icon) or `wikistow-desktop-beta`, and both can run at once.
- **Isolated state:** Uses `~/.config/WikiStow Beta`, keyring entry **WikiStow Beta Safe Storage**, and `~/.config/wikistow-desktop-beta-flags.conf`. Sign in separately.
- **Protocol links:** Uses `wikistow-beta://` links, supported by servers from `0.23.0-beta.2` onward. Older servers open the stable app instead, so the beta cannot sign in to them.
- **Beta CLI:** `wikistow-cli-beta-bin` installs alongside `wikistow-cli-bin` as `wikistow-beta`.

</details>

### Debian, Ubuntu and Fedora

The `.deb` supports Debian 13, Ubuntu 24.04, and Ubuntu 26.04. The `.rpm` supports Fedora 43 and 44. Install from WikiStow's package repository for automatic system updates, or directly from a release.

#### From the repository

The apt and dnf repositories at `https://skint007.github.io/wikistow` carry the latest stable release only (no betas; [releasing](releasing.md#the-apt-and-dnf-repositories)). Add the repository once, then install; apt and dnf pull dependencies automatically.

**Debian and Ubuntu:**

```sh
sudo install -d -m 755 /etc/apt/keyrings
sudo wget -qO /etc/apt/keyrings/wikistow.asc https://skint007.github.io/wikistow/wikistow.asc
sudo wget -qO /etc/apt/sources.list.d/wikistow.sources https://skint007.github.io/wikistow/wikistow.sources
sudo apt update
sudo apt install wikistow-desktop
```

**Fedora:**

```sh
sudo curl -fsSLo /etc/yum.repos.d/wikistow.repo https://skint007.github.io/wikistow/wikistow.repo
sudo dnf install wikistow-desktop
```

- **Key verification:** Signing key fingerprint is `3059 DE56 0FA2 DC27 146F 5940 D358 0799 A108 71D8`. On Fedora, `dnf` asks twice on first install (repository and package); accept both when the fingerprint matches. On Debian and Ubuntu, verify with `gpg --show-keys /etc/apt/keyrings/wikistow.asc`. `apt` verifies the signed index; `dnf` verifies both the signed index and the `.rpm` signature.
- **Updating:** Run `sudo apt update && sudo apt upgrade`, `sudo dnf upgrade --refresh`, or use GNOME Software or another update manager. Keep the filenames `/etc/apt/sources.list.d/wikistow.sources` and `/etc/yum.repos.d/wikistow.repo` so the app detects the repository for [update instructions](#updates).
- **Removing the repository:** Delete those repo files, plus `/etc/apt/keyrings/wikistow.asc` on Debian and Ubuntu. On Fedora, also remove the imported key with `sudo rpmkeys --delete 3059DE560FA2DC27146F5940D3580799A10871D8`.

#### From a release

Release packages (stable and beta, from `0.3.0` onward) are on the [latest release](https://github.com/skint007/wikistow/releases/latest). Download the package and `SHA256SUMS`, verify, and install:

```sh
sha256sum -c --ignore-missing SHA256SUMS
sudo apt install ./wikistow-desktop-<version>-amd64.deb     # Debian, Ubuntu
sudo dnf install ./wikistow-desktop-<version>-x86_64.rpm    # Fedora
```

- **Updates and verification:** Direct packages are unsigned (rely on `SHA256SUMS`) and do not configure a repository, so `apt upgrade` and `dnf upgrade` will not see newer releases. Update by installing the new release package over the old one, or add the repository. To follow releases on GitHub, use **Watch -> Custom -> Releases** on the [repository](https://github.com/skint007/wikistow).
- **Removal:** `sudo apt remove wikistow-desktop` or `sudo dnf remove wikistow-desktop`. `apt purge` still keeps `~/.config/WikiStow`.

<details>
<summary>Bundled Electron security updates and Chromium sandbox notes</summary>

- **Electron updates:** Because `.deb` and `.rpm` bundle Electron, distribution security updates do not cover it. Each WikiStow release ships the latest Electron 44 patch, and Electron security fixes trigger a release ([releasing](releasing.md#the-deb-and-rpm)). Update the app to receive those fixes.
- **Sandbox helper:** `/usr/lib/wikistow-desktop/chrome-sandbox` is installed setuid root (as Google Chrome's package does) so Chromium can sandbox the app where user namespaces are restricted, such as Ubuntu 24.04 and later.

</details>

### Windows

Supports Windows 10 and 11 (x64) and Windows 11 (Arm).

**With winget (recommended, stable releases only):**

```powershell
winget install WikiStow.WikiStow
```

- Picks the right architecture automatically. Update with `winget upgrade WikiStow.WikiStow` (or `winget upgrade --all`) and remove with `winget uninstall WikiStow.WikiStow`.
- New releases typically reach winget within a few days once winget's checks pass, so the in-app update notice may appear before `winget upgrade` sees the update. Winget runs the same installer below, so the same SmartScreen prompt may appear.

**Direct installer:**

Download from the [latest release](https://github.com/skint007/wikistow/releases/latest):

- `wikistow-desktop-<version>-x64-setup.exe` for most PCs (also runs on Windows 11 on Arm, more slowly)
- `wikistow-desktop-<version>-arm64-setup.exe` for Windows on Arm (such as Snapdragon laptops)

Check your architecture under **Settings -> System -> About -> System type**. To verify the download in PowerShell, compare `Get-FileHash .\wikistow-desktop-<version>-x64-setup.exe` with `SHA256SUMS`.

**Unsigned installer (SmartScreen):** The installer is not signed yet (#325). When Windows shows **Windows protected your PC**, choose **More info**, confirm the installer name and **Unknown publisher**, then choose **Run anyway**. SmartScreen appears again for each new installer when updating.

**Install location, updates, and removal:**

- Installs per-user (no administrator prompt) to `%LOCALAPPDATA%\Programs\WikiStow Desktop`, beside the CLI's `%LOCALAPPDATA%\Programs\wikistow`.
- Adds **WikiStow** to the Start menu, registers `wikistow://` links, and appears under **Settings -> Apps** (**Installed apps** on Windows 11, **Apps & features** on Windows 10) for **Uninstall**.
- Update by running `winget upgrade` or the new release installer (replaces the old version). Close WikiStow first, or the installer prompts you to close it.

### macOS

Supports macOS 13 Ventura or newer (releases after `0.21.0`): `wikistow-desktop-<version>-macos-arm64.zip` for Apple silicon (M1 and later) and `wikistow-desktop-<version>-macos-x64.zip` for Intel.

**With [Homebrew](https://brew.sh) (picks architecture and verifies download):**

```sh
brew install --cask skint007/wikistow/wikistow
```

- Update with `brew upgrade wikistow`.
- Remove with `brew uninstall --cask wikistow`, or add `--zap` (`brew uninstall --zap --cask wikistow`) to delete your sign-in, settings, and plugins too.

**Direct download:**

Download your Mac's zip and `SHA256SUMS` from the [latest release](https://github.com/skint007/wikistow/releases/latest), verify with `shasum -a 256 -c --ignore-missing SHA256SUMS`, open the zip, and drag **WikiStow** into **Applications**. Update by replacing the app with the new release's zip; remove by dragging it to the Trash.

Data directory: `~/Library/Application Support/WikiStow`.

#### The first time it opens

The app is signed ad hoc (required on Apple silicon, but identifies no developer) and is not Apple-signed or notarized. Both Homebrew and direct downloads carry macOS's quarantine mark, so macOS blocks the first launch (and the first launch after each update). Rely on `SHA256SUMS` to verify the download.

1. Open **WikiStow** from Applications. When macOS says `"WikiStow.app" Not Opened` (Apple could not verify it is free of malware) and offers **Done** or **Move to Trash**, choose **Done**.
2. Open **System Settings -> Privacy & Security**. Under Security, beside `"WikiStow.app" was blocked to protect your Mac`, choose **Open Anyway** and confirm with your password or Touch ID.
3. Open WikiStow again and choose **Open Anyway** once more. Subsequent launches open normally.

Alternatively, clear the quarantine mark in Terminal after installing or updating:

```sh
xattr -d com.apple.quarantine /Applications/WikiStow.app
```

### How it was installed

Each package writes an `install-source` marker so the app knows which update instructions to display.

| Platform | Path | Value | Notes |
| --- | --- | --- | --- |
| **Linux** | `/usr/lib/wikistow-desktop/install-source` | `aur`, `deb`, or `rpm` (plus newline) | Package-owned (root-writable, removed on uninstall). Only trusted when running from `/usr/lib/wikistow-desktop` so dev builds ignore it. |
| **Windows** | `resources\install-source` (beside `app.asar`) | `windows` | User-writable install directory; affects only the update notice text. |
| **macOS** | `WikiStow.app/Contents/Resources/install-source` (beside `app.asar`) | `mac` | Same regardless of Homebrew or zip install. |

<details>
<summary>Repository detection for .deb and .rpm packages</summary>

Because the `.deb` and `.rpm` packages from the repository are identical to the release downloads, the app also checks for `/etc/apt/sources.list.d/wikistow.sources` or `/etc/yum.repos.d/wikistow.repo`. When present, it instructs you to update with `apt` or `dnf`. Because the repositories carry stable releases only, a newer beta notice still points to the release download.

</details>

### Updates

When a newer release is available, a blue dot appears on your avatar at the bottom of the rail (and on the menu button in a narrow window). The account menu displays **Update available** with the new version, your current version, and how to update. Screen readers announce the avatar as `"Account, update available"` and read the link with both versions and update steps.

| Install type | Update notice guidance | Link destination |
| --- | --- | --- |
| **AUR** | Your AUR helper | Release page (notes and downloads) |
| **apt / dnf repository** | `apt upgrade` or `dnf upgrade --refresh` | Release page |
| **Standalone `.deb` / `.rpm`** | New package from the release | Release page |
| **Windows** | New installer (matches x64 or Arm) | Direct installer download in browser |
| **macOS** | New zip or `brew upgrade wikistow` | Release page |
| **Unknown** | Opens release page | Release page |

<details>
<summary>Update check schedule, beta channel, and offline cache</summary>

- **Polling:** Queries `api.github.com/repos/skint007/wikistow/releases` on startup and every 6 hours. Sends no token and no data about you or your wiki.
- **Channel:** Offers the newest stable release by default. On the beta channel, it offers the newest release of any kind (including betas). The app is on the beta channel when running a beta version (such as `0.4.0-beta.1`) or when installed via `wikistow-desktop-beta-bin` (where `/usr/lib/wikistow-desktop/channel` contains `beta`). Installing a stable release over a release-downloaded beta leaves the beta channel.
- **Caching and errors:** Stores the last response in `update.json` in the data folder so notices work offline. Failed checks change nothing and show nothing.
- **Scope:** The browser app shows no update notice; updating the desktop app never updates your server.

</details>

## The window

WikiStow draws its own frameless titlebar across every screen, including sign-in, and restores its last size, position, and maximized state on launch.

- **Moving and resizing:** Drag the empty titlebar area to move, double-click to maximize/restore, and resize within a few pixels of any edge.
- **Titlebar controls (right side):** Plugin buttons, **Window menu** (⋯), **Minimize**, **Maximize** (**Restore** when maximized), and **Close**. Closing prompts if a page has unsaved changes.
- **Focus and dialogs:** `Tab` reaches titlebar buttons after page controls. Open dialogs and sheets block titlebar buttons until closed, though dragging still works.
- **Unresponsive page:** If the page stops responding, the app prompts to reload or close since there is no OS window frame.

Actions from the old menu bar live in **Window menu** (⋯), and these shortcuts work on Linux and Windows:

| Keys | Action |
| --- | --- |
| `Ctrl+R`, `Ctrl+Shift+R`, or `F5` | Reload (prompts if unsaved changes) |
| `Ctrl+=` and `Ctrl+-` | Zoom in and out |
| `Ctrl+0` | Actual size |
| `F11` | Toggle full screen |
| `Ctrl+Shift+I` or `F12` | Developer tools |
| `Ctrl+W` | Close window (quits) |
| `Ctrl+Q` | Quit (closes window first) |

Standard editor shortcuts (cut, copy, paste, undo, redo, select all) work in both editors, and `Ctrl+Shift+Alt+P` restarts the app without plugins.

- **Linux:** Tested on X11. On Wayland, moving, double-clicking, and resizing depend on the compositor, as with any app that draws its own titlebar.
- **Windows:** Tested on Windows 11. Dragging to screen edges/top and `Windows+Arrow` snap the window. Hover Snap Layouts require native window buttons and do not appear on hover, but `Windows+Z` opens them.

### On a Mac

The native macOS close, minimize, and zoom buttons appear on the left of WikiStow's titlebar instead of WikiStow's window buttons and **Window menu** (⋯). The rest of the titlebar works the same. macOS also provides a native menu bar: **WikiStow** (About, Hide, Quit), **Edit**, **View**, and **Window**.

| Keys | Action |
| --- | --- |
| `Cmd+R` or `Cmd+Shift+R` | Reload (prompts if unsaved changes) |
| `Cmd+=` and `Cmd+-` | Zoom in and out |
| `Cmd+0` | Actual size |
| `Ctrl+Cmd+F` | Toggle full screen |
| `Alt+Cmd+I` | Developer tools |
| `Cmd+M` | Minimize |
| `Cmd+H` | Hide WikiStow |
| `Cmd+W` | Close window (quits) |
| `Cmd+Q` | Quit (closes window first) |

Cut, copy, paste, undo, redo, and select all use `Cmd+X`, `C`, `V`, `Z`, `Shift+Z`, and `A` through the Edit menu. `Ctrl+Shift+Alt+P` restarts without plugins. Closing the window quits the app rather than leaving it running with no window.

## Signing in

1. Enter your server address (such as `https://wiki.example.com`). The app opens your browser.
2. Sign in normally and choose **Sign in to the desktop app**. **Use another account** there signs the browser out first, after asking, for one it isn't signed in as.
3. The browser hands off to the app via a `wikistow://` link (`wikistow-beta://` for the [beta](#arch-linux)). On first sign-in, confirm your browser's prompt (such as Edge's `"This site is trying to open WikiStow"` -> **Open**).

Link registration happens through the launcher entry on Linux, the installer on Windows, and the app itself once opened on macOS.

- **Managing sessions:** Each computer gets its own desktop session. Review or revoke sessions in the browser under **Settings -> Sign-in -> Desktop and phone apps -> Review**. An app left open on a session revoked there, online and unlocked, signs out within about 15 seconds, even while nothing changes: the server checks each open change stream's session that often, ends the stream of one that is over, and the app's next try is refused, which signs it out (#1029). A window out of view, or offline, holds no stream, and finds out when it is back.
- **The session cookie:** The server's cookies stay in the app's main process; its pages never see them. A new session an answer brings, as turning two-factor on or off or a password change that signs out other devices does, is kept unless the session that request went with was replaced or signed out meanwhile, so a late answer can't put back a session that ended. The other cookies an answer changes, such as the one that keeps password checks on this computer from counting against the account, are kept either way (#1184).
- **Unreachable or moved server:** If the server stops answering as WikiStow, the app names it and offers **Try again** and **Sign out on this computer** (signing out while unreachable offers the same option).
- **Another account:** Signing in as someone else, or to another server, deletes nothing: each account keeps its own ([Several accounts](#several-accounts)). The app asks the server whose a new session is before it keeps anything, so signing in again as an account already here gives that account its new session, ends the one it had, and asks for its passphrase.
- **Signing out** touches that account alone. The last used of the others still signed in opens, or the sign-in page, which starts with the server signed out of.
- **Sign out on this computer:** Clears the account's session, remembered unlock, kept offline files, settings on this computer, and server address without asking the server to end the session, then prompts for a server again. The old session stays on the server until it expires or you revoke it under **Settings -> Sign-in -> Desktop and phone apps**. Like every sign-out, it saves what you typed (Sign out on this computer doesn't wait on a server that never answers: it gives each save 5 seconds, then asks whether to go on without what isn't saved), then asks first when changes made offline haven't been sent, or when the app can't check whether there are any.

## Several accounts

The app holds several accounts, on one server or on more, and has one open at a time ([#1883](https://github.com/skint007/wikistow/issues/1883)). What each keeps, and how it stays apart, is in [What the app keeps](#what-the-app-keeps).

- **The list:** The account menu lists the other accounts under the one in use, each with its email, its server and how many changes wait in it. The unlock page and the sign-in page list them too. The app opens on the account used last.
- **Add an account** asks for a server's address and signs in through the browser, over the page that is open. Given up, by closing it or by leaving the page, it changes nothing. Signed in, the app switches to the account. If it was here already, it gets the new session.
- **Two accounts on one server:** The browser is signed in as one person at a time. Its page has **Use another account**; on a server older than 0.49.0, sign out in the browser first.
- **Switching** leaves the account as **Lock vault** does: what is being sent goes first, the editor saves, and text that can't be saved is asked about. So is what a lock lets go of without a word, such as an unsent comment or a conversation with the assistant. If you stay, nothing has changed. The other account opens its own way: remembered on this computer, or with its passphrase. Unlike **Lock vault**, switching doesn't forget a remembered unlock.
- **Changes made offline** are sent while their account is open. Until then the list counts them.
- **Signed out by its server,** or without a [keyring](#the-keyring) by the app having closed, an account stays in the list with its pages and changes. Choosing it shows its sign-in page, which also has **Remove from this computer**.
- **An account the app can't read** for now says so in the list. The others open as usual.
- **Clips from the browser** go to the account in use, and the extension's popup says which once there are several.

## The keyring

The desktop app relies on your OS credential store to keep sign-in sessions across launches and to offer **Remember on this computer** on the unlock screen (which unlocks your vault on startup; locking or signing out clears it).

| Platform | Backend | Behavior |
| --- | --- | --- |
| **Windows** | Windows DPAPI | Tied to your Windows account with no setup. Other accounts on the PC cannot open it; programs you run can. |
| **macOS** | Login Keychain (**WikiStow Safe Storage**) | Added silently on first launch. Because the app is ad-hoc signed, each update looks like a new app to Keychain and prompts for your Mac password before the window opens: enter it and choose **Always Allow**. **Deny** disables persistence (re-signs in every launch); deleting the key in Keychain Access triggers sign-in on next launch. |
| **Linux** | KWallet (KDE) or Secret Service such as GNOME Keyring (other desktops, including Hyprland, Sway, i3) | Keeps sign-in sealed by the keyring. In KWallet: **WikiStow Safe Storage** in **WikiStow Keys**. In GNOME Keyring: **WikiStow Safe Storage** (or `Chromium Safe Storage` if created by an earlier version). |

**Without a keyring:** The app never uses Electron's fallback store (which seals data with a key known to every program on the machine). Without a keyring, it stores no secrets and omits the offline files below except `kept-account` and `queue`: opened pages stay in memory only, offline startup is disabled, Settings notes that **Keep for offline** requires a keyring, and each launch signs in via the browser and prompts for your vault passphrase. Quitting signs out that launch's session so sessions do not accumulate; if the app crashes or the server does not reply within 3 seconds, revoke the session under **Settings -> Sign-in -> Desktop and phone apps**.

**Local files and offline behavior:** each account has its own of these ([What the app keeps](#what-the-app-keeps)).

| File / folder | Encryption | Purpose and lifetime |
| --- | --- | --- |
| `kept` | Encrypted (filenames hide page IDs) | Cached offline versions, images, and trees. Controlled by **Keep for offline** in Settings (**Every page** by default, or **Pages I open**). Kept current while online and read locally. A draft of a kept page is written here as it is saved, before the app says so, and shown offline until the app next lists the page's space, or hears of a newer draft. Deleted on sign-out; kept when signing in again. |
| `kept-account` | Unencrypted | Names the account owning `kept`, as the pages noted it. Kept with or without a keyring. |
| `unlock` | Unencrypted | Last online server account response, installation ID, and vault wrapper (server copy of your vault key locked by your passphrase and recovery key) needed before unlocking offline. Deleted on sign-out. |
| `search-index` | Encrypted (unlocked vault key only) | Lets the first search after launch scan only changed pages. Persisted only when **Keep for offline** is **Every page** (deleted and kept in memory under **Pages I open**). Deleted on sign-out. |
| `trust-marks` | Encrypted (unlocked vault key only) | Newest contacts record and key versions seen, so the app warns after relaunch if the server serves older ones and opens your vault offline from that record. Deleted on sign-out. |
| `queue` | Encrypted (same as `kept`) | Offline draft edits, new pages/folders, and attachments (one file per item/attachment), including files uploaded online until the draft listing them is saved. A file no queued change names goes a week after a session first sees it so. Kept with or without a keyring; closing the app while queued is safe. Synced when the server answers; conflicts/deletions are listed with actions. While the folder can't be listed, the app keeps the last list and tries again every few seconds, and a draft doesn't open until it can. Delete and Publish read what waits for the page or folder as they are pressed, and do nothing if that fails. Signing out prompts before deleting. |

When the server stops answering, the app displays **Offline** and keeps reading `kept`. You can also start offline using your remembered unlock or passphrase. If you changed your passphrase on another device since this one last unlocked online, enter the old passphrase. A passphrase change signs out your other devices, so once the server answers, sign in again and unlock with the new one. If the connection dropped while you replaced your keys on this computer, the old passphrase also opens what it kept, until you have unlocked online with the new one. Signing out offline offers **Sign out on this computer**.

<details>
<summary>Linux keyring flags and legacy KWallet entries</summary>

- **Overriding the backend:** Add a flag such as `--password-store=gnome-libsecret` to `~/.config/wikistow-desktop-flags.conf` (`~/.config/wikistow-desktop-beta-flags.conf` for the beta). Use `--password-store=basic` to disable keyring use.
- **Legacy KWallet migration:** Earlier versions used the shared `Chromium Safe Storage` entry in `Chromium Keys`, which any Chromium-based app could read without prompting. Current versions use **WikiStow Safe Storage** in **WikiStow Keys**. Leave the old `Chromium Safe Storage` entry alone because browsers and other apps may still rely on it.
- **Migration prompt and threat model:** The first launch after switching to the app-specific entry on any desktop signs in via the browser and asks for your passphrase again. The dedicated entry name does not lock out other programs running as your user: any local program running as you can still request the key from the keyring.

</details>

## What the app keeps

Everything the app keeps is one account's or the computer's own (#1883). An account is a server and an account ID on it: the same ID on another server, as a copy of a server has, is another account. Each has a slot, a random name, and two things of its own:

- **A folder**, `accounts/<slot>` in the data directory, with the same files as an app from before there were several kept in the data directory itself. That app's account is the slot `wikistow`, whose folder stays the data directory. So updating moves and rewrites nothing, and can't be cut short.
- **An origin**, `app://<slot>`, for its pages, so Chromium keeps apart what they store. Every request and every call to the main process says which pages it came from, and the main process gives it that account's object (`src/accounts/account.ts`), however late it comes. Nothing asks which account is open. Moving to another account loads a new document, so nothing in memory goes along.

| What | Where | Whose |
| --- | --- | --- |
| Session and server cookies, remembered vault key | `secrets.json`, sealed by the keyring | Account |
| Server, whose account it is (ID, name, email), when it was added, and whether its server ended its session | `config.json`, unencrypted | Account |
| Pages, unsent changes and the rest of the offline files | The files [above](#the-keyring) | Account |
| Copies of the library plugins it approved, and its workshop's previews | `library-plugins`, `workshop` | Account |
| Settings on this computer (**Keep for offline**, **Search by meaning**, **Lock when idle**, plugin theme, shortcuts), column widths, folder layouts, places clipped to last | Its pages' `localStorage` | Account |
| Palette and language, as last shown | Its pages' `localStorage`; the sign-in page and an account new here start as the last pages looked | Account |
| Clips waiting to be saved, and the last ten saved | Memory | Account |
| What a plugin installed from a folder may do, and its settings | `plugins.json`, by account | Account |
| Plugins installed from a folder, on or off | `plugins`, `plugins.json` | Computer |
| Which account was used last, and the server last signed out of | `accounts.json` | Computer |
| Window place, **Browser clipping**, the last update check, words added to the spelling dictionary | `window.json`, `clipping.json`, `update.json`, Chromium's own files | Computer |
| The model for **Search by meaning** | Inside the app itself | Computer |
| Safe mode, the language of the app's own menus | Memory | Computer |
| The key that seals every `secrets.json` | The keyring | Computer |

- **Plugins installed from a folder** stay the computer's. They are files someone at this computer chose and approved, and hold nothing of an account. What each may read, and its settings, are an account's, and start empty for each.
- **Signing out** first notes in `config.json` that it began, then deletes the account's folder, its pages' storage and its plugins' choices. One cut short is finished at the next start. A sign-in to an account new here writes only to a folder of its own.
- **An account that can't be read** for now is left as it is, and the others open. A sign-in that may be that account's is refused meanwhile, as a second slot would strand its unsent changes.
- **Without a keyring** every session ends as the app quits, and each account's unsent changes stay.
- **After an update from an app before 0.50.0,** nothing is sent for the account until its server says the session is its own. That app could have been signing in as someone else on the same server just then: that session ends, and the account's files stay.
- **Going back to an older version:** it opens the account in the data directory, signed in and with its unsent changes, and doesn't see the others, which are back once the app is updated again. On a new computer the first account goes in the data directory too. An older version still deletes what that account kept when someone else signs in there.

## Clipping from your browser

The WikiStow browser extension saves web pages from Chrome, Edge, Brave, and Firefox directly to the desktop app as drafts ([ADR 0017](adr/0017-web-clipper.md), [privacy](web-clipper-privacy.md)).

- **Install the extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/wikistow-web-clipper/gldgjbchfcmlbbmjbgmamconolliokpj) (Chrome, Edge, Brave) or [Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/wikistow-clipper/) (Firefox). Both builds are also attached to each GitHub release. The app trusts only store extension IDs; test builds have their own ID and only work with a dev build started with `--clip-extension` ([extension README](../apps/clipper/README.md)).
- **Enable or disable:** Toggle **Settings -> Pages -> Browser clipping** (per computer, on by default). Turning it off closes the socket, deletes `clip-host.json`, and deletes the manifests and registry keys the app wrote; turning it back on recreates them.
- **How clips are saved:** Each clip creates a new unpublished draft in the chosen folder of the account in use, authored as you and encrypted like any page (queued with images when offline). The app fetches images itself without your browser cookies, and refuses localhost or local-network image URLs unless the clipped page itself is on that host or network. While the app is starting or locked, clips wait in memory only (never disk): the app comes forward, the unlock page notes a waiting clip, and quitting warns that it would be lost. A notice shows the destination with **Open**, and Browser clipping lists the account's last ten clips of the session while its vault is open. A clip belongs to the account in use as it came, and waits for it while another is open.

**Native messaging helper (`wikistow-clip-host` / `wikistow-clip-host.exe`):** Installed beside the app (`/usr/lib/wikistow-desktop`, `/usr/lib/wikistow-desktop-beta` for beta, beside `WikiStow.exe` on Windows, `WikiStow.app/Contents/MacOS` on macOS). The browser starts it when the extension requests a clip; it relays messages to the running app and starts the app detached if closed (closing the browser does not close WikiStow). It holds no keys and stores nothing. On Windows, the installer waits for it to exit as well (close the extension popup or browser if it reports a browser is clipping).

**Browser manifests:** At each launch with Browser clipping on, the app writes and repairs per-user native messaging manifests naming the helper and published extensions:

| Browser | Linux | macOS (in `~/Library/Application Support`) | Windows |
| --- | --- | --- | --- |
| Chrome | `~/.config/google-chrome/NativeMessagingHosts/` | `Google/Chrome/NativeMessagingHosts/` | `HKCU\Software\Google\Chrome\NativeMessagingHosts` |
| Chromium | `~/.config/chromium/NativeMessagingHosts/` | `Chromium/NativeMessagingHosts/` | `HKCU\Software\Chromium\…` |
| Edge | `~/.config/microsoft-edge/NativeMessagingHosts/` | `Microsoft Edge/NativeMessagingHosts/` | `HKCU\Software\Microsoft\Edge\…` |
| Brave | `~/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/` | `BraveSoftware/Brave-Browser/NativeMessagingHosts/` | `HKCU\Software\BraveSoftware\Brave-Browser\…` |
| Firefox | `~/.mozilla/native-messaging-hosts/` | `Mozilla/NativeMessagingHosts/` | `HKCU\Software\Mozilla\…` |

<details>
<summary>Manifest details, socket authentication, and uninstall leftovers</summary>

- **Manifest filenames and discovery:** Named `io.github.skint007.wikistow.json` (`io.github.skint007.wikistow_beta.json` for beta, which never touches the stable app's files). On Windows, registry keys point to `io.github.skint007.wikistow.chromium.json` and `io.github.skint007.wikistow.firefox.json` in `%APPDATA%\WikiStow Desktop\native-messaging`. On Linux and macOS, the app writes manifests only where browser profiles exist (Firefox: `~/.mozilla` or `~/.config/mozilla`, or `Firefox` on macOS), so a newly installed browser gets a manifest on the app's next launch. On Windows, it writes all keys (harmless if a browser is absent).
- **Allowed extension IDs and limitations:** Manifests allow only published extensions: Firefox `web-clipper@wikistow.skint007.github.io`, and Chrome's once the Chrome Web Store assigns its ID (ADR 0017, step 7; until then no Chromium manifest is written and Chromium browsers cannot start the helper; Firefox IDs belong to the first uploader, so no release names one before Mozilla Add-ons holds it). A macOS app launched from an unzipped location outside Applications writes no manifests (macOS runs it from a temporary location and Settings prompts to move it to Applications). Flatpak and snap Chromium browsers cannot start the helper, nor can Chrome where a policy disables per-user hosts.
- **Local socket and token:** With Browser clipping on, the app listens on a user-only Unix socket in `$XDG_RUNTIME_DIR/wikistow` (`wikistow-beta`) on Linux, or a `clip` folder inside the data directory on macOS or when `$XDG_RUNTIME_DIR` is unset; on Windows, on a named pipe `\\.\pipe\wikistow-clip-<random>`. The socket name and a random per-launch token are written to user-only `clip-host.json` in the data folder (`%LOCALAPPDATA%\WikiStow Desktop` on Windows) and deleted on quit. Both sides prove the token before exchanging data. No network port opens, and other accounts and web pages cannot reach it; programs running as your user can read the token and use the socket (same boundary as [the keyring](#the-keyring); see [protocol](../wikistow/protocol.md) A14).
- **Uninstall cleanup:** The Windows uninstaller removes the registry keys, manifests, and `clip-host.json`. Uninstalling or upgrading the Homebrew cask removes macOS manifests (`brew upgrade` recreates them on next launch). Linux packages and macOS drag-to-Trash leave manifests in your home folder (pointing to a missing helper, so the extension reports the app is not installed); turn off Browser clipping before removing the app, or delete the manifest files from the table manually.

</details>

## While you work on it

Build and start the desktop app locally:

```sh
pnpm exec vp -C apps/web build
pnpm exec vp -C apps/desktop pack
pnpm -C apps/desktop start
```

Run desktop E2E tests (runs the real app under a virtual display alongside Chromium for browser sign-in):

```sh
cd apps/desktop && scripts/clip-host.sh && xvfb-run -a -s '-screen 0 1600x1000x24' pnpm exec playwright test
```

- **Keyring E2E test:** Runs only with `KEYRING=1` inside a session with GNOME Keyring. `e2e/with-keyring.sh` sets one up for CI containers; do not run it locally because it replaces `~/.local/share/keyrings`.

**Testing `wikistow://` sign-in on Linux:** If a package is installed, it already forwards links to a development build sharing `~/.config/WikiStow`. Otherwise, save `~/.local/share/applications/wikistow-dev.desktop` (updating paths to your checkout):

```ini
[Desktop Entry]
Type=Application
Name=WikiStow (development)
Exec=/path/to/wikistow/apps/desktop/node_modules/.bin/electron /path/to/wikistow/apps/desktop %U
NoDisplay=true
MimeType=x-scheme-handler/wikistow;
```

Then register it as the handler:

```sh
xdg-mime default wikistow-dev.desktop x-scheme-handler/wikistow
```

**Testing `wikistow://` sign-in and launch check on macOS:** A development build does not receive `wikistow://` links (an installed `WikiStow.app` takes them and does not forward them). Build and open the `.app` bundle from `apps/desktop` after the build above (using `arm64` or `x64`):

```sh
node scripts/asar.ts
scripts/macos-app.sh "$(node ../../scripts/version.ts)" arm64 out/macos
open out/macos/WikiStow.app
```

Run CI's macOS launch check against that bundle:

```sh
MAC_APP="$PWD/out/macos/WikiStow.app" pnpm exec playwright test
```

<details>
<summary>Linux launcher flags and browser clipper helper development</summary>

- **`--no-unsandboxed-zygote`:** Linux packages launch via `packaging/wikistow-desktop`, which prepends `--no-unsandboxed-zygote` before your flags. Without it, terminating every process at once (such as logging out or `systemctl stop`) can make Chromium intentionally crash with a core dump. `pnpm start` does not add it, so dev builds can crash that way. Linux desktop tests add it (`e2e/desktop.ts`), and `e2e/session-end.spec.ts` checks that the app survives its helpers exiting first.
- **`clip-host` (Go):** Lives in `apps/desktop/clip-host`. From `apps/desktop`, `scripts/clip-host.sh` cross-compiles it for all shipped platforms into `out/clip-host`; `go test ./...` inside `clip-host` tests it against a fake app.
- **Dev clipper flags:** A development build listens on its socket but neither writes nor deletes browser manifests (even with Browser clipping off) unless started with `--clip-manifests`, which points manifests at the `scripts/clip-host.sh` output. Pass `--clip-extension=chrome-extension://<id>/` (or a Firefox add-on ID) to allow an extra extension for that launch (as `e2e/clip.spec.ts` does); the next launch without it removes it.

</details>

## Releasing

Because the desktop app holds decrypted pages and optionally your vault key, an update can read everything you can. Follow these rules before publishing:

1. **Tag-only releases:** Release only through a git tag ([releasing](releasing.md)). CI builds, tests, and publishes from the tagged commit; every package ships that exact build.
2. **External credentials:** Keep all publishing and signing keys outside this repository: AUR key in the `aur` environment, Homebrew tap key in `homebrew`, and apt/dnf signing key in `packages`.
3. **Rolling back:** Revert the change on `main`, let CI pass, and release a newer version so it ships as an ordinary update. Reinstalling an older package alone does not stick because the next update pulls the bad build back.

<details>
<summary>Temporarily downgrading and holding an older version until a fix ships</summary>

| Platform | Downgrade and hold steps |
| --- | --- |
| **Arch Linux** | Reinstall the older `wikistow-desktop-bin-*.pkg.tar.zst` with `pacman -U` (AUR packages are not in pacman's cache; check your helper cache such as `~/.cache/yay/wikistow-desktop-bin`, your `makepkg` folder, or rebuild from AUR git history) and add `IgnorePkg = wikistow-desktop-bin` to `/etc/pacman.conf`. Remove that line once the fix ships. |
| **Debian / Ubuntu** | Run `sudo apt install --allow-downgrades ./<file>.deb`. If using the [repository](#from-the-repository), also run `sudo apt-mark hold wikistow-desktop` (later `sudo apt-mark unhold wikistow-desktop`). Without the repository, it stays until you install a newer file. |
| **Fedora** | Run `sudo dnf downgrade ./<file>.rpm`. If using the [repository](#from-the-repository), also add `excludepkgs=wikistow-desktop` to `/etc/yum.repos.d/wikistow.repo` and remove it once the fix ships. Without the repository, it stays until you install a newer file. |
| **Windows** | Run the older release's installer (replaces the installed version). |
| **macOS** | Replace WikiStow in Applications with the older release's zip. Homebrew cannot hold a cask back, so avoid `brew upgrade` until the fix ships. |

</details>

- **Package versioning:** The AUR package matches the release version (e.g., `0.2.0`) and provides/conflicts with `wikistow-desktop` (the old source-built PKGBUILD) so it replaces it. The `.deb` and `.rpm` packages are named `wikistow-desktop` at the release version with package release `1`; prereleases like `0.3.0-rc.1` become `0.3.0~rc.1` so apt and dnf sort them before `0.3.0`. Subsequent releases must keep versions increasing.
- **Version display:** The account menu ends with **What's new**, listing release highlights up to the running version plus the version string (`0.2.0` for a release, or `0.2.0+5b9e5ec4` with the first 8 commit characters for non-release builds).
