// The app's language (#918). The parts only the real app has: another
// language's catalogs load as chunks of their own under the Content Security
// Policy, the first paint after a reload uses the language this browser
// kept, and the account carries the choice to another device.
import { expect, pick, shot, signIn, test } from './fixtures';
import { memberWithVault } from './vault';

test('a language picked in Settings shows at once, after a reload, and on another device', async ({
  page,
  admin,
  browser,
}) => {
  // Norsk bokmål isn't shipped yet, so the picker lists it only for a preview.
  await page.addInitScript(() => window.localStorage.setItem('wikistow.languagePreview', '1'));
  const { email } = await memberWithVault(page, admin);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await test.step('picking it redraws Settings in it, saying it is translated by machine', async () => {
    await page.goto('/settings/appearance');
    const appearance = page.getByRole('region', { name: 'Appearance', exact: true });
    await pick(appearance.getByRole('button', { name: 'Language: System' }), 'Norsk bokmål');
    const utseende = page.getByRole('region', { name: 'Utseende', exact: true });
    await expect(utseende.getByRole('heading', { level: 3 })).toHaveText(['Språk', 'Fargepalett']);
    await expect(utseende.getByText('Maskinoversatt.')).toBeVisible();
    await expect(
      utseende.getByRole('link', { name: 'Hjelp til med å forbedre den' }),
    ).toHaveAttribute('href', 'https://github.com/skint007/wikistow/blob/main/docs/translating.md');
    await expect(page.getByRole('navigation', { name: 'Innstillinger' })).toContainText(
      'Denne appen',
    );
    await expect(page.locator('html')).toHaveAttribute('lang', 'nb');
    await shot(page, 'appearance-nb');
  });

  await test.step('a reload paints in it', async () => {
    await page.reload();
    await expect(page.getByRole('region', { name: 'Utseende', exact: true })).toBeVisible();
  });

  await test.step('another device signed in to the account shows it, without the preview', async () => {
    const other = await browser.newContext();
    try {
      const tab = await other.newPage();
      await signIn(tab, email);
      await expect(tab.locator('html')).toHaveAttribute('lang', 'nb');
      // The unlock screen shows before the vault opens, in the account's language.
      await expect(tab.getByRole('heading', { name: 'Lås opp hvelvet ditt' })).toBeVisible();
      await expect(tab.getByLabel('Passordfrase for hvelvet')).toBeVisible();
      await shot(tab, 'unlock-nb');
    } finally {
      await other.close();
    }
  });

  await test.step('System follows the browser again, in English here', async () => {
    const utseende = page.getByRole('region', { name: 'Utseende', exact: true });
    await pick(utseende.getByRole('button', { name: 'Språk: Norsk bokmål' }), 'System');
    await expect(page.getByRole('region', { name: 'Appearance', exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});
