import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { AccountForm } from '@/components/form/account-form';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { installationQuery } from '../api';
import { useT } from '../i18n';

export const Route = createFileRoute('/register')({ component: Register });

function Register() {
  const { t } = useT('routes');
  const { data } = useQuery(installationQuery);
  if (!data) return <AuthCard title={t('register.title')}>{null}</AuthCard>;
  if (!data.publicRegistration)
    return (
      <AuthCard title={t('register.closedTitle')}>
        <div className="grid gap-4">
          <FormMessage tone="notice">{t('register.closed')}</FormMessage>
          <Link to="/sign-in" className="text-sm font-bold text-primary">
            {t('form.backToSignIn')}
          </Link>
        </div>
      </AuthCard>
    );
  return (
    <AuthCard title={t('register.title')}>
      <AccountForm />
    </AuthCard>
  );
}
