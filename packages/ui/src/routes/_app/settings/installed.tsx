import { createFileRoute, redirect } from '@tanstack/react-router';
import { OLD_PLUGINS_PAGE } from '../../../settings/sections';

// Until this section has a page of its own, the Plugins page's Installed tab.
export const Route = createFileRoute('/_app/settings/installed')({
  beforeLoad: () => {
    throw redirect({ ...OLD_PLUGINS_PAGE['installed'], replace: true });
  },
});
