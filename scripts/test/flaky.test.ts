import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import {
  allFlakes,
  commentBody,
  flakeDates,
  flakes,
  issueBody,
  issueTitle,
  marker,
  quarantineDue,
  recorded,
  flakeStarts,
  repoDir,
  reportFiles,
  summary,
  type Flake,
} from '../flaky.ts';

// Shaped as Playwright 1.63's JSON reporter writes it, trimmed to the fields
// the script reads: a file suite, a describe block inside it, one test that
// passed, one that failed and then passed, and one skipped.
const result = (status: string, message?: string) => ({
  status,
  ...(message ? { error: { message } } : {}),
});
const report = (rootDir: string, project = 'chromium') => ({
  config: { rootDir },
  stats: { startTime: '2026-12-03T10:00:00.000Z' },
  suites: [
    {
      title: 'pages.spec.ts',
      file: 'pages.spec.ts',
      specs: [
        {
          title: 'passes',
          file: 'pages.spec.ts',
          line: 2,
          tests: [{ projectName: project, status: 'expected', results: [result('passed')] }],
        },
      ],
      suites: [
        {
          title: 'a group',
          file: 'pages.spec.ts',
          specs: [
            {
              title: 'fails on its first attempt',
              file: 'pages.spec.ts',
              line: 4,
              tests: [
                {
                  projectName: project,
                  status: 'flaky',
                  results: [
                    result('failed', 'Error: \u001b[2mexpect(\u001b[22mreceived\nExpected: 1'),
                    result('passed'),
                  ],
                },
              ],
            },
            {
              title: 'skipped',
              file: 'pages.spec.ts',
              line: 6,
              tests: [{ projectName: project, status: 'skipped', results: [result('skipped')] }],
            },
          ],
        },
      ],
    },
  ],
});

const run = { url: 'https://github.com/skint007/wikistow/actions/runs/1', commit: 'abc123' };

describe('flakes', () => {
  test('finds only the test that failed and then passed, by its path from the repository', () => {
    expect(flakes(report('/__w/wikistow/wikistow/apps/web/e2e'), 'reports/a/report.json')).toEqual([
      {
        title: 'apps/web/e2e/pages.spec.ts › a group › fails on its first attempt',
        project: 'chromium',
        location: 'apps/web/e2e/pages.spec.ts:4',
        error: 'Error: expect(received\nExpected: 1',
        startedAt: '2026-12-03T10:00:00.000Z',
        report: '2026-12-03T10:00:00.000Z reports/a/report.json',
      },
    ]);
  });

  test('names a test the same wherever the job checked the repository out', () => {
    const at = (root: string) => flakes(report(root))[0]?.title;
    expect(at('/Users/runner/work/wikistow/wikistow/apps/desktop/e2e')).toBe(
      at('/__w/wikistow/wikistow/apps/desktop/e2e'),
    );
    expect(repoDir('D:\\a\\wikistow\\wikistow\\apps\\clipper\\e2e\\')).toBe('apps/clipper/e2e');
  });

  test('keeps a test flaky in two reports as two flakes, and a report given twice as one', () => {
    const root = '/__w/wikistow/wikistow/apps/web/e2e';
    // Both kinds of Mac can start in the same millisecond; their files differ.
    const arm = { report: report(root), source: 'reports/report-macos-arm64/report.json' };
    const x64 = { report: report(root), source: 'reports/report-macos-x64/report.json' };
    expect(allFlakes([arm, x64]).map((f) => f.report)).toEqual([
      '2026-12-03T10:00:00.000Z reports/report-macos-arm64/report.json',
      '2026-12-03T10:00:00.000Z reports/report-macos-x64/report.json',
    ]);
    expect(allFlakes([arm, arm])).toHaveLength(1);
    const text = summary(allFlakes([arm, x64]), 2);
    expect(text).toContain('One test failed and then passed on retry.');
    expect(text).toContain('(in 2 reports)');
  });
});

describe('summary', () => {
  const flake: Flake = {
    title: 'apps/web/e2e/a.spec.ts › <b>tag</b>',
    project: 'live',
    location: 'apps/web/e2e/a.spec.ts:3',
    error: 'Expected <div>',
    startedAt: '',
    report: '',
  };

  test('says when there were none, and when there were no reports', () => {
    expect(summary([], 3)).toContain('None in 3 Playwright reports.');
    expect(summary([], 0)).toContain('No Playwright reports were found.');
  });

  test('lists each flaky test with its error, escaped for HTML', () => {
    const text = summary([flake], 1);
    expect(text).toContain('One test failed and then passed on retry.');
    expect(text).toContain('<summary>apps/web/e2e/a.spec.ts › &lt;b&gt;tag&lt;/b&gt;</summary>');
    expect(text).toContain('<pre>Expected &lt;div&gt;</pre>');
    expect(text).toContain('Project `live`, at `apps/web/e2e/a.spec.ts:3`.');
  });
});

