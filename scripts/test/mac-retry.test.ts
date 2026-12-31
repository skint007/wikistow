import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vite-plus/test';
import { asksOurs, LAST_TRY, ours, ourLabel, retry, TAKE_MS, type Hub } from '../mac-retry.ts';

const ID = 42;
const SHA = 'a'.repeat(40);
const NONE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const LOST = 'The self-hosted runner: mac-42-1 lost communication with the server. Verify it.';
const RELEASE = '.github/workflows/release.yml';

type Job = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  labels: string[];
  steps: unknown[];
  note: string;
};
const job = (name: string, conclusion: string | null, more: Partial<Job> = {}): Job => ({
  id: name.length,
  name,
  status: conclusion ? 'completed' : 'queued',
  conclusion,
  labels: ['macos-15'],
  steps: conclusion === 'success' || conclusion === 'failure' ? [{}] : [],
  note: conclusion === 'cancelled' ? NONE : '',
  ...more,
});

/**
 * GitHub with one run, whose clock moves only as the script waits. `next`
 * makes a new try's jobs, and `tick` changes them as time goes by.
 */
function github(options: {
  jobs: Job[];
  attempt?: number;
  path?: string;
  branch?: string;
  main?: string;
  conclusion?: string;
  next?: (attempt: number) => Job[];
  tick?: (jobs: Job[], ms: number, attempt: number) => void;
}) {
  const said: string[] = [];
  const posts: string[] = [];
  let clock = 0;
  let began = 0;
  let jobs = options.jobs;
  const failing = { posts: 0, gets: 0 };
  const run = {
    id: ID,
    path: options.path ?? '.github/workflows/ci.yml',
    head_branch: options.branch ?? 'main',
    head_sha: SHA,
    run_attempt: options.attempt ?? 1,
    status: 'completed',
    conclusion: (options.conclusion ?? 'failure') as string | null,
  };
  const settle = () => {
    if (jobs.some((each) => each.status !== 'completed')) return;
    run.status = 'completed';
    run.conclusion = jobs.every((each) => each.conclusion === 'success') ? 'success' : 'failure';
  };
  const hub: Hub = {
    now: () => clock,
    say: (text) => void said.push(text),
    wait: async (ms) => {
      clock += ms;
      if (clock > 24 * 3_600_000) throw new Error('It waits without end.');
      if (run.status === 'completed') return;
      options.tick?.(jobs, clock - began, run.run_attempt);
      settle();
    },
    get: (path) => {
      if (failing.gets-- > 0) throw new Error('HTTP 502');
      if (path === `actions/runs/${ID}`) return { ...run };
      if (path.startsWith(`actions/runs/${ID}/attempts/`)) return { jobs: structuredClone(jobs) };
      if (path.startsWith('actions/workflows/ci.yml/runs?')) return { workflow_runs: [{ ...run }] };
      if (path === 'git/ref/heads/main') return { object: { sha: options.main ?? SHA } };
      if (path === `commits/refs/tags/${run.head_branch}`) return { sha: options.main ?? SHA };
      const noted = jobs.find((each) => path === `check-runs/${each.id}/annotations`);
      if (noted) return noted.note ? [{ message: noted.note }] : [];
      throw new Error(`Not expected: ${path}`);
    },
    post: (path) => {
      posts.push(path);
      if (failing.posts-- > 0) throw new Error('HTTP 502');
      if (path.endsWith('/cancel')) {
        for (const each of jobs)
          if (each.status !== 'completed')
            Object.assign(each, { status: 'completed', conclusion: 'cancelled', note: '' });
        run.status = 'completed';
        run.conclusion = 'cancelled';
        return;
      }
      run.run_attempt++;
      run.status = 'queued';
      run.conclusion = null;
      began = clock;
      jobs = options.next?.(run.run_attempt) ?? jobs;
    },
  };
  return { hub, said, posts, run, failing, time: () => clock };
}

/** A try's Apple silicon jobs, waiting for the Mac that try asks for. */
const waiting = (attempt: number) =>
  ['clip-host-mac', 'macos-app (arm64)'].map((name) =>
    job(name, null, { labels: [asksOurs(attempt) ? ourLabel(ID) : 'macos-15'] }),
  );
const noMac = () => [
  job('build', 'success'),
  job('clip-host-mac', 'cancelled'),
  job('macos-app (arm64)', 'cancelled'),
];
const RERUN = `actions/runs/${ID}/rerun-failed-jobs`;
const CANCEL = `actions/runs/${ID}/cancel`;

/** Our Mac at work: it takes a job after `take` and is done with it after `each`. */
const busy = (take: number, each: number) => (jobs: Job[], ms: number) => {
  jobs.forEach((one, at) => {
    const from = take + at * each;
    if (ms >= from + each) Object.assign(one, { status: 'completed', conclusion: 'success' });
    else if (ms >= from) one.status = 'in_progress';
  });
};

