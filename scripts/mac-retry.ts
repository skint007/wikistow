// Tries the Mac jobs of main and of releases again when no Mac ran them
// (docs/testing.md#mac-jobs), for `.github/workflows/mac-retry.yml`.
//
//   node scripts/mac-retry.ts <run> <attempt>   after that try of the run ended
//   node scripts/mac-retry.ts --ours            runs main's newest Mac app job again, on our Mac
//
// GitHub is often short of Apple silicon, and gives up on a job after about 15
// minutes with nothing run. The tries started here take turns: the even ones
// ask for our own Mac (docs/testing.md#a-mac-of-your-own), the odd ones for
// GitHub's, as ci.yml's `runs-on` has it. A job asking for a Mac that is off
// would wait for a day, so this stays to see each of ours taken, and goes back
// to GitHub's if it isn't. A person's own re-run asks for GitHub's alone, as
// nothing would watch it.
//
// It needs `gh`, signed in with actions write.
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/** The try nothing follows: as many on GitHub's Macs as there were before ours joined in, six. */
export const LAST_TRY = 11;
/** How long our Mac has to take a job, with none running. It looks every 30 seconds, and its VM starts in one minute. */
export const TAKE_MS = 5 * 60_000;
const LOOK_MS = 20_000;
/** How often a failing API is asked again, and for how long. */
const AGAIN_MS = 10_000;
const PATIENCE_MS = 40_000;
/** For how long when nothing else would look after the run: as its jobs, this one may take a while. */
const ALONE_MS = 30 * 60_000;
/** How long a run may take to end once it is cancelled. */
const END_MS = 5 * 60_000;

/** The jobs that run on a Mac. In a release's run they are the called workflow's: `ci / …`. */
export const MAC_JOBS = ['clip-host-mac', 'macos-app (arm64)', 'macos-app (x64)'];
/** What the jobs that ask for our Mac ask for, by their run. `mac-runner.sh` makes the runner. */
export const ourLabel = (run: number) => `wikistow-mac-${run}`;
/** Whether a try started here asks for our Mac, as ci.yml's `runs-on` has it. */
export const asksOurs = (attempt: number) => attempt % 2 === 0 && attempt < LAST_TRY;

type Run = {
  id: number;
  path: string;
  head_branch: string;
  head_sha: string;
  run_attempt: number;
  status: string;
  conclusion: string | null;
};
type Job = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  labels: string[];
  steps?: unknown[];
};

