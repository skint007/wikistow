# Restore verification on a test instance

Playwright scripts in `apps/web/drill` seed a fresh WikiStow installation and verify a restored backup. They do not deploy servers and do not run in CI or the regular test suite.

- Keep test instances private and point mail at Mailpit (delivers nothing).
- Keep real hostnames, proxy configs, and secret files in your private deployment config.
- Follow [docs/operations.md](../../docs/operations.md) for taking and restoring backups.

- [Seed a fresh installation](#seed-a-fresh-installation)
- [Check a restore](#check-a-restore)
- [Configuration](#configuration)
- [Resuming and handling state](#resuming-and-handling-state)

## Seed a fresh installation

Point `WIKISTOW_URL` at an empty test instance and `MAILPIT_URL` at its Mailpit inbox:

```sh
export WIKISTOW_URL=https://wiki-test.example.com
export MAILPIT_URL=https://mail-test.example.com
pnpm -C apps/web drill:seed
```

If Mailpit requires HTTP auth, pass `MAILPIT_AUTH=user:password` via your secret tooling, or store it in `~/.config/wikistow-drill/mailpit-auth` (file mode `600`, directory mode `700`).

**What the seed does:**

- Stops immediately if accounts already exist or if a state file is already present.
- Claims the administrator on **Set up WikiStow** and creates two test accounts with random passwords, passphrases, and recovery keys.
- Creates shared and private published pages with an attachment and enables two-factor auth on the second account.
- Writes all credentials and verification data to the private state file.

## Check a restore

1. Restore your backup into a separate database and attachment directory.
2. Start the restored server with:
   - The original `BETTER_AUTH_SECRET`
   - A no-op `SMTP_URL` (overrides restored mail settings so no mail is sent)
   - A private test URL
3. Run the verification check:

```sh
WIKISTOW_URL=https://wiki-restored.example.com pnpm -C apps/web drill:check
```

**What the check verifies:**

- Matches the installation ID against the seeded state.
- Signs in and unlocks accounts with recorded credentials (a working two-factor login also proves `BETTER_AUTH_SECRET` decrypts its stored key).
- Confirms shared/private page access and compares attachment bytes.

Tear down the restored test deployment once verification completes.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `WIKISTOW_URL` | `http://localhost:3000` | Target server to seed or check |
| `MAILPIT_URL` | `http://127.0.0.1:8025` | Mailpit inbox URL (seed only) |
| `MAILPIT_AUTH` | `~/.config/wikistow-drill/mailpit-auth` | Optional `user:password` login for Mailpit |
| `DRILL_STATE` | `~/.config/wikistow-drill/state.json` | Private state file written with mode `600` |
| `DRILL_FORCE` | unset | Set to `1` to overwrite an existing state file |
| `DRILL_RESUME` | unset | Set to `1` to resume steps not yet recorded in the state file |

## Resuming and handling state

- **Partial seeds:** before using `DRILL_RESUME=1`, verify whether the failed step already mutated the server. Check the state file's `done` list and the `State` type in `apps/web/drill/drill.ts`.
- **Treat the state file like a backup:** it holds account secrets.
- **Failure artifacts:** drill runs keep no screenshots, videos, or traces. Failure messages redact recorded secrets, but Playwright page snapshots do not; snapshots are saved in a private `drill-output` directory beside the state file (outside this repository by default).
