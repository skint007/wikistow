import { defineConfig } from '@playwright/test';

// The extension's tests (e2e/clipper.spec.ts): its tests' build
// (`pnpm build` first) in Chromium, against a fake native host. Each test
// starts a browser of its own, with its own profile.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env['CI']),
  // CI retries a failed test once. One that passes on retry is flaky: it
  // doesn't fail the run, and CI reports it (docs/testing.md#flaky-tests).
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? 'line' : 'list',
  timeout: 60_000,
  // CI traces the retry; with no retries, a local run keeps a failure's.
  use: { trace: process.env['CI'] ? 'on-first-retry' : 'retain-on-failure' },
});