describe('issues', () => {
  const flake: Flake = {
    title: 'x › y',
    project: '',
    location: 'x:1',
    error: 'boom',
    startedAt: '2026-12-03T10:00:00.000Z',
    report: '2026-12-03T10:00:00.000Z reports/a/report.json',
  };

  test('a title GitHub takes, the same for the same test', () => {
    expect(issueTitle(flake)).toBe('Flaky: x › y');
    const long = issueTitle({ ...flake, title: 'z'.repeat(400) });
    expect(long).toHaveLength(256);
    expect(issueTitle({ ...flake, title: 'z'.repeat(400) })).toBe(long);
    // Two long titles that differ only past the cut still get titles of their own.
    expect(issueTitle({ ...flake, title: `${'z'.repeat(400)}a` })).not.toBe(long);
    // A cut never splits a character in two.
    const emoji = issueTitle({ ...flake, title: '😀'.repeat(300) });
    expect(Array.from(emoji)).toHaveLength(256);
    expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  test('a report read twice is recorded once', () => {
    const body = issueBody(flake, run);
    expect(recorded(flake, [body])).toBe(true);
    expect(
      recorded({ ...flake, report: '2026-12-03T10:00:00.000Z reports/b/report.json' }, [body]),
    ).toBe(false);
    expect(recorded(flake, ['Looking into it.', commentBody(flake, run, false)])).toBe(true);
    // A report with no start time can't be told apart, so it is never skipped.
    expect(recorded({ ...flake, report: '' }, [body])).toBe(false);
    // A person quoting the marker inline doesn't record the report.
    expect(recorded(flake, [`Saw ${marker(flake)} here.`])).toBe(false);
  });

  test('the body links the run and the policy', () => {
    const body = issueBody(flake, run);
    expect(body).toContain(`[this run](${run.url}), on abc123`);
    expect(body).toContain('At `x:1`.');
    expect(body).toContain('docs/testing.md#quarantine');
  });

  test('a second flake within 14 days asks for quarantine', () => {
    const now = new Date('2026-12-15T00:00:00Z');
    expect(quarantineDue(['2026-12-02T00:00:00Z'], now)).toBe(true);
    expect(quarantineDue(['2026-11-30T23:59:59Z'], now)).toBe(false);
    // A rerun can record an older run after a newer one: the gap counts either way.
    expect(quarantineDue(['2026-12-22T00:00:00Z'], new Date('2026-12-01T00:00:00Z'))).toBe(false);
    expect(quarantineDue(['2026-12-10T00:00:00Z'], new Date('2026-12-01T00:00:00Z'))).toBe(true);
    expect(commentBody(flake, run, true)).toContain('quarantine it with `test.fixme`');
    expect(commentBody(flake, run, false)).not.toContain('quarantine');
    // A new issue asks too, when the earlier flake's issue was closed.
    expect(issueBody(flake, run, true)).toContain('quarantine it with `test.fixme`');
    expect(issueBody(flake, run)).not.toContain("That's twice");
  });

  test('dates earlier flakes by the issue and the comments that name a report', () => {
    const issue = { created_at: '2026-11-01T00:00:00Z', body: issueBody(flake, run) };
    const comments = [
      { body: commentBody(flake, run, false), created_at: '2026-11-20T00:00:00Z' },
      // A person's comment, even one that starts the same way, names no report.
      { body: 'Flaky again for me locally.', created_at: '2026-12-10T00:00:00Z' },
    ];
    expect(flakeDates(issue, comments)).toEqual(['2026-11-01T00:00:00Z', '2026-11-20T00:00:00Z']);
    // An issue filed by hand, with no report, isn't a flake CI saw.
    expect(flakeDates({ ...issue, body: 'Seen locally.' }, [])).toEqual([]);
    // The quarantine window compares run starts, not when GitHub got the posts.
    expect(flakeStarts([issue, ...comments])).toEqual([
      '2026-12-03T10:00:00.000Z',
      '2026-12-03T10:00:00.000Z',
    ]);
    // Nor is one that quotes only part of a marker.
    expect(flakeDates({ ...issue, body: 'See `<!-- flaky report `.' }, [])).toEqual([]);
  });
});

describe('reportFiles', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('finds reports in folders, as download-artifact lays them out, and skips missing paths', () => {
    dir = mkdtempSync(join(tmpdir(), 'flaky-'));
    for (const part of ['report-e2e-live', 'report-clipper']) {
      mkdirSync(join(dir, part));
      writeFileSync(join(dir, part, 'report.json'), '{}');
    }
    writeFileSync(join(dir, 'notes.txt'), '');
    expect(reportFiles([dir, join(dir, 'missing')])).toEqual([
      join(dir, 'report-clipper/report.json'),
      join(dir, 'report-e2e-live/report.json'),
    ]);
  });
});
