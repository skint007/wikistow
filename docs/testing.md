# Testing WikiStow

How WikiStow decides where a test goes, and what happens when a test is flaky. Scott chose these rules on 2026-12-03 (#842), from what companies that publish about it do and from the studies cited below.

- **Where tests go:** [Test levels](#test-levels) · [Lowest level first](#lowest-level-first) · [Isolation](#isolation) · [Agent-written tests](#agent-written-tests)
- **Flakes:** [Flaky tests](#flaky-tests) · [Quarantine](#quarantine) · [Fixing a flaky test](#fixing-a-flaky-test) · [Burn-in](#burn-in) · [Mac jobs](#mac-jobs) · [A Mac of your own](#a-mac-of-your-own)
- **Each release:** [Prune and measure](#prune-and-measure)

## Test levels

| Level | Where | Run it |
| --- | --- | --- |
| Unit | `apps/*/test`, `packages/*/test`, `scripts/test` | `vp test --project unit` |
| Client | `packages/client/test` | `vp test --project client` |
| Integration (real Postgres) | `*.integration.test.ts` | `vp test --project integration` |
| Browser components | `packages/ui/test/*.browser.test.tsx`, the protocol vectors | `vp test --project ui-browser --project client-browser` |
| End to end | `apps/web/e2e`, `apps/desktop/e2e`, `apps/clipper/e2e` | `playwright test` in the app (build first) |

The README's [Check, test, and build](../README.md#check-test-and-build) says what each level needs: the database, Chromium, a build first. `E2E_PORT` moves the e2e servers off their ports (`apps/web/playwright.config.ts`). `E2E_SHOTS=<directory>` saves there the pictures web specs take for a pull request, in a folder for each spec (`shot` in `apps/web/e2e/fixtures.ts`).

## Lowest level first

- **A new e2e test names the user journey only it can cover**: browser storage, the Content Security Policy, more than one device or person, or the real server. Say which in a comment above it. Everything else goes to a ui-browser, client or integration test.
- **A bug found by an e2e test gets a lower-level test first**, one that fails before the fix. Then ask whether the e2e assertion still adds anything.

End-to-end tests are the slowest and the flakiest level. At Google, 14% of large tests were flaky in a week against 0.5% of small ones, and flakiness tracked a test's size more than its tool ([Google, 2017](https://testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html)). "If a higher-level test spots an error and there's no lower-level test failing, you need to write a lower-level test" ([Vocke, 2018](https://martinfowler.com/articles/practical-test-pyramid.html)).

## Isolation

- **Tests make their own people**, each with an email and a name no other run uses: `memberWithVault` in `apps/web/e2e/vault.ts` makes one, signed in and unlocked, from Node with the client library, and tags the name you give it (`uniqueName` in `apps/web/e2e/fixtures.ts`). Find the person by the `name` it returns, never by the name you passed. One server serves a whole CI shard, two spec files at a time (the live project one), every `--repeat-each` repeat and every retry, and shards shift when files change; a retry that signs up a name its first try took fails at sign-up. The installation's first administrator, the `admin` fixture, is made once per run in global setup (`apps/web/e2e/global-setup.ts`).
- **Only the sign-up journey goes through the setup screens**: the first test in `pages.spec.ts` (invitation, sign-up, vault setup, recovery key, then a new tab's unlock) and `leak.spec.ts`, whose browser-storage check covers what setup keeps. Both use `memberThroughSetup`.
- **No test asserts an exact server-wide list or count**, such as every account, every shared plugin or the requests in the server's log. Other specs in the shard add to it, at the same time as the test runs. Assert that yours is there, or mark what you count, as the plugin sandbox's probe marks its requests (`probedRequests` in `apps/web/e2e/sandbox.ts`).

A test must pass run twice on one server: [burn-in](#burn-in) does exactly that.

## Agent-written tests

- **No unexplained skips, deletions or loosened assertions.** A diff that skips, deletes or weakens a test says why, in the PR. "Any indication that the genie was cheating, for example by disabling or deleting tests" is the warning sign ([Beck, 2025](https://newsletter.kentbeck.com/p/augmented-coding-beyond-the-vibes)).
- **No tests for cases that can't happen.**
- **A new test must fail without the change it covers.** Run it against the code before your change, or break the code on purpose, and see it fail.

Meta keeps a generated test only if it passes five runs out of five and covers something no existing test does ([Alshahwan et al., 2024](https://arxiv.org/abs/2402.09171)).

## Flaky tests

A flaky test fails and then passes on the same code.

- **CI retries once, and flaky is not green.** The Playwright configs set `retries: process.env.CI ? 1 : 0` and trace the retry (`trace: 'on-first-retry'`); a local run doesn't retry. A test that passes only on retry doesn't fail the run. CI's `flaky` job lists it in the run's summary. On `main`, the `flaky-issues` job files an issue for it, or comments on its open one (`scripts/flaky.ts`). The issue has the `flaky` and `area: tests` labels and the next release's milestone. A pull request's run only lists it.

The retry's trace is in the job's `*-results` artifact: `npx playwright show-trace <trace.zip>`.

Retries hide flakes unless something reports them. Shopify's Android team retries a failing test up to three times, and "we detect all the tests that pass after a retry and notify the developers" ([Shopify, 2019](https://shopify.engineering/unreasonable-effectiveness-test-retries-android-monorepo-case-study)). Flaky tests can point at real bugs: in one study, 24% of flaky-test fixes changed the code under test, and almost all of those fixed a bug ([Luo et al., 2014](https://mir.cs.illinois.edu/~marinov/publications/LuoETAL14FlakyTestsAnalysis.pdf)).

## Quarantine

- **A test flaky twice within 14 days is quarantined**: `test.fixme` with a link to its issue. When a second flake lands within 14 days, the comment CI adds to the issue says so.

  ```ts
  // Quarantined: flaky, #123.
  test.fixme('the page list scrolls', async ({ page }) => {
  ```

- **A test still quarantined when its release ships is deleted or moved to a lower level.** A quarantined test checks nothing. Uber's flaky-test tickets close when the test is fixed or deleted, and Shopify expects owners to "fix or remove" a test it disabled ([Uber, 2024](https://www.uber.com/blog/flaky-tests-overhaul/); [Shopify, 2020](https://shopify.engineering/spark-joy-by-running-fewer-tests)).

The fix takes the `test.fixme` out again, and its PR closes the issue.

## Fixing a flaky test

- **No sleeps or longer timeouts as a fix.** A flake fix names its root cause in the PR. A new `waitForTimeout`, or a timeout override, needs a comment saying why no signal exists to wait for.
- **No wall-clock limits on work.** A test doesn't check that work takes less than some time, by `performance.now()` or `Date.now()`: a runner shared with other pipelines is sometimes slower than any limit (#1187). To show work keeps to a budget or isn't quadratic, count it: what the visual editor compared (`compared` in `packages/ui/src/page/editor/visual/blocks.ts`), or calls into ProseMirror (`proseWork` in `packages/ui/test/prose-work.ts`), at two sizes. Where nothing can be counted, compare how long two sizes take, each at its fastest, taking turns (`growth` in `packages/client/test/support/timing.ts`), with a limit well clear of both linear and quadratic. To show something happens when it should, move a fake clock (`vi.useFakeTimers`, Playwright's `page.clock`). Where the time is itself what's specified, as a wait no shorter than a floor or a rule's 30 s, a test may check it, well clear of the time either side.

Waiting on the wrong thing is the commonest cause: 45% of flaky tests in open-source projects, 78% of fixes at Microsoft, and 52% of flaky web UI tests ([Luo et al., 2014](https://mir.cs.illinois.edu/~marinov/publications/LuoETAL14FlakyTestsAnalysis.pdf); [Lam et al., 2020](https://mir.cs.illinois.edu/winglam/publications/2020/LamETAL20FaTB.pdf); [Romano et al., 2021](https://arxiv.org/abs/2103.02669)). At Microsoft, some fixes that only raised a time value didn't change how often the test failed (Lam et al.). Wait for what the user would see instead: a web-first assertion (`await expect(locator).toBeVisible()`), `expect.poll`, a route the test holds, or the clock API for time. "Tests that wait for time are inherently flaky" ([Playwright](https://playwright.dev/docs/api/class-page#page-wait-for-timeout)).

An open modal dialog makes the page behind it inert. A click there waits for the dialog to close, but `fill` and typing are dropped without an error, so wait for the dialog to close before typing behind it (#984).

## Burn-in

- **New and changed specs run five times before they merge.** On a pull request, CI's `burn-in` job runs each `apps/web/e2e/*.spec.ts` file the PR adds or changes with `--repeat-each=5 --retries=0 --workers=1`, on one server and one worker (a spec's repeats share folders, such as its plugin's build), in its own project (`live` or `chromium`, as the config assigns it). Any failure fails the PR. With no changed spec the job is skipped.
- **Burn-in scales with the specs a PR changes.** The changed specs are split into parts of at most five, each part a runner of its own with its own database and server, as the `e2e` shards are, and each holding one project's specs (`scripts/burn-in.ts`). A PR that changes every spec runs about ten parts side by side, each well within the job's 60-minute limit.

Run it yourself before you push (build first):

```sh
cd apps/web
E2E_PORT=<port> ./node_modules/.bin/playwright test --repeat-each=5 --retries=0 --workers=1 e2e/<name>.spec.ts
```

Most flaky tests are flaky from the day they're written: 78% in one study ([Luo et al., 2014](https://mir.cs.illinois.edu/~marinov/publications/LuoETAL14FlakyTestsAnalysis.pdf)). Running a new test many times catches them before they join the suite; Shopify's mobile team gates new e2e tests the same way ([Shopify, 2026](https://shopify.engineering/mobile-e2e-testing)).

## Mac jobs

`clip-host-mac` and `macos-app` run on pushes to `main` and on releases, not on pull requests. GitHub is often short of Mac runners: it gives up on a job after about 15 minutes, before any of it ran, and that used to fail pull requests with nothing wrong in them.

- **On `main`** they aren't part of `CI passed`, and the server image doesn't wait for them. A Mac job that ran and failed is a real break: fix it or revert it before the next release.
- **A release needs them.** If one fails, neither the image nor the downloads are published.
- **`Mac retry`** (`.github/workflows/mac-retry.yml`, `scripts/mac-retry.ts`) tries both again by itself when no Mac was the only thing wrong: `main`'s while the commit is its newest, and a release's while its tag is still on the same commit. A job that ran and failed on GitHub's Mac is left. One that failed on ours gets a try on GitHub's, as our Mac may have gone to sleep or run out of disk in the middle of it.
- **Its tries take turns.** The first try is GitHub's, the second asks for [our own Mac](#a-mac-of-your-own), the third is GitHub's again, and so on up to try 11, the sixth on GitHub's. `macos-app (x64)` always asks for GitHub's.
- **No try waits long for our Mac.** `Mac retry` watches the tries that ask for it. If ours takes no job within 5 minutes, with none of the run's jobs running, it cancels the try and starts the next, on GitHub's. GitHub itself would let the job wait for a day.
- **Your own Re-run failed jobs asks for GitHub's Macs only**, as nothing would watch it. If GitHub has none, `Mac retry` takes over from there.
- **Changing something only a Mac tests?** Run them on your branch before merging: Actions → CI → **Run workflow**.

## A Mac of your own

It runs the Apple silicon [Mac jobs](#mac-jobs), `clip-host-mac` and `macos-app (arm64)`, of `main` and of releases, when GitHub had no Mac for them. So the Mac app a release ships may be built on it, from the pages CI built and tested, in a VM nothing ran in before (Scott, 2026-12-31).

[`scripts/mac-runner/mac-runner.sh`](../scripts/mac-runner/mac-runner.sh) runs on that Mac. While the Mac is on mains power with 10 GB free, it looks for a waiting job every 30 seconds and runs one at a time, each in a macOS VM ([Tart](https://tart.run)) made for it and deleted after.

**What keeps the Mac safe.** The repository is public, and a pull request can change the workflows it runs, so nothing here relies on them:

- The script itself decides what runs, by asking GitHub: only `ci.yml` on a push to `main`, or `release.yml` on a `v*` tag, in this repository, and only if the run's commit is on `main`, so its workflow is `main`'s own. A release tagged on a `release/` branch gets GitHub's Macs alone. A runner is made once that run was checked, for one job.
- It takes no pull request's job: they have no Mac jobs.
- GitHub gives a runner to any job that asks for its label, which anyone can read. So before a job's first step the VM checks which run the job is of, and halts if it isn't the one the script checked: none of that job runs. The check is the runner's own [pre-job script](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/run-scripts), which a workflow can't change or reach.
- The VM reaches public addresses only. [Softnet](https://github.com/openai/softnet) refuses the Mac itself, every private address, so the network it is on, and Tailscale, and the VM doesn't start without it. No folder, clipboard or key of the Mac's is shared with it.
- The Mac's GitHub sign-in stays outside the VM, which is given a sign-in that works for one job. The jobs have no secrets, and their token only reads the repository.
- The repository asks for approval before any outside contributor's workflows run (Settings → Actions → General).

**Set one up**, on a Mac with Apple silicon and about 45 GB free, on a network with private addresses, as a home's is, with `gh` signed in as an owner:

```sh
brew trust --formula openai/tools/softnet && brew trust --formula openai/tools/tart
brew install openai/tools/tart
# Softnet needs root to make the VM's network, then gives it up.
sudo mkdir -p /usr/local/libexec/mac-runner
sudo install -o root -g wheel -m 4755 "$(readlink -f "$(which softnet)")" /usr/local/libexec/mac-runner/softnet
scripts/mac-runner/mac-runner.sh prepare   # downloads macOS, about 25 GB
scripts/mac-runner/mac-runner.sh install   # runs at login from now on
```

**Check it** without waiting for GitHub to run short: Actions → Mac retry → **Run workflow**. That runs `macos-app (arm64)` of `main`'s newest passed run once more, on our Mac, and says how it went. `mac-runner.sh waiting`, on the Mac, names the run it would take a job of now, and starts nothing.

Its log is in `~/Library/Logs/mac-runner`. Run `prepare` again now and then for a newer runner, and both again after the script changes. For a newer macOS, run `uninstall` first, which removes the runner, its VMs and the downloaded image.

## Prune and measure

- **Prune at each stable release.** Look for e2e tests now covered at a lower level, and for helpers copied into specs instead of shared from `fixtures.ts`. Delete or move them. "Beware of the sunk cost fallacy and hit the delete key" ([Vocke, 2018](https://martinfowler.com/articles/practical-test-pyramid.html)).
- **Measure.** The release's version PR notes each e2e shard's wall-clock time and the number of flakes CI recorded since the last release. Making flakiness visible alone cut Spotify's rate from 6% to 4% in two months ([Spotify, 2019](https://engineering.atspotify.com/2019/11/test-flakiness-methods-for-identifying-and-dealing-with-flaky-tests/)).

[Releasing](releasing.md#cut-a-release) has both as steps of the version PR.
