import { zodResolver } from '@hookform/resolvers/zod';
import { createFileRoute, Link } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { accountRoutes, isPlainText } from '@wikistow/contracts';
import { ApiError } from '@wikistow/client/api';
import { z } from 'zod';
import { Field } from '@/components/form/field';
import { ListedChoice } from '@/components/form/listed-choice';
import { AuthCard, FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api } from '../api';
import { authClient } from '../auth/client';
import { errorMessage, unwrap } from '../errors';
import { useT } from '../i18n';

export const Route = createFileRoute('/reset-password')({
  // Query values arrive JSON-parsed, so an all-digit token would be a number.
  validateSearch: z.object({
    token: z.union([z.string(), z.number()]).transform(String).optional().catch(undefined),
    error: z.string().optional().catch(undefined),
    /** `setup=1`, on the link that finishes an account nobody has signed in to yet. */
    setup: z.literal(1).optional().catch(undefined),
  }),
  component: ResetPassword,
});

const passwords = (t: TFunction<'routes'>) =>
  z.object({
    password: z.string().min(12, t('form.passwordShort')).max(256, t('form.passwordLong')),
    confirm: z.string(),
  });
const matching = (v: z.infer<ReturnType<typeof passwords>>) => v.password === v.confirm;
const mismatch = (t: TFunction<'routes'>) => ({
  path: ['confirm'],
  message: t('form.passwordsDiffer'),
});
const values = (t: TFunction<'routes'>) => passwords(t).refine(matching, mismatch(t));
const setupValues = (t: TFunction<'routes'>) =>
  passwords(t)
    .extend({
      // As `accountRoutes.DisplayName` checks it, in the language shown.
      name: z
        .string()
        .trim()
        .min(1, t('form.nameEmpty'))
        .max(100, t('form.nameLong'))
        .refine(isPlainText, t('form.nameUnsafe')),
      listed: z.boolean(),
    })
    .refine(matching, mismatch(t));

function ResetPassword() {
  const { t } = useT('routes');
  const search = Route.useSearch();
  const { error: linkError, setup } = search;
  const navigate = Route.useNavigate();
  // Read once, then taken out of the address, so the link isn't left in the
  // browser's history (#947). Reloading the page then asks for a new link.
  const [token] = useState(search.token);
  useEffect(() => {
    if (search.token === undefined) return;
    void navigate({ search: (prev) => ({ ...prev, token: undefined }), replace: true });
  }, [search.token, navigate]);
  const [expired, setExpired] = useState(false);
  if (!token || linkError || expired)
    return (
      <AuthCard title={t('resetPassword.expiredTitle')}>
        <Link to="/forgot-password" className="text-sm font-bold text-primary">
          {t('resetPassword.askAgain')}
        </Link>
      </AuthCard>
    );
  return setup === 1 ? (
    <FinishSetup token={token} onExpired={() => setExpired(true)} />
  ) : (
    <NewPassword token={token} />
  );
}

/** The first password, and the name, of an account nobody has signed in to yet. */
function FinishSetup({ token, onExpired }: { token: string; onExpired: () => void }) {
  const { t } = useT('routes');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(setupValues(t)),
    defaultValues: { name: '', password: '', confirm: '', listed: true },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ name, password, listed }) => {
    setError(null);
    try {
      await api.call(accountRoutes.finishAccountSetup, { body: { token, name, password, listed } });
      setDone(true);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'setup-link-invalid') onExpired();
      else setError(errorMessage(caught));
    }
  });

  return (
    <AuthCard
      title={t('resetPassword.finishTitle')}
      description={t('resetPassword.finishDescription')}
    >
      {done ? (
        <div className="grid gap-4">
          <FormMessage tone="notice">{t('resetPassword.finished')}</FormMessage>
          <Link to="/sign-in" className="text-sm font-bold text-primary">
            {t('form.signIn')}
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <Field
            id="name"
            label={t('form.name')}
            autoComplete="name"
            error={errors.name?.message}
            {...form.register('name')}
          />
          <Field
            id="password"
            label={t('form.password')}
            type="password"
            autoComplete="new-password"
            error={errors.password?.message}
            {...form.register('password')}
          />
          <Field
            id="confirm"
            label={t('form.repeatPassword')}
            type="password"
            autoComplete="new-password"
            error={errors.confirm?.message}
            {...form.register('confirm')}
          />
          <ListedChoice {...form.register('listed')} />
          {error && <FormMessage>{error}</FormMessage>}
          <Button type="submit" disabled={isSubmitting}>
            {t('resetPassword.finish')}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

function NewPassword({ token }: { token: string }) {
  const { t } = useT('routes');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(values(t)),
    defaultValues: { password: '', confirm: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async ({ password }) => {
    setError(null);
    try {
      unwrap(await authClient.resetPassword({ newPassword: password, token }));
      setDone(true);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  });

  return (
    <AuthCard title={t('resetPassword.newTitle')} description={t('resetPassword.newDescription')}>
      {done ? (
        <div className="grid gap-4">
          <FormMessage tone="notice">{t('resetPassword.changed')}</FormMessage>
          <Link to="/sign-in" className="text-sm font-bold text-primary">
            {t('form.signIn')}
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <Field
            id="password"
            label={t('form.newPassword')}
            type="password"
            autoComplete="new-password"
            error={errors.password?.message}
            {...form.register('password')}
          />
          <Field
            id="confirm"
            label={t('form.repeatPassword')}
            type="password"
            autoComplete="new-password"
            error={errors.confirm?.message}
            {...form.register('confirm')}
          />
          {error && <FormMessage>{error}</FormMessage>}
          <Button type="submit" disabled={isSubmitting}>
            {t('resetPassword.change')}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
