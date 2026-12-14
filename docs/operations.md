# Operations

Production setup, configuration, backups, and disaster recovery for a WikiStow server.

- [Deployment](#deployment): [image tags](#choose-an-image), [restart policy](#run-the-server-under-a-restart-policy), [first administrator](#first-administrator), [idle connections](#idle-connections), [HTTP/2](#serve-over-http2)
- [Configuration](#configuration): [mail](#set-up-mail), [AI provider](#connect-an-ai-provider), [replacing keys](#replacing-keys), [plugin catalog](#the-plugin-catalog)
- [Backups](#backups): [what to back up](#what-to-back-up), [backup order](#database-first-then-files), [taking a backup](#taking-a-backup), [schedule and retention](#schedule-and-retention)
- [Recovery](#recovery): [restoring](#restoring), [what a restore undoes](#what-a-restore-undoes), [checking a restore](#checking-a-restore), [restore drill](#the-restore-drill)

## Deployment

### Choose an image

Server images are published to `ghcr.io/skint007/wikistow:<tag>`. Run a pinned `<version>` tag or digest and change it intentionally to upgrade. Back up first: the server migrates the database on startup.

| Tag | Tracks | Use for |
| --- | --- | --- |
| `<version>` (e.g. `0.2.0`) | Pinned release | Production (recommended) |
| `<major>.<minor>` (e.g. `0.2`) | Newest release on that minor line | Tracking a minor release line |
| `latest` | Newest stable release from `main` | Tracking stable releases |
| `beta` | Newest release from `main` (beta or stable) | Test servers trying betas ([releasing](releasing.md#beta-and-stable)) |
| `sha-<commit>` | Build of a `main` commit (not a release) | Testing a specific commit |
| `main` | Newest `sha-<commit>` build | Tracking `main` commits |

Every image's labels record its version and source commit ([releasing](releasing.md)).

### Run the server under a restart policy

Always run the server under a restart policy, such as Compose `restart: unless-stopped` or systemd `Restart=always`.

The server exits with status `1` whenever it cannot be sure no restore is running:
- Starting while a restore holds the database lock.
- Losing its database lock, which any Postgres restart or failover causes (see [Restoring](#restoring)).

The server never waits for Postgres to return. Without a restart policy, every Postgres restart leaves WikiStow down until you start it manually.

Losing one of its other sessions, as `pg_terminate_backend` or `idle_in_transaction_session_timeout` causes, fails the transaction or query using it, along with the transaction's statements still under way or waiting, and the server runs on. The next query on that connection opens a new session and runs as usual.

### First administrator

A fresh server has no accounts. Anyone who can reach it can claim the administrator account until it exists, so complete setup right after first start, before sharing the address:

1. Start the server and open its URL in a browser to see **Set up WikiStow**.
2. Create the administrator account. It signs in immediately without email verification, so this works before mail is set up.

Afterward, the setup page is removed and its route refuses requests. Registration stays closed until an administrator opens it; everyone else joins by invitation and confirms their email.

If someone else claims the setup page first, stop the server, drop and recreate the database, and start again. A fresh install has nothing to lose.

### Idle connections

| Limit | Threshold | Behavior |
| --- | --- | --- |
| Idle connection close | 60 seconds | Closes connections that send and receive nothing (e.g. a stalled large file download). |
| Reverse proxy read timeout | Well over 15 seconds | Roughly the longest an AI reply stays silent; defaults such as nginx's 60 seconds work. |
| Bulk request body | 64 MiB within 60 seconds | Applies to making a share, moving, ending a share, and adding an owner; the response returns over the same quiet connection. |
| `bulk-request-large` log | > 32 MiB or > 30 seconds | Logs route, `bodyBytes`, `transactionMs`, and space ID. Repeated entries mean a library is nearing the single-request limit. |

### Serve over HTTP/2

Browser live collaborative editing (ADR 0015) requires requests to reach the server over HTTP/2 or later:
- Each browser tab with an open draft holds 3 streams. Over HTTP/1.1, browsers allow 6 connections per server, so two windows leave no connections for saves.
- Over HTTP/1.1, the browser app falls back to single-user editing (one person at a time).
- The desktop app does not have this limitation.

Enable HTTP/2 at the TLS proxy in front of the server. In nginx, add `http2 on;` to the `server` block:

```nginx
server {
    listen 443 ssl;
    http2 on;
    # ...
}
```

## Configuration

### Set up mail

WikiStow sends email for invitations, email confirmations, password resets, email changes, and a notice to an account's address when its password, two-factor sign-in, backup codes or passkeys change.

Each email goes out as plain text and HTML in the same words, the HTML with WikiStow's mark attached, so nothing loads from a server when it's opened. Its footer names this server by its `PUBLIC_ORIGIN` and says why the person got it.

Configure SMTP in **Administration -> Settings -> Mail**: SMTP server and port, security (`STARTTLS`, `TLS`, or none), optional username and password, and From address (e.g. `WikiStow <wiki@example.com>`).
- **Send test email** sends to your address using the current form values (saved or not) and reports why if it fails.
- Saving applies immediately without a restart. The password is write-only and stored encrypted ([What to back up](#what-to-back-up)).

You can configure mail via environment variables instead. Set variables override the admin page, which marks them as set in the environment:

| Variable | Meaning |
| --- | --- |
| `SMTP_URL` | Full connection string, e.g. `smtp://user:pass@relay.example:587` (STARTTLS when offered) or `smtps://user:pass@relay.example:465` (TLS). |
| `SMTP_FROM` | The From address. |

The server starts without mail, and the first administrator can be created without it. Until mail is configured, actions that send mail (creating an account and confirming its address, password resets, email changes, and email invitations) report that mail is unavailable. Invitations can still be shared with **Copy link**, though invitees cannot create accounts until mail works.

### Connect an AI provider

The AI assistant is off until API style, base URL, and model are configured (in the admin UI or environment). Client apps send conversations to your server, which adds the API key and forwards requests to the provider; the key never leaves the server. Content users choose to send passes through your server to that provider, and the app tells them so.

Configure in **Administration -> Settings -> AI assistant** (API style, base URL, key, model, longest reply, and requests per minute per user):
- Once style and base URL are filled in, clicking the model field fetches the provider's model list via your server (keeping the key off the browser). Search the list, type any model name directly, or click **Refresh**.
- **Check connection** sends a few-token request using the current form values (saved or not) to verify the key and model. Anyone can also check the active server configuration at **Settings -> AI assistant -> Check connection**.
- Saving applies immediately without a restart. The key is write-only and stored encrypted ([What to back up](#what-to-back-up)).

Environment variables override their matching admin page fields (which then display as set in the environment):

| Variable | Meaning |
| --- | --- |
| `AI_API_STYLE` | `openai` (OpenAI-compatible Chat Completions API) or `anthropic` (Anthropic Messages API). |
| `AI_BASE_URL` | Provider base URL as its SDK expects; server appends `/chat/completions` (`openai`) or `/v1/messages` (`anthropic`). |
| `AI_API_KEY` | Provider key. Optional for local servers that take none. |
| `AI_MODEL` | Model used for every request. Must support tool calls. |
| `AI_MAX_OUTPUT_TOKENS` | Longest reply in tokens (default `4096`; clients cannot request more). |
| `AI_REQUESTS_PER_MINUTE` | Requests per minute per account (each tool step counts as a request; default `30`). |

Provider examples:

| Provider | `AI_API_STYLE` | `AI_BASE_URL` |
| --- | --- | --- |
| OpenAI | `openai` | `https://api.openai.com/v1` |
| Anthropic | `anthropic` | `https://api.anthropic.com` |
| OpenRouter | `openai` | `https://openrouter.ai/api/v1` |
| Ollama | `openai` | `http://127.0.0.1:11434/v1` |
| LM Studio | `openai` | `http://127.0.0.1:1234/v1` |

<details>
<summary>AI privacy, limits, and runtime behavior</summary>

- **No stored prompts or replies:** the server never stores prompts or replies. Failed provider requests log one `ai-provider-failed` entry containing only the failure code and HTTP status. Conversations live in the user's app and are cleared when they close it, lock their vault, or sign out.
- **Limits:** 1 MiB request body limit; 10-minute provider request timeout. For `openai` style, the server limits replies with `max_completion_tokens`, which some local servers ignore.
- **Keepalive and cancellation:** while a provider is quiet (such as a reasoning model), the server sends a blank line every 15 seconds to keep the reply open. Stopping a reply cancels the upstream provider request.

</details>

### Replacing keys

Users can replace their identity keys at **Settings -> Vault and keys -> Replace my keys**, such as after a suspected leak ([protocol section 4.6](../wikistow/protocol.md#46-identity-key-rotation)).

| Variable | Meaning |
| --- | --- |
| `IDENTITY_ROTATION` | `on` (default) or `off`. Restart the server after changing. |

When set to `off`, the server refuses new rotations and hides **Replace my keys**. Users who already replaced their keys keep them, share recipients keep following them, and Settings still shows what remains to move to the new keys and offers to copy a solo-owned space.

### The plugin catalog

The server polls the public plugin catalog ([skint007/wikistow-plugins](https://github.com/skint007/wikistow-plugins), [protocol section 19](../wikistow/protocol.md#19-the-plugin-catalog)) at startup and every hour.

| Variable | Meaning |
| --- | --- |
| `PLUGIN_CATALOG` | HTTPS URL of `catalog.json` (default `https://skint007.github.io/wikistow-plugins/catalog.json`), or `off` to follow none. |

Setting `PLUGIN_CATALOG=off` stops polling. Catalog plugins already in the library remain with their IDs reserved and can be removed by an administrator.

- **Verification and import:** each run reads `catalog.json`, checks every version's signature against its author's key (refusing the entire catalog if any fails), and downloads up to 50 missing versions per run in a new order from authors' GitHub releases. File hashes are verified against signed values before adding to the library under the author's name. Nothing runs until a user approves it.
- **Multi-server setup:** only one run syncs at a time across servers sharing a database. Servers sharing a database must also share `BLOB_DIR`, as for all library plugin files.
- **ID reservations and conflicts:** every catalog plugin ID is reserved so members cannot upload one. An ID already in the server's library before the catalog listed it remains the member's, is not followed from the catalog, and is logged as a conflict.
- **Removal:** a version is removed automatically only when the catalog pulls it, never merely because the catalog stops listing it. An administrator can remove a catalog plugin or version under **Settings -> Catalog** -> open plugin -> **Remove from this server** or **Remove version**; it stays removed on subsequent runs.
- **Logs:** each run logs `plugin-catalog` with `busy` (`1` if another run was active), or counts for `imported`, `pulled`, `failed` (retried next run), `waiting` (deferred to a later run), and `conflicts`. An unreadable catalog logs `plugin-catalog-failed`.

## Backups

### What to back up

`scripts/backup.sh` captures three components together. Keep `BETTER_AUTH_SECRET` separately:

| Component | Location | In `backup.sh` | Notes |
| --- | --- | --- | --- |
| PostgreSQL database | `DATABASE_URL` | Yes (`database.dump`) | Accounts, avatars, encrypted pages, wrapped keys, plugin library records, plugin drafts, installation ID. Excludes public links and their readable copies ([ADR 0005](adr/0005-public-links.md)); a restored server has all public links off (re-enabling gives a new address). |
| Attachments | `BLOB_DIR/objects` (`/data/blobs/objects` in image) | Yes (`blobs.tar`) | Encrypted bytes only. |
| Plugin library files | `BLOB_DIR/plugins` | Yes (`blobs.tar`) | Plain-text files served to members, one hash-named folder per uploaded version. |
| Auth secret | `BETTER_AUTH_SECRET` | **No** (keep separately) | Better Auth encrypts stored data (e.g. 2FA keys) with it, and admin UI secrets (SMTP password, AI key) use a key derived from it. A server with a different value treats admin UI secrets as unset and asks for them again. |

Treat every backup as private: page content is encrypted and public copies are omitted, but the dump contains email addresses, password hashes, and sessions. The scripts write files readable only by the invoking user; encrypt any copy sent off-machine.

### Database first, then files

`backup.sh` dumps the database first, then copies files, skipping `BLOB_DIR/staging` and `BLOB_DIR/plugin-staging` (in-progress uploads).

Order matters: the server writes attachment or plugin files just before inserting the referencing database row. Dumping the database first means concurrent writes at worst leave an extra file that the server deletes after a restore. Copying files first could miss a file for a page saved moments later, leaving a broken attachment.

Deletions remove files immediately, so a deletion during the file copy can leave a database row without its file. `backup.sh` verifies every file referenced in the dump exists in the copy (checking `wikistow-plugin.json` for plugin versions) and fails if not, which also catches a wrong `BLOB_DIR`. Re-run the backup if a concurrent deletion caused the failure.

<details>
<summary>Recovering from persistently missing files</summary>

If the same files stay missing run after run, they are gone from `BLOB_DIR` (disk damage or manual deletion). The error names them as `objects/<name>` (attachment) or `plugins/<hash>` (plugin version).

1. **Copy them back from an older backup's `blobs.tar`** into `BLOB_DIR` (owned by the server's user):
   ```sh
   tar -xf blobs.tar objects/<first two characters>/<name>
   # or
   tar -xf blobs.tar plugins/<hash>
   ```
2. **If no backup has them** (downloads already fail), unblock backups by deleting their rows in `psql`:
   ```sql
   delete from blobs where hash in ('<name>', ...);
   -- or
   delete from plugin_versions where hash in ('<hash>', ...);
   ```

</details>

### Taking a backup

The app image has no Postgres tools. Run `scripts/backup.sh` from a one-off container of the same Postgres image as your database so `pg_dump` matches the server's version. The WikiStow server stays running.

1. Create a root-only env file using `PGPASSWORD` (not in `DATABASE_URL`, keeping it out of shell history and the process list):

   ```sh
   # /etc/wikistow/backup.env
   DATABASE_URL=postgres://wikistow@db:5432/wikistow
   PGPASSWORD=<password>
   BLOB_DIR=/data/blobs
   ```

2. Run the backup container:

   ```sh
   docker run --rm --network <wikistow network> --env-file /etc/wikistow/backup.env \
     -v <wikistow data volume>:/data:ro \
     -v /srv/backups/wikistow:/backups \
     -v /path/to/wikistow/scripts:/scripts:ro \
     postgres:17-alpine sh /scripts/backup.sh /backups
   ```

3. Copy the output directory `/backups/wikistow-<UTC time>/` (printed by the script) off-machine. It holds `database.dump`, `blobs.tar`, and `SHA256SUMS`.

`backup.sh` builds in `.wikistow-<time>.partial` and renames it once complete. Failed runs remove their partial directory; killed runs may leave `.partial` directories behind (delete them manually).

Outside Docker, run `scripts/backup.sh` with the same environment variables. It needs `pg_dump` and `pg_restore` at the database's major version, `tar`, and `sha256sum`.

### Schedule and retention

Back up daily, keep the last 14 days locally and off-machine, and ensure failures alert you.

Prune only after a backup succeeds so failing runs never remove the last good backups. In the container above, run this instead of bare `backup.sh`:

```sh
sh -c 'sh /scripts/backup.sh /backups &&
  find /backups -mindepth 1 -maxdepth 1 -name "wikistow-*" -mtime +13 -exec rm -rf {} +'
```

Prune off-machine copies the same way. Deleting an account does not remove it from existing backups; its data stays in earlier backups until they are pruned (14 days under this policy).

## Recovery

### Restoring

Always restore the original database rather than copying content into a fresh installation: a new installation gets a new installation ID, every signature and ciphertext is bound to the old ID, and apps refuse a server whose ID changed.

Restoring over an existing database works when it was last migrated by the same WikiStow version as the backup. If a newer version has migrated it since, drop and recreate the database first, then restore into the empty database.

1. **Stop the WikiStow server** and leave Postgres running.
   - On a new host, start only Postgres (do not start WikiStow first) so the database stays empty. Initialize the data volume without starting the server:
     ```sh
     docker run --rm -v <wikistow data volume>:/data <wikistow image> true
     ```
   - Outside Docker, create `BLOB_DIR` yourself, owned by the server's user.
2. **Run `restore.sh`** with `--server-stopped` and the backup directory (refuses without the flag, while the server runs, or while anything else is connected to the database):
   ```sh
   docker run --rm --network <wikistow network> --env-file /etc/wikistow/backup.env \
     -v <wikistow data volume>:/data \
     -v /srv/backups/wikistow:/backups:ro \
     -v /path/to/wikistow/scripts:/scripts:ro \
     postgres:17-alpine sh /scripts/restore.sh --server-stopped /backups/wikistow-<time>
   ```
   Outside Docker, `restore.sh` needs `psql` and `pg_restore` at the database's major version.
3. **Start the server** with the same `BETTER_AUTH_SECRET` as before. It applies any migrations newer than the backup before serving.

<details>
<summary>How restore.sh works and failure recovery</summary>

- **Pre-checks:** refuses if `BLOB_DIR` does not exist or if files do not match `SHA256SUMS` (such as a cut-short copy).
- **Safe order:** unpacks files beside the live ones first (a bad archive aborts before any changes), restores the database in one transaction (failure leaves the database untouched), then swaps in `objects/` and `plugins/`. A backup from before the plugin library restores an empty `plugins/`. Run as root, it gives files to whoever owns `BLOB_DIR`.
- **Interruptions and retries:** safe to re-run after fixing any failure (keep the server stopped). On Ctrl-C or `SIGTERM`, it stops `pg_restore` (rolling back the transaction) and removes unpacked files. If interrupted after the database restore finishes but before files are swapped in, it ends with `"The database is restored, but the files aren't."` Keep the server stopped and run it again.

</details>

<details>
<summary>Database advisory lock and concurrency details</summary>

A Postgres advisory lock keeps the server, migrations, and restores apart:

- **Server lock (`wikistow-lock`):** while running, the server holds a shared advisory lock (key `8604526663720791927`, `"wikistow"` in ASCII) on its own non-pooled connection, which is never recycled for maximum lifetime regardless of environment or `DATABASE_URL` timeouts. It appears in `pg_stat_activity` as `wikistow-lock`. Pending migrations run in that same session before serving, and `migrate.mjs` holds it too. Because it is shared, multiple servers can run together.
- **Migration lock:** migrations also take a second advisory lock (key `8604526663619405682`, `"wikimigr"`) so a server and `migrate.mjs` started together take turns applying each migration once; `restore.sh` leaves it alone.
- **Idle timeout protection:** both the server and `restore.sh` disable `idle_session_timeout` on their lock sessions so a database or role timeout cannot close them.
- **Exclusive restore lock:** `restore.sh` takes the `wikistow` lock exclusively after verifying `SHA256SUMS` and unpacking, and holds it until exit:
  - **Server, migrations, or another restore active:** refuses with `"The WikiStow server, its migrations or another restore is using the database. Stop the server, then restore."` Two restores cannot run at once.
  - **Server or `migrate.mjs` started mid-restore:** exits with status `1` before touching the database, logging `database-locked` (`"A restore is using the database. Start WikiStow again once it finishes."`). Under a restart policy, the container retries until the restore ends; otherwise start it manually. If a server starts while `restore.sh` is still verifying and unpacking, the server takes the lock first and `restore.sh` refuses.
  - **Other open connections:** refuses with `"N other connection(s) to the database are open"` to catch non-locking clients such as `psql` or older WikiStow versions. Look them up in `pg_stat_activity`.
  - **Lost lock during restore (e.g. Postgres restart):** `restore.sh` checks that it still holds the lock before swapping files. If not, it stops with `"The database is restored, but the files aren't: the restore lost its lock on the database"`. Stop any server, then run the restore again.
  - **Server loses its lock (e.g. Postgres restart):** logs `database-lock-lost` and exits with status `1`, since a restore may have started meanwhile. Its restart policy brings it back.

</details>

### What a restore undoes

A restore puts everything back as it was when the backup was taken, including intentional changes made since:
- Revoked sessions and agent credentials work again.
- Changed passwords revert to the old ones.
- People removed from a share regain what they could read then.
- Deleted accounts return, and agents enrolled since are gone.
- Every public link is off, whenever it was turned on.

Redo intentional changes afterward.

**Client rollback notices:** clients track the newest records they have seen to catch a server serving older data. `restore.sh` records the restore and backup time (from the directory name `wikistow-<UTC time>`; keep that name when copying backups, or the notice can give only the restore day), and the server reports it as `restore` in `/api/installation`. Clients seeing an unseen restore take the server's current state as their new starting point instead of refusing:

- **CLI:** prints `"This server was restored from a backup taken on 2026-10-15 09:30 UTC. Changes made after that are gone."` on stderr once and continues. Agents enrolled before the backup do not need to re-enroll; for one enrolled since, move its config directory (`~/.config/wikistow` or `%APPDATA%\wikistow` on Windows) aside and enroll it again.
- **Browser and desktop apps:** show the same notice in local time to each device that used the server before the restore, until dismissed. Devices meeting the server for the first time show nothing.
- **Open browser tabs:** a tab left open through the restore may report a rollback error; reload it to clear the error.

### Checking a restore

- [ ] `https://<your host>/api/installation` shows the same `installationId` as before (write yours down now to compare) and `restore` shows when you restored and when the backup was taken.
- [ ] Sign in with your password.
- [ ] Unlock your vault with your passphrase.
- [ ] Open a page with an attachment, and open the attachment.
- [ ] Confirm someone you share with can open a shared page.

### The restore drill

Run a restore drill every few months and after any change to how you deploy:

1. Restore the latest backup into a scratch database and an empty blob directory on a test instance (never the live server).
2. Because the test instance holds real accounts and sessions, keep it off the internet and point `SMTP_URL` somewhere that sends nothing (it overrides the mail settings restored from the backup).
3. Start the server with the same `BETTER_AUTH_SECRET`, complete [Checking a restore](#checking-a-restore), and delete the test instance when done.

<details>
<summary>Automated CI restore and lock tests</summary>

CI runs two automated drills on every change. Locally, both need `pg_dump`, `pg_restore`, and `psql` 17 on your `PATH` (from `postgresql-client-17` on Debian and Ubuntu):

- `apps/server/test/m4-restore.integration.test.ts`: backs up a running installation, writes more data, restores onto another installation, and checks unchanged `installationId`, `restore` and backup time reporting, sign-in and decryption of pages and attachments with user keys, and plugin library file serving. Finally restores over the original installation and checks that post-backup writes did not return.
- `apps/server/test/restore-lock.integration.test.ts`: starts the real server to test the advisory lock: script refuses an idle server, server or migrations started mid-restore refuse to start, an interrupted restore cleans up and releases the lock, and a failed `pg_restore` leaves the database untouched.

</details>
