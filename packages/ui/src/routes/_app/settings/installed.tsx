import { createFileRoute } from '@tanstack/react-router';
import { PluginsPage } from '../../../settings/plugins-page';

// Until this section has a page of its own, the Plugins page's Installed tab.
export const Route = createFileRoute('/_app/settings/installed')({
  component: () => <PluginsPage tab="installed" />,
});
