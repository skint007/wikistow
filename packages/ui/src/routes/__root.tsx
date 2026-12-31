import { createRootRouteWithContext, Link, Outlet } from '@tanstack/react-router';
import { AuthCard } from '@/components/layout/auth-card';
import { AccountDialogs } from '../account/accounts-here';
import { ClipReceiver } from '../clip/clip-receiver';
import { useT } from '../i18n';
import type { RouterContext } from '../router';

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: NotFound,
});

function NotFound() {
  const { t } = useT('routes');
  return (
    <AuthCard title={t('notFound.title')} description={t('notFound.description')}>
      <Link to="/" className="text-sm font-bold text-primary">
        {t('notFound.goHome')}
      </Link>
    </AuthCard>
  );
}

// The web clipper's receiver, in the desktop app, on every page, so main
// always hears whether the vault is open, whatever the page shows.
function Root() {
  return (
    <>
      <ClipReceiver />
      <Outlet />
      <AccountDialogs />
    </>
  );
}
