import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { Trans } from 'react-i18next';
import { accountRoutes } from '@wikistow/contracts';
import { ApiError } from '@wikistow/client/api';
import { z } from 'zod';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api } from '../api';
import { errorMessage } from '../errors';
import { useT } from '../i18n';

export const Route = createFileRoute('/confirm-email')({
  // Query values arrive JSON-parsed, so an all-digit token would be a number.
  validateSearch: z.object({
    token: z.union([z.string(), z.number()]).transform(String).optional().catch(undefined),
  }),
  component: ConfirmEmail,
});

function Home() {
  const { t } = useT('routes');
  return (
    <Link to="/" className="text-sm font-bold text-primary">
      {t('confirmEmail.goToApp')}
    </Link>
  );
}

/**
 * The link mailed to a new address (Settings → Email). Opening the page
 * changes nothing; the button does, so a mail scanner that follows the link
 * can't confirm it. It needs no session, so the link works in any browser,
 * also for someone who uses the desktop app.
 */
function ConfirmEmail() {
  const { t } = useT('routes');
  const { token } = Route.useSearch();
  const confirm = useMutation({
    mutationFn: (token: string) => api.call(accountRoutes.confirmEmailChange, { body: { token } }),
  });
  const failed = confirm.error instanceof ApiError ? confirm.error.code : null;

  if (!token || failed === 'email-link-invalid')
    return (
      <AuthCard
        title={t('confirmEmail.expiredTitle')}
        description={t('confirmEmail.expiredDescription')}
      >
        <Home />
      </AuthCard>
    );
  if (failed === 'email-taken')
    return (
      <AuthCard
        title={t('confirmEmail.takenTitle')}
        description={t('confirmEmail.takenDescription')}
      >
        <Home />
      </AuthCard>
    );
  if (confirm.data)
    return (
      <AuthCard title={t('confirmEmail.doneTitle')}>
        <div className="grid gap-4">
          <FormMessage tone="notice">
            <Trans
              t={t}
              i18nKey="confirmEmail.done"
              values={{ email: confirm.data.email }}
              components={{ strong: <strong /> }}
            />
          </FormMessage>
          <Home />
        </div>
      </AuthCard>
    );
  return (
    <AuthCard title={t('confirmEmail.title')} description={t('confirmEmail.description')}>
      <div className="grid gap-4">
        {confirm.error && <FormMessage>{errorMessage(confirm.error)}</FormMessage>}
        <Button disabled={confirm.isPending} onClick={() => confirm.mutate(token)}>
          {t('confirmEmail.confirm')}
        </Button>
      </div>
    </AuthCard>
  );
}
