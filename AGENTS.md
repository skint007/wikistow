# WikiStow agent instructions

## Tracking work

The [project board](docs/project-board.md) holds where work stands, including what waits on Scott. Change it with `node scripts/board.ts`; the doc has the commands.

- Memory never records whether an issue or PR is open, merged or waiting. Run `board list` to see. Memory keeps gotchas and reasons.
- File issues with `board add` and their `area:` labels. Run `board start` when you start one, and put `Closes #N` in its PR.
- Work is planned by release: each issue's milestone is the version it ships in, the **Phone apps** release, or Later ([releases](docs/project-board.md#releases)). `add` files into the next minor version by default, and Scott moves issues from there. File phone app issues with `--release "Phone apps"`, a beta's feedback with `--release <version>`, and use `--later` only when Scott says so.
- A question for Scott that outlives your turn gets a card: `board ask`, or `board wait` on an open issue, with a one-sentence Next step. Record his answer on the issue, then clear it.
- Only Scott drops work. Ask first, then `board drop --why`, quoting him. Plain duplicates you may drop yourself.
- Build from the issue. The PR updates `wikistow/protocol.md` and the other docs with the code, and its code review is the design review. Write no new ADR and run no protocol review rounds (Scott, 2026-11-25: they took dozens of rounds before any code). `docs/adr/` records past decisions.
- After pushing a beta tag, `board ask "Is <version> good?" --release <version> --waiting try`, with the version minus its `-beta.N` as the release. The promotion PR closes it.
- Run `board check` after each batch and before cutting a release.

## Testing

Read [testing](docs/testing.md) before you add, change or fix a test.

- Write each test at the lowest level that can catch the bug. A bug an e2e test finds gets a lower-level test first, red before the fix.
- A new test goes red without the change it covers. A skip, deletion or loosened assertion says why in the PR.
- A flake fix names its root cause and waits for a signal the user would see. A new sleep or longer timeout carries a comment saying why no signal exists.

## Translations

The app's text lives in catalogs, translated into every language the app has ([translating](docs/translating.md)).

- Write new app or desktop-menu text as a catalog key, never inline. Run `node scripts/locales.ts check` after.
- A PR that adds or changes English text in a catalog updates every language's text for it in the same PR. A screen not moved to the catalogs yet ([#917](https://github.com/skint007/wikistow/issues/917)) keeps its inline English until its area's issue moves it.

## Releasing

Follow `docs/releasing.md`. These rules cover where a release can stall.

- A new version goes out as a beta first (`<version>-beta.1`), unless the user asks for a stable release. Promote it only when the user says the beta is good ([beta and stable](docs/releasing.md#beta-and-stable)).

- After the version PR merges, do not end the turn until the release tag is pushed.
- Wait for CI on the merge commit in the foreground. Repeat `gh run watch <run-id> --exit-status` until the run finishes. A foreground call stops after 10 minutes, so call it again.
- Never start a background watcher (`run_in_background`, or a trailing `&`) for this wait and then end the turn. The background command is killed when the turn ends, and nothing wakes you.
- Do not write "I will tag once CI passes" and stop. If you cannot wait, say that you are stopping before the tag, and ask the user to continue.
- Before you tag, check that CI on the merge commit passed, that `main` has not moved, and that the UTC day still matches the changelog entry.
- After a stable tag is pushed, run `board ship <version>` to close its release. Ask Scott where each open issue left in it goes.
