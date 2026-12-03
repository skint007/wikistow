// The tests a Playwright run passed only on retry (docs/testing.md#flaky-tests).
//
//   node scripts/flaky.ts <report or folder>…          lists them in $GITHUB_STEP_SUMMARY, or prints them
//   node scripts/flaky.ts --file <report or folder>…   files an issue for each, or comments on its open one
//   node scripts/flaky.ts --count-since <YYYY-MM-DD>   counts the flakes filed or commented since then
//
// The reports are Playwright's JSON reporter's; a folder is searched for
// `.json` files, and one that doesn't exist holds none. A test's issue is the
// open `flaky` issue with its title, so a second flake lands on the first's
// issue. A new issue gets `area: tests` and the release `board add` would
// give it, and the board's auto-add puts it on the board, so `board check`
// passes. Each issue and comment names the report it came from, so a report
// read twice, as by a rerun of the job, is recorded once. --file needs `gh`
// signed in with issues write (CI gives it GITHUB_TOKEN as GH_TOKEN), and
// runs only for pushes to main.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { gh, nextRelease, openRelease, REPO } from './board.ts';

/** A test that failed and then passed on retry, in one run. */
export type Flake = {
  /** Its file from the repository's root, its describe blocks and its own title, joined by ›. */
  title: string;
  project: string;
  /** Its file and line, from the repository's root. */
  location: string;
  /** The first failed attempt's error, without colour codes, cut short. */
  error: string;
  /** When its Playwright run started; empty if the report doesn't say. */
  startedAt: string;
  /** Which report it came from: its start and its file. Empty when its start is unknown. */
  report: string;
};

/** The parts of Playwright's JSON report (`JSONReport` in @playwright/test/reporter) read here. */
type Report = { config: { rootDir: string }; suites?: Suite[]; stats?: { startTime?: string } };
type Suite = { title: string; file: string; specs?: Spec[]; suites?: Suite[] };
type Spec = { title: string; file: string; line: number; tests: Test[] };
type Test = { projectName: string; status: string; results: Result[] };
type Result = { status?: string; error?: { message?: string; stack?: string } };

/** A run in CI, for the links in issues. */
export type Run = { url: string; commit: string };

export const LABEL = 'flaky';
export const AREA = 'area: tests';
/** Two flakes within this many days quarantine a test (docs/testing.md#quarantine). */
export const QUARANTINE_DAYS = 14;
/** GitHub refuses titles over 256 characters. */
const TITLE_LIMIT = 256;
/** What each comment this script adds starts with. */
const AGAIN = 'Flaky again';
/** A whole marker on a line of its own: a report's start time and its file name. See `marker`. */
const MARKED = /^<!-- flaky report (\d{4}-\d\d-\d\dT\S+) \S+ -->$/m;
const DOCS = `https://github.com/${REPO}/blob/main/docs/testing.md`;

/**
 * Where a report's test folder sits in the repository: `apps/web/e2e` for
 * `/__w/wikistow/wikistow/apps/web/e2e`. Every Playwright config is under
 * apps/, and each CI job checks the repository out somewhere else.
 */
export function repoDir(rootDir: string): string {
  const path = rootDir.replaceAll('\\', '/').replace(/\/$/, '');
  const at = path.lastIndexOf('/apps/');
  return at < 0 ? path.slice(path.lastIndexOf('/') + 1) : path.slice(at + 1);
}

const ANSI = new RegExp(String.raw`\u001b\[[0-9;]*m`, 'g');

/** The first lines of an error, without colour codes. */
export function shortError(text: string, lines = 15, chars = 2000): string {
  const kept = text.replace(ANSI, '').trimEnd().split('\n').slice(0, lines).join('\n');
  return kept.length > chars ? `${kept.slice(0, chars)}…` : kept;
}