/** GitHub's answer that it won't, as opposed to one that failed or never came. */
export class Refused extends Error {
  /** GitHub's status: 403 may be a limit on requests, too. */
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** GitHub's API for this repository, and the clock. */
export type Hub = {
  /** Throws if GitHub gives no answer, or an error. */
  get: (path: string) => unknown;
  /** Throws too, `Refused` if GitHub won't do it. */
  post: (path: string) => void;
  wait: (ms: number) => Promise<unknown>;
  now: () => number;
  say: (text: string) => void;
};

/** What `ask` answers, asked again for a while: GitHub's API fails now and then. */
async function patiently<T>(hub: Hub, ask: () => T, patience = PATIENCE_MS): Promise<T> {
  const until = hub.now() + patience;
  for (;;) {
    try {
      return ask();
    } catch (error) {
      if (hub.now() >= until) throw error;
      await hub.wait(AGAIN_MS);
    }
  }
}

const readRun = (hub: Hub, run: number) => hub.get(`actions/runs/${run}`) as Run;

function readJobs(hub: Hub, run: number, attempt: number): Job[] {
  const jobs: Job[] = [];
  for (let page = 1; ; page++) {
    const { jobs: more } = hub.get(
      `actions/runs/${run}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    ) as { jobs: Job[] };
    jobs.push(...more);
    if (more.length < 100) return jobs;
  }
}

const unfinished = (jobs: Job[]) =>
  jobs.filter((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped');

/** Why the end of the try `attempt` is no want of a Mac, or null if that is all it was. */
async function otherwise(hub: Hub, run: Run, attempt: number, jobs: Job[]): Promise<string | null> {
  const failed = unfinished(jobs);
  if (failed.length === 0) return 'No job failed.';
  for (const job of failed) {
    if (!MAC_JOBS.includes(job.name.replace(/^ci \/ /, ''))) return `${job.name} failed.`;
    if (job.labels.includes(ourLabel(run.id))) {
      // Our Mac may have gone to sleep or run out of disk in the middle of
      // it, which looks like any other failure: GitHub's Macs tell.
      if (job.conclusion === 'failure') continue;
      // Left from the try before, which `watch` cancelled. Cancelled in this
      // one, it was by `watch`, which goes on by itself, or by a person.
      if (job.conclusion === 'cancelled' && !asksOurs(attempt)) continue;
    }
    const notes = await patiently(
      hub,
      () => hub.get(`check-runs/${job.id}/annotations`) as { message: string }[],
    );
    const said = notes.map((note) => note.message).join(' ');
    const none =
      job.conclusion === 'cancelled' &&
      !job.steps?.length &&
      said.includes('not acquired by Runner');
    if (!none) return `${job.name} ran, or was cancelled.`;
  }
  return null;
}

/**
 * Why the run may have no other try, or null: its release's tag is gone, or
 * is another commit now (docs/releasing.md, "Failure recovery"). The run would
 * publish the old one.
 */
async function retagged(hub: Hub, run: Run, patience?: number): Promise<string | null> {
  if (run.path !== '.github/workflows/release.yml') return null;
  const sha = await patiently(
    hub,
    () => {
      try {
        return (hub.get(`commits/refs/tags/${run.head_branch}`) as { sha: string }).sha;
      } catch (error) {
        if (error instanceof Refused && [404, 422].includes(error.status)) return null;
        throw error;
      }
    },
    patience,
  );
  return sha === run.head_sha ? null : `${run.head_branch} isn’t this commit any more.`;
}

/** Why the run needs no other try, or null: Macs are scarce, and a newer commit's own run covers this one. */
async function outdated(hub: Hub, run: Run): Promise<string | null> {
  if (run.path === '.github/workflows/release.yml') return null;
  const main = await patiently(
    hub,
    () => hub.get('git/ref/heads/main') as { object: { sha: string } },
  );
  return main.object.sha === run.head_sha ? null : 'main has moved on from this commit.';
}

/**
 * Starts the run's next try with `paths`, the first of them GitHub doesn't
 * refuse. It looks at the run before each request: an answer may have been
 * lost on its way, or a person quicker.
 */
async function start(hub: Hub, run: Run, paths: string[], patience?: number) {
  await patiently(
    hub,
    () => {
      for (const [at, path] of paths.entries()) {
        if (readRun(hub, run.id).run_attempt > run.run_attempt) return;
        try {
          return hub.post(path);
        } catch (error) {
          if (!(error instanceof Refused) || at === paths.length - 1) throw error;
        }
      }
    },
    patience,
  );
}

/** Tries the run's failed jobs again, and sees our Mac take them if it is asked. */
async function again(hub: Hub, run: Run, jobs: Job[], patience?: number) {
  const no = await retagged(hub, run, patience);
  if (no) return hub.say(no);
  await start(
    hub,
    run,
    [
      `actions/runs/${run.id}/rerun-failed-jobs`,
      // If GitHub counts none of them as failed, one of them by itself: the end
      // of that try brings this back for the next.
      ...unfinished(jobs)
        .slice(0, 1)
        .map((job) => `actions/jobs/${job.id}/rerun`),
    ],
    patience,
  );
  const attempt = run.run_attempt + 1;
  hub.say(`Try ${attempt} asks for ${asksOurs(attempt) ? 'our Mac' : 'GitHub’s Macs'}.`);
  if (asksOurs(attempt)) await watch(hub, run.id, attempt);
}

/**
 * Stays until our Mac has run the jobs of a try that asks for it. If it takes
 * none for a while, with nothing running, it is off, asleep, on battery or
 * short of disk: the try is cancelled, and the next asks GitHub.
 */
async function watch(hub: Hub, id: number, attempt: number): Promise<void> {
  let since = hub.now();
  for (;;) {
    await hub.wait(LOOK_MS);
    let run: Run;
    let jobs: Job[];
    try {
      run = readRun(hub, id);
      jobs = readJobs(hub, id, attempt);
    } catch {
      continue;
    }
    if (run.run_attempt > attempt) return hub.say('It was tried again meanwhile.');
    // GitHub hasn't caught up with the new try yet.
    if (run.run_attempt < attempt) continue;
    if (run.status === 'completed') return hub.say(`Try ${attempt} is over: ${run.conclusion}.`);
    if (jobs.some((job) => job.status === 'in_progress')) since = hub.now();
    if (hub.now() - since < TAKE_MS) continue;
    const left = jobs.some(
      (job) => job.status !== 'completed' && job.labels.includes(ourLabel(id)),
    );
    // Only GitHub's own are left, which it gives up on by itself.
    if (!left) return hub.say('No job is waiting for our Mac.');
    hub.say('Our Mac took no job: back to GitHub’s.');
    return backToGitHub(hub, run);
  }
}

/**
 * Cancels a try our Mac didn't take, and starts the next. Until that is
 * there nothing else looks after the run, so it asks for as long as it can.
 */
async function backToGitHub(hub: Hub, run: Run) {
  let asked = false;
  /** Whether the run's end is this script's doing. */
  const cancel = (how: 'cancel' | 'force-cancel') =>
    patiently(
      hub,
      () => {
        // Before each request: a person may have ended it, or tried it again.
        const now = readRun(hub, run.id);
        if (now.run_attempt > run.run_attempt) return false;
        if (now.status === 'completed') return asked;
        asked = true;
        hub.post(`actions/runs/${run.id}/${how}`);
        return true;
      },
      ALONE_MS,
    );
  if (!(await cancel('cancel'))) return hub.say('It ended, or was tried again, meanwhile.');
  let by = hub.now() + END_MS;
  let forced = false;
  let now = run;
  while (now.status !== 'completed') {
    if (hub.now() > by) {
      if (forced) throw new Error(`Run ${run.id} didn’t end when cancelled.`);
      // As when our Mac took a job just then, and went to sleep with it.
      forced = true;
      await cancel('force-cancel');
      by = hub.now() + END_MS;
    }
    await hub.wait(5000);
    now = await patiently(hub, () => readRun(hub, run.id), ALONE_MS);
    if (now.run_attempt > run.run_attempt) return hub.say('It was tried again meanwhile.');
  }
  if (now.conclusion === 'success') return hub.say('It passed after all.');
  // Even if main has moved on: a run cancelled here is always tried once more.
  const jobs = await patiently(hub, () => readJobs(hub, now.id, now.run_attempt), ALONE_MS);
  await again(hub, now, jobs, ALONE_MS);
}

/** After the try `attempt` of the run `id` ended without passing. */
export async function retry(hub: Hub, id: number, attempt: number) {
  if (attempt >= LAST_TRY) return hub.say(`Try ${attempt} was the last.`);
  const jobs = await patiently(hub, () => readJobs(hub, id, attempt));
  const run = await patiently(hub, () => readRun(hub, id));
  const no = await otherwise(hub, run, attempt, jobs);
  if (no) return hub.say(no);
  // Tried again by hand meanwhile: that try's own end is looked at next.
  if (run.run_attempt !== attempt || run.status !== 'completed')
    return hub.say('It is being tried again already.');
  // What failed on our Mac is tried all the same: only GitHub's can tell what it was.
  const onOurs = jobs.some(
    (job) => job.conclusion === 'failure' && job.labels.includes(ourLabel(run.id)),
  );
  const moved = onOurs ? null : await outdated(hub, run);
  if (moved) return hub.say(moved);
  await again(hub, run, jobs);
}

/** Runs the Mac app's job of main's newest finished run that passed once more, on our Mac: a check of it. */
export async function ours(hub: Hub) {
  const { workflow_runs: runs } = await patiently(
    hub,
    () =>
      hub.get(
        'actions/workflows/ci.yml/runs?event=push&branch=main&status=success&per_page=20',
      ) as { workflow_runs: Run[] },
  );
  const run = runs.find((each) => asksOurs(each.run_attempt + 1));
  if (!run) throw new Error('None of main’s newest runs has a next try that asks for our Mac.');
  const jobs = await patiently(hub, () => readJobs(hub, run.id, run.run_attempt));
  const app = jobs.find((job) => job.name === 'macos-app (arm64)');
  if (!app) throw new Error(`Run ${run.id} has no Mac app job.`);
  await start(hub, run, [`actions/jobs/${app.id}/rerun`]);
  hub.say(`Run ${run.id}, try ${run.run_attempt + 1}, asks for our Mac.`);
  await watch(hub, run.id, run.run_attempt + 1);
}

if (import.meta.main) {
  const repo = process.env['GH_REPO'];
  if (!repo) throw new Error('GH_REPO names no repository.');
  const gh = (args: string[]) => {
    try {
      return execFileSync('gh', ['api', ...args], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const said = (error as { stderr?: string }).stderr ?? '';
      process.stderr.write(said);
      // `gh: … (HTTP 403)`. Asked too often (429) isn't a no.
      const status = Number(/\(HTTP (4\d\d)\)/.exec(said)?.[1]);
      if (status && status !== 429) throw new Refused(status);
      throw error;
    }
  };
  const hub: Hub = {
    get: (path) => JSON.parse(gh([`repos/${repo}/${path}`])),
    post: (path) => void gh(['-X', 'POST', `repos/${repo}/${path}`]),
    wait: (ms) => sleep(ms),
    now: () => Date.now(),
    say: (text) => process.stdout.write(`${text}\n`),
  };
  const [run, attempt] = process.argv.slice(2);
  if (run === '--ours') await ours(hub);
  else if (Number(run) > 0 && Number(attempt) > 0) await retry(hub, Number(run), Number(attempt));
  else throw new Error('Usage: mac-retry.ts <run> <attempt> | --ours');
}
