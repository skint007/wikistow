import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vite-plus/test';

// Which runs scripts/mac-runner/mac-runner.sh takes for a Mac of one's own,
// with a `gh` that answers from here. The repository is public, so what it
// refuses is what keeps that Mac to main's own builds.
const SCRIPT = fileURLToPath(new URL('../mac-runner/mac-runner.sh', import.meta.url));
const REPO = 'skint007/wikistow';
const SHA = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const ID = 42;

type Run = Record<string, unknown>;
const MAINS: Run = {
  id: ID,
  event: 'push',
  path: '.github/workflows/ci.yml',
  head_branch: 'main',
  head_sha: SHA,
  run_attempt: 2,
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
};
const RELEASE: Run = {
  ...MAINS,
  path: '.github/workflows/release.yml',
  head_branch: 'v1.2.0-beta.1',
};
const JOB = { status: 'queued', labels: [`wikistow-mac-${ID}`] };

/** What the script says it would take, with GitHub answering so. Null is no answer. */
function taken(
  run: Run,
  { jobs = [JOB] as object[], compare = 'ahead' as string | null, tag = SHA as string | null } = {},
) {
  const at = `repos/${REPO}`;
  const answers: Record<string, unknown> = {
    [`${at}/actions/runs?event=push&status=queued&per_page=50`]: { workflow_runs: [run] },
    [`${at}/actions/runs?event=push&status=in_progress&per_page=50`]: { workflow_runs: [] },
    [`${at}/actions/runs/${ID}/jobs?per_page=100`]: { jobs },
    [`${at}/actions/runs/${ID}`]: run,
    [`${at}/git/ref/heads/main`]: { object: { sha: MAIN } },
  };
  if (compare)
    answers[`${at}/compare/${String(run['head_sha'])}...${MAIN}?per_page=1`] = { status: compare };
  if (tag) answers[`${at}/commits/refs/tags/${String(run['head_branch'])}`] = { sha: tag };
  const { stdout, stderr, error } = spawnSync(
    'bash',
    [
      '-c',
      // Functions, as the script sets its own PATH.
      `gh() {
         local answer
         answer=$(jq -ce --arg path "$2" '.[$path] // empty' <<<"$ANSWERS") || return 1
         if [ "\${3:-}" = --jq ]; then jq -r "$4" <<<"$answer"; else printf '%s\\n' "$answer"; fi
       }
       timeout() { shift; "$@"; }
       export -f gh timeout
       exec bash "$0" waiting`,
      SCRIPT,
    ],
    { encoding: 'utf8', env: { ...process.env, ANSWERS: JSON.stringify(answers) } },
  );
  expect(error).toBeUndefined();
  expect(stderr).toBe('');
  return stdout.trim();
}

describe('our Mac takes', () => {
  test('a job of CI on a push to main', () => {
    expect(taken(MAINS)).toBe(String(ID));
    expect(taken(MAINS, { compare: 'identical' })).toBe(String(ID));
  });

  test('a job of a release’s tag on main', () => {
    expect(taken(RELEASE)).toBe(String(ID));
    expect(taken({ ...RELEASE, head_branch: 'v1.2.0' })).toBe(String(ID));
  });
});

describe('our Mac refuses', () => {
  test('a commit that isn’t on main, whatever its branch or tag is called', () => {
    for (const run of [MAINS, RELEASE])
      for (const compare of ['diverged', 'behind', null])
        expect(taken(run, { compare }), `${String(run['path'])} ${compare}`).toBe('');
  });

  test.each<[string, Run]>([
    ['a pull request’s run', { ...MAINS, event: 'pull_request' }],
    ['a run started by hand', { ...MAINS, event: 'workflow_dispatch' }],
    ['another branch’s run', { ...MAINS, head_branch: 'fix' }],
    ['CI on a tag', { ...MAINS, head_branch: 'v1.2.0' }],
    ['another workflow', { ...MAINS, path: '.github/workflows/aur.yml' }],
    ['a workflow whose path only starts so', { ...MAINS, path: `${String(MAINS['path'])}x` }],
    ['a release from a branch', { ...RELEASE, head_branch: 'main' }],
    ['a release of no version', { ...RELEASE, head_branch: 'v1/../x' }],
    ['a tag of two lines', { ...RELEASE, head_branch: 'v1.2.0\nmain' }],
    ['a fork’s run', { ...MAINS, head_repository: { full_name: 'someone/wikistow' } }],
    ['another repository’s run', { ...MAINS, repository: { full_name: 'someone/wikistow' } }],
    ['a commit that is none', { ...MAINS, head_sha: 'main' }],
    ['a first try', { ...MAINS, run_attempt: 1 }],
  ])('%s', (_name, run) => {
    // Listed all the same, so that the check of the run itself refuses it.
    expect(taken(run)).toBe('');
  });

  test('a tag that names another commit, or is gone', () => {
    expect(taken(RELEASE, { tag: MAIN })).toBe('');
    expect(taken(RELEASE, { tag: null })).toBe('');
  });

  test('a run with no job waiting for it', () => {
    expect(taken(MAINS, { jobs: [] })).toBe('');
    expect(taken(MAINS, { jobs: [{ ...JOB, status: 'in_progress' }] })).toBe('');
    expect(taken(MAINS, { jobs: [{ ...JOB, labels: ['macos-15'] }] })).toBe('');
    expect(taken(MAINS, { jobs: [{ ...JOB, labels: ['wikistow-mac-43'] }] })).toBe('');
  });
});
