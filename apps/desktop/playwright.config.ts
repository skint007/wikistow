import { defineConfig, devices } from '@playwright/test';

// The desktop app (`vp pack` first) and the built web app (`vp -C apps/web
// build`) against the web tests' server, on ports of their own so both suites
// can run at once. The browser half of a sign-in runs in Chromium.
const port = Number(process.env['E2E_PORT'] ?? 3200);
process.env['E2E_PORT'] = String(port);
// The Mac app scripts/macos-app.sh built, alone: CI's macOS job sets
// MAC_APP to it. Its check needs no server.
const macApp = Boolean(process.env['MAC_APP']);

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env['CI']),
  // CI retries a failed test once. One that passes on retry is flaky: it
  // doesn't fail the run, and CI reports it (docs/testing.md#flaky-tests).
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? 'line' : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    // CI traces the retry; with no retries, a local run keeps a failure's.
    trace: process.env['CI'] ? 'on-first-retry' : 'retain-on-failure',
  },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'] } }],
  ...(macApp
    ? { testMatch: 'packed.spec.ts' }
    : {
        webServer: {
          command: 'node ../web/e2e/serve.ts',
          url: `http://localhost:${port}/api/health`,
          reuseExistingServer: false,
          stdout: 'pipe',
          timeout: 60_000,
          // SIGTERM, so the server drops its database (e2e/serve.ts). Unset,
          // Playwright SIGKILLs it and the database is left behind.
          gracefulShutdown: { signal: 'SIGTERM', timeout: 30_000 },
        },
      }),
});
