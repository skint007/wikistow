import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vite-plus/test';
import {
  asksOurs,
  LAST_TRY,
  ours,
  ourLabel,
  Refused,
  retry,
  TAKE_MS,
  type Hub,
} from '../mac-retry.ts';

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
  /** What a release's tag is, null once it is gone. */
  tag?: string | null;
  conclusion?: string;
  next?: (attempt: number) => Job[];
  tick?: (jobs: Job[], ms: number, attempt: number) => void;
}) {
  const said: string[] = [];
  const posts: string[] = [];
  let clock = 0;
  let began = 0;
  let jobs = options.jobs;
  /** How many answers fail, how many looks at the run still show the try before, and what is refused. */
  const failing = { posts: 0, gets: 0, stale: 0, refused: '', cancels: 0 };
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
      if (path === `actions/runs/${ID}`)
        return failing.stale > 0 && run.run_attempt > 1 && failing.stale--
          ? { ...run, run_attempt: run.run_attempt - 1, status: 'completed' }
          : { ...run };
      if (path.startsWith(`actions/runs/${ID}/attempts/`)) return { jobs: structuredClone(jobs) };
      if (path.startsWith('actions/workflows/ci.yml/runs?')) return { workflow_runs: [{ ...run }] };
      if (path === 'git/ref/heads/main') return { object: { sha: options.main ?? SHA } };
      if (path === `commits/refs/tags/${run.head_branch}`) {
        if (options.tag === null) throw new Refused(422);
        return { sha: options.tag ?? SHA };
      }
      const noted = jobs.find((each) => path === `check-runs/${each.id}/annotations`);
      if (noted) return noted.note ? [{ message: noted.note }] : [];
      throw new Error(`Not expected: ${path}`);
    },
    post: (path) => {
      posts.push(path);
      if (failing.posts-- > 0) throw new Error('HTTP 502');
      if (failing.refused && path.endsWith(failing.refused)) throw new Refused(403);
      if (path.endsWith('cancel')) {
        if (run.status === 'completed') throw new Refused(409);
        if (path.endsWith('/cancel') && failing.cancels-- > 0) return;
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
      // A job tried by itself leaves the others as the last try had them.
      const one = jobs.find((each) => path === `actions/jobs/${each.id}/rerun`);
      const made = options.next?.(run.run_attempt) ?? jobs;
      jobs = one
        ? jobs.map((each) => (each === one ? made.find((job) => job.name === one.name)! : each))
        : made;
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

  test('is one whose job failed on our Mac, too, which may have gone to sleep', async () => {
    const left = job('macos-app (arm64)', 'failure', { labels: [ourLabel(ID)], note: LOST });
    const at = github({ jobs: [left], attempt: 2, next: waiting });
    await retry(at.hub, ID, 2);
    expect(at.posts).toEqual([RERUN]);
  });

  test('has all its jobs tried when one request fails after our Mac took none', async () => {
    const at = github({ jobs: noMac(), next: waiting });
    const { post } = at.hub;
    at.hub.post = (path) => {
      if (path === CANCEL) at.failing.posts = 0;
      post(path);
      if (path === CANCEL) at.failing.posts = 1;
    };
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL, RERUN, RERUN]);
  });

  test('is tried one job at a time when GitHub counts none as failed', async () => {
    const at = github({ jobs: noMac(), attempt: 2, next: waiting });
    at.failing.refused = '/rerun-failed-jobs';
    await retry(at.hub, ID, 2);
    expect(at.posts).toEqual([RERUN, `actions/jobs/${noMac()[1]!.id}/rerun`]);
    // The other, cancelled as our Mac took none, has its turn once that one is done.
    const left = job('macos-app (arm64)', 'cancelled', { labels: [ourLabel(ID)], note: '' });
    const then = github({ jobs: [job('clip-host-mac', 'success'), left], attempt: 3 });
    then.failing.refused = '/rerun-failed-jobs';
    then.hub.wait = () => Promise.reject(new Error('Enough: try 4 is being watched.'));
    await expect(retry(then.hub, ID, 3)).rejects.toThrow('Enough');
    expect(then.posts).toEqual([RERUN, `actions/jobs/${left.id}/rerun`]);
  });

  test('is not left waiting when GitHub’s API is down for minutes as our Mac takes none', async () => {
    for (const [after, posts] of [
      [RERUN, 12],
      [CANCEL, 12],
    ] as const) {
      const at = github({ jobs: noMac(), next: waiting });
      const { post } = at.hub;
      at.hub.post = (path) => {
        post(path);
        if (path === after && at.posts.filter((each) => each === after).length === 1)
          at.failing.posts = posts;
      };
      await retry(at.hub, ID, 1);
      expect(at.run, after).toMatchObject({ run_attempt: 3, status: 'queued' });
    }
  });

  test('has what failed on our Mac tried on GitHub’s though main has moved on', async () => {
    const left = job('macos-app (arm64)', 'failure', { labels: [ourLabel(ID)] });
    const at = github({ jobs: [left], attempt: 2, main: 'b'.repeat(40), next: waiting });
    await retry(at.hub, ID, 2);
    expect(at.posts).toEqual([RERUN]);
  });

  test('is not handed back to GitHub once its tag is another commit', async () => {
    const release = { jobs: noMac(), path: RELEASE, branch: 'v1.2.0', next: waiting };
    const options: Parameters<typeof github>[0] = {
      ...release,
      tick: () => void (options.tag = 'b'.repeat(40)),
    };
    const at = github(options);
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL]);
  });

  test('is handed back though GitHub has had too many requests as its tag is looked at', async () => {
    const at = github({ jobs: noMac(), path: RELEASE, branch: 'v1.2.0', next: waiting });
    const { get } = at.hub;
    let limited = 0;
    at.hub.get = (path) => {
      if (path.startsWith('commits/') && at.posts.includes(CANCEL) && limited++ < 2)
        throw new Refused(403);
      return get(path);
    };
    await retry(at.hub, ID, 1);
    expect(limited).toBeGreaterThan(2);
    expect(at.posts).toEqual([RERUN, CANCEL, RERUN]);
  });

  test('is a person’s once they end it, or try it again', async () => {
    const cancelled = { status: 'completed', conclusion: 'cancelled' };
    const again = { run_attempt: 3, status: 'in_progress' };
    for (const theirs of [cancelled, again]) {
      const at = github({ jobs: noMac(), next: waiting });
      const { say } = at.hub;
      at.hub.say = (text) => {
        say(text);
        // Right before the script's own cancel.
        if (text.startsWith('Our Mac took no job')) Object.assign(at.run, theirs);
      };
      await retry(at.hub, ID, 1);
      expect(at.posts).toEqual([RERUN]);
    }
    // While GitHub answers the script's cancel with errors.
    const at = github({ jobs: noMac(), next: waiting });
    const { post } = at.hub;
    at.hub.post = (path) => {
      if (path !== CANCEL) return post(path);
      at.posts.push(path);
      Object.assign(at.run, again);
      throw new Error('HTTP 502');
    };
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL]);
  });

  test('is tried once when GitHub’s answer is lost on its way', async () => {
    const at = github({ jobs: noMac(), next: waiting, tick: busy(60_000, 60_000) });
    const { post } = at.hub;
    at.hub.post = (path) => {
      post(path);
      throw new Error('HTTP 502');
    };
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN]);
    expect(at.run).toMatchObject({ run_attempt: 2, conclusion: 'success' });
  });

  test('is watched though GitHub shows the try before at first', async () => {
    const at = github({ jobs: noMac(), next: waiting });
    at.failing.stale = 2;
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL, RERUN]);
  });

  test('is left alone when it passed just as it was cancelled', async () => {
    const at = github({ jobs: noMac(), next: waiting });
    const { post } = at.hub;
    at.hub.post = (path) => {
      if (path === CANCEL) Object.assign(at.run, { status: 'completed', conclusion: 'success' });
      post(path);
    };
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL]);
    expect(at.said.at(-1)).toBe('It passed after all.');
  });

  test('is cancelled by force when a cancel does nothing', async () => {
    const at = github({ jobs: noMac(), next: waiting });
    at.failing.cancels = 1;
    await retry(at.hub, ID, 1);
    expect(at.posts).toEqual([RERUN, CANCEL, `actions/runs/${ID}/force-cancel`, RERUN]);

    const ended = github({ jobs: noMac(), next: waiting });
    ended.failing.cancels = 1;
    const { post } = ended.hub;
    ended.hub.post = (path) => {
      // GitHub ended it by itself in the moment before.
      if (path.endsWith('/force-cancel'))
        Object.assign(ended.run, { status: 'completed', conclusion: 'cancelled' });
      post(path);
    };
    await retry(ended.hub, ID, 1);
    expect(ended.run).toMatchObject({ run_attempt: 3, status: 'queued' });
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
    const mine = { labels: [ourLabel(ID)], note: '' };
    expect(await left({ jobs: [job('clip-host-mac', 'cancelled', mine)], attempt: 2 }, 2)).toMatch(
      'cancelled',
    );
    expect(await left({ jobs: [job('clip-host-mac', 'cancelled', { steps: [{}] })] })).toMatch(
      'cancelled',
    );
    expect(await left({ jobs: [job('clip-host-mac', 'cancelled', { note: '' })] })).toMatch(
      'cancelled',
    );
  });

  test('is of a commit main or the tag has left', async () => {
    const main = 'b'.repeat(40);
    expect(await left({ jobs: noMac(), main })).toMatch('moved on');
    // A release tagged again would publish the old commit, whatever its jobs ran on.
    const failed = job('ci / macos-app (arm64)', 'failure', { labels: [ourLabel(ID)] });
    for (const tag of [main, null])
      for (const [jobs, attempt] of [
        [noMac(), 1],
        [[failed], 2],
      ] as const) {
        const release = { jobs: [...jobs], attempt, tag, path: RELEASE, branch: 'v1.2.0' };
        expect(await left(release, attempt)).toMatch('isn’t this commit');
      }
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

test('the workflows ask for our Mac on the tries that are watched, and no others', () => {
  const read = (path: string) =>
    readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const tries = Array.from({ length: LAST_TRY + 5 }, (_, at) => at + 1).filter(asksOurs);
  const asked = [...read('.github/workflows/ci.yml').matchAll(/runs-on: >- \$\{\{ (.*?) \}\}/g)];
  const ask =
    "github.event_name == 'push' && github.triggering_actor == 'github-actions[bot]' && " +
    `contains(fromJSON('[${tries.map((each) => `"${each}"`).join(', ')}]'), github.run_attempt) && ` +
    "format('wikistow-mac-{0}', github.run_id) || ";
  expect(asked.map(([, expression]) => expression)).toEqual([
    `${ask}'macos-15'`,
    `matrix.arch == 'arm64' && ${ask}matrix.runner`,
  ]);
  expect(ourLabel(ID)).toBe(`wikistow-mac-${ID}`);
  expect(read('scripts/mac-runner/mac-runner.sh')).toContain(
    'LABEL=${MAC_RUNNER_LABEL:-wikistow-mac}',
  );
  expect(read('.github/workflows/mac-retry.yml')).toContain(`run_attempt < ${LAST_TRY} runs-on`);
});
