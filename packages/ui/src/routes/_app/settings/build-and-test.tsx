import { createFileRoute } from '@tanstack/react-router';
import { PluginsPage } from '../../../settings/plugins-page';

// Until this section has a page of its own, the Plugins page's Library tab.
export const Route = createFileRoute('/_app/settings/build-and-test')({
  component: () => <PluginsPage tab="library" />,
});