describe('a run GitHub had no Mac for', () => {
  test('is tried on our Mac, one job after the other', async () => {
    const at = github({ jobs: noMac(), next: waiting, tick: busy(60_000, 4 * 60_000) });
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN]);
    expect(at.run).toMatchObject({ run_attempt: 2, conclusion: 'success' });
  });

  test('goes back to GitHub when our Mac takes nothing', async () => {
    const at = github({ jobs: noMac(), next: waiting });
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL, RERUN]);
    expect(at.run).toMatchObject({ run_attempt: 3, status: 'queued' });
    expect(at.time()).toBeLessThan(TAKE_MS + 60_000);
  });

  test('goes back to GitHub when our Mac stops after the first job', async () => {
    const at = github({
      jobs: noMac(),
      next: waiting,
      tick: (jobs, ms) => busy(60_000, 120_000)(jobs.slice(0, 1), ms),
    });
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL, RERUN]);
  });

  test('is not cancelled while a job of it runs, as the Intel one', async () => {
    const at = github({
      jobs: noMac(),
      next: (attempt) => [...waiting(attempt), job('macos-app (x64)', null)],
      tick: (jobs, ms) => busy(0, 2 * TAKE_MS)(jobs.slice(2), ms),
    });
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL, RERUN]);
    // Its ten minutes, less a look, and then our Mac's five.
    expect(at.time()).toBeGreaterThan(3 * TAKE_MS - 60_000);
  });

  test('is left to GitHub on its tries, with nothing to watch', async () => {
    const at = github({ jobs: noMac(), attempt: 2, next: waiting });
    await retry(at.hub, ID, 2);
    expect(at.posts).toEqual([RERUN]);
    expect(at.time()).toBe(0);
  });

  test('is a release’s too, whatever main is at', async () => {
    const jobs = noMac().map((each) => ({ ...each, name: `ci / ${each.name}` }));
    const at = github({
      jobs,
      path: RELEASE,
      branch: 'v1.2.0',
      next: waiting,
      tick: busy(0, 60_000),
    });
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN]);
  });

  test('is one our Mac left in the middle, too', async () => {
    const left = job('macos-app (arm64)', 'failure', { labels: [ourLabel(ID)], note: LOST });
    const at = github({ jobs: [left], attempt: 2, next: waiting });
    await retry(at.hub, ID, 2);
    expect(at.posts).toEqual([RERUN]);
  });

  test('is tried again though GitHub’s API fails now and then', async () => {
    const at = github({ jobs: noMac(), next: waiting, tick: busy(60_000, 60_000) });
    at.failing.gets = 3;
    at.failing.posts = 1;
    await retry(at.hub, ID, 1);
    expect(at.run).toMatchObject({ run_attempt: 2, conclusion: 'success' });
  });
});

describe('a run left as it is', () => {
  const left = async (options: Parameters<typeof github>[0], attempt = 1) => {
    const at = github(options);
    await retry(at.hub, ID, attempt);
    expect(at.posts).toEqual([]);
    return at.said.join(' ');
  };

  test('has a job that ran and failed, on a Mac or elsewhere', async () => {
    expect(await left({ jobs: [...noMac(), job('macos-app (x64)', 'failure')] })).toMatch(
      /x64.*ran/,
    );
    expect(await left({ jobs: [job('test', 'failure'), ...noMac()] })).toMatch('test failed');
    const lost = job('macos-app (x64)', 'failure', { note: LOST });
    expect(await left({ jobs: [lost] })).toMatch('ran');
  });

  test('was cancelled by someone', async () => {
    expect(await left({ jobs: [job('clip-host-mac', 'cancelled', { note: '' })] })).toMatch(
      'cancelled',
    );
  });

  test('is of a commit main or the tag has left', async () => {
    const main = 'b'.repeat(40);
    expect(await left({ jobs: noMac(), main })).toMatch('moved on');
    expect(await left({ jobs: noMac(), main, path: RELEASE, branch: 'v1.2.0' })).toMatch(
      'another commit',
    );
  });

  test('is being tried again already, or had its last try', async () => {
    expect(await left({ jobs: noMac(), attempt: 2 })).toMatch('already');
    expect(await left({ jobs: noMac(), attempt: LAST_TRY }, LAST_TRY)).toMatch('last');
  });
});

describe('the check of our Mac by hand', () => {
  const passed = [job('build', 'success'), job('macos-app (arm64)', 'success')];

  test('runs the Mac app’s job of a passed run there', async () => {
    const at = github({
      jobs: passed,
      conclusion: 'success',
      next: (attempt) => waiting(attempt).slice(1),
      tick: busy(60_000, 60_000),
    });
    await ours(at.hub);
    expect(at.posts).toEqual([`actions/jobs/${passed[1]!.id}/rerun`]);
    expect(at.run.conclusion).toBe('success');
  });

  test('leaves the run to GitHub if our Mac is off, though main has moved on', async () => {
    const at = github({
      jobs: passed,
      conclusion: 'success',
      main: 'b'.repeat(40),
      next: (attempt) => waiting(attempt).slice(1),
    });
    await ours(at.hub);
    expect(at.posts.slice(1)).toEqual([CANCEL, RERUN]);
  });

  test('takes no run whose next try is GitHub’s', async () => {
    const at = github({ jobs: passed, conclusion: 'success', attempt: 2 });
    await expect(ours(at.hub)).rejects.toThrow('None of main');
  });
});

test('the workflows ask for our Mac on the same tries', () => {
  const read = (name: string) =>
    readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
  const lists = [...read('ci').matchAll(/fromJSON\('(\[[^']*\])'\), github\.run_attempt/g)];
  const tries = Array.from({ length: LAST_TRY + 5 }, (_, at) => at + 1);
  expect(lists).toHaveLength(2);
  for (const [, list] of lists)
    expect(JSON.parse(list!)).toEqual(tries.filter(asksOurs).map(String));
  expect(read('mac-retry')).toContain(`run_attempt < ${LAST_TRY}\n`);
});