/** The tests a report says were flaky, each once, as it lists them. */
/** `source` names the report file, which tells two reports that started at once apart. */
export function flakes(report: Report, source = ''): Flake[] {
  const dir = repoDir(report.config.rootDir);
  const found = new Map<string, Flake>();
  const walk = (suite: Suite, titles: string[]) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        if (test.status !== 'flaky') continue;
        const file = `${dir}/${spec.file}`;
        const title = [file, ...titles, spec.title].join(' › ');
        if (found.has(title)) continue;
        const failed = test.results.find((r) => r.status !== 'passed' && r.status !== 'skipped');
        found.set(title, {
          title,
          project: test.projectName,
          location: `${file}:${spec.line}`,
          error: shortError(
            failed?.error?.message ?? failed?.error?.stack ?? '(no error recorded)',
          ),
          startedAt: report.stats?.startTime ?? '',
          report: report.stats?.startTime ? `${report.stats.startTime} ${source}`.trim() : '',
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  // The top suites are files, titled with their path; describe blocks are below them.
  for (const file of report.suites ?? []) walk(file, []);
  return [...found.values()];
}

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const block = (flake: Flake) =>
  `<pre>${escape(flake.error)}</pre>\n\n${flake.project ? `Project \`${flake.project}\`, at` : 'At'} \`${flake.location}\`.`;

/** The job summary: every flaky test, or a line saying there were none. */
export function summary(found: Flake[], reports: number): string {
  const head = '### Flaky tests\n\n';
  if (reports === 0) return `${head}No Playwright reports were found.\n`;
  if (found.length === 0) return `${head}None in ${reports} Playwright reports.\n`;
  // A test flaky in two reports, as on both kinds of Mac, is listed once.
  const byTitle = Map.groupBy(found, (f) => f.title);
  const items = [...byTitle.values()].map((all) => {
    const f = all[0]!;
    const times = all.length > 1 ? ` (in ${all.length} reports)` : '';
    return `<details><summary>${escape(f.title)}${times}</summary>\n\n${block(f)}\n\n</details>`;
  });
  return `${head}${byTitle.size === 1 ? 'One test' : `${byTitle.size} tests`} failed and then passed on retry. A flaky test doesn't fail the run; on main each gets an issue ([test policy](${DOCS}#flaky-tests)).\n\n${items.join('\n\n')}\n`;
}

/** A title GitHub takes. One cut short ends in a hash of the whole, so two long titles stay apart. */
export function issueTitle(flake: Flake): string {
  // By code point, so a cut never splits a character GitHub would then store changed.
  const chars = Array.from(`Flaky: ${flake.title}`);
  if (chars.length <= TITLE_LIMIT) return chars.join('');
  const hash = createHash('sha256').update(flake.title).digest('hex').slice(0, 8);
  return `${chars.slice(0, TITLE_LIMIT - hash.length - 2).join('')}… ${hash}`;
}

/** Hidden in an issue or comment: the report it came from. */
export const marker = (flake: Flake): string =>
  flake.report ? `<!-- flaky report ${flake.report} -->` : '';

/** Whether an issue or one of its comments already records this flake's report. */
export const recorded = (flake: Flake, bodies: string[]) =>
  flake.report !== '' &&
  bodies.some((body) => body.split('\n').some((line) => line === marker(flake)));

const quarantineLine = `That's twice within ${QUARANTINE_DAYS} days: quarantine it with \`test.fixme\` and a link to this issue ([quarantine](${DOCS}#quarantine)).`;

/** `quarantine` when an earlier flake of the test, on a closed issue, was within the window. */
export function issueBody(flake: Flake, run: Run, quarantine = false): string {
  return [
    `\`${flake.title}\` failed and then passed on retry in [this run](${run.url}), on ${run.commit}. Its first attempt's error:`,
    block(flake),
    `Find the root cause and fix it; a sleep or a longer timeout isn't a fix ([test policy](${DOCS}#fixing-a-flaky-test)). If it is flaky again within ${QUARANTINE_DAYS} days, quarantine it ([quarantine](${DOCS}#quarantine)).`,
    ...(quarantine ? [quarantineLine] : []),
    marker(flake),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Whether a flake now is a second within the quarantine window of an earlier one. */
export function quarantineDue(earlier: string[], now: Date): boolean {
  const window = QUARANTINE_DAYS * 86_400_000;
  // Either side: a rerun can record an older run after a newer one.
  return earlier.some((at) => Math.abs(now.getTime() - Date.parse(at)) <= window);
}

export function commentBody(flake: Flake, run: Run, quarantine: boolean): string {
  return [
    `${AGAIN} in [this run](${run.url}), on ${run.commit}. Its first attempt's error:`,
    block(flake),
    ...(quarantine ? [quarantineLine] : []),
    marker(flake),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** An issue or comment as GitHub's REST API gives it, trimmed. */
type Dated = { created_at: string };

/** When each earlier flake's run started, from the markers, for the quarantine window. */
export function flakeStarts(entries: { body: string | null }[]): string[] {
  return entries.flatMap((entry) => {
    const start = MARKED.exec(entry.body ?? '')?.[1];
    return start ? [start] : [];
  });
}

/** When CI recorded an issue's flakes: each entry that names a report, by GitHub's time. */
export function flakeDates(
  issue: Dated & { body: string | null },
  comments: (Dated & { body: string })[],
): string[] {
  return [issue, ...comments]
    .filter((entry) => MARKED.test(entry.body ?? ''))
    .map((entry) => entry.created_at);
}

/** Each line `gh api --paginate --jq` printed, parsed. */
const lines = <T>(text: string): T[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

function ensureLabel() {
  const labels: { name: string }[] = JSON.parse(
    gh(['label', 'list', '--repo', REPO, '--search', LABEL, '--limit', '100', '--json', 'name']),
  );
  if (labels.some((l) => l.name === LABEL)) return;
  gh([
    'label',
    'create',
    LABEL,
    '--repo',
    REPO,
    '--color',
    'fbca04',
    '--description',
    'A test that passed only on retry (docs/testing.md)',
  ]);
}

function commentsOf(issue: number, since?: string): (Dated & { body: string })[] {
  return lines(
    gh([
      'api',
      '--paginate',
      `repos/${REPO}/issues/${issue}/comments?per_page=100${since ? `&since=${since}` : ''}`,
      '--jq',
      '.[] | {body, created_at}',
    ]),
  );
}

/** How many flakes the `flaky` issues recorded since a time: each issue and comment that names a report. */
function countSince(since: string): number {
  const from = new Date(since);
  if (Number.isNaN(from.getTime())) throw new Error(`Not a date: ${since}`);
  const at = from.toISOString();
  const issues = lines<Dated & { number: number; body: string | null }>(
    gh([
      'api',
      '--paginate',
      // `since` keeps issues updated since then, which every one with a flake since then is.
      `repos/${REPO}/issues?labels=${LABEL}&state=all&since=${at}&per_page=100`,
      '--jq',
      '.[] | select(.pull_request | not) | {number, created_at, body}',
    ]),
  );
  return issues
    .flatMap((issue) => flakeDates(issue, commentsOf(issue.number, at)))
    .filter((date) => Date.parse(date) >= from.getTime()).length;
}

function fileIssues(found: Flake[], run: Run, now: Date) {
  if (found.length === 0) return;
  ensureLabel();
  // The REST list, not `gh issue list --label`, which searches, and the
  // search index can miss an issue filed seconds ago.
  const all = lines<Dated & { number: number; title: string; body: string | null; state: string }>(
    gh([
      'api',
      '--paginate',
      `repos/${REPO}/issues?labels=${LABEL}&state=all&per_page=100`,
      '--jq',
      '.[] | select(.pull_request | not) | {number, title, created_at, body, state}',
    ]),
  );
  let release: string | undefined;
  for (const flake of found) {
    const title = issueTitle(flake);
    // Every issue of this title, open or closed, so a report read again, as
    // by a rerun, is never recorded twice, wherever it was recorded first.
    const issues = all
      .filter((i) => i.title === title)
      .map((i) => ({ ...i, comments: commentsOf(i.number) }));
    const holder = issues.find((i) =>
      recorded(flake, [i.body ?? '', ...i.comments.map((c) => c.body)]),
    );
    if (holder) {
      process.stdout.write(`#${holder.number}: ${title}: this report is recorded already\n`);
      continue;
    }
    // Dated by its run, not by this job, which may be a later rerun, against
    // every earlier flake of the test, closed issues' too.
    const at = flake.startedAt ? new Date(flake.startedAt) : now;
    const quarantine = quarantineDue(
      issues.flatMap((i) => flakeStarts([i, ...i.comments])),
      at,
    );
    const issue = issues.find((i) => i.state === 'open');
    if (issue) {
      const body = commentBody(flake, run, quarantine);
      gh(['issue', 'comment', String(issue.number), '--repo', REPO, '--body-file', '-'], body);
      process.stdout.write(`#${issue.number}: ${title}: commented\n`);
      continue;
    }
    // `board add`'s choice: the minor after the newest tag, its milestone made when missing.
    release ??= openRelease(nextRelease());
    const body = issueBody(flake, run, quarantine);
    const url = gh(
      [
        'issue',
        'create',
        '--repo',
        REPO,
        '--title',
        title,
        '--body-file',
        '-',
        '--label',
        LABEL,
        '--label',
        AREA,
        '--milestone',
        release,
      ],
      body,
    ).trim();
    process.stdout.write(`${url}: ${title}: filed in ${release}\n`);
    // The same test flaky in another report of this run comments on it.
    all.push({
      number: Number(url.split('/').pop()),
      title,
      created_at: now.toISOString(),
      body,
      state: 'open',
    });
  }
}

/** Every report among the paths: files as given, folders searched. */
export function reportFiles(paths: string[]): string[] {
  return paths.flatMap((path) => {
    if (!existsSync(path)) return [];
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => join(path, name));
  });
}

/**
 * Every flaky test in the reports, once per report it is flaky in: two
 * reports, as from both kinds of Mac, are two flakes. A report given twice
 * counts once.
 */
export function allFlakes(reports: { report: Report; source: string }[]): Flake[] {
  const seen = new Map<string, Flake>();
  for (const flake of reports.flatMap((r) => flakes(r.report, r.source))) {
    const key = `${flake.title}\n${flake.report}`;
    if (!seen.has(key)) seen.set(key, flake);
  }
  return [...seen.values()];
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { file: { type: 'boolean' }, 'count-since': { type: 'string' } },
  });
  if (values['count-since']) {
    process.stdout.write(`${countSince(values['count-since'])}\n`);
    process.exit(0);
  }
  const files = reportFiles(positionals);
  // By file name alone: download-artifact puts a lone artifact's files in
  // the folder itself and several in folders of their own, so a rerun that
  // adds a report can move the others.
  const found = allFlakes(
    files.map((f) => ({
      report: JSON.parse(readFileSync(f, 'utf8')) as Report,
      source: basename(f),
    })),
  );
  if (values.file) {
    const env = process.env;
    fileIssues(
      found,
      {
        url: `${env['GITHUB_SERVER_URL'] ?? 'https://github.com'}/${REPO}/actions/runs/${env['GITHUB_RUN_ID'] ?? '?'}`,
        commit: env['GITHUB_SHA'] ?? '(unknown commit)',
      },
      new Date(),
    );
  } else {
    const text = summary(found, files.length);
    const out = process.env['GITHUB_STEP_SUMMARY'];
    if (out) appendFileSync(out, text);
    else process.stdout.write(text);
  }
}
