import { useQuery } from '@tanstack/react-query';
import { accountRoutes } from '@wikistow/contracts';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { AccountForm } from '@/components/form/account-form';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { api } from '../api';
import { useT } from '../i18n';

export const Route = createFileRoute('/invite')({ component: Invite });

const PROBLEMS = {
  expired: 'invite.expired',
  used: 'invite.used',
  revoked: 'invite.revoked',
  'not-found': 'invite.notFound',
} as const;

/**
 * The token arrives in the URL fragment, which browsers never send to the
 * server or in a Referer. It is read once and removed from the address bar.
 */
let captured: string | null | undefined;
function readToken(): string | null {
  // Kept after the first read, since React may call initializers twice.
  if (captured !== undefined) return captured;
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (token) window.history.replaceState(window.history.state, '', window.location.pathname);
  captured = accountRoutes.InvitationToken.safeParse(token).success ? token : null;
  return captured;
}

function Invite() {
  const { t } = useT('routes');
  const [token] = useState(readToken);
  const { data, isError } = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => (token ? api.call(accountRoutes.inspectInvitation, { body: { token } }) : null),
    staleTime: Infinity,
  });

  if (!token || isError || data?.status === 'not-found')
    return <Problem message={t(PROBLEMS['not-found'])} />;
  if (!data) return <AuthCard title={t('invite.title')}>{null}</AuthCard>;
  if (data.status !== 'valid') return <Problem message={t(PROBLEMS[data.status])} />;
  return (
    <AuthCard title={t('invite.title')} description={t('invite.description')}>
      <AccountForm token={token} email={data.email} />
    </AuthCard>
  );
}

function Problem({ message }: { message: string }) {
  const { t } = useT('routes');
  return (
    <AuthCard title={t('invite.problemTitle')}>
      <div className="grid gap-4">
        <FormMessage>{message}</FormMessage>
        <Link to="/sign-in" className="text-sm font-bold text-primary">
          {t('invite.goToSignIn')}
        </Link>
      </div>
    </AuthCard>
  );
}
