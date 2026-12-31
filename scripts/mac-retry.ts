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

/** GitHub's API for this repository, and the clock. */
export type Hub = {
  /** Throws if GitHub gives no answer, or an error. */
  get(path: string): unknown;
  post(path: string): void;
  wait(ms: number): Promise<unknown>;
  now(): number;
  say(text: string): void;
};

/** What `ask` answers, asked again a few times: GitHub's API fails now and then. */
async function patiently<T>(hub: Hub, ask: () => T): Promise<T> {
  for (let left = 4; ; left--) {
    try {
      return ask();
    } catch (error) {
      if (left === 0) throw error;
      await hub.wait(10_000);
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

/** Why a try's end is no want of a Mac, or null if that is all it was. */
async function otherwise(hub: Hub, run: Run, jobs: Job[]): Promise<string | null> {
  const failed = jobs.filter((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped');
  if (failed.length === 0) return 'No job failed.';
  for (const job of failed) {
    if (!MAC_JOBS.includes(job.name.replace(/^ci \/ /, ''))) return `${job.name} failed.`;
    const notes = await patiently(
      hub,
      () => hub.get(`check-runs/${job.id}/annotations`) as { message: string }[],
    );
    const said = notes.map((note) => note.message).join(' ');
    const none =
      job.conclusion === 'cancelled' &&
      !job.steps?.length &&
      said.includes('not acquired by Runner');
    // Our Mac went to sleep, or off, in the middle of it.
    const lost =
      job.labels.includes(ourLabel(run.id)) && said.includes('lost communication with the server');
    if (!none && !lost) return `${job.name} ran, or was cancelled.`;
  }
  return null;
}

/** Why the run's commit needs no other try, or null. */
async function unwanted(hub: Hub, run: Run): Promise<string | null> {
  if (run.path === '.github/workflows/release.yml') {
    const tag = await patiently(
      hub,
      () => hub.get(`commits/refs/tags/${run.head_branch}`) as { sha: string },
    );
    return tag.sha === run.head_sha ? null : `${run.head_branch} is another commit now.`;
  }
  // Macs are scarce, and a newer commit's own run covers this one.
  const main = await patiently(
    hub,
    () => hub.get('git/ref/heads/main') as { object: { sha: string } },
  );
  return main.object.sha === run.head_sha ? null : 'main has moved on from this commit.';
}

/** Starts the run's next try with `paths`, the first of them GitHub takes. */
async function start(hub: Hub, run: Run, paths: string[]) {
  await patiently(hub, () => {
    for (const [at, path] of paths.entries()) {
      try {
        hub.post(path);
        return;
      } catch (error) {
        // An answer lost on its way, not a refusal: the try is there.
        if (readRun(hub, run.id).run_attempt > run.run_attempt) return;
        if (at === paths.length - 1) throw error;
      }
    }
  });
}

/** Tries the run's failed jobs again, and sees our Mac take them if it is asked. */
async function again(hub: Hub, run: Run, jobs: Job[]) {
  const failed = jobs.find((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped');
  await start(hub, run, [
    `actions/runs/${run.id}/rerun-failed-jobs`,
    // If GitHub counts none of them as failed, one of them by itself: the end
    // of that try brings this back for the next.
    ...(failed ? [`actions/jobs/${failed.id}/rerun`] : []),
  ]);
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
    if (run.run_attempt !== attempt) return hub.say('It was tried again meanwhile.');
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

async function backToGitHub(hub: Hub, run: Run) {
  await patiently(hub, () => {
    try {
      hub.post(`actions/runs/${run.id}/cancel`);
    } catch (error) {
      if (readRun(hub, run.id).status !== 'completed') throw error;
    }
  });
  const began = hub.now();
  let now = run;
  while (now.status !== 'completed') {
    if (hub.now() - began > END_MS) throw new Error(`Run ${run.id} didn’t end when cancelled.`);
    await hub.wait(5000);
    now = await patiently(hub, () => readRun(hub, run.id));
    if (now.run_attempt !== run.run_attempt) return hub.say('It was tried again meanwhile.');
  }
  if (now.conclusion === 'success') return hub.say('It passed after all.');
  // Even if main has moved on: a run cancelled here is always tried once more.
  await again(hub, now, await patiently(hub, () => readJobs(hub, now.id, now.run_attempt)));
}

/** After the try `attempt` of the run `id` ended without passing. */
export async function retry(hub: Hub, id: number, attempt: number) {
  if (attempt >= LAST_TRY) return hub.say(`Try ${attempt} was the last.`);
  const jobs = await patiently(hub, () => readJobs(hub, id, attempt));
  const run = await patiently(hub, () => readRun(hub, id));
  const no = await otherwise(hub, run, jobs);
  if (no) return hub.say(no);
  // Tried again by hand meanwhile: that try's own end is looked at next.
  if (run.run_attempt !== attempt || run.status !== 'completed')
    return hub.say('It is being tried again already.');
  const moved = await unwanted(hub, run);
  if (moved) return hub.say(moved);
  hub.say('There was no Mac for it.');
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
  const gh = (args: string[]) =>
    execFileSync('gh', ['api', ...args], {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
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
