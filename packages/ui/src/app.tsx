import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { HintLayer } from '@/components/ui/tooltip';
import { LanguageProvider } from './i18n';
import { AppPluginsContext } from './plugins/app-plugins';
import { PluginsContext } from './plugins/runtime';
import type { AppRouter } from './router';
import { Titlebar } from './shell/titlebar';
import { ThemeProvider } from './theme/theme';

export function App({ router }: { router: AppRouter }) {
  const { queryClient, plugins } = router.options.context;
  return (
    <QueryClientProvider client={queryClient}>
      <AppPluginsContext value={plugins}>
        <PluginsContext value={plugins.runtime}>
          <ThemeProvider>
            <LanguageProvider>
              <RouterProvider router={router} />
              {/* Outside the router, so it stays on every screen, an error's too. After it, so
                  Tab reaches the page's controls first. */}
              <Titlebar />
              <HintLayer />
            </LanguageProvider>
          </ThemeProvider>
        </PluginsContext>
      </AppPluginsContext>
    </QueryClientProvider>
  );
}
