import { createFileRoute, redirect } from '@tanstack/react-router';
import { OLD_PLUGINS_PAGE } from '../../../settings/sections';

// Until this section has a page of its own, the Plugins page's Library tab.
export const Route = createFileRoute('/_app/settings/this-server')({
  beforeLoad: () => {
    throw redirect({ ...OLD_PLUGINS_PAGE['this-server'], replace: true });
  },
});
