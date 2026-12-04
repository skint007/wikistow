import { mkdirSync } from 'node:fs';
import { chromium, type FullConfig } from '@playwright/test';
import { ADMINS_ENV, controlOf, firstAdmin, uniqueEmail } from './fixtures';
import { runsProject } from './projects';

/**
 * Each server's first administrator, made once before any worker starts
 * (#865): two workers that each found no owner would both try the setup
 * page, and only one gets through. Their emails reach the workers in
 * `ADMINS_ENV`, by control port, for the `admin` fixture. Only the
 * servers of the projects this run includes: the live server starts only
 * with its project (playwright.config.ts).
 */
export default async function globalSetup(config: FullConfig) {
  const admins: Record<string, string> = {};
  for (const project of config.projects) {
    if (!runsProject(process.argv, project.name, process.env)) continue;
    const control = controlOf(project.metadata);
    if (control in admins) continue;
    const existing: { email: string | null } = await (await fetch(`${control}/owner`)).json();
    admins[control] = existing.email ?? (await makeAdmin(project.use, config));
  }
  process.env[ADMINS_ENV] = JSON.stringify(admins);
}

async function makeAdmin(
  use: FullConfig['projects'][number]['use'],
  config: FullConfig,
): Promise<string> {
  const email = uniqueEmail('owner');
  const browser = await chromium.launch();
  const { baseURL, ignoreHTTPSErrors, locale, timezoneId } = use;
  const context = await browser.newContext({
    ...(baseURL && { baseURL }),
    ...(ignoreHTTPSErrors && { ignoreHTTPSErrors }),
    ...(locale && { locale }),
    ...(timezoneId && { timezoneId }),
  });
  // Its trace kept on failure, as a test's is: CI uploads test-results.
  await context.tracing.start({ screenshots: true, snapshots: true });
  try {
    await firstAdmin(await context.newPage(), email);
    await context.tracing.stop();
  } catch (failure) {
    const dir = config.projects[0]?.outputDir ?? 'test-results';
    mkdirSync(dir, { recursive: true });
    await context.tracing.stop({ path: `${dir}/global-setup-trace.zip` });
    throw failure;
  } finally {
    await browser.close();
  }
  return email;
}
